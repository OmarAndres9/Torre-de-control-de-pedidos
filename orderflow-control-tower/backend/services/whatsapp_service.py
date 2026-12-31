# ==============================================================================
# SERVICIO DE ENVÍO DIRECTO DE WHATSAPP Y GESTIÓN DE COLA (OUTBOX)
# Maneja el envío al gateway HTTP Baileys y el fallback resiliente en Supabase
# ==============================================================================

import asyncio
import os
import re
import json
import time
import unicodedata
from datetime import datetime, timezone
from typing import Optional, Dict, Any
import httpx
from pydantic import BaseModel
from fastapi import HTTPException

from backend import config
from backend.http_client import get_http_client
from backend.repositories.chat_repo import ChatRepository, derivar_siglas_usuario_py
from backend.services.trazabilidad_service import registrar_trazabilidad_automatica_comunicacion
from backend.events import broadcast_chat_event
from backend.services.bot_service import pause_bot, resume_bot
from backend.dependencies.auth import INTERNAL_API_KEY

chat_repo = ChatRepository()

# Circuit breaker ligero: si el gateway HTTP local no es alcanzable (ej. backend en nube usando Outbox),
# evita gastar 2s de connect-timeout en cada mensaje de cada gestor durante 15 segundos.
_GW_UNREACHABLE_UNTIL: float = 0.0
_BG_TASKS: set = set()


