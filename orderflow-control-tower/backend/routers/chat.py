# ==============================================================================
# ROUTER: /api/chat — Chatbot Logístico, Streaming SSE y Human Takeover
# Recepción de mensajes del conductor, procesamiento NLP, fotos POD y eventos
# ==============================================================================

import logging
import os
import re
import json
import secrets
import asyncio
import time as _time
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Any, List
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Depends, Request, Query
from fastapi.responses import StreamingResponse

from backend import config
from backend.http_client import get_http_client
from backend.events import SSE_SUBSCRIBERS, broadcast_chat_event
import backend.events as _sse_events
from backend.dependencies.auth import obtener_info_usuario, INTERNAL_API_KEY
from backend.services.bot_service import (
    BOT_PAUSED,
    is_bot_paused,
    pause_bot,
    resume_bot,
    transfer_bot_pause,
    get_bot_pause_remaining_seconds,
    get_active_paused_count,
    parsear_minutos_retraso,
    evaluar_cumplimiento_descarga,
    get_global_bot_state,
    get_global_bot_state_sync,
    is_bot_globally_enabled,
    set_global_bot_state,
    es_pedido_o_telefono_de_prueba,
    interpretar_mensaje_chofer_piloto_ia,
    is_ollama_configured,
    detectar_confusion_o_escalado_chofer,
)
from backend.facades.buscador_facade import BuscadorPedidosFacade
from backend.repositories.chat_repo import (
    ChatRepository,
    ahora_operativa_madrid,
    derivar_siglas_usuario_py,
    normalizar_telefono_chat,
    variantes_telefono_chat,
)
from backend.repositories.pedido_repo import PedidoRepository
from backend.services.trazabilidad_service import (
    anexar_linea_observacion,
    redactar_observacion_ia_desde_whatsapp,
    registrar_trazabilidad_automatica_comunicacion,
)
from backend.services.grupo_ia_service import (
    hydrate_group_suggestions_from_supabase,
    listar_sugerencias_grupo,
    marcar_sugerencia_grupo_resuelta,
    obtener_sugerencia_grupo,
    procesar_y_registrar_mensaje_grupo,
)

router = APIRouter(prefix="/api/chat", tags=["chat"])

facade = BuscadorPedidosFacade()
chat_repo = ChatRepository()
pedido_repo = PedidoRepository()

class ChatMessageSend(BaseModel):
    pedido_id: Optional[str] = None
    telefono: str
    texto: str
    siglas: Optional[str] = None

class ChatReadRequest(BaseModel):
    telefono: str
    pedido_id: Optional[str] = None
    siglas: Optional[str] = None

class ChatMessageIncoming(BaseModel):
    message_id: Optional[str] = None
    pedido_id: Optional[str] = None
    telefono: str
    texto: str
    reply_jid: Optional[str] = None
    media_base64: Optional[str] = None
    media_mime: Optional[str] = None
    albaran_url: Optional[str] = None
    creado_en: Optional[str] = None


_SYNCED_OUTGOING_MSG_IDS: Dict[str, float] = {}
_SYNCED_OUTGOING_TEXT_CACHE: Dict[str, float] = {}
_NO_ACTIVE_ORDER_NOTIFIED_AT: Dict[str, float] = {}
_LAST_BOT_REPLY_CACHE: Dict[str, tuple] = {}  # phone -> (reply_text, epoch_ts) anti-ráfaga 8s

class BotModeRequest(BaseModel):
    phone: str
    paused: bool

class ResumeBotRequest(BaseModel):
    phone: str

class GlobalBotModeRequest(BaseModel):
    enabled: Optional[bool] = None
    test_only: Optional[bool] = None

MENU_OPERATIVO_CHATBOT = "\n\n📱 *Menú*: 1️⃣ CARGA | 2️⃣ RUTA | 3️⃣ DATOS | 4️⃣ RETRASO | 5️⃣ DESCARGA"

# Respaldo automático IA si un gestor está ocupado y no responde al hito del chofer (default 90s)
_GESTOR_FALLBACK_SECONDS = max(15, int(os.getenv("BOT_GESTOR_FALLBACK_SECONDS", "90")))
_PENDING_GESTOR_FALLBACKS: Dict[str, asyncio.Task] = {}


def _cancel_gestor_fallback(phone: Optional[str]) -> None:
    clean = normalizar_telefono_chat(phone)
    if not clean:
        return
    task = _PENDING_GESTOR_FALLBACKS.pop(clean, None)
    if task is not None and not task.done():
        task.cancel()


async def _dispatch_whatsapp_bot_reply(
    phone: str,
    text: str,
    pedido_id: Optional[str] = None,
    reply_jid: Optional[str] = None,
) -> None:
    payload: Dict[str, Any] = {
        "phone": phone,
        "text": text,
        "pedido_id": pedido_id,
        "from_bot": True,
    }
    if reply_jid:
        payload["reply_jid"] = reply_jid

    try:
        client = get_http_client()
        wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
        resp = await client.post(
            f"{wa_base}/api/whatsapp/send-direct",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=3.0,
        )
        if resp.status_code == 200:
            return
    except Exception as e:
        print(f"[Chatbot] Gateway HTTP directo no alcanzable ({e}). Encolando en Supabase outbox...")

    try:
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
        }
        outbox_payload = {
            "phone": payload["phone"],
            "text": payload["text"],
            "pedido_id": str(payload.get("pedido_id")) if payload.get("pedido_id") else None,
            "reply_jid": payload.get("reply_jid"),
            "status": "pending",
        }
        client = get_http_client()
        r = await client.post(outbox_url, headers=headers, json=outbox_payload, timeout=5.0)
        if r.status_code in [200, 201]:
            print(f"[Chatbot] Respuesta de bot encolada exitosamente en whatsapp_outbox para {payload['phone']}")
        else:
            print(f"[Chatbot] Error encolando respuesta de bot en outbox: {r.status_code} {r.text}")
    except Exception as ex_outbox:
        print(f"[Chatbot] Excepción encolando en whatsapp_outbox: {ex_outbox}")


def _schedule_gestor_fallback_reply(
    phone: str,
    pedido_id: Optional[str],
    reply_text: str,
    reply_jid: Optional[str] = None,
    delay_seconds: Optional[int] = None,
) -> None:
    """
    Si el chat estaba en pausa (Human Takeover) y el chofer reportó un hito real (ej. 'ya cargué'),
    espera `delay_seconds` (por defecto 90s) para dejar responder al gestor.
    Si el gestor no tiene tiempo de responder, la IA contesta automáticamente confirmando la actualización.
    """
    clean = normalizar_telefono_chat(phone)
    if not clean or clean.lower().endswith("@g.us") or not reply_text:
        return
    _cancel_gestor_fallback(clean)
    wait_s = _GESTOR_FALLBACK_SECONDS if delay_seconds is None else max(0, int(delay_seconds))

    async def _run_fallback():
        try:
            if wait_s > 0:
                await asyncio.sleep(wait_s)
            # Revalidar interruptores globales (y modo Solo TEST)
            g_cfg = await get_global_bot_state()
            if not g_cfg.get("enabled", True):
                return
            if g_cfg.get("test_only", False) and not es_pedido_o_telefono_de_prueba(pedido_id=pedido_id, phone=clean):
                return
            # Verificar si el gestor ya respondió en este intervalo
            track = chat_repo.get_tracking(clean)
            if track and track.get("esperando_respuesta") is False:
                return

            inserted = await chat_repo.insert_message(
                pedido_id=pedido_id,
                telefono=clean,
                direccion="salida",
                texto=reply_text,
                autor_siglas="BOT",
                autor_email="chatbot@orderflow.demo",
                from_bot=True,
            )
            if inserted:
                await broadcast_chat_event("new_message", {"message": inserted, "phone": clean})
                await broadcast_chat_event("chat_status_updated", {"phone": clean, "tracking": chat_repo.get_tracking(clean)})
            await _dispatch_whatsapp_bot_reply(clean, reply_text, pedido_id=pedido_id, reply_jid=reply_jid)
            print(f"[Chatbot] [Respaldo IA] Gestor no respondió en {wait_s}s; IA confirmó estado a {clean}.")
        except asyncio.CancelledError:
            pass
        except Exception as e_fb:
            print(f"[Chatbot] Advertencia en respaldo automático IA para {clean}: {e_fb}")
        finally:
            if _PENDING_GESTOR_FALLBACKS.get(clean) is asyncio.current_task():
                _PENDING_GESTOR_FALLBACKS.pop(clean, None)

    try:
        _PENDING_GESTOR_FALLBACKS[clean] = asyncio.create_task(_run_fallback())
    except RuntimeError:
        pass

class ChatCleanRequest(BaseModel):
    tipo: str  # 'no_asociados', 'todos', 'inactivos_1_dia'


class MergeLidRequest(BaseModel):
    lid_phone: str
    real_phone: str
    pedido_id: Optional[str] = None


class GroupSuggestionApproveRequest(BaseModel):
    pedidos_override: Optional[List[str]] = None
    nota_gestor: Optional[str] = None
    solo_observacion: bool = False

# ─── Canal SSE en Tiempo Real (con tickets efímeros autenticados) ─────────────
import secrets as _secrets
_SSE_TICKETS: Dict[str, float] = {}
_SSE_TICKET_TTL_SECONDS = 180.0
_MAX_SSE_SUBSCRIBERS = 200


def _prune_sse_tickets(now_mono: float) -> None:
    expired = [k for k, exp in _SSE_TICKETS.items() if exp <= now_mono]
    for k in expired:
        _SSE_TICKETS.pop(k, None)
    if len(_SSE_TICKETS) > 500:
        oldest = sorted(_SSE_TICKETS.items(), key=lambda kv: kv[1])[: len(_SSE_TICKETS) - 400]
        for k, _ in oldest:
            _SSE_TICKETS.pop(k, None)


