# ==============================================================================
# ROUTER: /api/whatsapp — Integración con el Gateway Baileys y Acciones Rápidas
# Estado del servicio, reinicio de sesión QR, envío directo y acciones rápidas
# ==============================================================================

import logging
import os
import re
import time as _time
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional, Dict, Any
import httpx
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Depends, UploadFile, File, Form

# Circuit breaker corto (8s) para evitar esperar timeout HTTP local en cada /status cuando el Gateway corre en otro PC
_GW_DIRECT_DOWN_UNTIL = 0.0

from backend import config
from backend.http_client import get_http_client
from backend.dependencies.auth import obtener_info_usuario, INTERNAL_API_KEY
from backend.services.whatsapp_service import (
    WhatsAppSendDirectProxy,
    send_whatsapp_direct,
    send_whatsapp_media,
    normalizar_telefono_whatsapp,
)
from backend.services.bot_service import evaluar_sugerencia_piloto_ia, is_azure_ai_configured
from backend.repositories.chat_repo import derivar_siglas_usuario_py
from backend.services.trazabilidad_service import registrar_trazabilidad_automatica_comunicacion
from backend.routers.chat import facade, pedido_repo, chat_repo

router = APIRouter(prefix="/api/whatsapp", tags=["whatsapp"])

class LidResolveRequest(BaseModel):
    lid: str
    push_name: Optional[str] = None

class QuickActionRequest(BaseModel):
    pedido_id: Any
    action_type: str = "ping_estado"  # "ping_estado" | "recordar_albaran" | "pedir_foto_clara" | "custom"
    target_phone: Optional[str] = None
    custom_text: Optional[str] = None
    siglas: Optional[str] = None

@router.post("/resolve-lid")
async def resolver_lid(
    req: LidResolveRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Intenta resolver un LID de WhatsApp al número de teléfono real del conductor (requiere auth/internal key)."""
    push_name = (req.push_name or "").strip()
    if push_name and len(push_name) >= 3:
        results = await facade.buscar_pedidos(push_name, "operador")
        if results and results[0].get("telefono"):
            phone = normalizar_telefono_whatsapp(results[0]["telefono"])
            print(f"[LID Resolve] LID {req.lid} -> {phone} (via pushName '{push_name}')")
            return {"found": True, "phone": phone}
    return {"found": False, "candidates": []}

@router.get("/status")
async def proxy_whatsapp_status(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Proxy autenticado hacia el WhatsApp Gateway para consultar estado y código QR (rápido con circuit-breaker)."""
    global _GW_DIRECT_DOWN_UNTIL
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    now_mono = _time.monotonic()

    # 1. Intentar consultar directamente al Gateway local o remoto (timeout corto para no bloquear la UI)
    if now_mono >= _GW_DIRECT_DOWN_UNTIL:
        try:
            client = get_http_client()
            r = await client.get(
                f"{wa_base}/api/whatsapp/status",
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
                timeout=httpx.Timeout(1.6, connect=0.5),
            )
            if r.status_code == 200:
                _GW_DIRECT_DOWN_UNTIL = 0.0
                return r.json()
        except Exception:
            _GW_DIRECT_DOWN_UNTIL = now_mono + 8.0

    # 2. Si el Gateway corre en otra máquina o túnel, consultar la tabla sincronizada en Supabase
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.default&select=*"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}"
        }
        res = await client.get(url, headers=headers, timeout=2.5)
        if res.status_code == 200 and res.json():
            row = res.json()[0]
            st = row.get("status") or "disconnected"
            # Verificar si el estado conectado está huérfano (sin actualización reciente > 10 min)
            updated_at_str = row.get("updated_at")
            if st == "connected" and updated_at_str:
                try:
                    dt = datetime.fromisoformat(updated_at_str.replace("Z", "+00:00"))
                    diff_seconds = (datetime.now(timezone.utc) - dt).total_seconds()
                    if diff_seconds > 600:
                        st = "disconnected"
                except Exception as _exc:
                    logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:103] Error no bloqueante: %s", type(_exc).__name__)

            return {
                "status": st,
                "phone": row.get("phone") if st in ("connected", "connecting") else None,
                "qr": row.get("qr"),
                "reconnectAttempts": row.get("reconnect_attempts", 0),
                "synced_from_supabase": True
            }
    except Exception as e:
        print(f"[Proxy WA] Error consultando estado en Supabase: {e}")

    return {"status": "disconnected", "phone": None, "qr": None}