def _spawn_background_task(coro, label: str = "bg") -> None:
    """Ejecuta tareas secundarias (contexto IA, trazabilidad) sin bloquear la respuesta HTTP al gestor."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    task = loop.create_task(coro)
    _BG_TASKS.add(task)

    def _done_cb(t: asyncio.Task):
        _BG_TASKS.discard(t)
        try:
            exc = t.exception()
            if exc:
                print(f"[WhatsAppService] Error en tarea background ({label}): {exc}")
        except asyncio.CancelledError:
            pass

    task.add_done_callback(_done_cb)


def normalizar_telefono_whatsapp(phone: Optional[str]) -> str:
    """
    Normaliza números de teléfono a formato internacional sin '+' (E.164),
    preservando intactos los JIDs de grupos de WhatsApp (@g.us).
    """
    raw = str(phone or "").strip()
    if raw.lower().endswith("@g.us"):
        return raw.lower()
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return ""
    if digits.startswith("00") and len(digits) > 4:
        digits = digits[2:]
    if len(digits) == 9 and digits[0] in ("6", "7", "8", "9"):
        return f"34{digits}"
    if len(digits) == 10 and digits.startswith("3"):
        return f"57{digits}"
    return digits

class WhatsAppSendDirectProxy(BaseModel):
    phone: str
    text: str
    pedido_id: Optional[Any] = None
    reply_jid: Optional[str] = None
    from_bot: bool = False
    pause_bot: bool = True
    activate_bot: bool = False
    siglas: Optional[str] = None
    registrar_trazabilidad: bool = True
    simulate_typing_ms: int = 0

async def send_whatsapp_direct(body: WhatsAppSendDirectProxy, user_info: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """
    Envía un mensaje directo mediante el WhatsApp Gateway.
    Si el gateway no está accesible por red, encola el mensaje en 'whatsapp_outbox'
    de Supabase con deduplicación. Si el gateway devuelve un error determinista (4xx/5xx),
    lo propaga al cliente en lugar de ocultarlo en Outbox.
    """
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    clean_phone = normalizar_telefono_whatsapp(body.phone)
    if not clean_phone:
        raise HTTPException(status_code=400, detail="Teléfono de destino inválido o vacío.")
    es_grupo = clean_phone.lower().endswith("@g.us")
    pedido_id_str = str(body.pedido_id).strip() if body.pedido_id is not None and str(body.pedido_id).strip() else None
    email = (user_info or {}).get("email") or "gestor@orderflow.demo"
    siglas_eff = "BOT" if body.from_bot else derivar_siglas_usuario_py(user_info, body.siglas, fallback="OP")
    should_pause_bot = (not es_grupo) and bool(body.pause_bot) and not bool(body.activate_bot)
    should_activate_bot = (not es_grupo) and (bool(body.activate_bot) or (not body.pause_bot and not body.from_bot))

    # Si un gestor humano responde al conductor, marcar automáticamente como atendida cualquier alerta preventiva de estrés pendiente
    if not es_grupo and not body.from_bot:
        async def _auto_atender_estres():
            from backend.services.estres_conductor_service import marcar_alerta_estres_atendida
            if marcar_alerta_estres_atendida(phone=clean_phone, atendida_por=siglas_eff) > 0:
                await broadcast_chat_event("alerta_estres_atendida", {"phone": clean_phone, "atendida_por": siglas_eff})
        _spawn_background_task(_auto_atender_estres(), f"atender_estres_{clean_phone}")

    # Registrar contexto automático de despacho, cierre o puntualidad en segundo plano (sin bloquear al gestor)
    t_lower = (body.text or "").lower()
    if not es_grupo and any(k in t_lower for k in ["confirmo pedido", "asignación de viaje", "asignacion de viaje", "confirmar tu asignación", "confirmar su asignación", "confirme recepción"]):
        _spawn_background_task(
            chat_repo.set_contexto(clean_phone, "ESPERANDO_CONFIRMACION_DESPACHO", [{"pedido": pedido_id_str}], ttl_minutes=1440),
            "ctx_despacho",
        )
    elif not es_grupo and any(k in t_lower for k in [
        "ya descargaste", "ya se descarg", "ya cerraste", "ya cerró",
        "confirmar si ya descarg", "confirmar si ya cerr", "finalizaste la descarga",
        "tienes el albarán", "tienes el albaran", "foto del albarán sellado", "foto del albaran sellado",
    ]):
        _spawn_background_task(
            chat_repo.set_contexto(clean_phone, "ESPERANDO_CONFIRMACION_CIERRE", [{"pedido": pedido_id_str}], ttl_minutes=720),
            "ctx_cierre",
        )
    elif not es_grupo and any(k in t_lower for k in [
        "ya cargaste", "ya cargo", "ya cargó", "si ya cargaste",
        "confirmar si ya carg", "ya estás cargado", "ya estas cargado",
    ]):
        _spawn_background_task(
            chat_repo.set_contexto(clean_phone, "ESPERANDO_CONFIRMACION_CARGA", [{"pedido": pedido_id_str}], ttl_minutes=360),
            "ctx_carga",
        )
    elif not es_grupo and "llegas a tiempo" in t_lower:
        fase_punt = "carga" if ("a la carga" in t_lower and "descarga" not in t_lower) else "descarga"
        _spawn_background_task(
            chat_repo.set_contexto(
                clean_phone,
                "ESPERANDO_CONFIRMACION_PUNTUALIDAD",
                [{"pedido": pedido_id_str, "fase": fase_punt}],
                ttl_minutes=240,
            ),
            "ctx_puntualidad",
        )

    # Enviar al gateway con from_bot=True en el cable para evitar doble inserción sin siglas en /api/chat/send
    gw_payload = body.model_dump(mode="json", exclude={"siglas", "registrar_trazabilidad", "activate_bot"})
    gw_payload["phone"] = clean_phone
    gw_payload["pedido_id"] = pedido_id_str
    gw_payload["from_bot"] = True

    global _GW_UNREACHABLE_UNTIL
    now_mono = time.monotonic()
    if now_mono >= _GW_UNREACHABLE_UNTIL:
        try:
            typing_extra_sec = min(max(int(body.simulate_typing_ms or 0), 0), 8000) / 1000.0
            r = await client.post(
                f"{wa_base}/api/whatsapp/send-direct",
                json=gw_payload,
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
                timeout=httpx.Timeout(10.0 + typing_extra_sec, connect=1.5),
            )
            if r.status_code == 200:
                _GW_UNREACHABLE_UNTIL = 0.0
                if should_pause_bot:
                    pause_bot(clean_phone)
                    _spawn_background_task(
                        broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True}),
                        "sse_bot_pause",
                    )
                elif should_activate_bot:
                    resume_bot(clean_phone)
                    _spawn_background_task(
                        broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": False}),
                        "sse_bot_resume",
                    )

                msg_inserted = await chat_repo.insert_message(
                    pedido_id=pedido_id_str,
                    telefono=clean_phone,
                    direccion="salida",
                    texto=body.text,
                    autor_siglas=siglas_eff,
                    autor_email=email,
                    from_bot=body.from_bot,
                )

                # Trazabilidad automática en segundo plano para no dejar al gestor en "procesando..."
                if not es_grupo and not body.from_bot and body.registrar_trazabilidad:
                    _spawn_background_task(
                        registrar_trazabilidad_automatica_comunicacion(
                            pedido_id=pedido_id_str,
                            telefono=clean_phone,
                            siglas=siglas_eff,
                            usuario_email=email,
                            canal="WHATSAPP",
                            texto_enviado=body.text,
                        ),
                        f"traza_{pedido_id_str or clean_phone}",
                    )

                if msg_inserted:
                    await broadcast_chat_event("new_message", {
                        "message": msg_inserted,
                        "phone": clean_phone,
                        "bot_paused": should_pause_bot,
                        "es_grupo": es_grupo,
                    })
                    _spawn_background_task(
                        broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)}),
                        "sse_chat_status",
                    )

                resp_data = r.json()
                if isinstance(resp_data, dict):
                    resp_data["message_record"] = msg_inserted
                    resp_data["trazabilidad"] = {"queued_bg": True} if (not es_grupo and not body.from_bot and body.registrar_trazabilidad) else None
                    resp_data["siglas"] = siglas_eff
                    resp_data["bot_paused"] = should_pause_bot
                return resp_data
            elif r.status_code in (400, 401, 403, 404, 422):
                try:
                    err_detail = r.json().get("error") or r.text
                except Exception:
                    err_detail = r.text
                raise HTTPException(status_code=r.status_code, detail=f"WhatsApp Gateway: {err_detail}")
        except HTTPException:
            raise
        except Exception as e:
            _GW_UNREACHABLE_UNTIL = time.monotonic() + 15.0
            print(f"[WhatsAppService] Gateway HTTP directo no alcanzable ({e}). Encolando en Supabase outbox...")

    # Fallback automático a Supabase Outbox con DEDUPLICACIÓN (usando params seguros)
    try:
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=representation"
        }

        check_res = await client.get(
            outbox_url,
            params={"phone": f"eq.{clean_phone}", "order": "created_at.desc", "limit": "5"},
            headers={"apikey": config.SUPABASE_KEY, "Authorization": f"Bearer {config.SUPABASE_KEY}"}
        )
        if check_res.status_code == 200:
            existing = check_res.json()
            target_txt = (body.text or "").strip()
            for row_ex in (existing or []):
                if (row_ex.get("text") or "").strip() != target_txt:
                    continue
                created_iso = row_ex.get("created_at", "")
                try:
                    created_dt = datetime.fromisoformat(created_iso.replace('Z', '+00:00'))
                    diff_seconds = (datetime.now(timezone.utc) - created_dt).total_seconds()
                    if diff_seconds < 25:
                        print(f"[WhatsAppService] [DEDUP] Mensaje idéntico detectado hace {int(diff_seconds)}s para {clean_phone}. No se duplica.")
                        return {
                            "success": True,
                            "status": "already_queued",
                            "message": "Mensaje idéntico ya encolado recientemente. Omitiendo duplicado.",
                            "queued": True
                        }
                except Exception as parse_e:
                    print(f"[WhatsAppService] [DEDUP] Error comprobando timestamp: {parse_e}")

        payload = {
            "phone": clean_phone,
            "text": body.text,
            "pedido_id": pedido_id_str,
            "reply_jid": body.reply_jid,
            "status": "pending"
        }
        resp = await client.post(outbox_url, headers=headers, json=payload)
        if resp.status_code in [200, 201]:
            if should_pause_bot:
                pause_bot(clean_phone)
                await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})
            elif should_activate_bot:
                resume_bot(clean_phone)
                await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": False})
            
            msg_inserted = None
            try:
                msg_inserted = await chat_repo.insert_message(
                    pedido_id=pedido_id_str,
                    telefono=clean_phone,
                    direccion="salida",
                    texto=body.text,
                    autor_siglas=siglas_eff,
                    autor_email=email,
                    from_bot=body.from_bot,
                )
                if msg_inserted:
                    await broadcast_chat_event("new_message", {
                        "message": msg_inserted,
                        "phone": clean_phone,
                        "bot_paused": should_pause_bot,
                        "es_grupo": es_grupo,
                    })
                    await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
            except Exception as e_hist:
                print(f"[WhatsAppService] Error registrando salida en mensajes_chat: {e_hist}")

            traza_res = None
            if not es_grupo and not body.from_bot and body.registrar_trazabilidad:
                _spawn_background_task(
                    registrar_trazabilidad_automatica_comunicacion(
                        pedido_id=pedido_id_str,
                        telefono=clean_phone,
                        siglas=siglas_eff,
                        usuario_email=email,
                        canal="WHATSAPP",
                        texto_enviado=body.text,
                    ),
                    f"traza_outbox_{pedido_id_str or clean_phone}",
                )
                traza_res = {"queued_bg": True}

            # Notificar por SSE a la interfaz de chat
            await broadcast_chat_event("outbox_queued", {
                "phone": clean_phone,
                "text": body.text,
                "pedido_id": pedido_id_str
            })
            return {
                "success": True,
                "status": "queued",
                "message": "Mensaje encolado en Supabase para envío inmediato por WhatsApp.",
                "queued": True,
                "message_record": msg_inserted,
                "trazabilidad": traza_res,
                "siglas": siglas_eff,
                "bot_paused": should_pause_bot,
            }
        else:
            raise HTTPException(status_code=500, detail=f"Error encolando en Supabase outbox: {resp.text}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"No se pudo enviar ni encolar mensaje de WhatsApp: {e}")


MAX_CHAT_MEDIA_BYTES = 12 * 1024 * 1024  # 12 MB

ALLOWED_CHAT_MEDIA_MIMES = {
    "image/jpeg": ("image", ".jpg"),
    "image/jpg": ("image", ".jpg"),
    "image/png": ("image", ".png"),
    "image/webp": ("image", ".webp"),
    "image/gif": ("image", ".gif"),
    "application/pdf": ("document", ".pdf"),
    "audio/ogg": ("audio", ".ogg"),
    "audio/mpeg": ("audio", ".mp3"),
    "audio/mp4": ("audio", ".m4a"),
    "audio/wav": ("audio", ".wav"),
    "audio/webm": ("audio", ".webm"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ("document", ".xlsx"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ("document", ".docx"),
}


def _sanitize_storage_segment(value: str, fallback: str = "archivo") -> str:
    norm = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode("ascii")
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", norm).strip("._-")
    return (clean[:64] or fallback)


async def upload_chat_media_to_supabase(
    file_bytes: bytes,
    filename: str,
    mimetype: str,
    owner_key: str,
) -> Dict[str, str]:
    """Sube un archivo adjunto del chat al bucket 'albaranes' de Supabase Storage."""
    if not file_bytes:
        raise HTTPException(status_code=400, detail="El archivo adjunto está vacío.")
    if len(file_bytes) > MAX_CHAT_MEDIA_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite máximo de 12 MB.")
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        raise HTTPException(status_code=500, detail="Supabase Storage no está configurado en el servidor.")

    base_mime = str(mimetype or "").split(";")[0].strip().lower()
    lower_name = str(filename or "").strip().lower()
    if base_mime not in ALLOWED_CHAT_MEDIA_MIMES:
        if lower_name.endswith(".pdf"):
            base_mime = "application/pdf"
        elif lower_name.endswith(".png"):
            base_mime = "image/png"
        elif lower_name.endswith((".jpg", ".jpeg")):
            base_mime = "image/jpeg"
        elif lower_name.endswith(".webp"):
            base_mime = "image/webp"
        elif lower_name.endswith((".ogg", ".opus")):
            base_mime = "audio/ogg"
        elif lower_name.endswith(".mp3"):
            base_mime = "audio/mpeg"
        else:
            raise HTTPException(
                status_code=400,
                detail="Formato de archivo no soportado. Usa imágenes (JPG/PNG/WEBP), PDF o audio.",
            )

    media_type, default_ext = ALLOWED_CHAT_MEDIA_MIMES[base_mime]
    safe_owner = _sanitize_storage_segment(owner_key, "general")
    raw_stem = _sanitize_storage_segment(os.path.splitext(filename or "adjunto")[0], "adjunto")
    orig_ext = os.path.splitext(filename or "")[1].lower()
    safe_ext = orig_ext if (orig_ext and re.fullmatch(r"\.[a-z0-9]{1,5}", orig_ext)) else default_ext
    safe_filename = f"{raw_stem}{safe_ext}"
    object_path = f"chat_media/{safe_owner}/out_{int(time.time() * 1000)}_{safe_filename}"

    upload_url = f"{config.SUPABASE_URL.rstrip('/')}/storage/v1/object/albaranes/{object_path}"
    headers = {
        "apikey": config.SUPABASE_KEY,
        "Authorization": f"Bearer {config.SUPABASE_KEY}",
        "Content-Type": base_mime,
        "x-upsert": "true",
    }

    client = get_http_client()
    res = await client.post(upload_url, headers=headers, content=file_bytes, timeout=25.0)
    if res.status_code not in (200, 201):
        raise HTTPException(status_code=502, detail=f"No se pudo subir el adjunto a Storage ({res.status_code}).")

    # Bucket privado: guardamos ruta autenticada para la app/outbox y generamos URL firmada corta para envío inmediato por gateway
    from backend.services.bot_service import crear_url_firmada_albaran
    auth_media_url = f"/api/pedidos/albaranes/{object_path}"
    signed_url = await crear_url_firmada_albaran(object_path, expires_in=900)
    return {
        "media_url": auth_media_url,
        "gw_media_url": signed_url or auth_media_url,
        "object_path": object_path,
        "media_type": media_type,
        "mimetype": base_mime,
        "filename": safe_filename,
    }


async def send_whatsapp_media(
    phone: str,
    file_bytes: bytes,
    filename: str,
    mimetype: str,
    caption: Optional[str] = None,
    pedido_id: Optional[Any] = None,
    siglas: Optional[str] = None,
    user_info: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """
    Sube el archivo adjunto a Supabase Storage y lo envía al conductor o grupo por WhatsApp
    (vía HTTP directo al Gateway o fallback resiliente en whatsapp_outbox).
    """
    clean_phone = normalizar_telefono_whatsapp(phone)
    if not clean_phone:
        raise HTTPException(status_code=400, detail="Teléfono o grupo de destino inválido.")

    es_grupo = clean_phone.lower().endswith("@g.us")
    pedido_id_str = str(pedido_id).strip() if pedido_id is not None and str(pedido_id).strip() else None
    email = (user_info or {}).get("email") or "gestor@orderflow.demo"
    siglas_eff = derivar_siglas_usuario_py(user_info, siglas, fallback="OP")
    clean_caption = str(caption or "").strip()

    uploaded = await upload_chat_media_to_supabase(
        file_bytes=file_bytes,
        filename=filename or "adjunto",
        mimetype=mimetype or "",
        owner_key=clean_phone,
    )
    media_url = uploaded["media_url"]
    gw_media_url = uploaded.get("gw_media_url") or media_url
    media_type = uploaded["media_type"]
    effective_mime = uploaded["mimetype"]
    safe_filename = uploaded["filename"]

    if media_type == "image":
        default_label = "📷 Imagen adjunta"
    elif media_type == "audio":
        default_label = "🎙️ Audio adjunto"
    else:
        default_label = f"📄 {safe_filename}"

    display_text = f"{clean_caption}\n{media_url}" if clean_caption else f"{default_label}\n{media_url}"

    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    gw_payload = {
        "phone": clean_phone,
        "media_url": gw_media_url,
        "media_type": media_type,
        "mimetype": effective_mime,
        "filename": safe_filename,
        "caption": clean_caption,
        "pedido_id": pedido_id_str,
    }

    sent_via = None
    gw_resp_data: Dict[str, Any] = {}
    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/send-media",
            json=gw_payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=httpx.Timeout(25.0, connect=2.5),
        )
        if r.status_code == 200:
            sent_via = "direct"
            try:
                gw_resp_data = r.json()
            except Exception:
                gw_resp_data = {}
        elif r.status_code in (400, 401, 403, 404, 422):
            try:
                err_detail = r.json().get("error") or r.text
            except Exception:
                err_detail = r.text
            raise HTTPException(status_code=r.status_code, detail=f"WhatsApp Gateway: {err_detail}")
    except HTTPException:
        raise
    except Exception as e:
        print(f"[WhatsAppService] Gateway HTTP /send-media no alcanzable ({e}). Encolando adjunto en Outbox...")

    if sent_via != "direct":
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        outbox_headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }
        outbox_envelope = "__MEDIA_PAYLOAD__:" + json.dumps({
            "media_url": media_url,
            "media_type": media_type,
            "mimetype": effective_mime,
            "filename": safe_filename,
            "caption": clean_caption,
        }, ensure_ascii=False)
        resp_ob = await client.post(
            outbox_url,
            headers=outbox_headers,
            json={
                "phone": clean_phone,
                "text": outbox_envelope,
                "pedido_id": pedido_id_str,
                "status": "pending",
            },
            timeout=10.0,
        )
        if resp_ob.status_code not in (200, 201):
            raise HTTPException(status_code=502, detail=f"No se pudo encolar el adjunto en WhatsApp Outbox: {resp_ob.text}")
        sent_via = "queued"

    if not es_grupo:
        pause_bot(clean_phone)
        await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})

    msg_inserted = await chat_repo.insert_message(
        pedido_id=pedido_id_str,
        telefono=clean_phone,
        direccion="salida",
        texto=display_text,
        autor_siglas=siglas_eff,
        autor_email=email,
        from_bot=False,
    )
    if msg_inserted:
        await broadcast_chat_event("new_message", {
            "message": msg_inserted,
            "phone": clean_phone,
            "bot_paused": not es_grupo,
            "es_grupo": es_grupo,
        })
        await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})

    traza_res = None
    if not es_grupo:
        try:
            traza_res = await registrar_trazabilidad_automatica_comunicacion(
                pedido_id=pedido_id_str,
                telefono=clean_phone,
                siglas=siglas_eff,
                usuario_email=email,
                canal="WHATSAPP",
                texto_enviado=clean_caption or default_label,
            )
        except Exception as e_tr:
            print(f"[WhatsAppService] Error registrando trazabilidad en adjunto: {e_tr}")

    return {
        "success": True,
        "status": "sent" if sent_via == "direct" else "queued",
        "queued": sent_via == "queued",
        "media_url": media_url,
        "media_type": media_type,
        "filename": safe_filename,
        "message_record": msg_inserted,
        "trazabilidad": traza_res,
        "siglas": siglas_eff,
        "gw_result": gw_resp_data,
    }