@router.post("/sse-ticket")
async def create_sse_ticket(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Emite un ticket efímero autenticado para abrir el stream SSE sin exponer el token en la URL."""
    now_mono = _time.monotonic()
    _prune_sse_tickets(now_mono)
    ticket = _secrets.token_urlsafe(24)
    _SSE_TICKETS[ticket] = now_mono + _SSE_TICKET_TTL_SECONDS
    return {"ticket": ticket, "expires_in": int(_SSE_TICKET_TTL_SECONDS)}


@router.get("/events")
async def chat_events_stream(request: Request, ticket: Optional[str] = None):
    """Stream SSE autenticado para sincronización instantánea de mensajes y estados en el frontend."""
    now_mono = _time.monotonic()
    _prune_sse_tickets(now_mono)
    is_authorized = False

    if ticket and ticket in _SSE_TICKETS and _SSE_TICKETS[ticket] > now_mono:
        is_authorized = True
    else:
        auth_header = request.headers.get("Authorization")
        internal_header = request.headers.get("X-Internal-API-Key")
        if auth_header or internal_header:
            try:
                await obtener_info_usuario(authorization=auth_header, x_internal_api_key=internal_header)
                is_authorized = True
            except HTTPException:
                is_authorized = False

    if not is_authorized:
        raise HTTPException(status_code=401, detail="Se requiere autenticación o ticket SSE válido.")

    if len(SSE_SUBSCRIBERS) >= _MAX_SSE_SUBSCRIBERS:
        raise HTTPException(status_code=503, detail="Límite de conexiones SSE simultáneas alcanzado.")

    queue = asyncio.Queue(maxsize=100)
    SSE_SUBSCRIBERS.add(queue)

    async def event_generator():
        last_ping = _time.monotonic()
        try:
            yield f"event: ping\ndata: {json.dumps({'status': 'connected'})}\n\n"
            while not _sse_events.SSE_SHUTTING_DOWN:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=2.0)
                    if not isinstance(msg, dict) or msg.get("type") == "__shutdown__" or _sse_events.SSE_SHUTTING_DOWN:
                        break
                    yield f"event: {msg['type']}\ndata: {json.dumps(msg['data'])}\n\n"
                    last_ping = _time.monotonic()
                except asyncio.TimeoutError:
                    if _sse_events.SSE_SHUTTING_DOWN or await request.is_disconnected():
                        break
                    now_loop = _time.monotonic()
                    if now_loop - last_ping >= 15.0:
                        yield f"event: ping\ndata: {json.dumps({'ts': int(_time.time())})}\n\n"
                        last_ping = now_loop
        except asyncio.CancelledError:
            pass
        finally:
            SSE_SUBSCRIBERS.discard(queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        }
    )

# ─── Control de Modo Bot (Human Takeover) ──────────────────────────────────────

@router.post("/bot-mode")
async def set_bot_mode(req: BotModeRequest, user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Pausa o reanuda el chatbot para una conversación específica."""
    clean_phone = normalizar_telefono_chat(req.phone)
    if req.paused:
        pause_bot(clean_phone)
        res = {"phone": clean_phone, "bot_paused": True, "message": "Bot pausado. El operador tomó el control."}
    else:
        resume_bot(clean_phone)
        res = {"phone": clean_phone, "bot_paused": False, "message": "Bot reactivado."}
    
    await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": req.paused})
    return res

@router.get("/bot-mode/{phone}")
async def get_bot_mode(phone: str, user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Consulta si el chatbot está pausado para un teléfono (probando variantes de prefijo)."""
    clean_phone = normalizar_telefono_chat(phone)
    paused = is_bot_paused(clean_phone)
    remaining = get_bot_pause_remaining_seconds(clean_phone)
    return {
        "phone": clean_phone,
        "bot_paused": paused,
        "expires_in_seconds": remaining,
        "expires_in_minutes": remaining // 60
    }

@router.post("/resume-bot")
async def reactivar_bot(
    req: ResumeBotRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Reanuda el bot manualmente para un número de teléfono, cancelando el Human Takeover.
    """
    clean_phone = normalizar_telefono_chat(req.phone)
    resume_bot(clean_phone)
    await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": False})
    return {"status": "ok", "bot_paused": False, "phone": clean_phone}

@router.post("/resume-bot/{phone}")
async def reactivar_bot_path(
    phone: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Reanuda el bot manualmente para un teléfono por parámetro de ruta."""
    clean_phone = normalizar_telefono_chat(phone)
    resume_bot(clean_phone)
    await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": False})
    return {"status": "ok", "bot_paused": False, "phone": clean_phone}

@router.post("/pause-bot/{phone}")
async def pausar_bot_path(
    phone: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Pausa el bot manualmente para un teléfono por parámetro de ruta (Human Takeover)."""
    clean_phone = normalizar_telefono_chat(phone)
    pause_bot(clean_phone)
    await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})
    return {"status": "ok", "bot_paused": True, "phone": clean_phone}

@router.get("/bot-global")
async def obtener_estado_bot_global(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Consulta el estado global del chatbot automático compartido para todos los usuarios."""
    state = await get_global_bot_state(force_refresh=True)
    return {"status": "ok", **state}


@router.post("/bot-global")
async def actualizar_estado_bot_global(
    req: GlobalBotModeRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Activa, apaga o limita a pedidos de prueba (temporal) el chatbot automático globalmente."""
    if user_info.get("role") != "administrator":
        raise HTTPException(
            status_code=403,
            detail="Acceso denegado: solo los administradores pueden modificar el modo global del bot.",
        )
    actor = user_info.get("email") or "gestor@orderflow.demo"
    state = await set_global_bot_state(enabled=req.enabled, updated_by=actor, test_only=req.test_only)
    await broadcast_chat_event("bot_global_mode_changed", {
        "enabled": state["enabled"],
        "test_only": state.get("test_only", False),
        "updated_by": state["updated_by"],
        "updated_at": state["updated_at"],
    })
    return {"status": "ok", **state}


@router.get("/bot-status/{phone}")
async def obtener_estado_bot(
    phone: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Consulta el estado del bot para un teléfono (pausado, minutos restantes de Human Takeover).
    """
    clean_phone = normalizar_telefono_chat(phone)
    paused = is_bot_paused(clean_phone)
    rem = get_bot_pause_remaining_seconds(clean_phone)
    global_state = await get_global_bot_state()
    return {
        "phone": clean_phone,
        "bot_paused": paused,
        "remaining_seconds": rem,
        "remaining_minutes": max(0, int(round(rem / 60))) if paused else 0,
        "bot_global_enabled": global_state["enabled"],
        "bot_global_test_only": bool(global_state.get("test_only", False)),
    }

# ─── Endpoints de Chat y Conversaciones ───────────────────────────────────────

@router.get("/conversations")
async def obtener_conversaciones_chat(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Obtiene la lista de todas las conversaciones de WhatsApp activas en paralelo con el estado global del bot."""
    conversations, global_state = await asyncio.gather(
        chat_repo.get_conversations(),
        get_global_bot_state(),
    )
    for c in conversations:
        c["bot_paused"] = is_bot_paused(c.get("telefono", ""))
    return {
        "count": len(conversations),
        "conversations": conversations,
        "bot_global_enabled": global_state["enabled"],
        "bot_global_test_only": bool(global_state.get("test_only", False)),
    }

@router.get("/messages/by-phone/{phone}")
async def obtener_mensajes_chat_por_telefono(
    phone: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Obtiene el historial completo de chat para un número de teléfono."""
    clean_phone = normalizar_telefono_chat(phone)
    messages = await chat_repo.get_messages_by_phone(clean_phone)
    return {"phone": clean_phone, "count": len(messages), "messages": messages}

@router.get("/messages/by-pedido/{pedido_id}")
async def obtener_mensajes_chat_por_pedido(
    pedido_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Obtiene el historial completo de chat vinculado a un ID o número de pedido."""
    clean_id = str(pedido_id).strip()
    messages = await chat_repo.get_messages_by_pedido(clean_id)
    return {"pedido_id": clean_id, "count": len(messages), "messages": messages}

@router.get("/incidencias/recent")
async def obtener_incidencias_recientes_feed(
    limit: int = 25,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Obtiene los mensajes recientes de choferes para el feed de alertas e incidencias."""
    msgs = await chat_repo.get_recent_driver_messages(limit=limit)
    return {"count": len(msgs), "messages": msgs}


@router.get("/metrics")
async def obtener_metricas_sla_chat(
    hours: int = 24,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Devuelve métricas operativas de tiempos de respuesta (SLA promedio, P50, P90, % <5m),
    chats en espera actual, desglose por gestor y salud LID/Bot/Outbox.
    """
    metrics = await chat_repo.get_response_metrics(hours=hours)
    global_state = await get_global_bot_state()
    metrics.setdefault("health", {})
    metrics["health"]["bot_global_enabled"] = bool(global_state.get("enabled", True))
    metrics["health"]["bot_global_test_only"] = bool(global_state.get("test_only", False))
    metrics["health"]["bot_paused_threads"] = get_active_paused_count()
    return metrics


@router.post("/merge-lid")
async def fusionar_chat_lid(
    req: MergeLidRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Vincula manualmente un chat con ID privado (@lid) a un teléfono real de conductor/pedido,
    fusiona su historial en mensajes_chat, guarda el mapeo en lid_map_backup (Supabase)
    y notifica al WhatsApp Gateway para que los futuros mensajes de ese @lid entren resueltos.
    """
    try:
        result = await chat_repo.merge_lid_conversation(
            lid_phone=req.lid_phone,
            real_phone=req.real_phone,
            pedido_id=req.pedido_id,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    transfer_bot_pause(result["lid_phone"], result["real_phone"])

    # Notificar al gateway en vivo (o encolar recarga de LIDs vía outbox)
    gw_notified = False
    try:
        client = get_http_client()
        wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
        r_gw = await client.post(
            f"{wa_base}/api/whatsapp/register-lid",
            json={"lid": result["lid_phone"], "phone": result["real_phone"]},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=2.5,
        )
        gw_notified = r_gw.status_code == 200
    except Exception:
        gw_notified = False

    if not gw_notified and config.SUPABASE_URL and config.SUPABASE_KEY:
        try:
            client = get_http_client()
            await client.post(
                f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox",
                headers={
                    "apikey": config.SUPABASE_KEY,
                    "Authorization": f"Bearer {config.SUPABASE_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "phone": "SYSTEM_COMMAND",
                    "text": "COMMAND_RELOAD_LIDS",
                    "status": "pending",
                },
                timeout=3.0,
            )
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/chat.py:578] Error no bloqueante: %s", type(_exc).__name__)

    await broadcast_chat_event("chat_merged", {
        "lid_phone": result["lid_phone"],
        "real_phone": result["real_phone"],
        "pedido_id": result["pedido_id"],
        "messages_moved": result["messages_moved"],
        "actor": user_info.get("email") or "gestor@orderflow.demo",
    })
    return {"status": "ok", **result, "gw_notified": gw_notified}

@router.post("/mark-read")
async def marcar_chat_leido(
    req: ChatReadRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Registra qué gestor leyó una conversación y a qué hora, y lo difunde por SSE."""
    clean_phone = normalizar_telefono_chat(req.telefono)
    if not clean_phone:
        raise HTTPException(status_code=400, detail="Teléfono requerido")
    siglas_eff = derivar_siglas_usuario_py(user_info, req.siglas, fallback="OP")
    email = user_info.get("email") or "gestor@orderflow.demo"
    tracking = chat_repo.mark_conversation_read(
        telefono=clean_phone,
        siglas=siglas_eff,
        usuario_email=email,
        pedido_id=req.pedido_id,
    )
    await broadcast_chat_event("chat_read", {"phone": clean_phone, "tracking": tracking})
    return {"status": "ok", "phone": clean_phone, "tracking": tracking}


@router.post("/unanswered-alert")
async def registrar_alerta_chat_sin_respuesta(
    req: ChatReadRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Marca una conversación leída pero aún sin respuesta humana para alertar al equipo."""
    clean_phone = normalizar_telefono_chat(req.telefono)
    if not clean_phone:
        raise HTTPException(status_code=400, detail="Teléfono requerido")
    siglas_eff = derivar_siglas_usuario_py(user_info, req.siglas, fallback="OP")
    email = user_info.get("email") or "gestor@orderflow.demo"
    tracking = chat_repo.mark_conversation_unanswered_alert(
        telefono=clean_phone,
        siglas=siglas_eff,
        usuario_email=email,
    )
    if tracking and tracking.get("alerta_sin_respuesta"):
        await broadcast_chat_event(
            "chat_unanswered_alert",
            {
                "phone": clean_phone,
                "pedido_id": req.pedido_id or tracking.get("pedido_id"),
                "tracking": tracking,
            },
        )
    return {"status": "ok", "phone": clean_phone, "tracking": tracking or {}}


@router.post("/send")
async def enviar_mensaje_operador(
    msg: ChatMessageSend,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Registra el envío de un mensaje del operador.
    Activa Human Takeover, guarda trazabilidad automática y notifica instantáneamente vía SSE.
    """
    clean_phone = normalizar_telefono_chat(msg.telefono)
    _cancel_gestor_fallback(clean_phone)
    pause_bot(clean_phone)
    email = user_info.get("email") or "gestor@orderflow.demo"
    siglas_eff = derivar_siglas_usuario_py(user_info, msg.siglas, fallback="OP")

    inserted = await chat_repo.insert_message(
        pedido_id=msg.pedido_id,
        telefono=clean_phone,
        direccion="salida",
        texto=msg.texto,
        autor_siglas=siglas_eff,
        autor_email=email,
        from_bot=False,
    )
    if not inserted:
        raise HTTPException(status_code=500, detail="No se pudo registrar el mensaje.")

    traza_res = await registrar_trazabilidad_automatica_comunicacion(
        pedido_id=msg.pedido_id,
        telefono=clean_phone,
        siglas=siglas_eff,
        usuario_email=email,
        canal="WHATSAPP",
        texto_enviado=msg.texto,
    )

    # Broadcast en tiempo real a clientes conectados
    await broadcast_chat_event("new_message", {"message": inserted, "phone": clean_phone, "bot_paused": True})
    await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
    return {"status": "sent", "message": inserted, "bot_paused": True, "trazabilidad": traza_res, "siglas": siglas_eff}

@router.post("/limpiar")
async def limpiar_historial_chat(req: ChatCleanRequest, user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """
    Endpoint para depurar o limpiar mensajes de chat según criterio (Solo Administradores):
    - 'no_asociados': Mensajes sin pedido vinculado
    - 'todos': Historial completo de mensajes
    - 'inactivos_1_dia': Mensajes con más de 24 horas de antigüedad
    """
    if user_info.get("role") != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores pueden vaciar o depurar historiales de chat.")
    tipo = req.tipo
    deleted_count = 0
    if tipo == 'no_asociados':
        deleted_count = await chat_repo.delete_unassociated_messages()
    elif tipo == 'todos':
        deleted_count = await chat_repo.delete_all_messages()
    elif tipo == 'inactivos_1_dia':
        deleted_count = await chat_repo.delete_inactive_messages(hours=24)
    else:
        raise HTTPException(status_code=400, detail="Tipo de limpieza no válido.")

    # Notificar a los clientes vía SSE para recargar lista de chats
    await broadcast_chat_event("chats_cleaned", {"tipo": tipo, "deleted_count": deleted_count})
    return {"status": "ok", "tipo": tipo, "deleted_count": deleted_count}

@router.post("/sync-outgoing")
async def sync_mensaje_saliente_whatsapp(
    msg: ChatMessageIncoming,
    request: Request
):
    """
    Sincroniza mensajes salientes enviados manualmente desde el teléfono o WhatsApp Web.
    Requiere autenticación mediante X-Internal-API-Key o token Bearer.
    Pausa el bot automáticamente para ese número (Human Takeover), guarda en BD y emite evento SSE.
    """
    internal_key = request.headers.get("X-Internal-API-Key")
    auth_header = request.headers.get("Authorization")
    configured_key = (os.getenv("INTERNAL_API_KEY") or INTERNAL_API_KEY or "").strip()
    is_valid_internal = bool(
        configured_key and internal_key and secrets.compare_digest(internal_key.strip(), configured_key)
    )

    if not is_valid_internal:
        if auth_header and auth_header.startswith("Bearer "):
            try:
                await obtener_info_usuario(authorization=auth_header, x_internal_api_key=None)
            except Exception:
                raise HTTPException(status_code=401, detail="Acceso denegado: Token o clave de API interna inválida.")
        else:
            raise HTTPException(status_code=401, detail="Acceso denegado: Clave de API interna no autorizada.")

    clean_phone = normalizar_telefono_chat(msg.telefono)
    now_ts = _time.time()

    # 1. Deduplicación O(1) en RAM por message_id de WhatsApp (0ms, sin bloquear en Supabase)
    wa_msg_id = str(msg.message_id or "").strip()
    if wa_msg_id:
        prev_seen = _SYNCED_OUTGOING_MSG_IDS.get(wa_msg_id)
        if prev_seen and (now_ts - prev_seen) < 86400:
            return {"status": "duplicate_ignored", "message": None, "bot_paused": is_bot_paused(clean_phone)}
        _SYNCED_OUTGOING_MSG_IDS[wa_msg_id] = now_ts
        if len(_SYNCED_OUTGOING_MSG_IDS) > 4000:
            cutoff_out = now_ts - 86400
            for k_old in [k for k, v in _SYNCED_OUTGOING_MSG_IDS.items() if v < cutoff_out]:
                _SYNCED_OUTGOING_MSG_IDS.pop(k_old, None)

    target_txt_norm = str(msg.texto or "").strip()
    msg_dt_utc = None
    if msg.creado_en:
        try:
            dt_p = datetime.fromisoformat(str(msg.creado_en).strip().replace("Z", "+00:00"))
            msg_dt_utc = dt_p.replace(tzinfo=timezone.utc) if dt_p.tzinfo is None else dt_p.astimezone(timezone.utc)
        except Exception:
            msg_dt_utc = None
    ref_dt = msg_dt_utc or datetime.now(timezone.utc)

    # 2. Deduplicación O(1) en RAM por (teléfono, texto, ventana 60s) para bloquear ecos sin esperar a Supabase
    txt_key = f"{clean_phone}::{target_txt_norm[:200]}"
    prev_txt_ts = _SYNCED_OUTGOING_TEXT_CACHE.get(txt_key)
    if prev_txt_ts and (now_ts - prev_txt_ts) < 60:
        return {"status": "duplicate_ignored", "message": None, "bot_paused": is_bot_paused(clean_phone)}
    _SYNCED_OUTGOING_TEXT_CACHE[txt_key] = now_ts
    if len(_SYNCED_OUTGOING_TEXT_CACHE) > 3000:
        cutoff_txt = now_ts - 300
        for k_old in [k for k, v in _SYNCED_OUTGOING_TEXT_CACHE.items() if v < cutoff_txt]:
            _SYNCED_OUTGOING_TEXT_CACHE.pop(k_old, None)

    # 3. PAUSA INMEDIATA (0ms) del Bot antes de cualquier I/O de red si el mensaje manual es reciente (<= 5 min)
    es_reciente = abs((datetime.now(timezone.utc) - ref_dt).total_seconds()) <= 300
    if es_reciente:
        _cancel_gestor_fallback(clean_phone)
        pause_bot(clean_phone)

    # 4. Persistir en Supabase y emitir SSE en segundo plano para responder <5ms al Gateway y evitar timeouts/duplicados
    async def _persist_and_broadcast_outgoing():
        try:
            inserted = await chat_repo.insert_message(
                pedido_id=msg.pedido_id,
                telefono=clean_phone,
                direccion="salida",
                texto=msg.texto,
                autor_siglas="MC",
                autor_email="movil_corporativo@orderflow.demo",
                from_bot=False,
                creado_en=msg.creado_en,
            )
            if inserted:
                await broadcast_chat_event("new_message", {"message": inserted, "phone": clean_phone, "bot_paused": is_bot_paused(clean_phone)})
                if es_reciente:
                    await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})
                await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
        except Exception as e_bg:
            print(f"[SyncOutgoing] Error persistiendo salida de {clean_phone}: {e_bg}")

    asyncio.create_task(_persist_and_broadcast_outgoing())
    return {"status": "ok", "queued_persist": True, "bot_paused": is_bot_paused(clean_phone)}


class HistorySyncBatchRequest(BaseModel):
    items: List[Dict[str, Any]] = []
    is_live: bool = False


class ChatMetadataSyncRequest(BaseModel):
    chats: List[Dict[str, Any]] = []


async def _validar_acceso_interno_o_usuario(request: Request):
    internal_key = request.headers.get("X-Internal-API-Key")
    auth_header = request.headers.get("Authorization")
    configured_key = (os.getenv("INTERNAL_API_KEY") or INTERNAL_API_KEY or "").strip()
    if configured_key and internal_key and secrets.compare_digest(internal_key.strip(), configured_key):
        return True
    if auth_header and auth_header.startswith("Bearer "):
        try:
            await obtener_info_usuario(authorization=auth_header, x_internal_api_key=None)
            return True
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/chat.py:817] Error no bloqueante: %s", type(_exc).__name__)
    raise HTTPException(status_code=401, detail="Acceso denegado: Clave interna o token inválido.")


@router.post("/sync-chat-metadata")
async def sincronizar_metadatos_chats_y_grupos(req: ChatMetadataSyncRequest, request: Request):
    """Sincroniza nombres reales de grupos (@g.us) y contactos de WhatsApp Business."""
    await _validar_acceso_interno_o_usuario(request)
    updated = chat_repo.upsert_chat_metadata(req.chats)
    if updated > 0:
        await broadcast_chat_event("history_synced", {"updated_metadata": updated})
    return {"status": "ok", "updated": updated}


@router.post("/sync-history-batch")
async def sincronizar_lote_historial_whatsapp(req: HistorySyncBatchRequest, request: Request):
    """
    Importa mensajes históricos (chats + grupos) o mensajes en vivo de grupos (@g.us)
    en modo silencioso (sin respuestas automáticas del bot), preservando timestamps originales.
    """
    await _validar_acceso_interno_o_usuario(request)
    result = await chat_repo.sync_history_batch(req.items, is_live=req.is_live)
    if req.is_live and result.get("live_inserted"):
        for msg_row in result["live_inserted"]:
            ph = normalizar_telefono_chat(msg_row.get("telefono"))
            es_grp = ph.endswith("@g.us")
            await broadcast_chat_event("new_message", {"message": msg_row, "phone": ph, "es_grupo": es_grp})
            await broadcast_chat_event("chat_status_updated", {"phone": ph, "tracking": chat_repo.get_tracking(ph)})
            # IA Lectura de Grupos (Human-in-the-loop): solo analiza y avisa al gestor, NUNCA aplica sin aval
            if es_grp and msg_row.get("direccion") == "entrada":
                trk = chat_repo.get_tracking(ph) or {}
                sug = procesar_y_registrar_mensaje_grupo(
                    texto=msg_row.get("texto") or "",
                    grupo_jid=ph,
                    nombre_grupo=trk.get("nombre_grupo"),
                    message_id=str(msg_row.get("id") or "") or None,
                    creado_en=msg_row.get("creado_en"),
                )
                if sug:
                    await broadcast_chat_event("group_ai_suggestion", {"suggestion": sug})
    elif result.get("imported", 0) > 0:
        await broadcast_chat_event("history_synced", {"imported": result["imported"]})
    return {
        "status": "ok",
        "imported": result.get("imported", 0),
        "skipped": result.get("skipped", 0),
    }


# ─── Bandeja IA de Grupos WhatsApp (Requiere AVAL explícito del Gestor) ───────

@router.get("/group-suggestions")
async def obtener_sugerencias_ia_grupos(
    estado: str = "pendiente",
    limit: int = 50,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Lista la información operativa detectada por la IA en grupos (@g.us) pendiente de aval del gestor."""
    await hydrate_group_suggestions_from_supabase()
    data = listar_sugerencias_grupo(estado=estado, limit=max(1, min(limit, 150)))
    return {"status": "ok", **data}


@router.post("/group-suggestions/scan-recent")
async def escanear_mensajes_recientes_grupos(
    hours: int = 24,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Escanea mensajes entrantes de grupos (@g.us) de las últimas horas para detectar novedades pendientes de validar."""
    await hydrate_group_suggestions_from_supabase()
    hours_c = max(1, min(int(hours or 24), 72))
    since_iso = (datetime.now(timezone.utc) - timedelta(hours=hours_c)).isoformat()
    created_items: List[Dict[str, Any]] = []
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/mensajes_chat"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        params = {
            "select": "id,telefono,direccion,texto,creado_en",
            "telefono": "like.*@g.us",
            "direccion": "eq.entrada",
            "creado_en": f"gte.{since_iso}",
            "order": "creado_en.desc",
            "limit": "200",
        }
        res = await client.get(url, headers=headers, params=params, timeout=8.0)
        if res.status_code == 200:
            rows = res.json() or []
            for r in reversed(rows):
                ph = normalizar_telefono_chat(r.get("telefono"))
                trk = chat_repo.get_tracking(ph) or {}
                sug = procesar_y_registrar_mensaje_grupo(
                    texto=r.get("texto") or "",
                    grupo_jid=ph,
                    nombre_grupo=trk.get("nombre_grupo"),
                    message_id=str(r.get("id") or "") or None,
                    creado_en=r.get("creado_en"),
                )
                if sug:
                    created_items.append(sug)
    except Exception as e:
        print(f"[GrupoIA] Advertencia escaneando grupos recientes: {e}")

    if created_items:
        await broadcast_chat_event("group_ai_suggestion", {"suggestion": created_items[-1], "batch_count": len(created_items)})
    data = listar_sugerencias_grupo(estado="pendiente", limit=50)
    return {"status": "ok", "newly_detected": len(created_items), **data}


@router.post("/group-suggestions/{sug_id}/approve")
async def aprobar_sugerencia_ia_grupo(
    sug_id: str,
    req: GroupSuggestionApproveRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    AVAL DEL GESTOR: Solo al pulsar Validar y Aplicar se integran los cambios sugeridos
    desde un grupo WhatsApp sobre los pedidos correspondientes en Supabase.
    """
    await hydrate_group_suggestions_from_supabase()
    sug = obtener_sugerencia_grupo(sug_id)
    if not sug:
        raise HTTPException(status_code=404, detail="Sugerencia de grupo no encontrada.")
    if sug.get("estado") != "pendiente":
        raise HTTPException(status_code=400, detail=f"Esta sugerencia ya fue procesada ({sug.get('estado')}).")

    actor = user_info.get("email") or "gestor@orderflow.demo"
    siglas = derivar_siglas_usuario_py(user_info, fallback="OP")
    ahora_m = ahora_operativa_madrid()
    hora_str = ahora_m.strftime("%H:%M")

    # Determinar pedidos objetivo (override del gestor o los detectados por la IA)
    raw_pedidos = req.pedidos_override if req.pedidos_override is not None else (sug.get("pedidos_detectados") or [])
    target_pedidos = list(dict.fromkeys([str(p).strip().upper() for p in raw_pedidos if str(p).strip()]))

    base_patch = {} if req.solo_observacion else dict(sug.get("update_propuesto") or {})
    grupo_nom = sug.get("nombre_grupo") or "Grupo WhatsApp"
    remitente = sug.get("remitente") or "Participante"
    nota_extra = (req.nota_gestor or "").strip()
    nota_traza = f"[{siglas} {hora_str} · Aval IA Grupo «{grupo_nom}» ({remitente})] {sug.get('mensaje_original', '')[:220]}"
    if nota_extra:
        nota_traza = f"{nota_traza} | Nota gestor: {nota_extra}"

    applied_pedidos: List[str] = []
    not_found_pedidos: List[str] = []

    for pid in target_pedidos:
        existing = await pedido_repo.get_by_pedido(pid)
        if not existing:
            not_found_pedidos.append(pid)
            continue

        patch_ped = dict(base_patch)
        prev_obs = str(existing.get("observaciones") or "").strip()
        patch_ped["observaciones"] = f"{prev_obs}\n{nota_traza}".strip() if prev_obs else nota_traza
        patch_ped["comentario"] = nota_traza[:300]
        patch_ped["ultimo_gestor"] = actor

        updated_row = await pedido_repo.update_pedido(pid, patch_ped)
        if updated_row:
            applied_pedidos.append(pid)
            try:
                await facade.registrar_evento(
                    pedido=pid,
                    tipo_evento="AVAL_IA_GRUPO",
                    detalle=f"{actor} validó y aplicó novedad de grupo «{grupo_nom}»: {sug.get('accion_propuesta')}",
                    usuario_email=actor,
                    meta={"sug_id": sug_id, "categoria": sug.get("categoria"), "patch": patch_ped},
                )
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/routers/chat.py:990] Error no bloqueante: %s", type(_exc).__name__)
            await broadcast_chat_event("pedido_updated", {"pedido": pid, **updated_row})

    if target_pedidos and not applied_pedidos and not_found_pedidos:
        raise HTTPException(
            status_code=404,
            detail=f"No se encontraron en base de datos los pedidos: {', '.join(not_found_pedidos)}. Corrige el nº de pedido o descarta la sugerencia.",
        )

    resumen_res = (
        f"Aplicado en {', '.join('#' + p for p in applied_pedidos)}"
        if applied_pedidos
        else "Validado por gestor (sin modificación directa de pedidos)"
    )
    if not_found_pedidos:
        resumen_res += f" · No encontrados: {', '.join(not_found_pedidos)}"

    resolved = await marcar_sugerencia_grupo_resuelta(
        sug_id=sug_id,
        nuevo_estado="aprobada",
        actor=actor,
        resultado_detalle=resumen_res,
    )
    await broadcast_chat_event("group_ai_suggestion_updated", {"suggestion": resolved})
    return {
        "status": "ok",
        "suggestion": resolved,
        "applied_pedidos": applied_pedidos,
        "not_found_pedidos": not_found_pedidos,
    }


@router.post("/group-suggestions/{sug_id}/reject")
async def descartar_sugerencia_ia_grupo(
    sug_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Descarta una sugerencia de grupo sin modificar ningún pedido."""
    await hydrate_group_suggestions_from_supabase()
    sug = obtener_sugerencia_grupo(sug_id)
    if not sug:
        raise HTTPException(status_code=404, detail="Sugerencia de grupo no encontrada.")
    actor = user_info.get("email") or "gestor@orderflow.demo"
    resolved = await marcar_sugerencia_grupo_resuelta(
        sug_id=sug_id,
        nuevo_estado="descartada",
        actor=actor,
        resultado_detalle="Descartada por el gestor (no se aplicó ningún cambio).",
    )
    await broadcast_chat_event("group_ai_suggestion_updated", {"suggestion": resolved})
    return {"status": "ok", "suggestion": resolved}


# ─── Webhook de Mensajes Entrantes del Conductor ──────────────────────────────

def es_pedido_finalizado_dict(p: Optional[Dict[str, Any]]) -> bool:
    """
    Determina si un pedido ya está completado/cerrado definitivamente.
    Regla de albarán: un pedido descargado con albarán 'Recibido' o 'Requiere nueva foto'
    permanece abierto ('En seguimiento') hasta que el gestor lo apruebe ('Validado' + 'Finalizado').
    """
    if not p:
        return False
    est = str(p.get("estado") or "").lower().strip()
    est_ped = str(p.get("estado_pedido") or "").lower().strip()
    est_tte = str(p.get("estado_transporte") or "").lower().strip()
    est_em = str(p.get("estado_event_management") or "").lower().strip()
    est_alb = str(p.get("estado_albaran") or "").lower().strip()

    if est_alb in ["aprobado", "validado"]:
        return True
    if est_alb in ["recibido", "requiere nueva foto", "pendiente", "solicitado"]:
        return any(k in est for k in ["finaliz", "cerrad"])
    if any(k in est for k in ["finaliz", "cerrad"]):
        return True
    if any(k in est_ped for k in ["finaliz", "cerrad"]):
        return True
    if any(k in est_tte for k in ["finaliz", "completad"]):
        return True
    if "finalizado" in est_em:
        return True
    return False

@router.post("/incoming")
async def recibir_mensaje_conductor(msg: ChatMessageIncoming, request: Request):
    """
    Recibe un mensaje entrante del chofer desde WhatsApp Gateway.
    Idempotencia en dos fases:
      1. Verifica si ya fue procesado (200 already_processed) o está en vuelo (202 in_flight).
      2. Solo marca como procesado al finalizar con éxito; si ocurre una excepción (500),
         libera el bloqueo en vuelo para que el reintento del gateway no se pierda.
    """
    from fastapi.responses import JSONResponse

    # 0. Seguridad entre microservicios
    internal_key = request.headers.get("X-Internal-API-Key")
    configured_key = (os.getenv("INTERNAL_API_KEY") or INTERNAL_API_KEY or "").strip()
    if not configured_key or not internal_key or not secrets.compare_digest(internal_key.strip(), configured_key):
        raise HTTPException(status_code=401, detail="Unauthorized: Missing or invalid internal API key")

    # 1. Idempotencia en dos fases (already_processed -> 200; in_flight -> 202; error -> release)
    claimed = False
    if msg.message_id:
        if await chat_repo.is_message_processed(msg.message_id):
            print(f"[Chatbot] [IDEMPOTENCY] Mensaje {msg.message_id} ya fue procesado anteriormente. Ignorando.")
            return {"status": "ok", "already_processed": True}
        if not chat_repo.claim_message_in_flight(msg.message_id):
            print(f"[Chatbot] [IDEMPOTENCY] Mensaje {msg.message_id} ya está en procesamiento (202).")
            return JSONResponse(status_code=202, content={"status": "processing", "in_flight": True})
        claimed = True

    try:
        result = await _procesar_mensaje_conductor_interno(msg)
    except Exception:
        if claimed and msg.message_id:
            chat_repo.release_message_claim(msg.message_id)
        raise

    if msg.message_id:
        await chat_repo.mark_message_processed(msg.message_id, background=True)
        if hash(msg.message_id) % 50 == 0:
            try:
                asyncio.create_task(chat_repo.clean_old_processed_messages(hours=24))
            except RuntimeError:
                pass
    return result


async def _procesar_mensaje_conductor_interno(msg: ChatMessageIncoming):
    t0 = _time.perf_counter()
    clean_phone = normalizar_telefono_chat(msg.telefono)

    # Barrera defensiva para GRUPOS (@g.us): el bot NUNCA responde automáticamente en grupos
    es_grupo = clean_phone.lower().endswith("@g.us")
    if es_grupo:
        inserted_grp = await chat_repo.insert_message(
            pedido_id=msg.pedido_id,
            telefono=clean_phone,
            direccion="entrada",
            texto=msg.texto,
            creado_en=msg.creado_en,
        )
        if inserted_grp:
            await broadcast_chat_event("new_message", {"message": inserted_grp, "phone": clean_phone, "es_grupo": True})
            trk_g = chat_repo.get_tracking(clean_phone) or {}
            sug_g = procesar_y_registrar_mensaje_grupo(
                texto=msg.texto,
                grupo_jid=clean_phone,
                nombre_grupo=trk_g.get("nombre_grupo"),
                message_id=msg.message_id,
                creado_en=inserted_grp.get("creado_en"),
            )
            if sug_g:
                await broadcast_chat_event("group_ai_suggestion", {"suggestion": sug_g})
        return {
            "status": "group_read_only",
            "incoming": inserted_grp,
            "reply": None,
            "bot_reply": "",
            "bot_paused": True,
            "es_grupo": True,
            "status_updated": False,
            "new_status": None,
            "albaran_recibido": bool(msg.albaran_url),
        }

    # 1B. Paralelizar lecturas iniciales (estado global bot + contexto + pedidos del chofer en 1 solo round-trip)
    short_phone_pre = clean_phone[-9:] if len(clean_phone) >= 9 else clean_phone

    async def _empty_none():
        return None

    async def _empty_list():
        return []

    global_bot_cfg, ctx, prefetched_by_phone = await asyncio.gather(
        get_global_bot_state(),
        chat_repo.get_contexto(clean_phone) if clean_phone else _empty_none(),
        pedido_repo.search_pedidos(short_phone_pre, limit=10) if short_phone_pre else _empty_list(),
    )
    if not isinstance(prefetched_by_phone, list):
        prefetched_by_phone = []

    if not global_bot_cfg.get("enabled", True):
        inserted_in = await chat_repo.insert_message(
            pedido_id=msg.pedido_id,
            telefono=clean_phone,
            direccion="entrada",
            texto=msg.texto,
            creado_en=msg.creado_en,
        )
        if inserted_in:
            await broadcast_chat_event("new_message", {"message": inserted_in, "phone": clean_phone})
            await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
        return {
            "status": "bot_globally_disabled",
            "incoming": inserted_in,
            "reply": None,
            "bot_reply": "",
            "bot_paused": True,
            "bot_global_enabled": False,
            "status_updated": False,
            "new_status": None,
            "albaran_recibido": bool(msg.albaran_url),
        }

    # TEMPORAL: Si está activo Modo Solo TEST, solo responde a pedidos TEST-* / número de prueba
    if global_bot_cfg.get("test_only", False):
        es_prueba_ok = es_pedido_o_telefono_de_prueba(pedido_id=msg.pedido_id, phone=clean_phone)
        if not es_prueba_ok and prefetched_by_phone:
            es_prueba_ok = any(es_pedido_o_telefono_de_prueba(pedido_dict=p, phone=clean_phone) for p in prefetched_by_phone)
        if not es_prueba_ok:
            inserted_in = await chat_repo.insert_message(
                pedido_id=msg.pedido_id,
                telefono=clean_phone,
                direccion="entrada",
                texto=msg.texto,
                creado_en=msg.creado_en,
            )
            if inserted_in:
                await broadcast_chat_event("new_message", {"message": inserted_in, "phone": clean_phone})
                await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
            print(f"[Chatbot] [SOLO TEST] Mensaje de {clean_phone} guardado sin respuesta automática (no es pedido de prueba).")
            return {
                "status": "bot_test_only_skipped",
                "incoming": inserted_in,
                "reply": None,
                "bot_reply": "",
                "bot_paused": True,
                "bot_test_only": True,
                "status_updated": False,
                "new_status": None,
                "albaran_recibido": bool(msg.albaran_url),
            }

    human_mode = is_bot_paused(clean_phone)
    raw_text = msg.texto.strip().lower()

    active_pedido = None
    searched_term = None
    bot_reply = ""
    new_status = None
    comentario_final_text = None
    log_detail = ""
    is_incidencia = False
    is_rechazo_chofer = False
    is_escalado_humano = False
    escalado_motivo = None
    llm_stress_detected = None
    hist_estres = []
    alerta_estres_creada = None
    delay_mins = None
    es_pedido_por_confirmar = False
    es_accion_ruta = False
    campo_modificado = None
    valor_anterior = None
    valor_nuevo = None
    update_dict = {}
    now_madrid = ahora_operativa_madrid()
    hora_ahora = now_madrid.strftime("%H:%M")
    iso_ahora = now_madrid.isoformat()

    # 2. Manejo de Contexto de Conversación (ya cargado en paralelo en 1B)
    
    if ctx and ctx.get("estado") == "ESPERANDO_MOTIVO_RETRASO":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            active_pedido = viajes_opciones[0]
            msg.pedido_id = active_pedido.get("pedido")
        
        motivo_limpio = msg.texto.strip()
        minutos_ret = parsear_minutos_retraso(motivo_limpio, strict_context=False)
        if minutos_ret is not None:
            delay_mins = minutos_ret
            now_dt = ahora_operativa_madrid()
            nuevo_eta_dt = now_dt + timedelta(minutes=minutos_ret)
            nuevo_eta_str = nuevo_eta_dt.strftime("%H:%M")
            update_dict["eta_estimada"] = nuevo_eta_str
            update_dict["alerta"] = f"[Retraso {minutos_ret}m] {motivo_limpio[:100]}"
        else:
            update_dict["alerta"] = f"[Retraso] {motivo_limpio[:120]}"

        is_incidencia = True
        new_status = "Incidencia en carga"
        update_dict["alerta2"] = True
        update_dict["comentario"] = f"[Chatbot Retraso] {motivo_limpio}"

        await chat_repo.delete_contexto(clean_phone)
        bot_reply = f'👍 Anotado: "{motivo_limpio}". Avisamos a Tráfico.{MENU_OPERATIVO_CHATBOT}'
        log_detail = f"Chofer detalló motivo de retraso para #{msg.pedido_id}: '{motivo_limpio}'"

    elif ctx and ctx.get("estado") == "ESPERANDO_TIPO_CAMBIO_TRANSPORTE":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            active_pedido = viajes_opciones[0]
            msg.pedido_id = active_pedido.get("pedido")
        
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")

        if raw_text in ["1", "tractora", "camion", "camión", "matricula", "matrícula"]:
            await chat_repo.set_contexto(clean_phone, "ESPERANDO_NUEVA_MATRICULA", [active_pedido] if active_pedido else [], ttl_minutes=15)
            bot_reply = f"🚚 Indícame tu matrícula correcta (ej: 1234BBB):"
            log_detail = f"Chofer eligió cambiar matrícula tractora para #{ped_num_ctx}."
        elif raw_text in ["2", "remolque", "plataforma"]:
            await chat_repo.set_contexto(clean_phone, "ESPERANDO_NUEVO_REMOLQUE", [active_pedido] if active_pedido else [], ttl_minutes=15)
            bot_reply = f"🚛 Indícame tu remolque correcto (ej: R1234BBB):"
            log_detail = f"Chofer eligió cambiar matrícula remolque para #{ped_num_ctx}."
        elif raw_text in ["3", "telefono", "teléfono", "movil", "móvil", "celular"]:
            await chat_repo.set_contexto(clean_phone, "ESPERANDO_NUEVO_TELEFONO", [active_pedido] if active_pedido else [], ttl_minutes=15)
            bot_reply = f"📱 Indícame tu teléfono de contacto (ej: 600112233):"
            log_detail = f"Chofer eligió cambiar teléfono para #{ped_num_ctx}."
        elif raw_text in ["4", "no es mi viaje", "no es mi pedido", "no me corresponde", "rechazar", "rechazo", "no soy ese chofer"] or any(f in raw_text for f in ["no es mi", "no llevo", "no corresponde", "rechaz"]):
            is_incidencia = True
            is_rechazo_chofer = True
            update_dict["alerta"] = "🚨 Chofer indica: Viaje no le corresponde"
            update_dict["alerta2"] = True
            update_dict["comentario"] = f"[Alerta Urgente] El conductor del teléfono {clean_phone} indicó que el viaje #{ped_num_ctx} NO le corresponde."
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"⚠️ Anotado. Avisamos a Tráfico de que no llevas el viaje #{ped_num_ctx}."
            log_detail = f"Chofer indicó que el viaje #{ped_num_ctx} no le corresponde."
        else:
            await chat_repo.delete_contexto(clean_phone)

    elif ctx and ctx.get("estado") == "ESPERANDO_NUEVA_MATRICULA":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            active_pedido = viajes_opciones[0]
            msg.pedido_id = active_pedido.get("pedido")
        
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        plate_match = re.search(r"\b([0-9]{4}\s*[-]?\s*[A-Z]{3})\b", msg.texto.upper())
        if plate_match:
            nueva_mat = plate_match.group(1).replace(" ", "").replace("-", "")
            mat_ant = (active_pedido.get("matricula_tms") or active_pedido.get("matricula") or active_pedido.get("tractora") or "S/D") if active_pedido else "S/D"
            update_dict["matricula_tms"] = nueva_mat
            update_dict["matricula"] = nueva_mat
            update_dict["comentario"] = f"[Chatbot] Chofer actualizó matrícula de {mat_ant} a {nueva_mat}"
            campo_modificado = "matricula"
            valor_anterior = mat_ant
            valor_nuevo = nueva_mat
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"✓ Matrícula actualizada a *{nueva_mat}* para viaje #{ped_num_ctx}. Notificando a Tráfico y TMS 🚚"
            log_detail = f"Chofer actualizó matrícula a {nueva_mat} para #{ped_num_ctx}."
        else:
            bot_reply = "⚠️ Formato no reconocido. Por favor escribe 4 números y 3 letras (ej: 1234BBB):"

    elif ctx and ctx.get("estado") == "ESPERANDO_NUEVO_REMOLQUE":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            active_pedido = viajes_opciones[0]
            msg.pedido_id = active_pedido.get("pedido")
        
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        rem_match = re.search(r"\b(R\s*[-]?\s*[0-9]{4}\s*[-]?\s*[A-Z]{3}|[0-9]{4}\s*[-]?\s*[A-Z]{3})\b", msg.texto.upper())
        if rem_match:
            nuevo_rem = rem_match.group(1).replace(" ", "").replace("-", "")
            rem_ant = (active_pedido.get("remolque") or "S/D") if active_pedido else "S/D"
            update_dict["remolque"] = nuevo_rem
            update_dict["comentario"] = f"[Chatbot] Chofer actualizó remolque de {rem_ant} a {nuevo_rem}"
            campo_modificado = "remolque"
            valor_anterior = rem_ant
            valor_nuevo = nuevo_rem
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"✓ Remolque actualizado a *{nuevo_rem}* para viaje #{ped_num_ctx}. Notificando a Tráfico y TMS 🚚"
            log_detail = f"Chofer actualizó remolque a {nuevo_rem} para #{ped_num_ctx}."
        else:
            bot_reply = "⚠️ Formato no reconocido. Por favor escribe la matrícula del remolque (ej: R1234BBB):"

    elif ctx and ctx.get("estado") == "ESPERANDO_NUEVO_TELEFONO":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            active_pedido = viajes_opciones[0]
            msg.pedido_id = active_pedido.get("pedido")
        
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        tel_digits = re.sub(r"\D", "", msg.texto)
        if len(tel_digits) >= 9:
            tel_ant = (active_pedido.get("telefono") or "S/D") if active_pedido else "S/D"
            update_dict["telefono"] = tel_digits
            update_dict["comentario"] = f"[Chatbot] Chofer actualizó teléfono a {tel_digits}"
            campo_modificado = "telefono"
            valor_anterior = tel_ant
            valor_nuevo = tel_digits
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"✓ Teléfono de contacto actualizado a *{tel_digits}* para viaje #{ped_num_ctx}.{MENU_OPERATIVO_CHATBOT}"
            log_detail = f"Chofer actualizó teléfono a {tel_digits} para #{ped_num_ctx}."
        else:
            bot_reply = "⚠️ Por favor ingresa un número de teléfono válido (mínimo 9 dígitos):"

    elif ctx and ctx.get("estado") == "ESPERANDO_CONFIRMACION_CIERRE":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            first_opt = viajes_opciones[0]
            ped_id_ctx = first_opt.get("pedido") if isinstance(first_opt, dict) else str(first_opt or "").strip()
            if ped_id_ctx:
                active_pedido = await pedido_repo.get_by_pedido(str(ped_id_ctx))
                msg.pedido_id = str(ped_id_ctx)
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        ped_dest_ctx = (active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") or "destino") if active_pedido else "destino"

        es_si_cierre = (
            raw_text in ["si", "sí", "ok", "vale", "listo", "ya", "correcto", "descargado", "cerrado", "terminado", "finalizado", "entregado", "termine", "terminé", "acabe", "acabé"]
            or any(k in raw_text for k in ["ya descargu", "ya termin", "ya acab", "ya cerr", "ya esta", "ya está", "todo listo", "si ya", "sí ya", "todo entregado", "camion vacio", "camión vacío", "👍", "✅"])
        ) and not any(n in raw_text for n in ["no ", "todavia no", "todavía no", "aun no", "aún no", "faltan", "esperando"])
        es_no_cierre = raw_text in ["no", "aun no", "aún no", "todavia no", "todavía no", "todavia", "todavía"] or any(
            k in raw_text for k in ["aun no", "aún no", "todavia no", "todavía no", "no he descarg", "sigo en muelle", "esperando muelle", "no todavia", "no todavía"]
        )

        if es_si_cierre:
            new_status = "En seguimiento"
            update_dict["carga_confirmada_top"] = True
            update_dict["contraste_descarga"] = "Descargada"
            update_dict["estado_pedido"] = "Descargado"
            update_dict["estado_transporte"] = "En destino"
            update_dict["estado_event_management"] = "Fin de descarga"
            update_dict["comentario"] = f"[Piloto IA] Chofer confirmó descarga del viaje #{ped_num_ctx} (pendiente de albarán/revisión): {msg.texto.strip()}"
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"🏁 ¡Perfecto! Marcamos el viaje *#{ped_num_ctx}* ({ped_dest_ctx}) como *descargado*.\n📸 Por favor envíanos ahora la foto nítida del albarán sellado para revisión y cierre."
            log_detail = f"Chofer confirmó descarga vía WhatsApp para #{ped_num_ctx} (pendiente de albarán y validación)."
        elif es_no_cierre:
            update_dict["comentario"] = f"[Piloto IA] Chofer indica que aún NO cerró/descargó #{ped_num_ctx}: {msg.texto.strip()}"
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = f"👍 Anotado para el viaje *#{ped_num_ctx}*. ¿Estás en muelle, en ruta o tienes alguna demora? Escríbenos el tiempo estimado o si surge algún retraso para avisar a Tráfico."
            log_detail = f"Chofer indicó que aún no descarga viaje #{ped_num_ctx}: '{msg.texto.strip()}'"
        else:
            # Si mandó otro detalle (ej. retraso o foto), limpiar contexto para que flujos normales lo procesen
            await chat_repo.delete_contexto(clean_phone)

    elif ctx and ctx.get("estado") == "ESPERANDO_CONFIRMACION_CARGA":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones and not active_pedido:
            first_opt = viajes_opciones[0]
            ped_id_ctx = first_opt.get("pedido") if isinstance(first_opt, dict) else str(first_opt or "").strip()
            if ped_id_ctx:
                active_pedido = await pedido_repo.get_by_pedido(str(ped_id_ctx))
                msg.pedido_id = str(ped_id_ctx)
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        ped_dest_ctx = (active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") or "destino") if active_pedido else "destino"

        # Si Ollama está activo, mantener el viaje fijado en VIAJE_SELECCIONADO y dejar que Ollama responda de forma 100% natural
        if is_ollama_configured() and active_pedido and not msg.albaran_url:
            await chat_repo.set_contexto(clean_phone, "VIAJE_SELECCIONADO", [active_pedido], ttl_minutes=15)
        else:
            es_en_camino_a_carga_ctx = any(k in raw_text for k in [
                "en camino al punto de carga", "camino al punto de carga",
                "en camino a la carga", "camino a la carga",
                "en camino a cargar", "camino a cargar",
                "en camino a origen", "camino a origen",
                "en camino a planta", "camino a planta",
                "voy a cargar", "yendo a cargar", "voy para carga", "voy para la carga",
                "voy hacia carga", "voy hacia la carga", "voy al punto de carga",
                "llegando a carga", "llegando a la carga", "llegando a cargar", "llegando al punto de carga",
                "pendiente de carga", "pendiente de muelle",
            ])
            es_no_carga = es_en_camino_a_carga_ctx or (
                raw_text in ["no", "nop", "aun no", "aún no", "todavia no", "todavía no", "todavia", "todavía"]
                or any(k in raw_text for k in [
                    "aun no", "aún no", "todavia no", "todavía no", "no he carg",
                    "sin cargar", "sin carga", "sigo en muelle", "esperando muelle", "esperando carga",
                    "no todavia", "no todavía", "retraso", "demora", "cola",
                ])
            )
            es_si_carga = (not es_no_carga) and (
                raw_text in ["si", "sí", "ok", "vale", "listo", "ya", "correcto", "cargado", "en ruta", "saliendo", "cargue", "cargué", "👍", "✅"]
                or any(k in raw_text for k in [
                    "ya cargu", "ya cargó", "ya cargo", "estoy cargado", "ya estoy cargado",
                    "en ruta", "en camino", "ya sali", "ya salí", "saliendo de carga",
                    "todo listo", "si ya", "sí ya", "ya termin", "ya acab",
                ])
            ) and not any(k in raw_text for k in ["min", "minuto", "hora", "descarg"])

            if es_si_carga:
                new_status = "En seguimiento"
                update_dict["carga_confirmada_top"] = True
                update_dict["estado_pedido"] = "Pedido cargado"
                update_dict["estado_event_management"] = "Cargado"
                update_dict["comentario"] = f"[Piloto IA] Chofer confirmó que ya cargó el viaje #{ped_num_ctx}: {msg.texto.strip()}"
                await chat_repo.delete_contexto(clean_phone)
                bot_reply = f"✅ ¡Perfecto! Marcamos el viaje *#{ped_num_ctx}* ({ped_dest_ctx}) como *CARGADO y en ruta*. ¡Buen viaje! Avísanos cuando llegues a destino o si surge alguna novedad."
                log_detail = f"Chofer confirmó carga vía WhatsApp para #{ped_num_ctx} (contexto carga masiva)."
            elif es_en_camino_a_carga_ctx and not any(k in raw_text for k in ["min", "minuto", "hora"]):
                update_dict["comentario"] = f"[Piloto IA] Chofer en camino al punto de carga (aún sin cargar) #{ped_num_ctx}: {msg.texto.strip()}"
                bot_reply = f"👍 ¡Perfecto, anotado! Registramos que vas en camino al punto de carga para el viaje *#{ped_num_ctx}* ({ped_dest_ctx}). Cuando ya estés cargado y salgas a ruta, respóndenos *YA CARGUÉ* (o avísanos si hay espera en muelle)."
                log_detail = f"Chofer indicó que va en camino a origen/carga para #{ped_num_ctx}: '{msg.texto.strip()}'"
            elif es_no_carga and not any(k in raw_text for k in ["min", "minuto", "hora"]):
                update_dict["comentario"] = f"[Piloto IA] Chofer indica que aún NO ha cargado #{ped_num_ctx}: {msg.texto.strip()}"
                await chat_repo.set_contexto(
                    clean_phone,
                    "VIAJE_SELECCIONADO",
                    [active_pedido] if active_pedido else [{"pedido": ped_num_ctx}],
                    ttl_minutes=15,
                )
                bot_reply = f"👍 Anotado para el viaje *#{ped_num_ctx}*. ¿Estás esperando muelle o cargando ahora? Si prevés algún retraso, indícanos los minutos estimados para avisar a Tráfico."
                log_detail = f"Chofer indicó que aún no carga viaje #{ped_num_ctx}: '{msg.texto.strip()}'"
            else:
                await chat_repo.delete_contexto(clean_phone)

    elif ctx and ctx.get("estado") == "ESPERANDO_CONFIRMACION_PUNTUALIDAD":
        viajes_opciones = ctx.get("viajes_opciones") or []
        fase_punt = "descarga"
        if viajes_opciones:
            fase_punt = str(viajes_opciones[0].get("fase") or "descarga").lower()
            if not active_pedido:
                ped_id_ctx = viajes_opciones[0].get("pedido")
                if ped_id_ctx:
                    active_pedido = await pedido_repo.get_by_pedido(str(ped_id_ctx))
                    msg.pedido_id = str(ped_id_ctx)
        ped_num_ctx = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "S/R")
        ped_lugar_ctx = (
            (active_pedido.get("lugar_origen") or active_pedido.get("cargador") or "origen")
            if fase_punt == "carga"
            else (active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") or "destino")
        ) if active_pedido else ("origen" if fase_punt == "carga" else "destino")

        es_no_punt = (
            raw_text in ["no", "nop", "negativo"]
            or any(k in raw_text for k in [
                "no llego", "no llegare", "no llegaré", "no me da tiempo",
                "voy tarde", "llegare tarde", "llegaré tarde", "voy justo", "voy justito",
                "con retraso", "retraso", "demora", "atasco", "averia", "avería",
            ])
        )
        es_si_punt = (not es_no_punt) and (
            raw_text in ["si", "sí", "ok", "vale", "claro", "correcto", "afirmativo", "llego", "si llego", "sí llego", "a tiempo", "en hora", "puntual", "sobrado", "de sobra", "👍", "✅"]
            or any(k in raw_text for k in [
                "llego a tiempo", "llego bien", "llego puntual", "llego sobrado",
                "si llego", "sí llego", "en hora", "voy en hora", "sin problema",
                "sin retraso", "todo bien", "todo en orden", "a tiempo",
            ])
        ) and not any(k in raw_text for k in ["min", "minuto", "hora", "ya termin", "ya acab", "ya descarg", "ya carg"])

        if es_si_punt:
            await chat_repo.delete_contexto(clean_phone)
            update_dict["comentario"] = f"[Piloto IA] Chofer confirma que llega a tiempo a la {fase_punt} (#{ped_num_ctx}): {msg.texto.strip()}"
            bot_reply = f"👍 ¡Perfecto! Anotamos que llegas a tiempo a la {fase_punt} del viaje *#{ped_num_ctx}* ({ped_lugar_ctx}). Cualquier novedad nos avisas por aquí."
            log_detail = f"Chofer confirmó puntualidad para {fase_punt} de #{ped_num_ctx}: '{msg.texto.strip()}'"
        elif es_no_punt and not any(k in raw_text for k in ["min", "minuto", "hora"]):
            await chat_repo.delete_contexto(clean_phone)
            is_incidencia = True
            update_dict["alerta2"] = True
            update_dict["alerta"] = f"[Retraso] Chofer indica que no llega a tiempo a {fase_punt} (#{ped_num_ctx})"
            update_dict["comentario"] = f"[Piloto IA] Chofer indica posible retraso a {fase_punt} (#{ped_num_ctx}): {msg.texto.strip()}"
            bot_reply = f"⚠️ Entendido, avisamos a Tráfico de la posible demora en la {fase_punt} del viaje *#{ped_num_ctx}* ({ped_lugar_ctx}). ¿Cuántos minutos de retraso estimas y cuál es el motivo para actualizar la cita?"
            log_detail = f"Chofer indicó que no llega a tiempo a {fase_punt} de #{ped_num_ctx}: '{msg.texto.strip()}'"
        else:
            # Si mandó minutos exactos, foto, "ya terminé", etc., limpiar contexto para que el flujo normal lo procese
            await chat_repo.delete_contexto(clean_phone)

    elif ctx and ctx.get("estado") == "SELECCION_VIAJE":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if raw_text.isdigit():
            idx = int(raw_text)
            if 1 <= idx <= len(viajes_opciones):
                active_pedido = viajes_opciones[idx - 1]
                msg.pedido_id = active_pedido.get("pedido")
                # Guardar el viaje elegido en VIAJE_SELECCIONADO (15 min) para evitar bucle infinito al elegir opción 1-5
                await chat_repo.set_contexto(clean_phone, "VIAJE_SELECCIONADO", [active_pedido], ttl_minutes=15)
                print(f"[Chatbot] Chofer {clean_phone} seleccionó viaje #{msg.pedido_id} de su contexto (fijado por 15 min).")

                ped_orig_sel = active_pedido.get("lugar_origen") or active_pedido.get("cargador") or "Origen"
                ped_dest_sel = active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") or "Destino"
                ped_slot_sel = active_pedido.get("periodo_descarga_tms") or active_pedido.get("hora_entrega_drive") or "Cita Pactada"
                if is_ollama_configured() and config.OLLAMA_ONLY_MODE:
                    bot_reply = (
                        f"✅ Perfecto, tomo el viaje *#{msg.pedido_id}* hacia *{ped_dest_sel}* (⏰ {ped_slot_sel}).\n"
                        f"Cuéntame con tus palabras cómo vas (si ya cargaste, vas en camino, tienes demora o ya descargaste) y lo actualizamos al momento."
                    )
                else:
                    bot_reply = (
                        f"✅ Has seleccionado el viaje *#{msg.pedido_id}*\n"
                        f"📍 *Origen:* {ped_orig_sel}\n"
                        f"🏁 *Destino:* {ped_dest_sel} (⏰ {ped_slot_sel})\n\n"
                        f"📱 *Opciones disponibles:*\n"
                        f"1️⃣ Carga confirmada\n"
                        f"2️⃣ En ruta hacia destino\n"
                        f"3️⃣ Consultar o modificar datos\n"
                        f"4️⃣ Reportar retraso o incidencia\n"
                        f"5️⃣ Finalizar viaje / Subir albarán"
                    )
                log_detail = f"Chofer seleccionó viaje #{msg.pedido_id} de la lista multiviaje."
            else:
                opciones_texto = "\n".join([
                    f"{i+1}️⃣ Pedido *#{v.get('pedido')}*:\n   📍 *Origen:* {v.get('lugar_origen') or v.get('cargador') or 'Origen'}\n   🏁 *Destino:* {v.get('nombre_destino') or v.get('lugar_destino') or 'Destino'}"
                    for i, v in enumerate(viajes_opciones)
                ])
                bot_reply = f"⚠️ Opción no válida. Por favor selecciona un número del 1 al {len(viajes_opciones)}:\n\n{opciones_texto}"
        else:
            # Mandó texto distinto a un número, limpiar contexto y continuar
            await chat_repo.delete_contexto(clean_phone)

    elif ctx and ctx.get("estado") == "VIAJE_SELECCIONADO":
        viajes_opciones = ctx.get("viajes_opciones") or []
        if viajes_opciones:
            sel_item = viajes_opciones[0]
            sel_pid = str(sel_item.get("pedido") if isinstance(sel_item, dict) else sel_item or "").strip()
            if sel_pid:
                refreshed = next((p for p in prefetched_by_phone if str(p.get("pedido") or "").strip() == sel_pid), None)
                active_pedido = refreshed or (sel_item if isinstance(sel_item, dict) else await pedido_repo.get_by_pedido(sel_pid))
                msg.pedido_id = sel_pid
                # Renovar TTL para mantener el viaje activo durante el seguimiento de esta conversación
                await chat_repo.set_contexto(clean_phone, "VIAJE_SELECCIONADO", [active_pedido] if active_pedido else [{"pedido": sel_pid}], ttl_minutes=15)

    # 3. Resolución de pedidos del chofer (reutilizando búsqueda ya hecha en paralelo en 1B)
    pedidos_chofer = prefetched_by_phone
    pedidos_activos = [p for p in prefetched_by_phone if not es_pedido_finalizado_dict(p)]
    pedidos_finalizados = [p for p in prefetched_by_phone if es_pedido_finalizado_dict(p)]

    # Si vino un pedido_id explícito en el payload (primero buscar en prefetched_by_phone para 0ms extra)
    if not active_pedido and msg.pedido_id:
        pid_target = str(msg.pedido_id).strip()
        candidato = next((p for p in prefetched_by_phone if str(p.get("pedido") or "").strip() == pid_target), None)
        if not candidato:
            candidato = await pedido_repo.get_by_pedido(msg.pedido_id)
        if candidato:
            if not es_pedido_finalizado_dict(candidato):
                active_pedido = candidato
            else:
                # El candidato está finalizado: verificar si el chofer tiene viaje activo en seguimiento
                if len(pedidos_activos) == 1:
                    # DESAMBIGUACIÓN INTELIGENTE: Si el chofer tiene 1 viaje activo, asociarlo al ACTIVO
                    active_pedido = pedidos_activos[0]
                    msg.pedido_id = active_pedido.get("pedido")
                    print(f"[Chatbot] Pedido #{candidato.get('pedido')} está finalizado. Conductor {clean_phone} tiene viaje activo #{msg.pedido_id} en seguimiento. Reasociando al ACTIVO.")
                elif len(pedidos_activos) > 1:
                    active_pedido = None  # Se solicitará selección entre los activos
                else:
                    active_pedido = candidato

    # 3B. Antes de mostrar menú multi-viaje: detectar notas de voz, solicitud de gestor/ayuda o frustración
    if not bot_reply and not msg.albaran_url and (pedidos_activos or active_pedido):
        es_nota_voz = ("nota de voz" in raw_text) or (".ogg" in raw_text) or ("🎙" in (msg.texto or ""))
        if es_nota_voz:
            is_escalado_humano = True
            escalado_motivo = "nota_de_voz"
            pause_bot(clean_phone)
            await chat_repo.delete_contexto(clean_phone)
            bot_reply = (
                "🎙️ Hemos recibido tu nota de voz. Se la pasamos ahora mismo a un gestor de Tráfico "
                "para que la escuche y te responda personalmente."
            )
            log_detail = f"Chofer envió nota de voz ({clean_phone}). Bot pausado y escalado a Tráfico."
        else:
            det_pre = detectar_confusion_o_escalado_chofer(msg.texto)
            if det_pre.get("tipo") in ("solicita_humano", "otro_idioma"):
                is_escalado_humano = True
                escalado_motivo = det_pre.get("idioma") or det_pre.get("tipo")
                pause_bot(clean_phone)
                await chat_repo.delete_contexto(clean_phone)
                if det_pre.get("tipo") == "otro_idioma":
                    bot_reply = (
                        "OK 👍 Transferring your chat to our Traffic team.\n"
                        "Pasamos tu mensaje ahora mismo a un gestor de Tráfico para atenderte personalmente."
                    )
                else:
                    bot_reply = (
                        "Entendido 👍 Le paso tu mensaje ahora mismo a un gestor de Tráfico para que te atienda personalmente."
                    )
                log_detail = f"Escalado directo a gestor ({escalado_motivo}): '{msg.texto.strip()[:80]}'"

    # Si aún no tenemos active_pedido pero tenemos teléfono
    if not active_pedido and clean_phone and not bot_reply:
        if len(pedidos_activos) == 1:
            active_pedido = pedidos_activos[0]
            msg.pedido_id = active_pedido.get("pedido")
        elif len(pedidos_activos) >= 2 and not human_mode:
            # Multi-viaje activo: el conductor debe elegir cuál desea gestionar (NUNCA interrumpir si el bot está pausado)
            await chat_repo.set_contexto(clean_phone, "SELECCION_VIAJE", pedidos_activos, ttl_minutes=10)
            opciones_msg = "\n".join([
                f"{i+1}️⃣ Pedido *#{p.get('pedido')}* ({p.get('remolque') or 'S/R'}):\n   📍 *Origen:* {p.get('lugar_origen') or p.get('cargador') or 'Origen'}\n   🏁 *Destino:* {p.get('nombre_destino') or p.get('lugar_destino') or 'Destino'}"
                for i, p in enumerate(pedidos_activos)
            ])
            bot_reply = (
                f"🚚 *TIENES {len(pedidos_activos)} VIAJES ACTIVOS EN SEGUIMIENTO*\n\n"
                f"Por favor responde con el número del viaje que deseas actualizar:\n\n"
                f"{opciones_msg}\n\n"
                f"⏱️ _Tienes 10 minutos para responder antes de que expire la selección._"
            )
            log_detail = f"Bot solicitó selección entre {len(pedidos_activos)} viajes activos a {clean_phone}."
        elif len(pedidos_activos) == 0 and pedidos_finalizados:
            # Todos los viajes de este conductor están finalizados
            active_pedido = pedidos_finalizados[0]
            msg.pedido_id = active_pedido.get("pedido")

    # Si aún no se encontró, verificar matrícula o número de pedido en el texto
    if not active_pedido and not bot_reply:
        plate_match = re.search(r"\b([0-9]{4}\s*[-]?\s*[A-Z]{3})\b", msg.texto.upper())
        num_match = re.search(r"\b(28[0-9]{6}|38[0-9]{6}|[0-9]{7,8})\b", msg.texto)
        searched_term = None
        if plate_match:
            searched_term = plate_match.group(1).replace(" ", "").replace("-", "")
        elif num_match:
            searched_term = num_match.group(1)

        if searched_term:
            found_by_term = await pedido_repo.search_pedidos(searched_term, limit=1)
            if found_by_term:
                active_pedido = found_by_term[0]
                msg.pedido_id = active_pedido.get("pedido")
                if not active_pedido.get("telefono") and clean_phone:
                    await pedido_repo.update_pedido(msg.pedido_id, {"telefono": clean_phone})

    # Bloqueo estricto: Si NO hay viaje activo asociado, impedir confirmaciones falsas (#N/D)
    # y EVITAR SPAM en chats personales / sin pedido activo (nunca responder a mensajes casuales sin viaje).
    if not active_pedido and not bot_reply:
        last_no_trip_ts = _NO_ACTIVE_ORDER_NOTIFIED_AT.get(clean_phone, 0.0)
        puede_avisar_sin_viaje = (_time.time() - last_no_trip_ts) >= 7200  # Máx. 1 aviso cada 2 horas
        if msg.albaran_url:
            bot_reply = "⚠️ Hemos recibido tu documento, pero este número no tiene ningún viaje activo asignado para asociarlo.\nPor favor escribe tu *número de pedido* o *matrícula*."
            _NO_ACTIVE_ORDER_NOTIFIED_AT[clean_phone] = _time.time()
        elif searched_term:
            bot_reply = f"⚠️ No encontramos ningún viaje activo con la matrícula o referencia *{searched_term}*.\nPor favor verifica los datos o contacta con el equipo de Tráfico."
            _NO_ACTIVE_ORDER_NOTIFIED_AT[clean_phone] = _time.time()
        elif raw_text in ["hola", "buenas", "buenos dias", "buenos días", "buenas tardes", "menu", "menú", "ayuda"] and puede_avisar_sin_viaje:
            bot_reply = "¡Hola! No encontramos ningún viaje activo asociado a este número de teléfono.\nSi eres conductor de OrderFlow, indícanos tu *matrícula* o *número de pedido* para consultar tu viaje."
            _NO_ACTIVE_ORDER_NOTIFIED_AT[clean_phone] = _time.time()
        else:
            # Silencio limpio: no spammear chats sin viaje activo ni conversaciones personales
            bot_reply = ""
        log_detail = f"Mensaje recibido de número sin viaje activo ({clean_phone}): '{msg.texto}'"

    # Datos auxiliares para las respuestas
    ped_num = active_pedido.get("pedido") if active_pedido else (msg.pedido_id or "N/D")
    ped_orig = (active_pedido.get("lugar_origen") or active_pedido.get("cargador") or "Origen Asignado") if active_pedido else "Origen"
    ped_dest = (active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") or "Destino Asignado") if active_pedido else "Destino"
    ped_slot = (active_pedido.get("periodo_descarga_tms") or active_pedido.get("hora_entrega_drive") or "Según Ventana Cita") if active_pedido else "Cita Pactada"
    ped_remolque = (active_pedido.get("remolque") or active_pedido.get("matricula_tms") or "N/D") if active_pedido else "N/D"

    # 4. Motor de Decisión del Chatbot (solo si hay viaje activo y bot_reply no fue generado previamente)
    if not bot_reply and active_pedido:
        # FASE 3: FOTOS DE ALBARANES (POD) — Queda 'En seguimiento' + 'Descargado' + 'Recibido' hasta aprobación del gestor
        if msg.albaran_url:
            new_status = "En seguimiento"
            bot_reply = f"📄 ¡Albarán recibido para tu viaje *#{ped_num}*! Queda pendiente de revisión por el equipo de Tráfico para completar el cierre. ¡Muchas gracias!"
            log_detail = f"Chofer subió albarán/POD para viaje #{ped_num} (pendiente de revisión del gestor)"
            hora_ahora = ahora_operativa_madrid().strftime("%H:%M")
            update_dict["tiene_albaran"] = True
            update_dict["estado_albaran"] = "Recibido"
            update_dict["estado_pedido"] = "Descargado"
            update_dict["estado_transporte"] = "En destino"
            update_dict["estado_event_management"] = "Fin de descarga"
            update_dict["albaran_documento_url"] = msg.albaran_url
            update_dict["fecha_recepcion_albaran"] = datetime.now(timezone.utc).isoformat()
            
            ventana_ped = (
                (active_pedido.get("periodo_descarga_tms") if active_pedido else None) or
                (active_pedido.get("hora_entrega_drive") if active_pedido else None) or
                (active_pedido.get("ventana_descarga_texto") if active_pedido else None) or
                ""
            )
            fecha_pactada_ped = (
                (active_pedido.get("fecha_descarga_tms") if active_pedido else None) or
                (active_pedido.get("fecha_entrega_drive") if active_pedido else None) or
                (active_pedido.get("fecha_descarga") if active_pedido else None) or
                (active_pedido.get("fecha_base") if active_pedido else None)
            )
            update_dict["cumplimiento_horario"] = evaluar_cumplimiento_descarga(
                ventana_ped, 
                hora_ahora,
                fecha_pactada=fecha_pactada_ped,
                fecha_descarga=iso_ahora[:10]
            )

        else:
            # DETECCIÓN DE CONFUSIÓN, OTRO IDIOMA O SOLICITUD DE GESTOR (2 pasos + anti-bucle)
            # En OLLAMA_ONLY_MODE solo escalamos solicitud explícita de humano/otro idioma;
            # la confusión normal la resuelve Ollama de forma natural y fluida.
            ya_confundido = bool(ctx and ctx.get("estado") == "CONFUSION_NIVEL_1")
            det_conf = detectar_confusion_o_escalado_chofer(msg.texto)
            tipo_conf = det_conf.get("tipo")
            ollama_only_activo = bool(is_ollama_configured() and config.OLLAMA_ONLY_MODE)

            if tipo_conf == "solicita_humano" or tipo_conf == "otro_idioma" or (not ollama_only_activo and tipo_conf == "confusion" and ya_confundido):
                is_escalado_humano = True
                escalado_motivo = det_conf.get("idioma") or tipo_conf
                pause_bot(clean_phone)
                await chat_repo.delete_contexto(clean_phone)
                if tipo_conf == "otro_idioma":
                    idioma_det = det_conf.get("idioma") or "otro idioma"
                    bot_reply = (
                        "OK 👍 Transferring your chat to our Traffic team.\n"
                        "Pasamos tu mensaje ahora mismo a un gestor de Tráfico para atenderte personalmente."
                    )
                    log_detail = f"Chofer escribió en {idioma_det} ('{msg.texto.strip()[:80]}'). Bot pausado y escalado a gestor."
                else:
                    bot_reply = (
                        "Entendido 👍 Le paso tu mensaje ahora mismo a un gestor de Tráfico para que te atienda personalmente."
                    )
                    log_detail = f"Chofer no entendió o pidió gestor ('{msg.texto.strip()[:80]}'). Bot pausado y escalado a Tráfico."
                if active_pedido:
                    update_dict["comentario"] = f"[Chatbot -> Gestor] {log_detail}"
            elif not ollama_only_activo and tipo_conf == "confusion":
                if clean_phone:
                    await chat_repo.set_contexto(
                        clean_phone,
                        "CONFUSION_NIVEL_1",
                        [active_pedido] if active_pedido else [],
                        ttl_minutes=15,
                    )
                if active_pedido:
                    bot_reply = (
                        f"Hola 👋 Te escribimos de Tráfico de OrderFlow por tu viaje *#{ped_num}* ({ped_orig} ➔ {ped_dest}).\n"
                        f"Cuéntanos simplemente cómo vas (por ejemplo si ya cargaste, vas en ruta o ya descargaste) y nosotros te actualizamos el estado al momento.\n"
                        f"Si prefieres hablar directamente con un gestor, responde *GESTOR*."
                    )
                else:
                    bot_reply = (
                        "Hola 👋 Somos el equipo de Tráfico de OrderFlow. Si llevas un viaje con nosotros, pásanos tu *matrícula* o *nº de pedido*.\n"
                        "Si prefieres hablar con una persona, responde *GESTOR*."
                    )
                log_detail = f"Chofer mostró confusión ('{msg.texto.strip()[:80]}'). Explicación clara enviada (Nivel 1)."

            # CEREBRO PRINCIPAL OLLAMA (REEMPLAZA AL BOT BÁSICO CUANDO ESTÁ ACTIVO)
            # Atiende cualquier mensaje de texto (corto o largo) con contexto real del viaje e historial.
            # En OLLAMA_ONLY_MODE=true nunca cae a menús robóticos antiguos: si Ollama falla, pausa limpio para el gestor.
            if not bot_reply and active_pedido and is_ollama_configured() and (ollama_only_activo or not raw_text.isdigit()):
                hist_ollama = []
                try:
                    if clean_phone:
                        msgs_prev = await chat_repo.get_messages_by_phone(clean_phone)
                        hist_ollama = msgs_prev[-6:] if msgs_prev else []
                        hist_estres = msgs_prev[-8:] if msgs_prev else []
                except Exception:
                    hist_ollama = []
                ollama_res = await interpretar_mensaje_chofer_piloto_ia(
                    msg.texto, active_pedido, historial_chat=hist_ollama
                )
                if isinstance(ollama_res, dict) and ollama_res.get("llm_stress"):
                    llm_stress_detected = ollama_res.get("llm_stress")
                if (
                    ollama_res.get("matched")
                    and str(ollama_res.get("motor_ia") or "").startswith("ollama:")
                    and ollama_res.get("intent") != "GUIAR_SIGUIENTE_PASO"
                ):
                    if ollama_res.get("escalar_humano"):
                        is_escalado_humano = True
                        escalado_motivo = "ollama_escalado_humano"
                        pause_bot(clean_phone)
                        await chat_repo.delete_contexto(clean_phone)
                    if ollama_res.get("new_status"):
                        new_status = ollama_res["new_status"]
                    if ollama_res.get("update_fields"):
                        update_dict.update(ollama_res["update_fields"])
                    if ollama_res.get("intent") == "RETRASO":
                        is_incidencia = True
                    log_detail = ollama_res.get("log_detail") or log_detail
                    bot_reply = str(ollama_res.get("reply_text") or "").strip()
                elif ollama_only_activo:
                    # Modo Solo Ollama: no disparar el bot antiguo robótico; silenciar y dejar al gestor humano
                    log_detail = f"[OLLAMA_ONLY_MODE] Ollama no devolvió respuesta estructurada para #{ped_num}; silenciado para evitar fricción."
                    bot_reply = ""

            # Si OLLAMA_ONLY_MODE está activo, bloquear por completo el árbol del bot antiguo de abajo
            if ollama_only_activo:
                pass
            else:
                pass

            # FASE 4: PARSEO DE RETRASOS CON TIEMPO EXPLÍCITO (respaldo si Ollama no respondió)
            minutos_retraso = None if (bot_reply or ollama_only_activo) else parsear_minutos_retraso(msg.texto)

            # RECLAMACIONES, RECHAZOS Y ROTURAS DE MERCANCÍA
            palabras_reclamacion = [
                "reclamacion", "reclamación", "rechazo", "rechazado", "rechazan",
                "rotura", "roturas", "daño", "dañado", "dañada", "daños",
                "palet roto", "palé roto", "palets rotos", "palet volcado",
                "sobrante", "sobrantes", "falta", "faltante", "faltan cajas",
                "mercancia dañada", "mercancía dañada"
            ]
            es_reclamacion = any(re.search(rf"\b{re.escape(w)}\b", raw_text) for w in palabras_reclamacion)

            status_actual = str(active_pedido.get("estado", "")).lower().strip() if active_pedido else ""
            es_pedido_por_confirmar = status_actual in ["pendiente", "disponible", "sin asignar", "", "asignado"]

            palabras_afirmativas = [
                "confirmo", "confirmar", "confirmado", "confirmo pedido", "ok", "okay", "oka", "vale", 
                "si", "sí", "sip", "listo", "recibido", "entendido", "de acuerdo", "enterado", "perfecto", "gracias", "copiado"
            ]
            es_accion_ruta = (
                raw_text in ["1", "2", "3", "4", "5", "6", "carga", "cargando", "ruta", "descarga", "retraso", "datos", "matricula", "matrícula", "remolque"]
                or any(k in raw_text for k in [
                    "en ruta", "cargando", "cargado", "cargue", "cargué", "cargar",
                    "descargado", "descargando", "descargue", "descargué", "descargar",
                    "ya sali", "ya salí", "ya he cargado", "ya he descargado",
                    "en muelle", "en el cliente", "en destino", "llegue", "llegué",
                    "entregado", "entregue", "entregué", "camion vacio", "camión vacío"
                ])
            )
            es_afirmativo = (not es_accion_ruta) and (
                any(re.search(rf"\b{re.escape(w)}\b", raw_text) for w in palabras_afirmativas) 
                or any(emoji in raw_text for emoji in ["👍", "👌", "✅", "🤝"])
            )

            # FASE 0: VERIFICAR RECHAZO DE VIAJE (CASO D)
            es_rechazo_directo = any(f in raw_text for f in [
                "no es mi viaje", "ese no es mi viaje", "este no es mi viaje",
                "no es mi pedido", "ese no es mi pedido", "este no es mi pedido",
                "no llevo ese viaje", "yo no llevo ese viaje", "no llevo ese pedido", "yo no llevo ese pedido",
                "no me corresponde", "ese viaje no me corresponde", "este viaje no me corresponde",
                "no soy ese chofer", "yo no soy ese chofer", "chofer equivocado", "conductor equivocado",
                "rechazo el viaje", "rechazo este viaje", "rechazar viaje"
            ]) or (raw_text in ["no", "nop", "negativo"] and status_actual in ["pendiente", "sin asignar", "disponible"])

            # FASE 0.05: RESPUESTAS DE PUNTUALIDAD ("llego", "sí llego", "en hora", "sin retraso") Y DEMORA ("no llego", "voy tarde")
            es_no_llega_a_tiempo = (not es_rechazo_directo) and any(
                k in raw_text for k in [
                    "no llego", "no llegare", "no llegaré", "no me da tiempo",
                    "voy tarde", "llegare tarde", "llegaré tarde", "voy con retraso",
                    "voy justo", "voy justito", "muy justo", "se me hizo tarde", "llegando tarde",
                ]
            )
            es_sin_retraso = (not es_rechazo_directo) and (not es_no_llega_a_tiempo) and (
                (raw_text in ["no", "nop", "negativo"] and status_actual not in ["pendiente", "sin asignar", "disponible"])
                or raw_text in ["llego", "si llego", "sí llego", "a tiempo", "en hora", "puntual", "de sobra", "sobrado"]
                or any(re.search(rf"\b{re.escape(w)}\b", raw_text) for w in [
                    "sin retraso", "sin retrasos", "en hora", "voy en hora", "vamos en hora",
                    "todo bien", "todo en orden", "no llevo retraso", "no hay retraso",
                    "sin problema", "sin problemas", "llego a tiempo", "llego bien",
                    "llego puntual", "llego sobrado", "si llego", "sí llego", "voy bien de tiempo",
                ])
            ) and not any(k in raw_text for k in ["min", "minuto", "minutos", "hora", "horas", "atasco", "averia", "avería", "accidente", "pinchazo", "retraso", "demora"])

            # FASE 0.1: VERIFICAR REPORTE DE MATRÍCULA / REMOLQUE INCORRECTO
            es_matricula_incorrecta = any(f in raw_text for f in [
                "esa no es mi matricula", "esa no es mi matrícula", "no es mi matricula", "no es mi matrícula",
                "esa no es mi placa", "no es mi placa", "matricula incorrecta", "matrícula incorrecta",
                "cambie de camion", "cambié de camión", "cambie de tractora", "cambié de tractora"
            ])
            es_remolque_incorrecto = any(f in raw_text for f in [
                "ese no es mi remolque", "no es mi remolque", "remolque incorrecto",
                "cambie de remolque", "cambié de remolque", "cambie de plataforma", "cambié de plataforma"
            ])

            es_ya_termine_generico = (
                raw_text in ["ya termine", "ya terminé", "termine", "terminé", "ya acabe", "ya acabé", "acabe", "acabé", "ya esta", "ya está", "todo listo", "listo ya"]
                or any(k in raw_text for k in ["ya termine", "ya terminé", "ya acabe", "ya acabé", "acabo de terminar"])
            ) and not any(n in raw_text for n in ["no ", "todavia no", "todavía no", "aun no", "aún no"])

            es_termine_descarga_ctx = False
            es_termine_carga_ctx = False
            if es_ya_termine_generico and active_pedido and not bot_reply:
                ultimo_out_low = ""
                try:
                    hist_m = await chat_repo.get_messages_by_phone(clean_phone)
                    salidas_m = [m for m in (hist_m or []) if m.get("direccion") == "salida"]
                    if salidas_m:
                        ultimo_out_low = str(salidas_m[-1].get("texto") or "").lower()
                except Exception:
                    ultimo_out_low = ""

                if (
                    "descarg" in ultimo_out_low
                    or "albar" in ultimo_out_low
                    or "cerr" in ultimo_out_low
                    or bool(active_pedido.get("carga_confirmada_top"))
                    or status_actual in ["pedido cargado", "seguimiento 2", "en destino", "descargando"]
                ):
                    es_termine_descarga_ctx = True
                else:
                    es_termine_carga_ctx = True

            # FLUJO CASO D: RECHAZO DE VIAJE
            if bot_reply or ollama_only_activo:
                pass
            elif es_rechazo_directo:
                is_incidencia = True
                is_rechazo_chofer = True
                update_dict["alerta"] = "🚨 Chofer indica: Viaje no le corresponde"
                update_dict["alerta2"] = True
                update_dict["comentario"] = f"[Alerta Urgente] El chofer ({clean_phone}) indicó que el viaje #{ped_num} NO le corresponde."
                bot_reply = f"⚠️ Anotado. Avisamos a Tráfico de que no llevas el viaje #{ped_num}."
                log_detail = f"Chofer indicó que el viaje #{ped_num} no le corresponde."

            # FLUJO NO LLEGA A TIEMPO / VA TARDE O JUSTO (Pregunta ETA y motivo)
            elif es_no_llega_a_tiempo:
                is_incidencia = True
                update_dict["alerta"] = f"[Aviso demora] Chofer indica: {msg.texto.strip()[:100]}"
                update_dict["alerta2"] = True
                update_dict["comentario"] = f"[Chatbot Demora] Chofer avisa que no llega a tiempo / va justo: {msg.texto.strip()}"
                if active_pedido and clean_phone:
                    await chat_repo.set_contexto(clean_phone, "ESPERANDO_MOTIVO_RETRASO", [active_pedido], ttl_minutes=15)
                bot_reply = (
                    f"Gracias por avisarnos con tiempo 👍 Para informar al cliente sobre el viaje *#{ped_num}*, "
                    f"¿a qué hora aproximada estimas llegar y cuál es el motivo de la demora?"
                )
                log_detail = f"Chofer avisó que no llega a tiempo / va justo para #{ped_num}: '{msg.texto.strip()}'"

            # FLUJO SIN RETRASO / EN HORA / LLEGA A TIEMPO
            elif es_sin_retraso:
                update_dict["comentario"] = f"[Chatbot] Chofer confirma que llega a tiempo / en hora: {msg.texto.strip()}"
                bot_reply = f"¡Genial, gracias por confirmar! 👍 Ya anotamos que llegas a tiempo con el viaje *#{ped_num}*. ¡Buen viaje!"
                log_detail = f"Chofer confirmó puntualidad / en hora para #{ped_num}: '{msg.texto.strip()}'"

            # FLUJO MATRÍCULA INCORRECTA DIRECTA (CASOS A y B)
            elif es_matricula_incorrecta:
                plate_match_dir = re.search(r"\b([0-9]{4}\s*[-]?\s*[A-Z]{3})\b", msg.texto.upper())
                if plate_match_dir:
                    nueva_mat = plate_match_dir.group(1).replace(" ", "").replace("-", "")
                    mat_ant = (active_pedido.get("matricula_tms") or active_pedido.get("matricula") or active_pedido.get("tractora") or "S/D") if active_pedido else "S/D"
                    update_dict["matricula_tms"] = nueva_mat
                    update_dict["matricula"] = nueva_mat
                    update_dict["comentario"] = f"[Chatbot] Chofer actualizó matrícula de {mat_ant} a {nueva_mat}"
                    campo_modificado = "matricula"
                    valor_anterior = mat_ant
                    valor_nuevo = nueva_mat
                    bot_reply = f"✓ Matrícula actualizada a *{nueva_mat}* para viaje #{ped_num}.{MENU_OPERATIVO_CHATBOT}"
                    log_detail = f"Chofer actualizó matrícula a {nueva_mat} para #{ped_num}."
                else:
                    if active_pedido:
                        await chat_repo.set_contexto(clean_phone, "ESPERANDO_NUEVA_MATRICULA", [active_pedido], ttl_minutes=15)
                    bot_reply = "Indícame tu matrícula correcta (ejemplo: 1234BBB):"
                    log_detail = f"Chofer reportó matrícula incorrecta para #{ped_num}."

            # FLUJO REMOLQUE INCORRECTO DIRECTO (CASO C)
            elif es_remolque_incorrecto:
                rem_match_dir = re.search(r"\b(R\s*[-]?\s*[0-9]{4}\s*[-]?\s*[A-Z]{3})\b", msg.texto.upper())
                if rem_match_dir:
                    nuevo_rem = rem_match_dir.group(1).replace(" ", "").replace("-", "")
                    rem_ant = (active_pedido.get("remolque") or "S/D") if active_pedido else "S/D"
                    update_dict["remolque"] = nuevo_rem
                    update_dict["comentario"] = f"[Chatbot] Chofer actualizó remolque de {rem_ant} a {nuevo_rem}"
                    campo_modificado = "remolque"
                    valor_anterior = rem_ant
                    valor_nuevo = nuevo_rem
                    bot_reply = f"✓ Remolque actualizado a *{nuevo_rem}* para viaje #{ped_num}.{MENU_OPERATIVO_CHATBOT}"
                    log_detail = f"Chofer actualizó remolque a {nuevo_rem} para #{ped_num}."
                else:
                    if active_pedido:
                        await chat_repo.set_contexto(clean_phone, "ESPERANDO_NUEVO_REMOLQUE", [active_pedido], ttl_minutes=15)
                    bot_reply = "Indícame tu remolque correcto (ejemplo: R1234BBB):"
                    log_detail = f"Chofer reportó remolque incorrecto para #{ped_num}."

            # FLUJO RECLAMACIÓN DIRECTA
            elif es_reclamacion:
                is_incidencia = True
                new_status = "Incidencia en carga"
                motivo_rec = msg.texto.strip()
                update_dict["alerta2"] = True
                update_dict["alerta"] = f"[Reclamación] {motivo_rec[:100]}"
                update_dict["comentario"] = f"[Chatbot Reclamación] {motivo_rec}"
                bot_reply = "🚨 Reclamación registrada. Avisamos a Tráfico.\n📸 Envía fotos de la mercancía dañada y del albarán/CMR con reservas firmadas."
                log_detail = f"Chofer reportó reclamación/daño para #{ped_num}: '{motivo_rec}'"

            # FLUJO RETRASO CON MINUTOS PARSEADOS DIRECTOS
            elif minutos_retraso is not None:
                is_incidencia = True
                delay_mins = minutos_retraso
                new_status = "Incidencia en carga"
                now_dt = ahora_operativa_madrid()
                nuevo_eta_dt = now_dt + timedelta(minutes=minutos_retraso)
                nuevo_eta_str = nuevo_eta_dt.strftime("%H:%M")
                
                bot_reply = f"⚠️ Retraso de {minutos_retraso} min registrado para #{ped_num} (ETA: {nuevo_eta_str}). Avisamos a Tráfico.{MENU_OPERATIVO_CHATBOT}"
                log_detail = f"Chofer reportó retraso de {minutos_retraso} min. Nuevo ETA: {nuevo_eta_str}"
                update_dict["eta_estimada"] = nuevo_eta_str
                update_dict["alerta2"] = True
                update_dict["alerta"] = f"[Retraso] Chofer reportó demora de {minutos_retraso} min"
                update_dict["comentario"] = f"[Chatbot] Demora reportada: {minutos_retraso} min"

            # FLUJO A: Confirmación del viaje (Requiere confirmación afirmativa explícita)
            elif es_afirmativo:
                # REGLA ESTRICTA DE OPERACIONES:
                # Solo y únicamente si Tráfico envió el mensaje para que el chofer acepte el pedido,
                # se puede hacer el cambio o la función de aceptar el pedido.
                trafico_solicito_aceptacion = False
                if ctx and ctx.get("estado") == "ESPERANDO_CONFIRMACION_DESPACHO":
                    trafico_solicito_aceptacion = True
                elif "confirmo pedido" in raw_text:
                    # El chofer respondió con el comando estricto de la plantilla oficial de despacho
                    trafico_solicito_aceptacion = True
                else:
                    try:
                        msgs_hist = await chat_repo.get_messages_by_phone(clean_phone)
                        for m in reversed(msgs_hist[-20:]):
                            if m.get("direccion") == "salida":
                                t_sal = (m.get("texto") or "").lower()
                                m_ped = str(m.get("pedido_id") or "")
                                if (not m_ped or m_ped == str(ped_num)) and any(k in t_sal for k in [
                                    "confirmo pedido", "asignación de viaje", "asignacion de viaje",
                                    "confirmar tu asignación", "confirmar su asignación", "confirme recepción",
                                    "confirmación de asignación"
                                ]):
                                    trafico_solicito_aceptacion = True
                                    break
                    except Exception as e_hist:
                        print(f"[Chatbot] Error comprobando mensajes de salida: {e_hist}")

                if not es_pedido_por_confirmar and (
                    "finaliz" in status_actual or "cerrad" in status_actual
                ):
                    bot_reply = f"🏁 Viaje #{ped_num} ya se encuentra *Finalizado* y cerrado. ¡Gracias!"
                    log_detail = f"Chofer envió confirmación sobre viaje #{ped_num} ya finalizado."
                elif not es_pedido_por_confirmar and status_actual in ["confirmado", "pedido cargado", "seguimiento 2", "incidencia en carga"]:
                    bot_reply = (
                        f"👍 Viaje #{ped_num} ({status_actual.capitalize()}).\n"
                        f"📲 Usa TMS Drive.{MENU_OPERATIVO_CHATBOT}"
                    )
                    log_detail = f"Chofer envió confirmación sobre viaje #{ped_num} ya activo."
                elif not trafico_solicito_aceptacion:
                    # Bloqueo: Tráfico no ha solicitado la aceptación de este viaje
                    bot_reply = (
                        f"👍 Mensaje recibido para viaje #{ped_num} ({status_actual.capitalize() or 'En gestión'}).\n"
                        f"📲 Usa TMS Drive.{MENU_OPERATIVO_CHATBOT}"
                    )
                    log_detail = f"Chofer envió '{msg.texto}', pero Tráfico no ha solicitado aceptación para #{ped_num}. Estado no modificado."
                else:
                    new_status = "Confirmado"
                    if ctx and ctx.get("estado") == "ESPERANDO_CONFIRMACION_DESPACHO":
                        await chat_repo.delete_contexto(clean_phone)
                    bot_reply = (
                        f"¡Gracias por confirmar! ✅ Ya dejamos confirmado tu viaje *#{ped_num}* ({ped_orig} ➔ {ped_dest}, cita {ped_slot}).\n"
                        f"Avísanos por aquí en cuanto cargues o si necesitas algo."
                    )
                    log_detail = f"Chofer confirmó viaje #{ped_num} vía WhatsApp."

            # FLUJO B: Consulta de viaje (Matrícula sola, "mi viaje", "donde voy", "¿cuál es mi destino?", "cita")
            elif (
                (searched_term and not es_accion_ruta and not raw_text.startswith("5"))
                or (
                    not es_accion_ruta
                    and any(k in raw_text for k in ["mi viaje", "donde voy", "dónde voy", "cual es mi destino", "cuál es mi destino", "a que hora", "a qué hora", "cita", "horario"])
                )
            ):
                if active_pedido:
                    bot_reply = (
                        f"📦 Viaje #{ped_num} ({ped_remolque}):\n"
                        f"📍 {ped_orig} ➔ 🏁 {ped_dest}\n"
                        f"⏰ Cita: {ped_slot} | Ref: {active_pedido.get('referencia') or 'S/R'}\n"
                        f"📲 Usa TMS Drive."
                    )
                    log_detail = f"Chofer consultó información de viaje #{ped_num}."
                else:
                    bot_reply = "⚠️ No encontramos viaje activo para tu teléfono o matrícula. Indica tu matrícula o número de pedido."

            # FLUJO EN MUELLE / LLEGADA A DESTINO (Evaluar ANTES de Carga para evitar que 'carga' secuestre 'descargando')
            elif (
                any(k in raw_text for k in [
                    "en muelle", "estoy en el cliente", "llegue al cliente", "llegué al cliente",
                    "estoy en destino", "llegue a destino", "llegué a destino", "ya estoy en destino",
                    "esperando muelle", "en puerta", "me dieron muelle", "atracado en muelle",
                    "descargando", "empezando a descargar", "empece a descargar", "empecé a descargar"
                ])
                and not any(fin in raw_text for fin in [
                    "ya descargue", "ya descargué", "ya he descargado", "termine de descargar",
                    "terminé de descargar", "terminado de descargar", "fin descarga",
                    "descarga finalizada", "pedido entregado", "todo entregado", "camion vacio", "camión vacío"
                ])
            ):
                update_dict["carga_confirmada_top"] = True
                update_dict["contraste_descarga"] = "Contrastada"
                update_dict["estado_pedido"] = "En destino"
                update_dict["estado_transporte"] = "En destino"
                update_dict["estado_event_management"] = "Llegada al lugar de descarga"
                update_dict["hora_llegada_muelle"] = hora_ahora
                update_dict["comentario"] = f"[Piloto IA] Chofer reportó en destino / descargando: {msg.texto.strip()}"
                bot_reply = f"¡Gracias por avisarnos! 🚛 Ya anotamos tu llegada a *{ped_dest}* (#{ped_num}). Cuando termines la descarga, avísanos o mándanos por aquí la foto del albarán."
                log_detail = f"Chofer reportó llegada a muelle / descargando en {ped_dest} para #{ped_num}."

            # FLUJO FINALIZACIÓN / DESCARGA COMPLETADA (Evaluar ANTES de Carga)
            elif (
                es_termine_descarga_ctx
                or raw_text in ["5", "descarga", "descargado", "entregado", "entregue", "entregué"] 
                or raw_text.startswith("5 ") or raw_text.startswith("5.") or raw_text.startswith("5-")
                or any(k in raw_text for k in [
                    "descargue", "descargué", "ya descargue", "ya descargué", "ya he descargado",
                    "termine de descargar", "terminé de descargar", "terminado de descargar",
                    "fin descarga", "descarga finalizada", "pedido entregado", "todo entregado",
                    "camion vacio", "camión vacío", "ya vacie", "ya vacié"
                ])
            ):
                new_status = "En seguimiento"
                update_dict["estado_pedido"] = "Descargado"
                update_dict["estado_transporte"] = "En destino"
                update_dict["estado_event_management"] = "Fin de descarga"
                bot_reply = f"¡Muchas gracias por avisarnos! ✅ Marcamos tu viaje *#{ped_num}* como *descargado* en {ped_dest}. Mándanos por aquí la foto del albarán sellado para revisión y cierre."
                log_detail = f"Chofer reportó descarga de viaje #{ped_num} vía WhatsApp (pendiente de albarán y validación)."

            # Si Ollama ya respondió (o estamos en OLLAMA_ONLY_MODE), omitir las reglas regex antiguas
            if bot_reply or ollama_only_activo:
                pass

            # FLUJO C0: Chofer en camino al punto de carga / aún sin cargar (evitar falso positivo como 'cargado')
            elif any(k in raw_text for k in [
                "en camino al punto de carga", "camino al punto de carga",
                "en camino a la carga", "camino a la carga",
                "en camino a cargar", "camino a cargar",
                "en camino a origen", "camino a origen",
                "en camino a planta", "camino a planta",
                "voy a cargar", "yendo a cargar", "voy para carga", "voy para la carga",
                "voy hacia carga", "voy hacia la carga", "voy al punto de carga",
                "llegando a carga", "llegando a la carga", "llegando a cargar", "llegando al punto de carga",
                "aun no he carg", "aún no he carg", "todavia no he carg", "todavía no he carg",
                "no he carg", "sin cargar", "esperando carga", "esperando muelle",
                "pendiente de carga", "pendiente de muelle",
            ]):
                update_dict["comentario"] = f"[Chatbot] Chofer en camino a origen / pendiente de carga (#{ped_num}): {msg.texto.strip()}"
                bot_reply = f"👍 ¡Perfecto, anotado! Registramos que aún estás en camino o pendiente de carga para el viaje *#{ped_num}* hacia {ped_dest}. Cuando ya estés cargado y salgas a ruta, respóndenos *YA CARGUÉ*."
                log_detail = f"Chofer reportó estar en camino a carga / sin cargar todavía para #{ped_num}."

            # FLUJO C: Etapas de Ruta — CARGA (con límite de palabra para nunca capturar 'descarga')
            elif (
                es_termine_carga_ctx
                or raw_text in ["1", "carga", "cargando", "cargar", "cargo", "cargó", "cargue", "cargué"] 
                or (
                    not re.search(r"\bdescarg", raw_text)
                    and not any(neg in raw_text for neg in ["punto de carga", "a la carga", "para carga", "sin carga", "no carg", "aun no", "aún no", "todavia no", "todavía no"])
                    and (
                        bool(re.search(r"\b(cargando|cargado|cargue|cargué)\b", raw_text))
                        or any(k in raw_text for k in ["iniciando carga", "empece a cargar", "empecé a cargar", "ya estoy cargando", "cargando mercancia", "en muelle cargando", "cargando camion", "ya cargue", "ya cargué"])
                    )
                )
            ):
                new_status = "Pedido cargado"
                update_dict["carga_confirmada_top"] = True
                update_dict["estado_pedido"] = "Recogido"
                bot_reply = f"¡Gracias por avisarnos! 👍 Ya actualizamos tu viaje *#{ped_num}* como *cargado* en {ped_orig} rumbo a {ped_dest}. ¡Buen viaje y avísanos al llegar a destino!"
                log_detail = f"Chofer reportó inicio de carga vía WhatsApp para #{ped_num}."

            elif (
                raw_text in ["2", "ruta", "viaje", "transito", "tránsito"] 
                or any(k in raw_text for k in ["en ruta", "de ruta", "en camino", "voy de camino", "saliendo de planta", "ya sali", "ya salí", "saliendo a ruta", "en carretera", "en viaje"])
            ):
                new_status = "Seguimiento 2"
                bot_reply = f"¡Gracias por avisar! 🛣️ Ya dejamos actualizado tu viaje *#{ped_num}* como *en ruta* hacia {ped_dest}. ¡Buen viaje!"
                log_detail = f"Chofer reportó en tránsito hacia {ped_dest} vía WhatsApp."

            # FLUJO F: Gestión de Transporte / Corrección de datos (Opción 3 o 6 o comandos directos)
            elif (
                raw_text in ["3", "6", "datos", "gestion", "gestión", "cambiar matricula", "cambiar matrícula", "cambiar remolque", "cambiar telefono", "cambiar teléfono", "transporte", "actualizar"]
                or raw_text.startswith("3 ") or raw_text.startswith("3.") or raw_text.startswith("3-") or raw_text.startswith("3:")
                or raw_text.startswith("6 ") or raw_text.startswith("6.") or raw_text.startswith("6-") or raw_text.startswith("6:")
            ):
                resto_datos = re.sub(r"^[36][\s.:\-]*", "", msg.texto).strip()
                rem_match_direct = re.search(r"\b(R\s*[-]?\s*[0-9]{4}\s*[-]?\s*[A-Z]{3})\b", resto_datos.upper())
                mat_match_direct = re.search(r"\b([0-9]{4}\s*[-]?\s*[A-Z]{3})\b", resto_datos.upper())
                tel_match_direct = re.sub(r"\D", "", resto_datos) if len(re.sub(r"\D", "", resto_datos)) >= 9 else None

                if rem_match_direct:
                    nuevo_rem = rem_match_direct.group(1).replace(" ", "").replace("-", "")
                    rem_ant = (active_pedido.get("remolque") or "S/D") if active_pedido else "S/D"
                    update_dict["remolque"] = nuevo_rem
                    update_dict["comentario"] = f"[Chatbot] Chofer actualizó remolque de {rem_ant} a {nuevo_rem}"
                    campo_modificado = "remolque"
                    valor_anterior = rem_ant
                    valor_nuevo = nuevo_rem
                    bot_reply = f"✓ Remolque actualizado a *{nuevo_rem}* para viaje #{ped_num}.{MENU_OPERATIVO_CHATBOT}"
                    log_detail = f"Chofer actualizó remolque a {nuevo_rem} para #{ped_num}."
                elif mat_match_direct:
                    nueva_mat = mat_match_direct.group(1).replace(" ", "").replace("-", "")
                    mat_ant = (active_pedido.get("matricula_tms") or active_pedido.get("matricula") or active_pedido.get("tractora") or "S/D") if active_pedido else "S/D"
                    update_dict["matricula_tms"] = nueva_mat
                    update_dict["matricula"] = nueva_mat
                    update_dict["comentario"] = f"[Chatbot] Chofer actualizó matrícula de {mat_ant} a {nueva_mat}"
                    campo_modificado = "matricula"
                    valor_anterior = mat_ant
                    valor_nuevo = nueva_mat
                    bot_reply = f"✓ Matrícula actualizada a *{nueva_mat}* para viaje #{ped_num}.{MENU_OPERATIVO_CHATBOT}"
                    log_detail = f"Chofer actualizó matrícula a {nueva_mat} para #{ped_num}."
                elif tel_match_direct:
                    tel_ant = (active_pedido.get("telefono") or "S/D") if active_pedido else "S/D"
                    update_dict["telefono"] = tel_match_direct
                    update_dict["comentario"] = f"[Chatbot] Chofer actualizó teléfono a {tel_match_direct}"
                    campo_modificado = "telefono"
                    valor_anterior = tel_ant
                    valor_nuevo = tel_match_direct
                    bot_reply = f"✓ Teléfono de contacto actualizado a *{tel_match_direct}* para viaje #{ped_num}."
                    log_detail = f"Chofer actualizó teléfono a {tel_match_direct} para #{ped_num}."
                else:
                    if active_pedido:
                        await chat_repo.set_contexto(clean_phone, "ESPERANDO_TIPO_CAMBIO_TRANSPORTE", [active_pedido], ttl_minutes=15)
                        mat_act = active_pedido.get('matricula') or active_pedido.get('tractora') or 'S/D'
                        rem_act = active_pedido.get('remolque') or 'S/D'
                        tel_act = active_pedido.get('telefono') or clean_phone or 'S/D'
                        bot_reply = (
                            f"⚙️ *ACTUALIZAR DATOS DE VIAJE #{ped_num}*\n"
                            f"• Tractora: {mat_act}\n"
                            f"• Remolque: {rem_act}\n"
                            f"• Teléfono: {tel_act}\n\n"
                            f"¿Qué dato no es correcto?\n"
                            f"1️⃣ Matrícula Tractora\n"
                            f"2️⃣ Matrícula Remolque\n"
                            f"3️⃣ Teléfono de Contacto\n"
                            f"4️⃣ Este viaje no me corresponde\n\n"
                            f"💡 O escribe directamente tu matrícula (ej: 1234BBB)."
                        )
                        log_detail = f"Chofer solicitó menú de cambio de datos para #{ped_num}."
                    else:
                        bot_reply = "⚠️ No encontramos ningún viaje activo asociado a este número para actualizar datos."

            # FLUJO D: Incidencia / Retraso (Opción 4 en 2 pasos o con motivo directo)
            elif (
                raw_text in ["4", "retraso", "demora", "incidencia", "averia", "avería", "atasco"] 
                or raw_text.startswith("4 ") or raw_text.startswith("4.") or raw_text.startswith("4-")
                or any(w in raw_text for w in ["incidencia", "averia", "avería", "pinchazo", "atasco", "parado", "accidente", "retenido", "retencion", "retención"])
            ):
                texto_despues_de_4 = re.sub(r"^4[\s.:\-]*", "", msg.texto, flags=re.IGNORECASE).strip()
                if not texto_despues_de_4 or texto_despues_de_4.lower() in ["retraso", "demora", "incidencia", "4"]:
                    # Flujo en 2 pasos: Guardar contexto y preguntar motivo
                    if active_pedido:
                        await chat_repo.set_contexto(clean_phone, "ESPERANDO_MOTIVO_RETRASO", [active_pedido], ttl_minutes=15)
                    bot_reply = "⚠️ ¿Cuál es el retraso o qué te pasó?"
                    log_detail = f"Chofer marcó 4. Bot solicitó motivo de retraso."
                else:
                    # Envió el motivo directamente (ej: '4 pinchazo en rueda')
                    minutos_ret = parsear_minutos_retraso(texto_despues_de_4, strict_context=False)
                    if minutos_ret is not None:
                        delay_mins = minutos_ret
                        now_dt = ahora_operativa_madrid()
                        nuevo_eta_dt = now_dt + timedelta(minutes=minutos_ret)
                        nuevo_eta_str = nuevo_eta_dt.strftime("%H:%M")
                        update_dict["eta_estimada"] = nuevo_eta_str
                        update_dict["alerta"] = f"[Retraso {minutos_ret}m] {texto_despues_de_4[:100]}"
                    else:
                        update_dict["alerta"] = f"[Retraso] {texto_despues_de_4[:120]}"

                    is_incidencia = True
                    new_status = "Incidencia en carga"
                    update_dict["alerta2"] = True
                    update_dict["comentario"] = f"[Chatbot Retraso] {texto_despues_de_4}"
                    bot_reply = f'👍 Anotado: "{texto_despues_de_4}". Avisamos a Tráfico.{MENU_OPERATIVO_CHATBOT}'
                    log_detail = f"Chofer reportó retraso con 4: '{texto_despues_de_4}'"

            # FLUJO NOTA / COMENTARIO (Palabras clave nota u obs)
            elif raw_text.startswith("nota ") or raw_text.startswith("obs "):
                comentario_final_text = msg.texto[5:].strip()
                bot_reply = f'📝 Anotado en #{ped_num}: "{comentario_final_text}".{MENU_OPERATIVO_CHATBOT}'
                log_detail = f"Chofer agregó comentario: '{comentario_final_text}'"

            elif raw_text in ["menu", "menú", "ayuda", "opciones", "comandos"]:
                if active_pedido:
                    bot_reply = (
                        f"📱 *MENÚ OPERATIVO RÁPIDO* #{ped_num}:\n"
                        f"1️⃣ CARGA | 2️⃣ RUTA | 3️⃣ DATOS | 4️⃣ RETRASO | 5️⃣ DESCARGA\n"
                        f"📸 Envía foto de albarán al entregar."
                    )
                else:
                    bot_reply = "📱 *MENÚ OPERATIVO RÁPIDO*: Escribe tu matrícula o número de pedido."

            elif raw_text in ["hola", "buenas", "que tal", "buenos dias", "buenas tardes"]:
                if active_pedido:
                    bot_reply = (
                        f"¡Hola! Tienes el viaje #{ped_num}: {ped_orig} ➔ {ped_dest}.{MENU_OPERATIVO_CHATBOT}"
                    )
                else:
                    bot_reply = "¡Hola! Escribe tu *matrícula* o *número de pedido* para consultar tu viaje."

            else:
                if active_pedido:
                    hist_fb = []
                    try:
                        if clean_phone:
                            msgs_fb = await chat_repo.get_messages_by_phone(clean_phone)
                            hist_fb = msgs_fb[-4:] if msgs_fb else []
                    except Exception:
                        hist_fb = []
                    piloto_res = await interpretar_mensaje_chofer_piloto_ia(msg.texto, active_pedido, historial_chat=hist_fb)
                    if piloto_res.get("matched"):
                        if piloto_res.get("new_status"):
                            new_status = piloto_res["new_status"]
                        if piloto_res.get("update_fields"):
                            update_dict.update(piloto_res["update_fields"])
                        log_detail = piloto_res.get("log_detail") or log_detail
                        if piloto_res.get("intent") == "GUIAR_SIGUIENTE_PASO":
                            if ya_confundido:
                                # Anti-bucle: 2.º mensaje sin hito claro -> pausar bot y escalar al gestor
                                is_escalado_humano = True
                                escalado_motivo = "anti_bucle"
                                pause_bot(clean_phone)
                                await chat_repo.delete_contexto(clean_phone)
                                bot_reply = "Entendido 👍 Le paso tu chat ahora mismo a un gestor de Tráfico para que te atienda personalmente."
                                log_detail = f"Anti-bucle activado tras 2 mensajes sin entender ('{msg.texto.strip()[:80]}'). Escalado a gestor."
                                update_dict["comentario"] = f"[Chatbot -> Gestor] {log_detail}"
                            else:
                                if clean_phone:
                                    await chat_repo.set_contexto(clean_phone, "CONFUSION_NIVEL_1", [active_pedido], ttl_minutes=15)
                                if es_pedido_por_confirmar:
                                    bot_reply = (
                                        f"Hola 👋 Tráfico OrderFlow — viaje *#{ped_num}* ({ped_orig} ➔ {ped_dest}).\n"
                                        f"Dime con tus palabras si ya cargaste o si tienes algún problema (o escribe *GESTOR* para hablar con una persona)."
                                    )
                                else:
                                    bot_reply = f"{piloto_res.get('reply_text')}\nSi prefieres hablar con una persona, responde *GESTOR*."
                        else:
                            if ya_confundido and clean_phone:
                                await chat_repo.delete_contexto(clean_phone)
                            bot_reply = f"{piloto_res.get('reply_text')}"
                    elif not es_pedido_por_confirmar:
                        bot_reply = f"Viaje #{ped_num} ({active_pedido.get('estado', 'Activo')}).{MENU_OPERATIVO_CHATBOT}"
                    else:
                        bot_reply = f"Viaje #{ped_num}: {ped_orig} ➔ {ped_dest}.\nResponde *CONFIRMO* o escribe *1* si ya estás cargando.{MENU_OPERATIVO_CHATBOT}"
                else:
                    bot_reply = "Indícanos tu *matrícula* o *número de pedido* para consultar tu viaje."

    # 5. Preparación y ejecución ordenada (entrada primero, luego actualización y respuesta bot)
    if new_status:
        update_dict["estado"] = new_status
        if not update_dict.get("comentario"):
            update_dict["comentario"] = f"[Chatbot] {log_detail}"
        now_m = ahora_operativa_madrid()
        hora_ahora = now_m.strftime("%H:%M")
        iso_ahora = now_m.isoformat()
        if new_status == "Confirmado":
            update_dict.setdefault("estado_transporte", "Asignado")
            update_dict.setdefault("estado_pedido", "Confirmado")
            update_dict["fecha_confirmacion_chofer"] = iso_ahora
        elif new_status == "Pedido cargado":
            update_dict["carga_confirmada_top"] = True
            update_dict.setdefault("estado_transporte", "Cargando")
            update_dict.setdefault("estado_pedido", "Recogido")
            update_dict["hora_cargue"] = hora_ahora
            update_dict["fecha_cargue"] = iso_ahora
        elif new_status == "Seguimiento 2":
            update_dict["carga_confirmada_top"] = True
            update_dict.setdefault("estado_transporte", "En ruta")
            update_dict.setdefault("estado_pedido", "En tránsito")
            update_dict["hora_salida_ruta"] = hora_ahora
            update_dict["fecha_salida_ruta"] = iso_ahora
        elif new_status == "En seguimiento" and update_dict.get("estado_pedido") == "Descargado":
            update_dict["carga_confirmada_top"] = True
            update_dict["contraste_descarga"] = "Descargada"
            update_dict.setdefault("estado_transporte", "En destino")
            update_dict.setdefault("estado_event_management", "Fin de descarga")
            update_dict.setdefault("hora_llegada_muelle", hora_ahora)
            update_dict.setdefault("fecha_descarga_real", iso_ahora)
            if "cumplimiento_horario" not in update_dict:
                ventana_ped = (
                    (active_pedido.get("periodo_descarga_tms") if active_pedido else None) or
                    (active_pedido.get("hora_entrega_drive") if active_pedido else None) or
                    (active_pedido.get("ventana_descarga_texto") if active_pedido else None) or
                    ""
                )
                fecha_pactada_ped = (
                    (active_pedido.get("fecha_descarga_tms") if active_pedido else None) or
                    (active_pedido.get("fecha_entrega_drive") if active_pedido else None) or
                    (active_pedido.get("fecha_descarga") if active_pedido else None) or
                    (active_pedido.get("fecha_base") if active_pedido else None)
                )
                update_dict["cumplimiento_horario"] = evaluar_cumplimiento_descarga(
                    ventana_ped,
                    hora_ahora,
                    fecha_pactada=fecha_pactada_ped,
                    fecha_descarga=iso_ahora[:10],
                )
        elif new_status == "Finalizado":
            update_dict["carga_confirmada_top"] = True
            update_dict["contraste_descarga"] = "Descargada"
            update_dict["estado_transporte"] = "Completado"
            update_dict["estado_pedido"] = "Descargado"
            update_dict["estado_event_management"] = "Finalizado"
            update_dict["hora_llegada_muelle"] = hora_ahora
            update_dict["fecha_descarga_real"] = iso_ahora
            ventana_ped = (
                (active_pedido.get("periodo_descarga_tms") if active_pedido else None) or
                (active_pedido.get("hora_entrega_drive") if active_pedido else None) or
                (active_pedido.get("ventana_descarga_texto") if active_pedido else None) or
                ""
            )
            fecha_pactada_ped = (
                (active_pedido.get("fecha_descarga_tms") if active_pedido else None) or
                (active_pedido.get("fecha_entrega_drive") if active_pedido else None) or
                (active_pedido.get("fecha_descarga") if active_pedido else None) or
                (active_pedido.get("fecha_base") if active_pedido else None)
            )
            update_dict["cumplimiento_horario"] = evaluar_cumplimiento_descarga(
                ventana_ped, 
                hora_ahora,
                fecha_pactada=fecha_pactada_ped,
                fecha_descarga=iso_ahora[:10]
            )
        elif new_status == "Incidencia en carga":
            update_dict.setdefault("estado_transporte", "Detenido")
            update_dict.setdefault("estado_pedido", "Incidencia")

    if is_incidencia and not update_dict.get("alerta"):
        update_dict["alerta2"] = True
        motivo = (msg.texto or "").strip()
        motivo_limpio = re.sub(r"^4[\s.:\-]+", "", motivo, flags=re.IGNORECASE).strip()
        if motivo_limpio and motivo_limpio.lower() not in ["4", "incidencia", "retraso", "demora", "atasco", "averia", "avería"]:
            update_dict["alerta"] = f"[Alerta WhatsApp] Chofer reportó incidencia: {motivo_limpio}"
        elif motivo and motivo.lower() not in ["4"]:
            update_dict["alerta"] = f"[Alerta WhatsApp] Chofer reportó incidencia: {motivo}"
        else:
            update_dict["alerta"] = f"[Alerta WhatsApp] Chofer reportó incidencia"

    if comentario_final_text:
        update_dict["comentario_final"] = comentario_final_text
        update_dict["hora_comentario"] = hora_ahora
    elif is_incidencia and not update_dict.get("comentario_final"):
        motivo_comentario = (msg.texto or "").strip()
        motivo_comentario_limpio = re.sub(r"^4[\s.:\-]+", "", motivo_comentario, flags=re.IGNORECASE).strip()
        if motivo_comentario_limpio and motivo_comentario_limpio.lower() not in ["4", "incidencia"]:
            update_dict["comentario_final"] = f"Incidencia Chofer: {motivo_comentario_limpio}"
            update_dict["hora_comentario"] = hora_ahora

    # 5A. Auto-trazabilidad IA en `observaciones` con lo hablado por WhatsApp (listo para TMS)
    if active_pedido and msg.pedido_id:
        linea_obs_ia = redactar_observacion_ia_desde_whatsapp(
            texto_chofer=msg.texto,
            new_status=new_status,
            update_dict=update_dict,
            albaran_url=msg.albaran_url,
            is_incidencia=is_incidencia,
            is_rechazo=is_rechazo_chofer,
            is_escalado_humano=is_escalado_humano,
            delay_mins=delay_mins,
            campo_modificado=campo_modificado,
            valor_nuevo=valor_nuevo,
            pedido_dict=active_pedido,
            siglas="IA",
        )
        if linea_obs_ia:
            update_dict["observaciones"] = anexar_linea_observacion(
                active_pedido.get("observaciones"),
                linea_obs_ia,
            )

    # 5B. Decidir y DESPACHAR INMEDIATAMENTE la respuesta del Bot a WhatsApp Gateway
    # ANTES de esperar escrituras a Supabase (reduce la latencia percibida por el chofer en ~700-1200ms)
    es_confirmacion_expresa = bool(
        new_status == "Confirmado" or
        "confirmo" in raw_text or
        "confirmar" in raw_text
    )
    es_albaran_subido = bool(msg.albaran_url)
    es_seleccion_viaje = bool(ctx and ctx.get("estado") == "SELECCION_VIAJE")
    es_cambio_transporte = bool(
        campo_modificado or
        (ctx and any(k in str(ctx.get("estado", "")) for k in ["TRANSPORTE", "MATRICULA", "REMOLQUE", "TELEFONO"]))
    )

    # Modo Vigilancia Bot (Anti-bloqueo choferes sensibles)
    modo_vig = str((active_pedido or {}).get("modo_vigilancia_bot") or "NORMAL").upper().strip()
    if modo_vig == "SOLO_GESTOR":
        print(f"[Chatbot] Pedido #{ped_num} en modo SOLO_GESTOR. Silencio total de bot para no incomodar al chofer.")
        bot_reply = ""
    elif modo_vig == "MINIMA":
        if msg.albaran_url:
            bot_reply = f"✅ Albarán recibido para viaje #{ped_num}. Gracias."
        else:
            print(f"[Chatbot] Pedido #{ped_num} en modo MINIMA. Silencio pasivo del bot.")
            bot_reply = ""

    # 5A-BIS. Detección preventiva de estrés/frustración y transferencia silenciosa al gestor
    # Analiza el contexto y la evolución multi-turno sin revelar al conductor que hay análisis ni alerta.
    try:
        from backend.services.estres_conductor_service import (
            evaluar_estres_conversacion,
            registrar_alerta_estres_interna,
            sanitizar_respuesta_sin_delatar_bot,
        )
        if clean_phone and not es_grupo and msg.texto and msg.texto.strip():
            if not hist_estres:
                try:
                    msgs_hist_e = await chat_repo.get_messages_by_phone(clean_phone)
                    hist_estres = msgs_hist_e[-8:] if msgs_hist_e else []
                except Exception:
                    hist_estres = []

            eval_estres = evaluar_estres_conversacion(
                texto_actual=msg.texto,
                historial_chat=hist_estres,
                pedido=active_pedido,
                llm_stress=llm_stress_detected,
                phone=clean_phone,
            )

            if eval_estres.get("requiere_escalamiento_silencioso"):
                alerta_estres_creada = registrar_alerta_estres_interna(eval_estres)
                prio_est = str(eval_estres.get("prioridad") or "MEDIA").upper()
                # Solo pausar silenciosamente el bot en ALTA o CRITICA; MEDIA alerta internamente sin pausar el bot
                if prio_est in ("ALTA", "CRITICA"):
                    pause_bot(clean_phone)
                    await chat_repo.delete_contexto(clean_phone)

                # Mantener continuidad natural y empática en este turno (sin delatar bot ni alerta)
                if not human_mode and modo_vig != "SOLO_GESTOR":
                    bot_reply = sanitizar_respuesta_sin_delatar_bot(
                        bot_reply,
                        fallback_empatico=eval_estres.get("respuesta_empatica_continuidad"),
                    )
                if alerta_estres_creada and msg.pedido_id:
                    update_dict.setdefault("alerta2", True)
                    update_dict.setdefault(
                        "alerta",
                        f"⚠️ Atención prioritaria ({alerta_estres_creada.get('prioridad', 'ALTA')}): revisar chat del conductor",
                    )
            elif bot_reply:
                bot_reply = sanitizar_respuesta_sin_delatar_bot(bot_reply)
    except Exception as e_est:
        print(f"[EstresConductor] Advertencia en evaluación preventiva: {e_est}")

    # Cuando human_mode=True (bot pausado porque el gestor habla o el chofer pidió asesor),
    # NUNCA interrumpir con menús de selección de viaje ni respuestas de texto (solo acusar recibo de foto de albarán).
    should_reply_bot = (not human_mode or es_albaran_subido) and bool(bot_reply)
    # Cooldown anti-ráfaga: evitar enviar el mismo mensaje del bot varias veces en < 8s si el chofer spamea teclas
    if should_reply_bot and clean_phone:
        prev_entry = _LAST_BOT_REPLY_CACHE.get(clean_phone)
        now_reply_ts = _time.time()
        if prev_entry and prev_entry[0] == bot_reply.strip() and (now_reply_ts - prev_entry[1]) < 8.0:
            print(f"[Chatbot] [ANTI-BURST] Respuesta idéntica suprimida para {clean_phone} (enviada hace {now_reply_ts - prev_entry[1]:.1f}s)")
            should_reply_bot = False
            bot_reply = ""
        else:
            _LAST_BOT_REPLY_CACHE[clean_phone] = (bot_reply.strip(), now_reply_ts)
            if len(_LAST_BOT_REPLY_CACHE) > 2000:
                cutoff_b = now_reply_ts - 60.0
                for k_b in [k for k, (_, ts_b) in _LAST_BOT_REPLY_CACHE.items() if ts_b < cutoff_b]:
                    _LAST_BOT_REPLY_CACHE.pop(k_b, None)
    _cancel_gestor_fallback(clean_phone)
    es_hito_respaldable = bool(new_status or update_dict or is_incidencia) and not is_escalado_humano
    gestor_fallback_scheduled = False

    if should_reply_bot:
        t_dispatch_ms = int((_time.perf_counter() - t0) * 1000)
        print(f"[Chatbot] [FAST-DISPATCH] Enviando respuesta a {clean_phone} en {t_dispatch_ms}ms (en paralelo con persistencia DB)")
        asyncio.create_task(
            _dispatch_whatsapp_bot_reply(
                phone=clean_phone,
                text=bot_reply,
                pedido_id=msg.pedido_id,
                reply_jid=msg.reply_jid,
            )
        )

    # 5C. Insertar primero el mensaje entrante para garantizar orden cronológico exacto en BD
    inserted_in = None
    try:
        inserted_in = await chat_repo.insert_message(
            pedido_id=msg.pedido_id,
            telefono=clean_phone,
            direccion="entrada",
            texto=msg.texto,
            creado_en=msg.creado_en,
        )
    except Exception as e_in:
        print(f"[Chatbot] Advertencia insertando mensaje entrante: {e_in}")

    # 5D. Actualizar pedido en Supabase, registrar evento e insertar respuesta del bot en paralelo
    updated_pedido_db = None
    post_tasks = []
    if update_dict and msg.pedido_id:
        ahora_mad_bot = ahora_operativa_madrid()
        update_dict.setdefault("fecha_gestion", ahora_mad_bot.strftime("%Y-%m-%d"))
        update_dict.setdefault("hora_comentario", ahora_mad_bot.strftime("%H:%M"))
        tipo_ev = (
            "ALBARAN_RECIBIDO" if msg.albaran_url
            else ("CAMBIO_DATOS_TRANSPORTE" if campo_modificado
            else ("INCIDENCIA_CHATBOT" if is_incidencia
            else ("COMENTARIO_CHATBOT" if comentario_final_text
            else "ESTADO_CHATBOT")))
        )
        post_tasks.append(pedido_repo.update_pedido(pedido=msg.pedido_id, update_data=update_dict))
        post_tasks.append(facade.registrar_evento(
            pedido=msg.pedido_id,
            tipo_evento=tipo_ev,
            detalle=log_detail,
            usuario_email="chatbot@orderflow.demo",
            meta={
                "reply": raw_text,
                "comentario_final": comentario_final_text,
                "albaran_url": msg.albaran_url,
                "campo_modificado": campo_modificado,
                "valor_anterior": valor_anterior,
                "valor_nuevo": valor_nuevo
            }
        ))

    if should_reply_bot:
        post_tasks.append(chat_repo.insert_message(
            pedido_id=msg.pedido_id,
            telefono=clean_phone,
            direccion="salida",
            texto=bot_reply,
            autor_siglas="BOT",
            autor_email="chatbot@orderflow.demo",
            from_bot=True,
        ))

    # 6. Ejecutar actualización de pedido, historial y respuesta del bot
    results = await asyncio.gather(*post_tasks, return_exceptions=True) if post_tasks else []
    for idx, r in enumerate(results):
        if isinstance(r, Exception):
            print(f"[Chatbot] Advertencia: Tarea paralela #{idx} falló: {r}")

    if update_dict and msg.pedido_id and len(results) > 0 and not isinstance(results[0], Exception):
        updated_pedido_db = results[0]
        if not updated_pedido_db:
            print(f"[Chatbot] ERROR: update_pedido devolvió None para #{msg.pedido_id}; no se emitirá estado falso.")

    inserted_out = results[-1] if (should_reply_bot and results and not isinstance(results[-1], Exception)) else None

    # 7. Broadcast instantáneo a todos los navegadores vía SSE (<5ms)
    if inserted_in:
        await broadcast_chat_event("new_message", {"message": inserted_in, "phone": clean_phone})
        await broadcast_chat_event("chat_status_updated", {"phone": clean_phone, "tracking": chat_repo.get_tracking(clean_phone)})
    if inserted_out:
        await broadcast_chat_event("new_message", {"message": inserted_out, "phone": clean_phone})
    if updated_pedido_db and (new_status or update_dict) and msg.pedido_id:
        sse_upd = {
            "pedido": msg.pedido_id,
            "nuevo_estado": new_status or updated_pedido_db.get("estado"),
            "estado": updated_pedido_db.get("estado") or new_status,
            "estado_transporte": updated_pedido_db.get("estado_transporte") or update_dict.get("estado_transporte"),
            "estado_pedido": updated_pedido_db.get("estado_pedido") or update_dict.get("estado_pedido"),
            "estado_event_management": updated_pedido_db.get("estado_event_management") or update_dict.get("estado_event_management"),
            "carga_confirmada_top": updated_pedido_db.get("carga_confirmada_top") if "carga_confirmada_top" in updated_pedido_db else update_dict.get("carga_confirmada_top"),
            "contraste_descarga": updated_pedido_db.get("contraste_descarga") or update_dict.get("contraste_descarga"),
            "hora_cargue": updated_pedido_db.get("hora_cargue") or update_dict.get("hora_cargue"),
            "hora_salida_ruta": updated_pedido_db.get("hora_salida_ruta") or update_dict.get("hora_salida_ruta"),
            "hora_llegada_muelle": updated_pedido_db.get("hora_llegada_muelle") or update_dict.get("hora_llegada_muelle"),
            "observaciones": updated_pedido_db.get("observaciones") or update_dict.get("observaciones"),
            "comentario": updated_pedido_db.get("comentario") or update_dict.get("comentario"),
            "alerta": updated_pedido_db.get("alerta") if "alerta" in updated_pedido_db else update_dict.get("alerta"),
            "alerta2": updated_pedido_db.get("alerta2") if "alerta2" in updated_pedido_db else update_dict.get("alerta2"),
        }
        await broadcast_chat_event("pedido_updated", sse_upd)
    if msg.albaran_url and msg.pedido_id:
        await broadcast_chat_event("pedido_updated", {
            "pedido": msg.pedido_id,
            "tiene_albaran": True,
            "estado_albaran": "Recibido",
            "albaran_documento_url": msg.albaran_url
        })
        await broadcast_chat_event("albaran_alert", {
            "pedido": msg.pedido_id,
            "phone": clean_phone,
            "url": msg.albaran_url,
            "remolque": active_pedido.get("remolque") if active_pedido else None,
            "destino": active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") if active_pedido else None
        })
    if campo_modificado and msg.pedido_id:
        await broadcast_chat_event("pedido_updated", {
            "pedido": msg.pedido_id,
            "campo_modificado": campo_modificado,
            "valor_anterior": valor_anterior,
            "valor_nuevo": valor_nuevo,
            "origen": "WhatsApp Chofer",
            campo_modificado: valor_nuevo
        })
        await broadcast_chat_event("cambio_datos_transporte", {
            "pedido": msg.pedido_id,
            "phone": clean_phone,
            "campo": campo_modificado,
            "valor_anterior": valor_anterior,
            "valor_nuevo": valor_nuevo,
            "remolque": active_pedido.get("remolque") if active_pedido else None,
            "destino": active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") if active_pedido else None
        })
    if alerta_estres_creada:
        await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})
        await broadcast_chat_event("alerta_estres_conductor", alerta_estres_creada)
        if msg.pedido_id:
            try:
                await facade.registrar_evento(
                    pedido=str(msg.pedido_id),
                    tipo_evento="ALERTA_ESTRES_PREVENTIVA",
                    detalle=f"[INTERNO · {alerta_estres_creada.get('prioridad')}] {alerta_estres_creada.get('motivo_alerta')}",
                    usuario_email="sistema@orderflow.demo",
                    identificado=f"ESTRES_{alerta_estres_creada.get('prioridad')}",
                    accion_realizada="ESCALAMIENTO_SILENCIOSO_GESTOR",
                    resultado=json.dumps({
                        "alerta_id": alerta_estres_creada.get("id"),
                        "prioridad": alerta_estres_creada.get("prioridad"),
                        "motivo": alerta_estres_creada.get("motivo_alerta"),
                        "recomendacion": alerta_estres_creada.get("recomendacion_intervencion"),
                        "senales": alerta_estres_creada.get("senales_detectadas"),
                    }, ensure_ascii=False),
                    gestor=str((active_pedido or {}).get("gestor") or "TRAFICO"),
                )
            except Exception as e_est_log:
                print(f"[EstresConductor] Advertencia registrando historial interno: {e_est_log}")

    if is_escalado_humano:
        await broadcast_chat_event("bot_mode_changed", {"phone": clean_phone, "bot_paused": True})
        await broadcast_chat_event("incidencia_alert", {
            "pedido": msg.pedido_id,
            "phone": clean_phone,
            "texto": msg.texto.strip(),
            "tipo": "chofer_pide_gestor",
            "titulo": f"🙋 Chofer necesita gestor ({escalado_motivo or 'no entendió al Bot'})",
            "es_rechazo": False,
            "retraso_minutos": None,
            "remolque": active_pedido.get("remolque") if active_pedido else None,
            "destino": active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") if active_pedido else None,
        })

    if is_incidencia and msg.pedido_id:
        tipo_alerta = "rechazo_chofer" if is_rechazo_chofer else "incidencia"
        titulo_alerta = "🚨 VIAJE RECHAZADO POR CONDUCTOR" if is_rechazo_chofer else "🚨 Alerta de Tráfico (Retraso Chofer)"
        await broadcast_chat_event("incidencia_alert", {
            "pedido": msg.pedido_id,
            "phone": clean_phone,
            "texto": raw_text,
            "tipo": tipo_alerta,
            "titulo": titulo_alerta,
            "es_rechazo": is_rechazo_chofer,
            "retraso_minutos": delay_mins,
            "remolque": active_pedido.get("remolque") if active_pedido else None,
            "destino": active_pedido.get("nombre_destino") or active_pedido.get("lugar_destino") if active_pedido else None
        })

    # 8. Programar respaldo automático solo si el bot no respondió directamente y el gestor no atiende en 90s
    if not should_reply_bot and human_mode and bot_reply and es_hito_respaldable and modo_vig == "NORMAL":
        # El gestor escribió antes (pausa activa), pero el chofer reportó un hito claro (ej. 'ya cargué'):
        # si el gestor no tiene tiempo de contestar en 90s, la IA le responde confirmando la actualización.
        _schedule_gestor_fallback_reply(
            phone=clean_phone,
            pedido_id=msg.pedido_id,
            reply_text=bot_reply,
            reply_jid=msg.reply_jid,
        )
        gestor_fallback_scheduled = True

    elapsed_ms = round((_time.perf_counter() - t0) * 1000, 2)
    print(f"[FastAPI] /api/chat/incoming procesado en {elapsed_ms}ms (paralelo + SSE)")

    return {
        "status": "human_mode" if human_mode else "processed",
        "incoming": inserted_in,
        "reply": inserted_out,
        "bot_reply": bot_reply,
        "bot_paused": human_mode or bool(alerta_estres_creada),
        "gestor_fallback_scheduled": gestor_fallback_scheduled,
        "status_updated": new_status is not None,
        "new_status": new_status,
        "albaran_recibido": bool(msg.albaran_url),
        "elapsed_ms": elapsed_ms
    }


@router.get("/alertas-estres")
async def obtener_alertas_estres_preventivas(
    solo_pendientes: bool = Query(False),
    limit: int = Query(50, ge=1, le=200),
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Devuelve las alertas internas preventivas de estrés/frustración para los gestores."""
    from backend.services.estres_conductor_service import listar_alertas_estres
    items = listar_alertas_estres(solo_pendientes=solo_pendientes, limit=limit)
    pendientes = sum(1 for a in items if not a.get("atendida"))
    return {"items": items, "pendientes": pendientes, "total": len(items)}


@router.post("/alertas-estres/{alerta_id}/atender")
async def marcar_alerta_estres_como_atendida(
    alerta_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Marca una alerta preventiva de estrés como atendida por el gestor."""
    from backend.services.estres_conductor_service import marcar_alerta_estres_atendida
    siglas = derivar_siglas_usuario_py(user_info, None, fallback="OP")
    updated = marcar_alerta_estres_atendida(alerta_id=alerta_id, atendida_por=siglas)
    if updated > 0:
        await broadcast_chat_event("alerta_estres_atendida", {"alerta_id": alerta_id, "atendida_por": siglas})
    return {"ok": True, "updated": updated, "alerta_id": alerta_id, "atendida_por": siglas}