@router.post("/restart")
async def proxy_whatsapp_restart(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Proxy solo-admin para reiniciar el WhatsApp Gateway y forzar regeneración limpia del QR."""
    global _GW_DIRECT_DOWN_UNTIL
    if user_info.get("role") != "administrator":
        raise HTTPException(status_code=403, detail="Solo administradores pueden reiniciar la sesión de WhatsApp.")
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    _GW_DIRECT_DOWN_UNTIL = 0.0
    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/restart",
            json={"force_new_qr": True},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=httpx.Timeout(3.5, connect=0.8),
        )
        if r.status_code == 200:
            return r.json()
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:136] Error no bloqueante: %s", type(_exc).__name__)

    # Si no hubo contacto directo con el Gateway, delegar el reinicio y limpieza de sesión
    # al propio Gateway mediante Supabase Outbox (COMMAND_FORCE_QR), evitando borrar rutas locales inexistentes en Docker.
    try:
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.default"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal"
        }
        await client.patch(
            url,
            headers=headers,
            json={
                "status": "connecting",
                "phone": None,
                "qr": None,
                "updated_at": datetime.now(timezone.utc).isoformat()
            },
            timeout=3.0
        )
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        await client.post(
            outbox_url,
            headers=headers,
            json={
                "phone": "SYSTEM_COMMAND",
                "text": "COMMAND_FORCE_QR",
                "status": "pending"
            },
            timeout=3.0
        )
    except Exception as e:
        print(f"[Proxy WA Restart] Error sincronizando reinicio: {e}")

    return {"success": True, "queued": True, "message": "Reinicio forzado solicitado. Si el Gateway está encendido, el nuevo QR aparecerá en unos segundos."}

@router.post("/logout")
async def proxy_whatsapp_logout(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """
    Proxy resiliente solo-admin para desvincular y cerrar la sesión de WhatsApp.
    Si el gateway directo responde 200 OK, deja que el propio Gateway sincronice el nuevo QR
    sin sobrescribir Supabase con qr=None ni encolar un doble COMMAND_LOGOUT.
    """
    global _GW_DIRECT_DOWN_UNTIL
    if user_info.get("role") != "administrator":
        raise HTTPException(status_code=403, detail="Solo administradores pueden desvincular la sesión de WhatsApp.")
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    _GW_DIRECT_DOWN_UNTIL = 0.0

    # 1. Intento HTTP directo al gateway (con timeout holgado para que cierre sesión limpiamente)
    direct_logout_ok = False
    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/logout",
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=httpx.Timeout(6.0, connect=1.0),
        )
        if r.status_code == 200:
            direct_logout_ok = True
    except Exception as e:
        print(f"[Proxy WA Logout] Direct HTTP no disponible ({wa_base}): {e}")

    # 2. Solo si el HTTP directo NO respondió 200: actualizar estado en Supabase y delegar
    #    el cierre/borrado de sesión al propio Gateway vía COMMAND_LOGOUT (compatible con Docker).
    if not direct_logout_ok:
        try:
            url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.default"
            headers = {
                "apikey": config.SUPABASE_KEY,
                "Authorization": f"Bearer {config.SUPABASE_KEY}",
                "Content-Type": "application/json",
                "Prefer": "return=minimal"
            }
            await client.patch(
                url,
                headers=headers,
                json={
                    "status": "connecting",
                    "phone": None,
                    "qr": None,
                    "reconnect_attempts": 0,
                    "updated_at": datetime.now(timezone.utc).isoformat()
                },
                timeout=3.0
            )
        except Exception as e:
            print(f"[Proxy WA Logout] Error actualizando Supabase: {e}")

        try:
            outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
            headers = {
                "apikey": config.SUPABASE_KEY,
                "Authorization": f"Bearer {config.SUPABASE_KEY}",
                "Content-Type": "application/json",
                "Prefer": "return=minimal"
            }
            await client.post(
                outbox_url,
                headers=headers,
                json={
                    "phone": "SYSTEM_COMMAND",
                    "text": "COMMAND_LOGOUT",
                    "status": "pending"
                },
                timeout=3.0
            )
        except Exception as e:
            print(f"[Proxy WA Logout] Error encolando COMMAND_LOGOUT: {e}")

    return {
        "success": True,
        "status": "connecting",
        "queued": not direct_logout_ok,
        "message": "Sesión desvinculada. Generando nuevo código QR...",
    }

@router.post("/send-direct")
async def proxy_whatsapp_send_direct(body: WhatsAppSendDirectProxy, user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """
    Proxy para enviar un mensaje directo mediante el WhatsApp Gateway o encolar en Outbox.
    """
    return await send_whatsapp_direct(body, user_info)


@router.post("/send-media")
async def proxy_whatsapp_send_media(
    phone: str = Form(...),
    caption: Optional[str] = Form(None),
    pedido_id: Optional[str] = Form(None),
    siglas: Optional[str] = Form(None),
    file: UploadFile = File(...),
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Sube una imagen, PDF o audio adjunto y lo envía al conductor o grupo vía WhatsApp Gateway/Outbox.
    """
    file_bytes = await file.read()
    return await send_whatsapp_media(
        phone=phone,
        file_bytes=file_bytes,
        filename=file.filename or "adjunto",
        mimetype=file.content_type or "",
        caption=caption,
        pedido_id=pedido_id,
        siglas=siglas,
        user_info=user_info,
    )

@router.post("/quick-action")
async def ejecutar_accion_rapida_whatsapp(
    req: QuickActionRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Dispara acciones rápidas y predefinidas desde el gestor hacia el chofer con un solo clic."""
    pedido_id_str = str(req.pedido_id).strip()
    ped = await pedido_repo.get_by_pedido(pedido_id_str)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    phone = req.target_phone or ped.get("telefono")
    if not phone:
        raise HTTPException(status_code=400, detail="El pedido no tiene un teléfono de contacto asignado")

    clean_phone = normalizar_telefono_whatsapp(phone)
    destino = ped.get("nombre_destino") or ped.get("lugar_destino") or "su destino"

    if req.action_type == "ping_estado":
        text = (
            f"🚚 Hola, te contactamos de OrderFlow Tráfico por tu viaje #{req.pedido_id} hacia {destino}. "
            f"¿Cómo vas de ruta? Por favor confírmanos si vas en hora o si prevés algún retraso."
        )
        detalle_auditoria = f"Solicitud rápida de estado (Ping) enviada a +{clean_phone}"
    elif req.action_type == "recordar_albaran":
        text = (
            f"📸 Hola, te recordamos enviar la foto de tu albarán sellado para el viaje #{req.pedido_id} "
            f"hacia {destino}. ¡Muchas gracias!"
        )
        detalle_auditoria = f"Recordatorio de albarán enviado a +{clean_phone}"
    elif req.action_type == "pedir_foto_clara":
        text = (
            f"⚠️ Hola, la foto del albarán que nos enviaste para el viaje #{req.pedido_id} "
            f"no se aprecia con nitidez o le falta el sello. "
            f"Por favor, vuelve a enviarla bien enfocada y con buena iluminación."
        )
        detalle_auditoria = f"Solicitud de albarán más claro enviada a +{clean_phone}"
    elif req.action_type == "custom":
        if not req.custom_text:
            raise HTTPException(status_code=400, detail="Se requiere 'custom_text' para acción personalizada")
        text = req.custom_text
        detalle_auditoria = f"Mensaje rápido personalizado enviado: {text[:40]}..."
    else:
        raise HTTPException(status_code=400, detail="Tipo de acción rápida no soportado")

    gestor_email = user_info.get("email") or "gestor@orderflow.demo"
    siglas_eff = derivar_siglas_usuario_py(user_info, req.siglas, fallback="OP")

    proxy_body = WhatsAppSendDirectProxy(
        phone=clean_phone,
        text=text,
        pedido_id=pedido_id_str,
        from_bot=False,
        pause_bot=False,
        siglas=siglas_eff,
        registrar_trazabilidad=False,
    )
    import backend.main as main_mod
    result = await main_mod.proxy_whatsapp_send_direct(body=proxy_body, user_info=user_info)

    traza_res = await registrar_trazabilidad_automatica_comunicacion(
        pedido_id=pedido_id_str,
        telefono=clean_phone,
        siglas=siglas_eff,
        usuario_email=gestor_email,
        canal="WHATSAPP",
        texto_enviado=text,
    )

    return {
        "success": True,
        "action": req.action_type,
        "phone": clean_phone,
        "text": text,
        "nuevo_conteo": traza_res.get("nuevo_conteo") or (int(ped.get("conteo") or 0) + 1),
        "trazabilidad": traza_res,
        "siglas": siglas_eff,
        "gw_result": result,
    }


@router.post("/sync-groups")
async def proxy_whatsapp_sync_groups(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Solicita al Gateway sincronizar los grupos activos y nombres del WhatsApp empresarial."""
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/sync-groups",
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=8.0,
        )
        if r.status_code == 200:
            return r.json()
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:383] Error no bloqueante: %s", type(_exc).__name__)

    # Fallback vía Supabase outbox si el Gateway corre en otra máquina
    try:
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        }
        await client.post(
            outbox_url,
            headers=headers,
            json={"phone": "SYSTEM_COMMAND", "text": "COMMAND_SYNC_GROUPS", "status": "pending"},
            timeout=3.5,
        )
    except Exception as e:
        print(f"[Proxy WA SyncGroups] Error encolando COMMAND_SYNC_GROUPS: {e}")

    return {"success": True, "queued": True, "message": "Sincronización de grupos solicitada al Gateway."}


