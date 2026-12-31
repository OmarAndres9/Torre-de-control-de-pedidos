# ==============================================================================
# ROUTER: /api/pedidos — Consulta, Búsqueda, Edición y Auditoría de Pedidos
# Endpoints de búsqueda indexada (<10ms), altas manuales/masivas, historial y revisión
# ==============================================================================

import logging
import json
import re
from datetime import datetime, date, timezone, timedelta
from pathlib import Path
from typing import Optional, Dict, Any, List
from pydantic import BaseModel
from fastapi import APIRouter, Query, Header, Depends, HTTPException, File, UploadFile
from fastapi.responses import FileResponse

from backend.schemas import PedidoUpdate, HistorialEventoCreate, SolicitudCorreccionCreate
from backend.events import broadcast_chat_event
from backend.dependencies.auth import obtener_info_usuario
from backend.http_client import get_http_client
from backend.services.whatsapp_service import WhatsAppSendDirectProxy, send_whatsapp_direct, normalizar_telefono_whatsapp
from backend.repositories.chat_repo import derivar_siglas_usuario_py, ahora_operativa_madrid
from backend.services.zonas_service import resolver_zona_pedido
from backend.services.excel_reverse_sync_service import (
    inferir_canal_gestion,
    programar_sync_inversa_pedido,
)
from backend.services.gobernanza_datos_service import (
    obtener_estado_gobernanza_pedido,
    registrar_edicion_manual_campos,
    resolver_conflicto_zona,
)
from backend.services.cambios_service import (
    CAMPOS_VIGILADOS,
    agrupar_alertas_cambios_por_pedido,
    construir_linea_tiempo_cambios,
    post_upsert_pedidos_resiliente,
    sanitizar_registro_pedidos_consulta,
    valor_legible,
)
from backend.routers.chat import facade, pedido_repo

router = APIRouter(prefix="/api/pedidos", tags=["pedidos"])

class PedidoManualCreate(BaseModel):
    pedido: str
    cliente: Optional[str] = "CLIENTE_B"
    referencia: Optional[str] = None
    nombre_destino: Optional[str] = None
    lugar_destino: Optional[str] = None
    zona: Optional[str] = None
    periodo_descarga_tms: Optional[str] = None
    hora_entrega_drive: Optional[str] = None
    fecha_base: Optional[str] = None
    remolque: Optional[str] = None
    telefono: Optional[str] = None
    ajeno: Optional[str] = None
    estado: Optional[str] = "Disponible"
    estado_transporte: Optional[str] = "Disponible"
    estado_event_management: Optional[str] = "Pendiente"
    observaciones: Optional[str] = None
    gestor: Optional[str] = None

class PedidosMasivosCreate(BaseModel):
    pedidos: List[Dict[str, Any]]

class AlbaranReviewRequest(BaseModel):
    action: str  # "aprobar" | "rechazar_borroso"
    motivo: Optional[str] = None
    notificar_whatsapp: Optional[bool] = True


class ObservacionManualRequest(BaseModel):
    texto: str
    categoria: str = "General"  # "Carga" | "Ruta" | "Descarga" | "Incidencia" | "General"
    siglas: Optional[str] = None
    fijar_comentario_final: bool = False


class ValidarHitoRequest(BaseModel):
    accion: str  # "confirmar_carga_tms" | "confirmar_descarga_tms" | "registrar_llamada" | "enviar_seguimiento_whatsapp"
    hito: Optional[str] = "DESCARGA"  # "CARGA" | "DESCARGA"
    numero_alerta: Optional[int] = None
    mensaje_whatsapp: Optional[str] = None
    enviar_whatsapp: bool = False
    nota: Optional[str] = None
    resultado_llamada: Optional[str] = None  # "contesto" | "no_contesto" | "no_disponible"
    siglas: Optional[str] = None

