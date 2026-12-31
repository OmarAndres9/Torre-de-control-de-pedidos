# ==============================================================================
# INTELIGENCIA DE GRUPOS WHATSAPP (HUMAN-IN-THE-LOOP)
# Lee mensajes de grupos (@g.us), detecta novedades operativas sobre pedidos
# (cierres, pedidos nuevos/actualizados, cambios de matrícula/cita, incidencias)
# y crea propuestas pendientes de AVAL explícito del gestor antes de aplicar.
# NUNCA responde en grupos ni modifica pedidos sin aprobación humana.
# ==============================================================================

import asyncio
import hashlib
import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend import config
from backend.http_client import get_http_client

_GROUP_SUGGESTIONS_FILE = Path(__file__).resolve().parent.parent / "ia_grupo_sugerencias.json"
_SUGGESTIONS_LOCK = threading.Lock()
_SUGGESTIONS_LIST: List[Dict[str, Any]] = []
_SEEN_FINGERPRINTS: set = set()
_FILE_LOADED = False
_CLOUD_HYDRATED = False
_CLOUD_SYNC_TASK: Optional[Any] = None
_MAX_SUGGESTIONS = 150


def _parse_group_sender_and_body(raw_text: Optional[str]) -> Tuple[Optional[str], str]:
    txt = str(raw_text or "").strip()
    m = re.match(r"^\[([^\]]{1,60})\]:\s*([\s\S]*)$", txt)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return None, txt


def _extraer_pedidos_de_texto(texto: str) -> List[str]:
    """Extrae identificadores de pedidos (ej. 28501234, 38123456, TEST-WA-3847) evitando teléfonos."""
    encontrados: List[str] = []

    def _add(val: str):
        v = val.strip().upper()
        if v and v not in encontrados:
            encontrados.append(v)

    # 1. Pedidos de prueba explícitos TEST-...
    for m in re.finditer(r"\b(TEST-[A-Z0-9-]{2,20})\b", texto, flags=re.IGNORECASE):
        _add(m.group(1))

    # 2. Pedidos numéricos típicos CLIENTE_A/CLIENTE_B/TMS (7-9 dígitos, excluyendo prefijos telefónicos +34/+57)
    # Limpiar números con prefijo '+' o secuencias de 10+ dígitos (teléfonos/LIDs)
    sin_telefonos = re.sub(r"\+\s*\d[\d\s\-]{7,}", " ", texto)
    sin_telefonos = re.sub(r"\b\d{10,}\b", " ", sin_telefonos)

    for m in re.finditer(r"(?:#|\b(?:pedido|ped|tte|ref|orden|carga|viaje)[\s.:#-]*|(?<!\d))(\d{7,9})(?!\d)", sin_telefonos, flags=re.IGNORECASE):
        cand = m.group(1)
        # Descartar posibles móviles españoles de 9 dígitos que empiecen por 6 o 7 si vienen solos sin prefijo de pedido
        prefix_ctx = sin_telefonos[max(0, m.start() - 12):m.start()].lower()
        es_movil_es = len(cand) == 9 and cand[0] in ("6", "7") and not any(k in prefix_ctx for k in ("#", "ped", "tte", "viaje", "orden"))
        if not es_movil_es:
            _add(cand)

    return encontrados[:15]


def _extraer_datos_estructurados(texto: str) -> Dict[str, List[str]]:
    upper = texto.upper()
    remolques = list(dict.fromkeys(
        m.group(1).replace(" ", "").replace("-", "")
        for m in re.finditer(r"\b(R\s*[-]?\s*\d{4}\s*[-]?\s*[A-Z]{3})\b", upper)
    ))
    matriculas = list(dict.fromkeys(
        m.group(1).replace(" ", "").replace("-", "")
        for m in re.finditer(r"(?<![A-Z0-9])(\d{4}\s*[-]?\s*[A-Z]{3})\b", upper)
    ))
    horarios = list(dict.fromkeys(
        m.group(0).strip()
        for m in re.finditer(r"\b([01]?\d|2[0-3]):[0-5]\d(?:\s*-\s*([01]?\d|2[0-3]):[0-5]\d)?\b", texto)
    ))
    tiene_archivo = bool(
        re.search(r"(\.xlsx?|\.csv|\.pdf|albar[aá]n|\[documento\]|\[imagen\]|https?://[^\s]+/albaranes/)", texto, flags=re.IGNORECASE)
    )
    return {
        "matriculas": matriculas[:6],
        "remolques": remolques[:6],
        "horarios": horarios[:6],
        "tiene_archivo": tiene_archivo,
    }