class WhatsAppSyncHistoryRequest(BaseModel):
    phone: Optional[str] = None
    count: int = 50


@router.post("/sync-history")
async def proxy_whatsapp_sync_history(
    req: Optional[WhatsAppSyncHistoryRequest] = None,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Solicita al Gateway sincronizar historial de WhatsApp bajo demanda:
    - Si se pasa `phone`: sincroniza/solicita historial antiguo de ese chat o grupo.
    - Si `phone` es None: sincroniza grupos, nombres e historial reciente global.
    """
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    phone_val = (req.phone or "").strip() if req and req.phone else None
    count_val = max(10, min(int(req.count or 50), 100)) if req else 50
    payload: Dict[str, Any] = {"count": count_val}
    if phone_val:
        payload["phone"] = phone_val

    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/sync-history",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=15.0,
        )
        if r.status_code == 200:
            return r.json()
        if r.status_code == 400:
            err_json = {}
            try:
                err_json = r.json()
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:443] Error no bloqueante: %s", type(_exc).__name__)
            raise HTTPException(
                status_code=400,
                detail=err_json.get("error") or "WhatsApp no está conectado.",
            )
    except HTTPException:
        raise
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:451] Error no bloqueante: %s", type(_exc).__name__)

    # Fallback vía Supabase outbox si el Gateway corre en otra máquina
    cmd_text = f"COMMAND_SYNC_HISTORY:{phone_val}" if phone_val else "COMMAND_SYNC_HISTORY"
    try:
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        }
        await client.post(
            outbox_url,
            headers=headers,
            json={"phone": "SYSTEM_COMMAND", "text": cmd_text, "status": "pending"},
            timeout=3.5,
        )
    except Exception as e:
        print(f"[Proxy WA SyncHistory] Error encolando {cmd_text}: {e}")

    return {
        "success": True,
        "queued": True,
        "scope": "chat" if phone_val else "global",
        "message": "Sincronización de historial solicitada al Gateway. Los mensajes aparecerán en unos segundos.",
    }


@router.post("/preload-lids")
async def proxy_whatsapp_preload_lids(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Solicita al Gateway refrescar la caché de mapeos LID ↔ teléfono para todos los pedidos activos."""
    wa_base = os.getenv("WHATSAPP_GW_URL", "http://localhost:8080").rstrip("/")
    client = get_http_client()
    try:
        r = await client.post(
            f"{wa_base}/api/whatsapp/preload-lids",
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            timeout=15.0,
        )
        if r.status_code == 200:
            return r.json()
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:494] Error no bloqueante: %s", type(_exc).__name__)

    try:
        outbox_url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_outbox"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        }
        await client.post(
            outbox_url,
            headers=headers,
            json={"phone": "SYSTEM_COMMAND", "text": "COMMAND_PRELOAD_LIDS", "status": "pending"},
            timeout=3.5,
        )
    except Exception as e:
        print(f"[Proxy WA PreloadLIDs] Error encolando COMMAND_PRELOAD_LIDS: {e}")

    return {"success": True, "queued": True, "message": "Sincronización de mapeos LID solicitada al Gateway."}