@router.get("/search-test")
async def buscar_pedidos_test(
    q: str = Query(...),
    role: str = Query("operador"),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Endpoint de prueba protegido para verificar latencia y estructura de búsqueda."""
    applied_role = role if user_info.get("role") == "administrator" else user_info.get("role", "operador")
    results = await facade.buscar_pedidos(q.strip(), applied_role)
    return {"count": len(results), "role_applied": applied_role, "results": results}

@router.get("/todos")
async def obtener_todos_pedidos(
    role: Optional[str] = Query(None),
    offset: int = Query(0, ge=0),
    limit: Optional[int] = Query(None, ge=1, le=20000),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Retorna pedidos para la consola de operaciones autenticada.
    Soporta carga progresiva paginada mediante `offset` y `limit` (ordenados de más reciente a más antiguo).
    """
    user_role = role if (role and user_info["role"] == "administrator") else user_info["role"]
    if limit is not None:
        page = await facade.obtener_todos_paginado(user_role, offset=offset, limit=limit)
        return {**page, "role_applied": user_role}

    results = await facade.obtener_todos(user_role)
    return {
        "count": len(results),
        "total": len(results),
        "offset": 0,
        "has_more": False,
        "role_applied": user_role,
        "results": results,
    }

@router.get("/search")
async def buscar_pedidos(
    q: str = Query(...),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Búsqueda ultra-rápida por pedido, matrícula, referencia, chofer o cliente."""
    cleaned_query = q.strip()
    if len(cleaned_query) < 2:
        raise HTTPException(status_code=400, detail="El término de búsqueda debe tener al menos 2 caracteres.")
    role = user_info["role"]
    results = await facade.buscar_pedidos(cleaned_query, role)
    return {"count": len(results), "role_applied": role, "results": results}

@router.patch("/{pedido}")
async def actualizar_pedido(
    pedido: str,
    update_data: PedidoUpdate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Actualiza campos específicos de un pedido registrando auditoría en historial."""
    data = update_data.model_dump(mode="json", exclude_unset=True)
    if not data:
        raise HTTPException(status_code=400, detail="Debe proporcionar al menos un campo para actualizar.")

    # Auto-registrar fecha_gestion (hora España) en cualquier acción operativa de gestión si no vino explícita
    _CAMPOS_GESTION = {
        "estado", "estado_pedido", "estado_albaran", "estado_transporte",
        "comentario", "comentario_final", "observaciones", "conteo",
        "canal_gestion", "gestor", "contraste_descarga", "alerta", "alerta2",
        "carga_confirmada_top", "tiene_albaran",
    }
    if any(k in data for k in _CAMPOS_GESTION):
        ahora_mad_patch = ahora_operativa_madrid()
        if not data.get("fecha_gestion"):
            data["fecha_gestion"] = ahora_mad_patch.strftime("%Y-%m-%d")
        if ("comentario" in data or "observaciones" in data or "comentario_final" in data) and not data.get("hora_comentario"):
            data["hora_comentario"] = ahora_mad_patch.strftime("%H:%M")

    role = user_info["role"]
    email = user_info["email"]
    prev_record = await pedido_repo.get_by_pedido(pedido)
    updated_record = await facade.actualizar_pedido(pedido, data, role, usuario_email=email)
    if not updated_record:
        raise HTTPException(status_code=404, detail=f"Pedido {pedido} no encontrado o no se pudo actualizar.")

    # Registrar candado de gestor (Híbrido A+B) si se editó Teléfono, Remolque, Ajeno o Conductor
    campos_bloqueados = registrar_edicion_manual_campos(
        pedido=pedido,
        campos_nuevos=data,
        autor=email,
        registro_previo=prev_record if isinstance(prev_record, dict) else None,
    )

    # Notificar al frontend vía SSE (campos planos para sincronización inmediata)
    sse_payload = {"pedido": pedido}
    if isinstance(updated_record, dict):
        sse_payload.update(updated_record)
    await broadcast_chat_event("pedido_updated", sse_payload)
    if isinstance(updated_record, dict):
        canal_patch = inferir_canal_gestion(
            canal_explicito=data.get("canal_gestion"),
            texto=f"{data.get('comentario') or ''} {data.get('observaciones') or ''}",
            fallback="Contrastación TMS",
        )
        programar_sync_inversa_pedido(updated_record, canal_hint=canal_patch)
    return {
        "message": "Pedido actualizado correctamente.",
        "role_applied": role,
        "pedido": updated_record,
        "campos_protegidos": campos_bloqueados,
    }

@router.post("/manual")
async def crear_pedido_manual(
    req: PedidoManualCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Crea un pedido manualmente (ej: CLIENTE_B o cargas rápidas) y lo sincroniza de inmediato."""
    clean_pedido = req.pedido.strip()
    if not clean_pedido:
        raise HTTPException(status_code=400, detail="El número de pedido es obligatorio.")
    
    data = req.model_dump(mode="json", exclude_none=True)
    data["pedido"] = clean_pedido
    if not data.get("origen_hoja"):
        data["origen_hoja"] = "Manual"
    if not data.get("zona"):
        data["zona"] = resolver_zona_pedido(data)
    if not data.get("gestor"):
        data["gestor"] = user_info.get("email") or "operador@orderflow.demo"
    if not data.get("fecha_base"):
        data["fecha_base"] = str(date.today())

    created = await pedido_repo.create_pedido(data)
    if not created:
        raise HTTPException(status_code=500, detail="No se pudo crear el pedido en la base de datos.")
    
    await facade.registrar_evento(
        pedido=clean_pedido,
        tipo_evento="ALTA_MANUAL",
        detalle=f"Pedido manual de {data.get('cliente', 'CLIENTE_B')} dado de alta por {user_info.get('email')}",
        usuario_email=user_info.get("email"),
        meta=data
    )
    await broadcast_chat_event("pedido_created", {"pedido": clean_pedido, "data": created})
    if isinstance(created, dict):
        programar_sync_inversa_pedido(
            {**created, "gestor": user_info.get("email") or data.get("gestor") or created.get("gestor")},
            canal_hint="Manual",
        )
    return {"status": "ok", "message": "Pedido creado exitosamente.", "pedido": created}

def _formatear_error_guardado_bd(status_code: int, raw_text: str) -> str:
    """Convierte errores técnicos de Supabase/PostgREST en mensajes claros en español para el operador."""
    txt = str(raw_text or "")
    up = txt.upper()
    if status_code in (401, 403):
        return "Tu sesión ha caducado o no tienes permisos para importar pedidos. Vuelve a iniciar sesión."
    if "PGRST204" in up or "COULD NOT FIND THE" in up:
        m = re.search(r"Could not find the '([^']+)' column", txt)
        campo = f" ('{m.group(1)}')" if m else ""
        return f"Hay una columna incompatible{campo} en los datos enviados. Recarga la página o avisa a soporte."
    if "21000" in up or "AFFECT ROW A SECOND TIME" in up:
        return "Hay números de pedido duplicados dentro del mismo lote pegado. Revisa la lista e inténtalo de nuevo."
    if "23505" in up or "DUPLICATE KEY" in up:
        return "Uno o más pedidos ya existen en la base de datos y no pudieron actualizarse al mismo tiempo."
    if "22001" in up or "VALUE TOO LONG" in up:
        return "Algún campo del lote pegado era demasiado largo (se desplazó una columna al copiar). Revisa las columnas e inténtalo de nuevo."
    if "22007" in up or "INVALID INPUT SYNTAX FOR TYPE DATE" in up or "TIMESTAMP" in up:
        return "Alguna fecha u hora del lote tiene un formato no válido. Revisa las columnas de fecha/hora e inténtalo de nuevo."
    if "22P02" in up or "INVALID INPUT SYNTAX" in up:
        return "Algún dato numérico o de texto tiene un formato inválido. Revisa las columnas pegadas e inténtalo de nuevo."
    if "PGRST102" in up or "ALL OBJECT KEYS MUST MATCH" in up:
        return "Las filas del lote no tienen las mismas columnas. Vuelve a pegar los datos desde Excel o TMS."
    if status_code >= 500:
        return "La base de datos no respondió a tiempo al guardar el lote. Inténtalo de nuevo en unos segundos."
    return "No se pudo guardar el lote de pedidos. Revisa los datos pegados e inténtalo de nuevo."


def _normalizar_fecha_iso_masivo(val: Any) -> Optional[str]:
    """Convierte fechas DD/MM/YYYY, DD.MM.YYYY, DD-MM-YYYY o YYYY-MM-DD a ISO estricto YYYY-MM-DD."""
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    m_iso = re.search(r"\b(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})\b", s)
    if m_iso:
        mo, da = int(m_iso.group(2)), int(m_iso.group(3))
        if 1 <= mo <= 12 and 1 <= da <= 31:
            return f"{m_iso.group(1)}-{mo:02d}-{da:02d}"
    m_eur = re.search(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|\d{2})\b", s)
    if m_eur:
        da, mo = int(m_eur.group(1)), int(m_eur.group(2))
        yr = f"20{m_eur.group(3)}" if len(m_eur.group(3)) == 2 else m_eur.group(3)
        if 1 <= mo <= 12 and 1 <= da <= 31:
            return f"{yr}-{mo:02d}-{da:02d}"
    return None


@router.post("/masivo")
async def crear_pedidos_masivos(
    req: PedidosMasivosCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Inserta múltiples pedidos de golpe (ej: 30 filas copiadas de TMS / CLIENTE_B)."""
    if not req.pedidos:
        raise HTTPException(status_code=400, detail="La lista de pedidos está vacía.")
    
    from backend.repositories.chat_repo import ahora_operativa_madrid
    email = user_info.get("email") or "operador@orderflow.demo"
    user_role = user_info.get("role", "operador")
    today_str = ahora_operativa_madrid().strftime("%Y-%m-%d")

    # Lista blanca estricta para prevenir Mass Assignment (alias mapeados luego a columnas reales de Supabase)
    allowed_fields = {
        "pedido", "cliente", "referencia", "nombre_destino", "lugar_destino", "lugar_origen", "cargador",
        "zona", "hora_entrega_drive", "hora_carga_drive", "hora_drive", "ventana_descarga_texto",
        "periodo_descarga", "periodo_descarga_tms", "fecha_base", "fecha_entrega_drive",
        "fecha_carga_drive", "fecha_drive", "fecha_descarga_tms", "fecha_carga_tms",
        "fecha_gestion", "hora_comentario", "canal_gestion", "conteo", "alerta", "alerta2", "estado_albaran",
        "remolque", "matricula", "matricula_tms", "telefono", "telefono_tms", "alias",
        "conductor", "ajeno", "estado", "estado_pedido", "estado_transporte",
        "estado_event_management", "observaciones", "comentario", "comentario_final",
        "gestor", "responsable", "origen_hoja", "archivo_origen", "palets", "peso",
    }
    if user_role == "administrator":
        allowed_fields.update({"precio", "ingreso", "margen"})

    dedup_by_pedido: Dict[str, Dict[str, Any]] = {}
    all_keys = set()
    for item in req.pedidos:
        if not isinstance(item, dict):
            continue
        ped_id = str(item.get("pedido", "")).strip()
        if not ped_id:
            continue
        safe_item = {k: v for k, v in item.items() if k in allowed_fields and v is not None}
        safe_item["pedido"] = ped_id
        # Mapear alias de frontend a columnas reales de pedidos_consulta antes de sanitizar
        if safe_item.get("periodo_descarga") and not safe_item.get("periodo_descarga_tms"):
            safe_item["periodo_descarga_tms"] = safe_item.pop("periodo_descarga")
        else:
            safe_item.pop("periodo_descarga", None)
        if safe_item.get("telefono_tms") and not safe_item.get("telefono"):
            safe_item["telefono"] = safe_item.pop("telefono_tms")
        else:
            safe_item.pop("telefono_tms", None)
        if safe_item.get("hora_carga_drive") and not safe_item.get("hora_drive"):
            safe_item["hora_drive"] = safe_item.pop("hora_carga_drive")
        else:
            safe_item.pop("hora_carga_drive", None)
        if safe_item.get("fecha_carga_drive") and not safe_item.get("fecha_drive"):
            safe_item["fecha_drive"] = safe_item.pop("fecha_carga_drive")
        else:
            safe_item.pop("fecha_carga_drive", None)
        if not safe_item.get("origen_hoja"):
            safe_item["origen_hoja"] = "Manual"
        if not safe_item.get("zona"):
            safe_item["zona"] = resolver_zona_pedido(safe_item)
        # No auto-asignar 'gestor = email' en altas masivas: los pedidos importados en lote deben
        # entrar en "Agenda de Pedidos (Hoy)" sin asignar para que los gestores los tomen con "Tomar".
        # (El autor de la importación ya queda registrado en pedidos_historial como ALTA_MASIVA.)
        if not safe_item.get("gestor"):
            safe_item.pop("gestor", None)
        # Normalizar todas las fechas entrantes a ISO estricto YYYY-MM-DD (evita que 07/12/2026 se guarde como 2026-07-12)
        for fk in ("fecha_descarga_tms", "fecha_entrega_drive", "fecha_base", "fecha_drive", "fecha_carga_tms", "fecha_gestion"):
            if safe_item.get(fk):
                norm_f = _normalizar_fecha_iso_masivo(safe_item[fk])
                if norm_f:
                    safe_item[fk] = norm_f
                else:
                    safe_item.pop(fk, None)
        fecha_operativa_item = (
            safe_item.get("fecha_descarga_tms")
            or safe_item.get("fecha_entrega_drive")
            or safe_item.get("fecha_base")
            or today_str
        )
        safe_item["fecha_base"] = fecha_operativa_item
        if not safe_item.get("fecha_descarga_tms"):
            safe_item["fecha_descarga_tms"] = fecha_operativa_item
        if not safe_item.get("fecha_entrega_drive"):
            safe_item["fecha_entrega_drive"] = fecha_operativa_item
        safe_item["actualizado_en"] = "now()"
        # Sanitizar contra el esquema real de pedidos_consulta (lugar_origen -> cargador, sin columnas fantasma)
        sanitized = sanitizar_registro_pedidos_consulta(safe_item)
        if not sanitized.get("pedido"):
            continue
        dedup_by_pedido[ped_id] = sanitized

    raw_cleaned = list(dedup_by_pedido.values())
    for row in raw_cleaned:
        all_keys.update(row.keys())

    if not raw_cleaned:
        raise HTTPException(status_code=400, detail="Ninguno de los pedidos tiene número de pedido válido.")

    # Armonizar claves entre todos los registros para evitar PGRST102
    cleaned_list = [{k: row.get(k, None) for k in all_keys} for row in raw_cleaned]

    headers = {**pedido_repo.headers, "Prefer": "resolution=merge-duplicates,return=representation"}
    client = get_http_client()
    res = await post_upsert_pedidos_resiliente(
        client,
        f"{pedido_repo.url}?on_conflict=pedido",
        headers,
        cleaned_list,
    )
    if res.status_code in [200, 201]:
        inserted = res.json()
        count = len(inserted) if isinstance(inserted, list) else len(cleaned_list)
        try:
            from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
            from backend.facades.buscador_facade import SEARCH_CACHE
            limpiar_raw_pedidos_cache(force_clear=True)
            SEARCH_CACHE.clear()
            facade.invalidar_cache()
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/pedidos.py:403] Error no bloqueante: %s", type(_exc).__name__)
        await facade.registrar_evento(
            pedido=cleaned_list[0]["pedido"],
            tipo_evento="ALTA_MASIVA",
            detalle=f"Importación masiva de {count} pedidos por {email}",
            usuario_email=email,
            meta={"count": count}
        )
        await broadcast_chat_event("pedidos_bulk_created", {"count": count})
        return {"status": "ok", "count": count, "message": f"Se han importado {count} pedidos exitosamente."}
    else:
        print(f"[Repo] Error en alta masiva ({res.status_code}): {res.text}")
        raise HTTPException(
            status_code=500 if res.status_code >= 500 else 400,
            detail=_formatear_error_guardado_bd(res.status_code, res.text),
        )

@router.get("/hoy")
async def obtener_pedidos_hoy(
    role: Optional[str] = Query(None),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Obtiene los pedidos de la jornada operativa activa (Hoy + Mañana + Seguimiento en curso)."""
    user_role = role if (role and user_info["role"] == "administrator") else user_info["role"]
    try:
        from zoneinfo import ZoneInfo
        now_m = datetime.now(ZoneInfo("Europe/Madrid"))
    except Exception:
        now_m = datetime.now(timezone(timedelta(hours=2)))
    today_str = now_m.strftime("%Y-%m-%d")
    tomorrow_str = (now_m + timedelta(days=1)).strftime("%Y-%m-%d")

    pedidos_hoy = await facade.obtener_pedidos_hoy(user_role, today_str, tomorrow_str=tomorrow_str)
    return {
        "count": len(pedidos_hoy),
        "fecha_hoy": today_str,
        "fecha_manana": tomorrow_str,
        "results": pedidos_hoy,
    }

@router.get("/auditoria/cambios-recientes")
async def listar_cambios_recientes(
    limit: int = Query(1000, ge=1, le=2000),
    ventana_horas: int = Query(48, ge=1, le=720),
    incluir_modificados: bool = Query(True),
    force_refresh: bool = Query(False),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Devuelve la bandeja viva de alertas por pedido dentro de `ventana_horas`
    y el mapa persistente de pedidos modificados en los últimos 30 días.
    """
    import asyncio
    raw_limit = min(max(limit * 2, 1000), 2000)
    if incluir_modificados:
        rows, pedidos_modificados = await asyncio.gather(
            pedido_repo.get_cambios_recientes(limit=raw_limit, since_hours=ventana_horas),
            pedido_repo.get_resumen_pedidos_modificados(days=30, force_refresh=force_refresh),
        )
    else:
        rows = await pedido_repo.get_cambios_recientes(limit=raw_limit, since_hours=ventana_horas)
        pedidos_modificados = {}
    items = agrupar_alertas_cambios_por_pedido(rows, limit=limit)
    return {
        "count": len(items),
        "ventana_horas": ventana_horas,
        "cambios": items,
        "pedidos_modificados": pedidos_modificados,
    }


@router.get("/{pedido}/historial")
async def consultar_historial_pedido(
    pedido: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Consulta la cronología de eventos y auditoría de un pedido."""
    historial = await facade.obtener_historial(pedido)
    return {"pedido": pedido, "count": len(historial), "historial": historial}

@router.post("/{pedido}/historial")
async def registrar_evento_historial(
    pedido: str,
    evento: HistorialEventoCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Registra un nuevo evento inmutable en el historial del pedido."""
    email = user_info.get("email") or "operador@orderflow.demo"
    result = await facade.registrar_evento(
        pedido=pedido,
        tipo_evento=evento.tipo_evento,
        detalle=evento.detalle,
        usuario_email=email,
        meta=getattr(evento, "meta", None),
        identificado=evento.identificado,
        accion_realizada=evento.accion_realizada,
        resultado=evento.resultado,
        comentario_final=evento.comentario_final,
        gestor=evento.gestor or email
    )
    try:
        ped_actual = await pedido_repo.get_by_pedido(pedido)
        if isinstance(ped_actual, dict):
            texto_ev = (evento.comentario_final or evento.detalle or evento.accion_realizada or "").strip()
            sync_row = {
                **ped_actual,
                "pedido": pedido,
                "gestor": evento.gestor or email,
            }
            if texto_ev:
                sync_row["comentario"] = texto_ev
            canal_ev = inferir_canal_gestion(
                texto=f"{evento.identificado or ''} {evento.accion_realizada or ''} {texto_ev}",
                tipo_evento=evento.tipo_evento,
                fallback="Contrastación TMS",
            )
            programar_sync_inversa_pedido(
                sync_row,
                canal_hint=canal_ev,
            )
    except Exception as e_sync:
        print(f"[Pedidos] Advertencia programando sync inversa tras historial #{pedido}: {e_sync}")
    return {"message": "Evento registrado en historial.", "evento": result}


class ResolverConflictoZonaRequest(BaseModel):
    campo: str
    accion: str  # "aceptar" | "mantener"


@router.get("/{pedido}/conflictos-zona")
async def obtener_conflictos_zona_pedido(
    pedido: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Devuelve campos protegidos por gestor y propuestas de cambio pendientes desde Excel de Zonas."""
    return obtener_estado_gobernanza_pedido(pedido)


@router.post("/{pedido}/conflictos-zona/resolver")
async def resolver_conflicto_zona_pedido(
    pedido: str,
    req: ResolverConflictoZonaRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Permite al gestor aceptar en 1 clic el valor nuevo de la Zona o mantener su dato protegido."""
    accion = (req.accion or "").strip().lower()
    if accion not in ("aceptar", "mantener"):
        raise HTTPException(status_code=400, detail="Acción inválida. Usa 'aceptar' o 'mantener'.")

    propuesta = resolver_conflicto_zona(pedido, req.campo, accion)
    if not propuesta:
        raise HTTPException(status_code=404, detail="No existe una propuesta pendiente de Zona para ese campo.")

    email = user_info.get("email") or "operador@orderflow.demo"
    role = user_info.get("role", "operador")
    updated_record = None

    if accion == "aceptar":
        valor_nuevo = propuesta.get("valor_zona")
        updated_record = await facade.actualizar_pedido(
            pedido,
            {req.campo: valor_nuevo},
            role,
            usuario_email=email,
        )
        await facade.registrar_evento(
            pedido=pedido,
            tipo_evento="CONFLICTO_ZONA_ACEPTADO",
            detalle=f"Aceptado dato de Zona en {propuesta.get('label')}: {propuesta.get('valor_actual')} → {valor_nuevo}",
            usuario_email=email,
            identificado=f"Gobernanza · {propuesta.get('zona') or 'Zona'}",
            accion_realizada=f"Aceptar {propuesta.get('label')} de Zona ({valor_nuevo})",
            resultado=json.dumps(propuesta, ensure_ascii=False),
            gestor=email,
        )
        if isinstance(updated_record, dict):
            await broadcast_chat_event("pedido_updated", {"pedido": pedido, **updated_record})
            programar_sync_inversa_pedido(updated_record, canal_hint="Contrastación TMS")
    else:
        await facade.registrar_evento(
            pedido=pedido,
            tipo_evento="CONFLICTO_ZONA_MANTENIDO",
            detalle=f"Mantenido dato protegido en {propuesta.get('label')}: {propuesta.get('valor_actual')} (descartado {propuesta.get('valor_zona')} de Zona)",
            usuario_email=email,
            identificado=f"Gobernanza · {propuesta.get('zona') or 'Zona'}",
            accion_realizada=f"Mantener {propuesta.get('label')} protegido ({propuesta.get('valor_actual')})",
            resultado=json.dumps(propuesta, ensure_ascii=False),
            gestor=email,
        )

    await broadcast_chat_event("zona_conflict_resolved", {"pedido": pedido, "campo": req.campo, "accion": accion})
    return {
        "success": True,
        "pedido": pedido,
        "campo": req.campo,
        "accion": accion,
        "pedido_actualizado": updated_record,
        "estado_gobernanza": obtener_estado_gobernanza_pedido(pedido),
    }


@router.get("/{pedido}/cambios")
async def consultar_cambios_pedido(
    pedido: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Devuelve la trazabilidad por campo (desde -> hasta) y solicitudes de corrección del pedido."""
    pedido_actual = await pedido_repo.get_by_pedido(pedido)
    historial = await facade.obtener_historial(pedido)
    data = construir_linea_tiempo_cambios(pedido_actual, historial)
    if not data.get("pedido"):
        data["pedido"] = pedido
    return data


@router.post("/{pedido}/solicitar-correccion")
async def solicitar_correccion_pedido(
    pedido: str,
    req: SolicitudCorreccionCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Registra una solicitud de corrección de dato para medir cuándo lo corrige la zona o transporte."""
    email = user_info.get("email") or "operador@orderflow.demo"
    ped_actual = await pedido_repo.get_by_pedido(pedido)
    campo = (req.campo or "general").strip()
    campo_label = CAMPOS_VIGILADOS.get(campo, "Dato general" if campo == "general" else campo)
    valor_actual = valor_legible(ped_actual.get(campo)) if (ped_actual and campo != "general") else ""
    zona_dest = (req.zona_destino or (ped_actual.get("zona") if ped_actual else "") or "").strip()

    meta = {
        "campo": campo,
        "campo_label": campo_label,
        "valor_esperado": (req.valor_esperado or "").strip(),
        "valor_al_solicitar": valor_actual or "(vacío)",
        "nota": (req.nota or "").strip(),
        "zona_destino": zona_dest,
        "solicitado_por": email,
    }
    resumen = f"Corrección solicitada ({campo_label})"
    if req.valor_esperado:
        resumen += f" → esperado: {req.valor_esperado.strip()}"
    if req.nota:
        resumen += f" · {req.nota.strip()}"

    result = await facade.registrar_evento(
        pedido=pedido,
        tipo_evento="SOLICITUD_CORRECCION",
        detalle=resumen,
        usuario_email=email,
        identificado=f"Solicitud a {zona_dest}" if zona_dest else "Solicitud de corrección",
        accion_realizada=resumen,
        resultado=json.dumps(meta, ensure_ascii=False),
        gestor=email,
    )
    await broadcast_chat_event("solicitud_correccion", {
        "pedido": pedido,
        "campo": campo,
        "campo_label": campo_label,
        "zona": zona_dest,
        "solicitado_por": email,
        "resumen": resumen,
    })
    return {"status": "ok", "message": "Solicitud de corrección registrada.", "solicitud": result}

@router.post("/{pedido_id}/albaran-review")
async def revisar_albaran_pedido(
    pedido_id: str,
    req: AlbaranReviewRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Permite al gestor validar el albarán recibido o solicitar una nueva foto clara al chofer."""
    ped = await pedido_repo.get_by_pedido(pedido_id)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    user_email = user_info.get("email", "gestor@orderflow.demo")

    if req.action == "aprobar":
        new_estado_albaran = "Validado"
        siglas_eff = derivar_siglas_usuario_py(user_info, fallback="OP")
        ahora_mad = ahora_operativa_madrid()
        hora_actual = ahora_mad.strftime("%H:%M")
        fecha_tp = f"{ahora_mad.day:02d}/{ahora_mad.month:02d}/{ahora_mad.year}"
        hora_tp = f"{ahora_mad.hour}:{ahora_mad.minute:02d}"
        fecha_iso = ahora_mad.strftime("%Y-%m-%d")

        conteo_nuevo = 1
        try:
            conteo_nuevo = max(1, int(float(str((ped or {}).get("conteo") or 0))) + 1)
        except (ValueError, TypeError):
            conteo_nuevo = 1

        traza_texto = f"Pedido cerrado (Albarán validado) / {siglas_eff} ; {fecha_tp} ; {hora_tp}"
        obs_prev = str((ped or {}).get("observaciones") or "").strip()
        obs_nueva = f"{obs_prev}\n{traza_texto}" if obs_prev else traza_texto

        update_aprob = {
            "estado_albaran": new_estado_albaran,
            "tiene_albaran": True,
            "estado": "Finalizado",
            "estado_transporte": "Completado",
            "estado_pedido": "Descargado",
            "estado_event_management": "Finalizado",
            "comentario": traza_texto,
            "comentario_final": traza_texto,
            "observaciones": obs_nueva,
            "fecha_gestion": fecha_iso,
            "hora_comentario": hora_actual,
            "canal_gestion": "WhatsApp",
            "conteo": str(conteo_nuevo),
            "gestor": siglas_eff,
        }
        await pedido_repo.update_pedido(pedido_id, update_aprob)
        try:
            await facade.registrar_evento(
                pedido=pedido_id,
                tipo_evento="ALBARAN_VALIDADO",
                detalle=f"Albarán validado y aprobado por {siglas_eff} ({user_email}). {traza_texto}",
                usuario_email=user_email
            )
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/pedidos.py:725] Error no bloqueante: %s", type(_exc).__name__)

        await broadcast_chat_event("pedido_updated", {
            "pedido": pedido_id,
            **update_aprob,
        })
        programar_sync_inversa_pedido(
            {
                **(ped if isinstance(ped, dict) else {"pedido": pedido_id}),
                "pedido": pedido_id,
                **update_aprob,
                "gestor": user_email,
            },
            canal_hint="WhatsApp",
        )
        # Notificar al conductor por WhatsApp automáticamente cuando se aprueba el albarán
        wa_notificado = False
        phone = ped.get("telefono")
        if phone and (req.notificar_whatsapp is not False):
            clean_phone = normalizar_telefono_whatsapp(phone)
            if clean_phone:
                destino_alb = ped.get("nombre_destino") or ped.get("lugar_destino") or "tu destino"
                wa_text = (
                    f"✅ ¡Albarán aprobado para tu viaje *#{pedido_id}* hacia *{destino_alb}*!\n"
                    f"La gestión y el cierre del servicio quedaron completados correctamente. ¡Muchas gracias y buen viaje!"
                )
                proxy_body = WhatsAppSendDirectProxy(
                    phone=clean_phone,
                    text=wa_text,
                    pedido_id=pedido_id,
                    from_bot=False,
                    pause_bot=False,
                    siglas=siglas_eff,
                    registrar_trazabilidad=False,
                )
                try:
                    await send_whatsapp_direct(body=proxy_body, user_info=user_info)
                    wa_notificado = True
                except Exception as e_wa:
                    print(f"[AlbaranReview] Error enviando confirmación de albarán aprobado al chofer: {e_wa}")

        return {
            "success": True, 
            "action": "aprobar", 
            "estado_albaran": new_estado_albaran,
            "estado": "Finalizado",
            "trazabilidad": traza_texto,
            "conteo": conteo_nuevo,
            "siglas": siglas_eff,
            "whatsapp_notificado": wa_notificado,
        }

    elif req.action == "rechazar_borroso":
        new_estado = "Requiere nueva foto"
        motivo_txt = (req.motivo or "").strip()
        update_rech = {
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_pedido_gestion": "En seguimiento",
            "estado_albaran": new_estado,
            "tiene_albaran": False,
            "estado_transporte": "En destino",
            "estado_event_management": "Fin de descarga",
        }
        await pedido_repo.update_pedido(pedido_id, update_rech)
        try:
            await facade.registrar_evento(
                pedido=pedido_id,
                tipo_evento="ALBARAN_RECHAZADO",
                detalle=f"Albarán rechazado ({motivo_txt or 'foto borrosa/incompleta'}). Viaje mantenido abierto para reenvío.",
                usuario_email=user_email
            )
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/pedidos.py:798] Error no bloqueante: %s", type(_exc).__name__)

        await broadcast_chat_event("pedido_updated", {
            "pedido": pedido_id,
            **update_rech,
        })

        # Preparar y enviar aviso al conductor por WhatsApp si no se desmarcó explícitamente
        motivo_extra = f" Motivo: {motivo_txt}." if motivo_txt else ""
        wa_text = (
            f"⚠️ Hola, la foto del albarán que nos enviaste para el viaje #{pedido_id} "
            f"no se aprecia con nitidez o le falta el sello de recepción.{motivo_extra} "
            f"Por favor, vuelve a tomar la foto bien enfocada y con buena iluminación para poder validar y cerrar el viaje."
        )
        wa_notificado = False
        phone = ped.get("telefono")
        if phone and (req.notificar_whatsapp is not False):
            clean_phone = normalizar_telefono_whatsapp(phone) or re.sub(r"[+ \-()]", "", phone)
            proxy_body = WhatsAppSendDirectProxy(
                phone=clean_phone,
                text=wa_text,
                pedido_id=pedido_id,
                from_bot=True,
                pause_bot=False
            )
            try:
                await send_whatsapp_direct(body=proxy_body, user_info=user_info)
                wa_notificado = True
            except Exception as e_wa:
                print(f"[AlbaranReview] Error enviando WhatsApp al chofer: {e_wa}")

        return {
            "success": True,
            "action": "rechazar_borroso",
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_albaran": new_estado,
            "tiene_albaran": False,
            "mensaje_chofer": wa_text,
            "whatsapp_notificado": wa_notificado,
        }

    else:
        raise HTTPException(status_code=400, detail="Acción no válida. Usar 'aprobar' o 'rechazar_borroso'")


@router.post("/{pedido_id}/upload-albaran")
async def subir_albaran_pedido(
    pedido_id: str,
    file: UploadFile = File(...),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """Sube un documento/foto de albarán para un pedido, actualizando su estado a 'Recibido' (Por Validar)."""
    ped = await pedido_repo.get_by_pedido(pedido_id)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="El archivo recibido está vacío.")
    if len(content) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="El archivo de albarán supera el tamaño máximo (20 MB).")

    # Determinar extensión y tipo MIME con pedido_id estrictamente sanitizado
    ext = Path(file.filename or "").suffix.lower() or ".jpg"
    if ext not in [".jpg", ".jpeg", ".png", ".webp", ".pdf"]:
        ext = ".jpg"
    mime = file.content_type or ("application/pdf" if ext == ".pdf" else "image/jpeg")
    safe_pedido_id = re.sub(r"[^A-Za-z0-9_-]", "", str(pedido_id)) or "sin_id"
    filename = f"albaran_{safe_pedido_id}_{int(datetime.now(timezone.utc).timestamp())}{ext}"

    # 1. Intentar subir a Supabase Storage (bucket 'albaranes')
    public_url = None
    try:
        from backend.services.bot_service import subir_albaran_supabase_storage
        public_url = await subir_albaran_supabase_storage(content, filename, mime_type=mime)
    except Exception as e_sb:
        print(f"[UploadAlbaran] Error subiendo a Supabase Storage: {e_sb}")

    # 2. Respaldo local si Supabase Storage no está disponible
    if not public_url:
        uploads_dir = (Path(__file__).resolve().parent.parent / "uploads" / "albaranes").resolve()
        uploads_dir.mkdir(parents=True, exist_ok=True)
        local_file = (uploads_dir / filename).resolve()
        if not local_file.is_relative_to(uploads_dir):
            raise HTTPException(status_code=400, detail="Nombre de archivo inválido.")
        local_file.write_bytes(content)
        public_url = f"/api/pedidos/albaranes/{filename}"

    # 3. Actualizar registro del pedido: con albarán pendiente queda 'En seguimiento' + 'Descargado' + 'Recibido'
    # Solo pasará a 'Finalizado' + 'Validado' cuando el gestor apruebe en /albaran-review.
    new_estado_albaran = "Recibido"
    now_iso = datetime.now(timezone.utc).isoformat()
    update_upload = {
        "albaran_documento_url": public_url,
        "estado_albaran": new_estado_albaran,
        "tiene_albaran": True,
        "fecha_recepcion_albaran": now_iso,
        "estado": "En seguimiento",
        "estado_transporte": "En destino",
        "estado_pedido": "Descargado",
        "estado_event_management": "Fin de descarga",
    }
    await pedido_repo.update_pedido(pedido_id, update_upload)

    # 4. Registrar en historial de auditoría
    user_email = user_info.get("email", "gestor@orderflow.demo")
    try:
        await facade.registrar_evento(
            pedido=pedido_id,
            tipo_evento="ALBARAN_SUBIDO",
            detalle=f"Albarán cargado ({file.filename or filename}) por {user_email}. Pendiente de revisión y validación del gestor.",
            usuario_email=user_email
        )
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/pedidos.py:913] Error no bloqueante: %s", type(_exc).__name__)

    # 5. Emitir evento SSE en tiempo real para sincronizar todas las pantallas
    await broadcast_chat_event("pedido_updated", {
        "pedido": pedido_id,
        **update_upload,
    })
    try:
        ped_post = await pedido_repo.get_by_pedido(pedido_id)
        if isinstance(ped_post, dict):
            programar_sync_inversa_pedido(
                {
                    **ped_post,
                    **update_upload,
                    "comentario": f"Albarán subido ({new_estado_albaran}, pendiente de validación)",
                },
                canal_hint="Contrastación TMS",
            )
    except Exception as e_sync:
        print(f"[Pedidos] Advertencia programando sync inversa tras upload-albaran #{pedido_id}: {e_sync}")

    return {
        "success": True,
        "albaran_url": public_url,
        "estado_albaran": new_estado_albaran,
        "tiene_albaran": True,
        "estado": "En seguimiento",
        "estado_pedido": "Descargado",
        "fecha_recepcion": now_iso
    }


@router.get("/{pedido_id}/observaciones")
async def listar_observaciones_y_alertas_pedido(
    pedido_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Devuelve la bitácora cronológica de observaciones manuales, llamadas, validaciones y alertas de un pedido."""
    historial = await facade.obtener_historial(pedido_id)
    tipos_relevantes = {
        "OBSERVACION_MANUAL",
        "VALIDACION_TMS_CARGA",
        "VALIDACION_TMS_DESCARGA",
        "SEGUIMIENTO_LLAMADA",
        "ALERTA_HORARIA_SEGUIMIENTO",
        "ALBARAN_RECIBIDO",
        "ALBARAN_SUBIDO",
        "ALBARAN_APROBADO",
        "ALBARAN_RECHAZADO",
    }
    items = []
    alertas_registradas = 0
    for ev in (historial or []):
        tipo = str(ev.get("tipo_evento") or "").upper()
        if tipo in ("ALERTA_HORARIA_SEGUIMIENTO", "SEGUIMIENTO_LLAMADA"):
            alertas_registradas += 1
        if tipo not in tipos_relevantes:
            continue
        meta_parsed = {}
        raw_res = ev.get("resultado")
        if isinstance(raw_res, str) and raw_res.strip().startswith("{"):
            try:
                meta_parsed = json.loads(raw_res)
            except Exception:
                meta_parsed = {}
        items.append({
            "id": ev.get("id") or f"{tipo}-{ev.get('creado_en')}",
            "tipo_evento": tipo,
            "detalle": ev.get("detalle") or ev.get("accion_realizada") or "",
            "usuario_email": ev.get("usuario_email") or ev.get("gestor") or "",
            "creado_en": ev.get("creado_en"),
            "meta": meta_parsed,
        })
    return {
        "pedido": pedido_id,
        "count": len(items),
        "alertas_registradas": alertas_registradas,
        "items": items,
    }


@router.post("/{pedido_id}/observacion")
async def crear_observacion_manual_pedido(
    pedido_id: str,
    req: ObservacionManualRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Agrega una observación manual cronológica al seguimiento del pedido sin sobrescribir las anteriores."""
    texto = (req.texto or "").strip()
    if not texto:
        raise HTTPException(status_code=400, detail="La observación no puede estar vacía.")

    ped = await pedido_repo.get_by_pedido(pedido_id)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    from backend.repositories.chat_repo import ahora_operativa_madrid, derivar_siglas_usuario_py

    email = user_info.get("email") or "operador@orderflow.demo"
    siglas = derivar_siglas_usuario_py(user_info, req.siglas, fallback="OP")
    categoria = (req.categoria or "General").strip() or "General"
    now_m = ahora_operativa_madrid()
    hora_str = now_m.strftime("%H:%M")

    meta = {
        "categoria": categoria,
        "siglas": siglas,
        "fijar_comentario_final": bool(req.fijar_comentario_final),
        "hora_madrid": hora_str,
    }
    detalle_fmt = f"[{categoria}] {siglas} ({hora_str}): {texto}"

    evento = await facade.registrar_evento(
        pedido=pedido_id,
        tipo_evento="OBSERVACION_MANUAL",
        detalle=texto,
        usuario_email=email,
        identificado=f"Obs · {categoria}",
        accion_realizada=detalle_fmt,
        resultado=json.dumps(meta, ensure_ascii=False),
        gestor=email,
    )

    canal_obs = inferir_canal_gestion(
        texto=f"{categoria} {texto}",
        fallback="Contrastación TMS",
    )
    ped_actual = None
    try:
        ped_actual = await pedido_repo.get_by_pedido(pedido_id)
    except Exception:
        ped_actual = None

    conteo_next = 1
    if isinstance(ped_actual, dict):
        try:
            conteo_next = max(1, int(float(str(ped_actual.get("conteo") or 0))) + 1)
        except (ValueError, TypeError):
            conteo_next = 1

    update_fields: Dict[str, Any] = {
        "comentario": texto,
        "comentario_final": f"{texto} / {siglas} ; {now_m.strftime('%d/%m/%Y')} ; {hora_str}",
        "observaciones": f"[{categoria}] {texto}",
        "hora_comentario": hora_str,
        "fecha_gestion": now_m.strftime("%Y-%m-%d"),
        "gestor": email,
        "canal_gestion": canal_obs,
        "conteo": conteo_next,
    }

    await pedido_repo.update_pedido(pedido_id, update_fields)
    await broadcast_chat_event("pedido_updated", {"pedido": pedido_id, **update_fields})
    if isinstance(ped_actual, dict):
        programar_sync_inversa_pedido(
            {**ped_actual, **update_fields},
            canal_hint=canal_obs,
        )
    return {
        "success": True,
        "pedido": pedido_id,
        "observacion": {
            "id": (evento or {}).get("id") or f"obs-{int(now_m.timestamp())}",
            "tipo_evento": "OBSERVACION_MANUAL",
            "detalle": texto,
            "usuario_email": email,
            "creado_en": (evento or {}).get("creado_en") or now_m.isoformat(),
            "meta": meta,
        },
    }


@router.post("/{pedido_id}/validar-hito")
async def validar_hito_horario_pedido(
    pedido_id: str,
    req: ValidarHitoRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Flujo guiado Gestor ↔ TMS ↔ IA ↔ Llamada / WhatsApp cuando se acerca o vence
    la hora de Carga o Descarga del pedido.
    """
    ped = await pedido_repo.get_by_pedido(pedido_id)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    from backend.repositories.chat_repo import ahora_operativa_madrid, derivar_siglas_usuario_py

    email = user_info.get("email") or "operador@orderflow.demo"
    siglas = derivar_siglas_usuario_py(user_info, req.siglas, fallback="OP")
    now_m = ahora_operativa_madrid()
    hora_str = now_m.strftime("%H:%M")
    iso_now = now_m.isoformat()
    accion = (req.accion or "").strip().lower()
    hito = (req.hito or "DESCARGA").strip().upper()
    num_alerta = int(req.numero_alerta or 0)
    destino = ped.get("nombre_destino") or ped.get("lugar_destino") or "destino"
    telefono = (ped.get("telefono") or ped.get("telefono_tms") or "").strip()

    update_fields: Dict[str, Any] = {}
    whatsapp_sent = False
    whatsapp_error = None
    detalle_log = ""
    tipo_ev = "ALERTA_HORARIA_SEGUIMIENTO"

    if accion == "confirmar_carga_tms":
        tipo_ev = "VALIDACION_TMS_CARGA"
        nota_extra = f" · {req.nota.strip()}" if req.nota and req.nota.strip() else ""
        detalle_log = f"Validado en TMS por {siglas} ({hora_str}): pedido CARGADO / En ruta.{nota_extra}"
        update_fields = {
            "carga_confirmada_top": True,
            "estado": "En seguimiento",
            "estado_pedido": "Cargado",
            "estado_transporte": "En ruta",
            "estado_event_management": "Cargado / En ruta",
            "comentario": detalle_log,
        }
        await pedido_repo.update_pedido(pedido_id, update_fields)

    elif accion == "confirmar_descarga_tms":
        tipo_ev = "VALIDACION_TMS_DESCARGA"
        nota_extra = f" · {req.nota.strip()}" if req.nota and req.nota.strip() else ""
        detalle_log = f"Validado en TMS por {siglas} ({hora_str}): pedido DESCARGADO (pendiente albarán).{nota_extra}"
        update_fields = {
            "carga_confirmada_top": True,
            "contraste_descarga": "Contrastada",
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_transporte": "En destino",
            "estado_event_management": "Fin de descarga",
            "fecha_descarga_real": iso_now,
            "comentario": detalle_log,
        }
        await pedido_repo.update_pedido(pedido_id, update_fields)

        if req.enviar_whatsapp:
            if not telefono:
                whatsapp_error = "El pedido no tiene teléfono asignado para solicitar el albarán."
            else:
                texto_wa = (req.mensaje_whatsapp or "").strip() or (
                    f"Hola, vemos que el pedido #{pedido_id} en {destino} ya figura descargado. "
                    f"Por favor envíanos por aquí la foto nítida del albarán sellado para cerrar el viaje. ¡Muchas gracias!"
                )
                try:
                    await send_whatsapp_direct(
                        WhatsAppSendDirectProxy(
                            phone=telefono,
                            text=texto_wa,
                            pedido_id=str(pedido_id),
                            from_bot=False,
                            pause_bot=False,
                            siglas=siglas,
                        ),
                        user_info=user_info,
                    )
                    whatsapp_sent = True
                    detalle_log += " Se solicitó albarán por WhatsApp."
                except Exception as e_wa:
                    whatsapp_error = str(e_wa)

    elif accion == "registrar_llamada":
        tipo_ev = "SEGUIMIENTO_LLAMADA"
        res_ll = (req.resultado_llamada or "intento").strip().lower()
        etiqueta_ll = {
            "contesto": "Llamada contestada",
            "no_contesto": "No contestó llamada (se recomienda WhatsApp)",
            "no_disponible": "No fue posible llamar (se recomienda WhatsApp)",
        }.get(res_ll, "Intento de llamada registrado")
        nota_extra = f" · {req.nota.strip()}" if req.nota and req.nota.strip() else ""
        detalle_log = f"[{hito} · Alerta #{num_alerta}] {siglas} ({hora_str}): {etiqueta_ll}.{nota_extra}"
        update_fields = {"comentario": detalle_log}
        await pedido_repo.update_pedido(pedido_id, update_fields)

    elif accion == "enviar_seguimiento_whatsapp":
        tipo_ev = "ALERTA_HORARIA_SEGUIMIENTO"
        if not telefono:
            raise HTTPException(status_code=400, detail="Este pedido no tiene número de teléfono para enviar WhatsApp.")
        texto_wa = (req.mensaje_whatsapp or "").strip()
        if not texto_wa:
            raise HTTPException(status_code=400, detail="El mensaje de WhatsApp no puede estar vacío.")
        await send_whatsapp_direct(
            WhatsAppSendDirectProxy(
                phone=telefono,
                text=texto_wa,
                pedido_id=str(pedido_id),
                from_bot=False,
                pause_bot=False,
                siglas=siglas,
            ),
            user_info=user_info,
        )
        # Si consultamos por descarga/albarán, dejar contexto activo para que la IA entienda "ya terminé" / "sí"
        low_wa = texto_wa.lower()
        if hito == "DESCARGA" or "descarg" in low_wa or "albar" in low_wa or "cerr" in low_wa:
            try:
                from backend.repositories.chat_repo import ChatRepository, normalizar_telefono_chat
                tel_ctx = normalizar_telefono_chat(telefono)
                if tel_ctx:
                    await ChatRepository().set_contexto(
                        tel_ctx,
                        "ESPERANDO_CONFIRMACION_CIERRE",
                        [{"pedido": str(pedido_id)}],
                        ttl_minutes=120,
                    )
            except Exception as e_ctx:
                print(f"[Pedidos] Advertencia guardando contexto cierre para #{pedido_id}: {e_ctx}")
        whatsapp_sent = True
        etiqueta_al = "Pre-alerta" if num_alerta == 0 else f"Alerta #{num_alerta}"
        detalle_log = f"[{hito} · {etiqueta_al}] WhatsApp validado y enviado por {siglas} ({hora_str}): \"{texto_wa[:120]}\""
        update_fields = {"comentario": detalle_log}
        await pedido_repo.update_pedido(pedido_id, update_fields)

    else:
        raise HTTPException(status_code=400, detail=f"Acción no soportada: {accion}")

    meta = {
        "accion": accion,
        "hito": hito,
        "numero_alerta": num_alerta,
        "siglas": siglas,
        "hora_madrid": hora_str,
        "whatsapp_sent": whatsapp_sent,
        "resultado_llamada": req.resultado_llamada,
    }
    await facade.registrar_evento(
        pedido=pedido_id,
        tipo_evento=tipo_ev,
        detalle=detalle_log,
        usuario_email=email,
        identificado=f"{hito} · Alerta #{num_alerta}",
        accion_realizada=detalle_log,
        resultado=json.dumps(meta, ensure_ascii=False),
        gestor=email,
    )
    if update_fields:
        await broadcast_chat_event("pedido_updated", {"pedido": pedido_id, **update_fields})
        canal_hito = (
            "WhatsApp"
            if accion == "enviar_seguimiento_whatsapp" or whatsapp_sent
            else ("Outbound" if accion == "registrar_llamada" else "Contrastación TMS")
        )
        try:
            conteo_prev = int(float(ped.get("conteo") or 0))
        except (TypeError, ValueError):
            conteo_prev = 0
        sync_row = {
            **ped,
            **update_fields,
            "pedido": pedido_id,
            "gestor": siglas,
            "canal_gestion": canal_hito,
            "conteo": conteo_prev + 1,
            "hora_comentario": hora_str,
            "fecha_gestion": now_m.strftime("%Y-%m-%d"),
        }
        programar_sync_inversa_pedido(
            sync_row,
            canal_hint=canal_hito,
        )

    return {
        "success": True,
        "pedido": pedido_id,
        "accion": accion,
        "whatsapp_sent": whatsapp_sent,
        "whatsapp_error": whatsapp_error,
        "updated_fields": update_fields,
        "detalle": detalle_log,
    }


@router.post("/{pedido_id}/sugerir-observacion-ia")
async def sugerir_observacion_ia_desde_whatsapp(
    pedido_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Lee el historial de WhatsApp asociado al pedido (por pedido_id y teléfono del conductor)
    y redacta con IA una observación operativa limpia lista para guardar/copiar a TMS.
    """
    from backend.repositories.chat_repo import ChatRepository
    from backend.services.trazabilidad_service import sugerir_observacion_ia_por_chat

    pedido = await pedido_repo.get_by_pedido(pedido_id)
    if not pedido:
        raise HTTPException(status_code=404, detail=f"Pedido #{pedido_id} no encontrado.")

    chat_r = ChatRepository()
    by_ped = await chat_r.get_messages_by_pedido(str(pedido_id))
    tel = str(pedido.get("telefono") or "").strip()
    by_phone = await chat_r.get_messages_by_phone(tel) if tel else []

    seen_ids = set()
    combinados = []
    for m in (by_ped or []) + (by_phone or []):
        mid = m.get("id")
        key = f"id:{mid}" if mid is not None else f"{m.get('creado_en')}|{m.get('direccion')}|{(m.get('texto') or '')[:60]}"
        if key in seen_ids:
            continue
        seen_ids.add(key)
        combinados.append(m)
    combinados.sort(key=lambda x: str(x.get("creado_en") or ""))

    res = await sugerir_observacion_ia_por_chat(pedido, combinados)
    return {"status": "ok", "pedido": pedido_id, **res}


@router.get("/albaranes/{file_path:path}")
async def descargar_albaran_autenticado(
    file_path: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Sirve archivos de albarán/adjuntos previa autenticación (Bearer o X-Internal-API-Key).
    Busca primero en respaldo local y luego en el bucket privado 'albaranes' de Supabase Storage.
    """
    from fastapi.responses import Response
    from backend.services.bot_service import extraer_ruta_storage_albaran, descargar_albaran_supabase_storage

    safe_rel = extraer_ruta_storage_albaran(f"/api/pedidos/albaranes/{file_path}")
    if not safe_rel:
        raise HTTPException(status_code=400, detail="Ruta de archivo de albarán inválida.")

    # 1. Respaldo local (solo archivos planos dentro de backend/uploads/albaranes)
    if "/" not in safe_rel:
        uploads_dir = (Path(__file__).resolve().parent.parent / "uploads" / "albaranes").resolve()
        local_candidate = (uploads_dir / safe_rel).resolve()
        if local_candidate.is_relative_to(uploads_dir) and local_candidate.is_file():
            return FileResponse(
                str(local_candidate),
                headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"},
            )

    # 2. Bucket privado 'albaranes' en Supabase Storage (incluye subcarpetas como chat_media/...)
    downloaded = await descargar_albaran_supabase_storage(safe_rel)
    if downloaded:
        content_bytes, content_type = downloaded
        return Response(
            content=content_bytes,
            media_type=content_type,
            headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"},
        )

    raise HTTPException(status_code=404, detail="Archivo de albarán no encontrado")


@router.get("/{pedido_id}/albaran-archivo")
async def descargar_albaran_por_pedido(
    pedido_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Sirve de forma autenticada el albarán asociado a un pedido, soportando tanto
    rutas nuevas (/api/pedidos/albaranes/...) como URLs públicas heredadas de Supabase Storage.
    """
    from fastapi.responses import Response
    from backend.services.bot_service import extraer_ruta_storage_albaran, descargar_albaran_supabase_storage

    ped = await pedido_repo.get_by_pedido(pedido_id)
    if not ped:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    raw_url = ped.get("albaran_documento_url") or ped.get("foto_albaran") or ped.get("url_albaran") or ""
    safe_rel = extraer_ruta_storage_albaran(str(raw_url))
    if not safe_rel:
        raise HTTPException(status_code=404, detail="El pedido no tiene un archivo de albarán accesible.")

    if "/" not in safe_rel:
        uploads_dir = (Path(__file__).resolve().parent.parent / "uploads" / "albaranes").resolve()
        local_candidate = (uploads_dir / safe_rel).resolve()
        if local_candidate.is_relative_to(uploads_dir) and local_candidate.is_file():
            return FileResponse(
                str(local_candidate),
                headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"},
            )

    downloaded = await descargar_albaran_supabase_storage(safe_rel)
    if downloaded:
        content_bytes, content_type = downloaded
        return Response(
            content=content_bytes,
            media_type=content_type,
            headers={"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff"},
        )

    raise HTTPException(status_code=404, detail="Archivo de albarán no encontrado en almacenamiento")