def analizar_mensaje_grupo_local(
    texto: str,
    grupo_jid: str,
    nombre_grupo: Optional[str] = None,
    remitente: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Analiza un mensaje recibido en un grupo de WhatsApp (@g.us) y determina si contiene
    información operativa accionable sobre pedidos que deba validar un gestor.
    Retorna None si es charla trivial sin valor operativo.
    """
    parsed_sender, cuerpo = _parse_group_sender_and_body(texto)
    sender_final = remitente or parsed_sender or "Participante del grupo"
    clean_body = cuerpo.strip()
    if not clean_body or len(clean_body) < 4:
        return None

    lower = clean_body.lower()
    norm = (
        lower.replace("á", "a")
        .replace("é", "e")
        .replace("í", "i")
        .replace("ó", "o")
        .replace("ú", "u")
        .replace("ü", "u")
    )

    pedidos = _extraer_pedidos_de_texto(clean_body)
    datos = _extraer_datos_estructurados(clean_body)

    # Palabras clave por categoría operativa
    kw_cierre = (
        "ya cerraron", "ya cerro", "cerrados", "cerrado", "finalizados", "finalizado",
        "ya descargaron", "ya descargo", "descargados", "descargado", "entregados", "entregado",
        "fin de descarga", "cierre de pedido", "cierres", "albaran subido", "albaran entregado",
        "albaranes", "pod recibido", "completados", "completado",
    )
    kw_nuevos_act = (
        "pedidos nuevos", "pedido nuevo", "nuevos pedidos", "nuevo pedido",
        "actualizado", "actualizados", "actualizacion", "nueva planificacion",
        "planificacion actualizada", "excel actualizado", "consolidado actualizado",
        "nuevas cargas", "nueva carga", "cargas nuevas", "subo excel", "adjunto excel",
        "listado actualizado", "rutas actualizadas", "añadir pedido", "agregar pedido",
        "reprogramado", "reprogramados", "modificacion de ruta",
    )
    kw_cambio_datos = (
        "cambio de matricula", "cambia matricula", "nueva matricula", "matricula correcta",
        "cambio de remolque", "nuevo remolque", "remolque correcto",
        "cambio de hora", "cambio horario", "nueva cita", "nueva hora", "adelanta cita", "retrasa cita",
        "cambio de chofer", "cambio de conductor", "nuevo telefono", "cambio de destino",
    )
    kw_anulacion_incidencia = (
        "anulado", "anulados", "cancelado", "cancelados", "se anula", "se cancela",
        "rechazo", "rechazado", "reclamacion", "rotura", "averia", "accidente",
        "retraso", "demora", "incidencia", "retenido", "parado", "no carga", "sin mercancia",
    )
    kw_carga_ruta = (
        "ya cargo", "ya cargaron", "cargando", "cargado", "salio de planta",
        "en ruta", "en camino", "en muelle", "llego a destino", "en destino", "atracado",
    )

    es_cierre = any(k in norm for k in kw_cierre)
    es_nuevos_act = any(k in norm for k in kw_nuevos_act)
    es_cambio_datos = any(k in norm for k in kw_cambio_datos)
    es_anulacion = any(k in norm for k in ("anulado", "anulados", "cancelado", "cancelados", "se anula", "se cancela"))
    es_incidencia = any(k in norm for k in kw_anulacion_incidencia)
    es_carga_ruta = any(k in norm for k in kw_carga_ruta)

    # Evitar falsos positivos en saludos o charla sin pedidos ni contexto logístico
    tiene_contexto_pedido = bool(
        pedidos
        or datos["matriculas"]
        or datos["remolques"]
        or any(w in norm for w in ("pedido", "carga", "descarga", "albaran", "ruta", "planificacion", "excel", "tms", "muelle", "cita", "camion", "remolque", "matricula"))
    )
    if not tiene_contexto_pedido:
        return None
    if not (es_cierre or es_nuevos_act or es_cambio_datos or es_incidencia or es_carga_ruta):
        # Solo si menciona explícitamente >=1 número de pedido + horario o archivo, igual avisar como novedad
        if not (pedidos and (datos["horarios"] or datos["tiene_archivo"] or datos["matriculas"] or datos["remolques"])):
            return None

    grupo_label = (nombre_grupo or "").strip() or "Grupo WhatsApp"
    peds_str = ", ".join(f"#{p}" for p in pedidos[:6]) if pedidos else "sin nº explícito"
    categoria = "NOVEDAD_OPERATIVA"
    titulo = "Novedad operativa detectada en grupo"
    accion_tipo = "REGISTRAR_OBSERVACION"
    accion_label = "Registrar observación en el/los pedido(s) tras tu validación"
    update_propuesto: Dict[str, Any] = {}

    if es_anulacion:
        categoria = "ANULACION"
        titulo = f"Posible anulación / cancelación ({peds_str})"
        accion_tipo = "MARCAR_INCIDENCIA_ANULACION"
        accion_label = "Marcar alerta de anulación/cancelación y registrar observación"
        update_propuesto = {
            "alerta2": True,
            "alerta": f"[Grupo {grupo_label}] Posible anulación reportada por {sender_final}",
        }
    elif es_cierre:
        categoria = "CIERRE_PEDIDOS"
        titulo = f"Pedidos reportados como descargados / pendientes de albarán ({peds_str})"
        accion_tipo = "CERRAR_PEDIDOS"
        accion_label = "Marcar como Descargado (En seguimiento, pendiente validación albarán) y registrar trazabilidad"
        update_propuesto = {
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_transporte": "En destino",
            "estado_event_management": "Fin de descarga",
            "contraste_descarga": "Descargada",
            "carga_confirmada_top": True,
        }
    elif es_nuevos_act:
        categoria = "PEDIDOS_NUEVOS_ACTUALIZADOS"
        titulo = f"Pedidos nuevos o actualización de planificación ({peds_str})"
        accion_tipo = "REGISTRAR_ACTUALIZACION"
        accion_label = "Registrar aviso de actualización / revisar nueva carga o Excel"
        update_propuesto = {}
        if datos["horarios"] and pedidos:
            update_propuesto["hora_entrega_drive"] = datos["horarios"][0]
    elif es_cambio_datos:
        categoria = "CAMBIO_DATOS"
        titulo = f"Cambio de matrícula, remolque o cita ({peds_str})"
        accion_tipo = "ACTUALIZAR_DATOS"
        partes_acc = []
        if datos["matriculas"]:
            update_propuesto["matricula_tms"] = datos["matriculas"][0]
            partes_acc.append(f"matrícula → {datos['matriculas'][0]}")
        if datos["remolques"]:
            update_propuesto["remolque"] = datos["remolques"][0]
            partes_acc.append(f"remolque → {datos['remolques'][0]}")
        if datos["horarios"]:
            update_propuesto["hora_entrega_drive"] = datos["horarios"][0]
            partes_acc.append(f"hora prevista → {datos['horarios'][0]}")
        accion_label = (
            f"Aplicar cambio ({', '.join(partes_acc)})"
            if partes_acc
            else "Registrar cambio de datos en observaciones del pedido"
        )
    elif es_incidencia:
        categoria = "INCIDENCIA_RETRASO"
        titulo = f"Incidencia o demora reportada en grupo ({peds_str})"
        accion_tipo = "MARCAR_INCIDENCIA"
        accion_label = "Activar alerta de incidencia y registrar detalle del grupo"
        update_propuesto = {
            "alerta2": True,
            "alerta": f"[Grupo {grupo_label}] {clean_body[:110]}",
        }
    elif es_carga_ruta:
        categoria = "HITO_CARGA_RUTA"
        if any(k in norm for k in ("en muelle", "llego a destino", "en destino", "atracado")):
            titulo = f"Llegada a muelle / destino reportada ({peds_str})"
            accion_tipo = "MARCAR_EN_DESTINO"
            accion_label = "Actualizar estado a En destino / Llegada a descarga"
            update_propuesto = {
                "estado_pedido": "En destino",
                "estado_transporte": "En destino",
                "estado_event_management": "Llegada al lugar de descarga",
                "carga_confirmada_top": True,
            }
        elif any(k in norm for k in ("en ruta", "en camino", "salio de planta")):
            titulo = f"Salida a ruta reportada ({peds_str})"
            accion_tipo = "MARCAR_EN_RUTA"
            accion_label = "Actualizar estado a En ruta (Seguimiento 2)"
            update_propuesto = {
                "estado": "Seguimiento 2",
                "estado_pedido": "En tránsito",
                "estado_transporte": "En ruta",
                "carga_confirmada_top": True,
            }
        else:
            titulo = f"Carga confirmada en grupo ({peds_str})"
            accion_tipo = "MARCAR_CARGADO"
            accion_label = "Actualizar estado a Pedido cargado"
            update_propuesto = {
                "estado": "Pedido cargado",
                "estado_pedido": "Recogido",
                "carga_confirmada_top": True,
            }
    else:
        titulo = f"Información relevante detectada ({peds_str})"
        if datos["matriculas"]:
            update_propuesto["matricula_tms"] = datos["matriculas"][0]
        if datos["remolques"]:
            update_propuesto["remolque"] = datos["remolques"][0]
        if datos["horarios"]:
            update_propuesto["hora_entrega_drive"] = datos["horarios"][0]

    resumen_ia = (
        f"En «{grupo_label}», {sender_final} compartió información operativa: "
        f"{titulo}. Requiere tu validación antes de integrar cambios."
    )

    return {
        "grupo_jid": grupo_jid.lower(),
        "nombre_grupo": grupo_label,
        "remitente": sender_final,
        "mensaje_original": clean_body[:800],
        "categoria": categoria,
        "titulo": titulo,
        "resumen_ia": resumen_ia,
        "accion_tipo": accion_tipo,
        "accion_propuesta": accion_label,
        "pedidos_detectados": pedidos,
        "datos_detectados": datos,
        "update_propuesto": update_propuesto,
    }


def _make_fingerprint(grupo_jid: str, mensaje: str, message_id: Optional[str] = None) -> str:
    if message_id:
        return f"mid:{str(message_id).strip()}"
    norm_msg = re.sub(r"\s+", " ", str(mensaje or "").strip().lower())[:240]
    base = f"{grupo_jid.lower()}|{norm_msg}"
    return "fp:" + hashlib.sha1(base.encode("utf-8", errors="ignore")).hexdigest()[:20]


def _load_file():
    global _FILE_LOADED
    if _FILE_LOADED:
        return
    with _SUGGESTIONS_LOCK:
        if _FILE_LOADED:
            return
        if _GROUP_SUGGESTIONS_FILE.exists():
            try:
                raw = json.loads(_GROUP_SUGGESTIONS_FILE.read_text(encoding="utf-8"))
                if isinstance(raw, list):
                    _SUGGESTIONS_LIST.clear()
                    _SUGGESTIONS_LIST.extend([x for x in raw if isinstance(x, dict)][:_MAX_SUGGESTIONS])
                    for item in _SUGGESTIONS_LIST:
                        fp = item.get("fingerprint")
                        if fp:
                            _SEEN_FINGERPRINTS.add(fp)
            except Exception as e:
                print(f"[GrupoIA] Advertencia leyendo archivo local: {e}")
        _FILE_LOADED = True


def _save_file(sync_cloud: bool = True):
    with _SUGGESTIONS_LOCK:
        try:
            del _SUGGESTIONS_LIST[_MAX_SUGGESTIONS:]
            tmp = _GROUP_SUGGESTIONS_FILE.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(_SUGGESTIONS_LIST, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, _GROUP_SUGGESTIONS_FILE)
        except Exception as e:
            print(f"[GrupoIA] Advertencia guardando archivo local: {e}")
    if sync_cloud:
        _schedule_cloud_sync()


async def _sync_suggestions_to_supabase_now() -> bool:
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return False
    try:
        with _SUGGESTIONS_LOCK:
            snap = list(_SUGGESTIONS_LIST[:_MAX_SUGGESTIONS])
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        }
        pending_count = sum(1 for s in snap if s.get("estado") == "pendiente")
        payload = {
            "id": "ia_grupo_sugerencias",
            "status": "synced",
            "phone": str(pending_count),
            "qr": json.dumps(snap, ensure_ascii=False),
            "reconnect_attempts": 0,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        res = await client.post(url, headers=headers, json=payload, timeout=5.0)
        return res.status_code in [200, 201, 204]
    except Exception as e:
        print(f"[GrupoIA] Advertencia sincronizando sugerencias en Supabase: {e}")
        return False


def _schedule_cloud_sync():
    global _CLOUD_SYNC_TASK
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _CLOUD_SYNC_TASK is not None and not _CLOUD_SYNC_TASK.done():
        return

    async def _debounced():
        await asyncio.sleep(1.5)
        await _sync_suggestions_to_supabase_now()

    _CLOUD_SYNC_TASK = loop.create_task(_debounced())


async def hydrate_group_suggestions_from_supabase(force: bool = False) -> int:
    global _CLOUD_HYDRATED
    _load_file()
    if _CLOUD_HYDRATED and not force:
        return len(_SUGGESTIONS_LIST)
    _CLOUD_HYDRATED = True
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return len(_SUGGESTIONS_LIST)
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.ia_grupo_sugerencias&select=qr"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(url, headers=headers, timeout=5.0)
        if res.status_code != 200:
            return len(_SUGGESTIONS_LIST)
        rows = res.json() or []
        if not rows or not rows[0].get("qr"):
            return len(_SUGGESTIONS_LIST)
        parsed = json.loads(rows[0]["qr"])
        if isinstance(parsed, list):
            with _SUGGESTIONS_LOCK:
                existing_ids = {s.get("id") for s in _SUGGESTIONS_LIST}
                added = 0
                for item in parsed:
                    if not isinstance(item, dict) or not item.get("id"):
                        continue
                    if item["id"] not in existing_ids:
                        _SUGGESTIONS_LIST.append(item)
                        existing_ids.add(item["id"])
                        if item.get("fingerprint"):
                            _SEEN_FINGERPRINTS.add(item["fingerprint"])
                        added += 1
                _SUGGESTIONS_LIST.sort(key=lambda x: str(x.get("creado_en") or ""), reverse=True)
                del _SUGGESTIONS_LIST[_MAX_SUGGESTIONS:]
            if added > 0:
                _save_file(sync_cloud=False)
                print(f"[GrupoIA] Restauradas {added} sugerencias de grupos desde Supabase.")
    except Exception as e:
        print(f"[GrupoIA] Advertencia hidratando sugerencias desde Supabase: {e}")
    return len(_SUGGESTIONS_LIST)


def procesar_y_registrar_mensaje_grupo(
    texto: str,
    grupo_jid: str,
    nombre_grupo: Optional[str] = None,
    remitente: Optional[str] = None,
    message_id: Optional[str] = None,
    creado_en: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Analiza un mensaje de grupo y, si contiene información valiosa de pedidos,
    lo registra como propuesta 'pendiente' (sin tocar ningún pedido).
    """
    _load_file()
    if not grupo_jid or not str(grupo_jid).lower().endswith("@g.us"):
        return None
    fp = _make_fingerprint(grupo_jid, texto, message_id=message_id)
    with _SUGGESTIONS_LOCK:
        if fp in _SEEN_FINGERPRINTS:
            return None

    analyzed = analizar_mensaje_grupo_local(
        texto=texto,
        grupo_jid=grupo_jid,
        nombre_grupo=nombre_grupo,
        remitente=remitente,
    )
    if not analyzed:
        return None

    record = {
        "id": uuid.uuid4().hex[:12],
        "fingerprint": fp,
        "estado": "pendiente",  # 'pendiente' | 'aprobada' | 'descartada'
        "creado_en": creado_en or datetime.now(timezone.utc).isoformat(),
        "resuelto_por": None,
        "resuelto_en": None,
        "resultado_detalle": None,
        **analyzed,
    }
    with _SUGGESTIONS_LOCK:
        _SEEN_FINGERPRINTS.add(fp)
        _SUGGESTIONS_LIST.insert(0, record)
        del _SUGGESTIONS_LIST[_MAX_SUGGESTIONS:]
    _save_file(sync_cloud=True)
    return dict(record)


def listar_sugerencias_grupo(estado: str = "pendiente", limit: int = 50) -> Dict[str, Any]:
    _load_file()
    est_norm = str(estado or "pendiente").strip().lower()
    with _SUGGESTIONS_LOCK:
        pending_count = sum(1 for s in _SUGGESTIONS_LIST if s.get("estado") == "pendiente")
        if est_norm in ("todas", "all"):
            items = list(_SUGGESTIONS_LIST[:limit])
        else:
            items = [s for s in _SUGGESTIONS_LIST if s.get("estado") == est_norm][:limit]
    return {
        "pending_count": pending_count,
        "total_count": len(_SUGGESTIONS_LIST),
        "items": items,
    }


def obtener_sugerencia_grupo(sug_id: str) -> Optional[Dict[str, Any]]:
    _load_file()
    with _SUGGESTIONS_LOCK:
        for s in _SUGGESTIONS_LIST:
            if s.get("id") == sug_id:
                return dict(s)
    return None


async def marcar_sugerencia_grupo_resuelta(
    sug_id: str,
    nuevo_estado: str,
    actor: str,
    resultado_detalle: str = "",
) -> Optional[Dict[str, Any]]:
    _load_file()
    updated = None
    now_iso = datetime.now(timezone.utc).isoformat()
    with _SUGGESTIONS_LOCK:
        for idx, s in enumerate(_SUGGESTIONS_LIST):
            if s.get("id") == sug_id:
                s["estado"] = nuevo_estado
                s["resuelto_por"] = actor
                s["resuelto_en"] = now_iso
                s["resultado_detalle"] = resultado_detalle
                updated = dict(s)
                break
    if updated is not None:
        _save_file(sync_cloud=False)
        await _sync_suggestions_to_supabase_now()
    return updated