@router.get("/piloto-ia/{pedido_id}")
async def consultar_piloto_ia_pedido(
    pedido_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Evalúa el estado del pedido con el Piloto IA (con soporte directo para Azure OpenAI
    en cuanto se configure en el .env) enriquecido con el historial real de WhatsApp.
    """
    ped = await pedido_repo.get_by_pedido(str(pedido_id).strip())
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")
    historial_wa = []
    try:
        if ped.get("telefono"):
            msgs = await chat_repo.get_messages_by_phone(str(ped["telefono"]))
            historial_wa = msgs[-6:] if msgs else []
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:534] Error no bloqueante: %s", type(_exc).__name__)
    return await evaluar_sugerencia_piloto_ia(ped, historial_chat=historial_wa)


# ─── AUTO-CARGA DISCRETA (ENVÍO AUTOMÁTICO ANTI-SPAM PREVIO A HORA DE CARGA) ──

class AutoCargaConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    test_only: Optional[bool] = None
    minutos_antes: Optional[int] = None
    minutos_despues: Optional[int] = None
    minutos_antes_descarga: Optional[int] = None
    minutos_despues_descarga: Optional[int] = None
    horas_antes_sin_hora: Optional[int] = None
    delay_min_seg: Optional[int] = None
    delay_max_seg: Optional[int] = None
    pausa_lote_cada: Optional[int] = None
    pausa_lote_min_seg: Optional[int] = None
    pausa_lote_max_seg: Optional[int] = None
    max_por_hora: Optional[int] = None
    max_por_dia: Optional[int] = None
    simular_escribiendo: Optional[bool] = None


class AutoCargaResetRequest(BaseModel):
    only_test: bool = True


class ColaLlamadaAccionRequest(BaseModel):
    tipo: str  # "carga" | "descarga"
    pedido_id: str
    accion: str  # "contesto" | "no_contesto_skip_wa" | "posponer" | "reabrir"
    siglas: Optional[str] = None
    nota: Optional[str] = None
    mensaje_whatsapp: Optional[str] = None


@router.get("/auto-carga/status")
@router.get("/colas-operativas/status")
async def obtener_estado_auto_carga(
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Retorna configuración, colas de llamadas (Carga/Descarga 90m), cola sin hora (12h) e historial de hoy."""
    from backend.services.auto_carga_service import get_auto_carga_status
    from backend.routers.chat import facade
    pedidos = []
    try:
        pedidos = await facade.obtener_todos("administrator")
    except Exception as e:
        print(f"[AutoCarga] Advertencia leyendo pedidos para preview: {e}")
    return get_auto_carga_status(pedidos_actuales=pedidos)


@router.post("/colas-operativas/accion")
async def ejecutar_accion_cola_llamada(
    body: ColaLlamadaAccionRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Registra el resultado de la llamada en Cola de Carga (90m) o Cola de Descarga (90m):
    - 'contesto': registra trazabilidad Telefonía IP y avanza al siguiente en cola.
    - 'no_contesto_skip_wa': registra intento fallido, hace skip y envía WhatsApp automático con trazabilidad.
    - 'posponer': mueve temporalmente el pedido al final de la cola (15 min).
    - 'reabrir': devuelve un pedido gestionado a la cola pendiente.
    """
    from backend.services.auto_carga_service import (
        registrar_accion_cola_llamada,
        get_auto_carga_status,
    )
    from backend.routers.chat import facade

    pedidos = []
    pedido_match = None
    try:
        pedidos = await facade.obtener_todos("administrator")
        pid_target = str(body.pedido_id or "").strip()
        for p in pedidos:
            if str(p.get("pedido") or "").strip() == pid_target:
                pedido_match = p
                break
    except Exception as e:
        print(f"[ColasOperativas] Advertencia cargando pedidos en acción: {e}")

    try:
        resultado = await registrar_accion_cola_llamada(
            tipo=body.tipo,
            pedido_id=body.pedido_id,
            accion=body.accion,
            pedido_dict=pedido_match,
            user_info=user_info,
            siglas=body.siglas,
            nota=body.nota,
            mensaje_whatsapp=body.mensaje_whatsapp,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))

    status = get_auto_carga_status(pedidos_actuales=pedidos)
    status["action_result"] = resultado
    return status


@router.post("/auto-carga/config")
async def actualizar_config_auto_carga(
    body: AutoCargaConfigUpdate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Activa, pausa o ajusta los parámetros anti-spam del programador discreto de carga."""
    from backend.services.auto_carga_service import update_auto_carga_config, get_auto_carga_status
    from backend.routers.chat import facade
    patch = body.model_dump(exclude_none=True)
    updated_by = user_info.get("email") or "operador@orderflow.demo"
    await update_auto_carga_config(patch, updated_by=updated_by)
    pedidos = []
    try:
        pedidos = await facade.obtener_todos("administrator")
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:651] Error no bloqueante: %s", type(_exc).__name__)
    return get_auto_carga_status(pedidos_actuales=pedidos)


@router.post("/auto-carga/reset-sent")
async def reiniciar_enviados_auto_carga(
    body: AutoCargaResetRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Limpia el registro de enviados de hoy (por defecto solo pedidos TEST-*) para repetir pruebas."""
    from backend.services.auto_carga_service import reset_auto_carga_sent, get_auto_carga_status
    from backend.routers.chat import facade
    res = reset_auto_carga_sent(only_test=body.only_test)
    pedidos = []
    try:
        pedidos = await facade.obtener_todos("administrator")
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:668] Error no bloqueante: %s", type(_exc).__name__)
    status = get_auto_carga_status(pedidos_actuales=pedidos)
    status["reset_result"] = res
    return status


# ─── TELÉFONOS EXCLUIDOS DE ENVÍOS MASIVOS / AUTOMÁTICOS ──────────────────────

class ExcludedPhoneToggleRequest(BaseModel):
    phone: str
    excluded: bool = True
    nombre: Optional[str] = None
    motivo: Optional[str] = None


@router.get("/excluded-phones")
async def obtener_telefonos_excluidos(
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Lista los números de teléfono excluidos permanentemente de envíos masivos/automáticos."""
    from backend.services.telefonos_excluidos_service import list_excluded_phones
    items = list_excluded_phones()
    return {
        "items": items,
        "phones": [it["phone"] for it in items],
        "count": len(items),
    }


@router.post("/excluded-phones/toggle")
async def alternar_telefono_excluido(
    body: ExcludedPhoneToggleRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Marca o desmarca un número de teléfono como excluido (aplica a todos los pedidos con ese número)."""
    from backend.services.telefonos_excluidos_service import set_phone_excluded
    from backend.repositories.chat_repo import derivar_siglas_usuario_py
    from backend.events import broadcast_chat_event

    siglas = derivar_siglas_usuario_py(user_info, None, fallback="OP")
    try:
        res = await set_phone_excluded(
            phone=body.phone,
            excluded=body.excluded,
            nombre=body.nombre or "",
            motivo=body.motivo or "Conductor de confianza",
            updated_by=siglas,
        )
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))

    try:
        await broadcast_chat_event("excluded_phones_updated", {
            "phone": res["phone"],
            "excluded": res["excluded"],
            "phones": [it["phone"] for it in res["items"]],
            "items": res["items"],
            "updated_by": siglas,
        })
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/whatsapp.py:728] Error no bloqueante: %s", type(_exc).__name__)

    return {
        **res,
        "phones": [it["phone"] for it in res["items"]],
    }


