# ==============================================================================
# SERVICIO DE DETECCIÓN, AUDITORÍA Y LÍNEA DE TIEMPO DE CAMBIOS DE DATOS
# Compara cambios campo a campo en ingestas Excel (Zonas / TMS) y App,
# lee metadatos internos de .xlsx y reconstruye periodos "desde -> hasta".
# ==============================================================================

import logging
import io
import math
import os
import re
import json
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Tuple

from backend import config as backend_config
from backend.http_client import get_http_client
from backend.events import broadcast_chat_event, SSE_SUBSCRIBERS

# Campos vigilados para trazabilidad y reclamos (columna BD -> etiqueta humana)
CAMPOS_VIGILADOS: Dict[str, str] = {
    "hora_entrega_drive": "Hora de entrega",
    "fecha_entrega_drive": "Fecha de entrega",
    "hora_drive": "Hora de carga",
    "fecha_drive": "Fecha de carga",
    "matricula": "Matrícula tractora",
    "matricula_tms": "Matrícula TMS",
    "remolque": "Remolque",
    "conductor": "Conductor",
    "telefono": "Teléfono",
    "ajeno": "Transportista / Ajeno",
    "referencia": "Referencia",
    "lugar_destino": "Lugar de descarga",
    "nombre_destino": "Nombre destino",
    "ventana_descarga_texto": "Ventana de descarga",
    "periodo_descarga_tms": "Periodo TMS",
    "observaciones": "Observaciones",
    "zona": "Zona",
}

_VALORES_VACIOS = {
    "", "S/D", "S/R", "SIN DATOS", "SIN HORA", "SIN REFERENCIA",
    "SIN INFORMACION", "SIN INFORMACIÓN", "SIN INFO", "SIN TELEFONO",
    "SIN TELÉFONO", "-", "NAN", "NONE", "NULL", "N/A"
}


def extraer_metadatos_excel(
    file_bytes: Optional[bytes] = None,
    file_path: Optional[str] = None
) -> Dict[str, Any]:
    """
    Extrae autor de última modificación y fecha desde docProps/core.xml de un .xlsx.
    No depende de SharePoint ni de APIs externas; falla en silencio devolviendo {}.
    """
    meta: Dict[str, Any] = {}
    try:
        src = io.BytesIO(file_bytes) if file_bytes else file_path
        if src and (file_bytes or (isinstance(file_path, str) and os.path.isfile(file_path))):
            if not file_path or str(file_path).lower().endswith(".xlsx") or file_bytes:
                if zipfile.is_zipfile(src):
                    if isinstance(src, io.BytesIO):
                        src.seek(0)
                    with zipfile.ZipFile(src, "r") as zf:
                        if "docProps/core.xml" in zf.namelist():
                            xml_data = zf.read("docProps/core.xml")
                            root = ET.fromstring(xml_data)
                            ns = {
                                "cp": "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
                                "dc": "http://purl.org/dc/elements/1.1/",
                                "dcterms": "http://purl.org/dc/terms/",
                            }
                            last_mod = root.findtext("cp:lastModifiedBy", default="", namespaces=ns).strip()
                            creator = root.findtext("dc:creator", default="", namespaces=ns).strip()
                            modified = root.findtext("dcterms:modified", default="", namespaces=ns).strip()
                            if last_mod:
                                meta["last_modified_by"] = last_mod
                            if creator:
                                meta["creator"] = creator
                            if modified:
                                meta["modified_at"] = modified
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/services/cambios_service.py:83] Error no bloqueante: %s", type(_exc).__name__)

    if not meta.get("modified_at") and file_path and os.path.isfile(file_path):
        try:
            mtime = os.path.getmtime(file_path)
            meta["modified_at"] = datetime.fromtimestamp(mtime, tz=timezone.utc).isoformat()
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/services/cambios_service.py:90] Error no bloqueante: %s", type(_exc).__name__)

    return meta


def valor_legible(valor: Any) -> str:
    """Devuelve una representación limpia del valor o '' si está vacío/marcador."""
    if valor is None:
        return ""
    if hasattr(valor, "isoformat"):
        s = valor.isoformat()
    else:
        s = str(valor)
    s = re.sub(r"\s+", " ", s).strip()
    if s.upper() in _VALORES_VACIOS:
        return ""
    if re.match(r"^\d+\.0+$", s):
        s = re.sub(r"\.0+$", "", s)
    return s


def _normalizar_fecha(s: str) -> str:
    m_iso = re.match(r"^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$", s)
    if m_iso:
        return m_iso.group(1)
    m_es = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", s)
    if m_es:
        d, mo, y = int(m_es.group(1)), int(m_es.group(2)), int(m_es.group(3))
        if 1 <= d <= 31 and 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return s


def _normalizar_hora(s: str) -> str:
    # Normaliza tokens tipo 8:00 o 08:00:00 -> 08:00 (también dentro de rangos "8:00 - 14:00")
    def _rep(match: re.Match) -> str:
        h = int(match.group(1))
        mi = int(match.group(2))
        return f"{h:02d}:{mi:02d}"

    res = re.sub(r"\b(\d{1,2}):(\d{2})(?::\d{2})?\b", _rep, s)
    res = re.sub(r"\s*-\s*", " - ", res)
    return re.sub(r"\s+", " ", res).strip()


def normalizar_valor_comparacion(campo: str, valor: Any) -> str:
    """Normaliza un valor según el tipo de campo para evitar falsos positivos al comparar."""
    s = valor_legible(valor)
    if not s:
        return ""

    if campo.startswith("fecha_"):
        return _normalizar_fecha(s)

    if campo.startswith("hora_") or campo in ("ventana_descarga_texto", "periodo_descarga_tms"):
        return _normalizar_hora(s).upper()

    if campo in ("matricula", "matricula_tms", "remolque"):
        return re.sub(r"[\s\-]+", "", s.upper())

    if campo == "telefono":
        return re.sub(r"[\s\-\(\)\.]+", "", s)

    if campo == "zona":
        return s.upper()

    return s.upper() if campo in ("referencia",) else s


def detectar_cambios_pedido(
    existente: Dict[str, Any],
    nuevo_merged: Dict[str, Any],
    campos: Optional[Dict[str, str]] = None
) -> Dict[str, Dict[str, str]]:
    """
    Compara un registro existente en BD contra el registro fusionado que se va a guardar.
    Solo reporta diferencias reales tras normalizar.
    """
    if not existente or not nuevo_merged:
        return {}

    objetivo = campos or CAMPOS_VIGILADOS
    cambios: Dict[str, Dict[str, str]] = {}

    for campo, label in objetivo.items():
        antes_raw = existente.get(campo)
        despues_raw = nuevo_merged.get(campo)
        norm_antes = normalizar_valor_comparacion(campo, antes_raw)
        norm_despues = normalizar_valor_comparacion(campo, despues_raw)

        if norm_antes != norm_despues:
            antes_disp = valor_legible(antes_raw) or "(vacío)"
            despues_disp = valor_legible(despues_raw) or "(vacío)"
            cambios[campo] = {
                "label": label,
                "antes": antes_disp,
                "despues": despues_disp,
            }

    return cambios


def construir_resumen_cambios(cambios: Dict[str, Dict[str, str]]) -> str:
    """Genera un texto resumido y legible de los cambios de un pedido."""
    partes = []
    for info in cambios.values():
        partes.append(f"{info['label']}: {info['antes']} → {info['despues']}")
    return " | ".join(partes)


def construir_origen_label(origen_info: Optional[Dict[str, Any]]) -> str:
    """Construye una etiqueta clara del origen del cambio."""
    info = origen_info or {}
    origen = (info.get("origen") or "sistema").lower()
    archivo = info.get("archivo") or ""
    zona = info.get("zona") or ""

    if origen == "app_web":
        return "App Web"
    if origen == "tms":
        return f"TMS · {archivo}" if archivo else "TMS"
    if origen in ("zona_excel", "zona") or zona:
        pref = f"Excel Zona {zona}" if zona else "Excel Zona"
        return f"{pref} · {archivo}" if archivo else pref
    if archivo:
        return f"Excel · {archivo}"
    return "Sincronización ETL"


def _get_supabase_config(headers: Optional[Dict[str, str]] = None) -> Tuple[str, Dict[str, str]]:
    sb_url = (backend_config.SUPABASE_URL or os.getenv("SUPABASE_URL", "")).rstrip("/")
    sb_key = backend_config.SUPABASE_KEY or os.getenv("SUPABASE_KEY", "")
    hdrs = dict(headers) if headers else {
        "apikey": sb_key,
        "Authorization": f"Bearer {sb_key}",
        "Content-Type": "application/json",
    }
    return sb_url, hdrs


async def _notificar_cambio_sse(
    eventos_cambio: List[Dict[str, Any]],
    origen_info: Dict[str, Any],
    origen_label: str
):
    """Emite evento SSE en tiempo real (individual o agrupado si son varios pedidos)."""
    if not eventos_cambio:
        return

    autor = origen_info.get("last_modified_by") or origen_info.get("autor") or ""
    archivo = origen_info.get("archivo") or ""
    zona = origen_info.get("zona") or ""
    modificado_en = origen_info.get("modified_at") or datetime.now(timezone.utc).isoformat()

    if len(eventos_cambio) == 1:
        ev = eventos_cambio[0]
        payload = {
            "modo": "individual",
            "pedido": ev["pedido"],
            "origen": origen_info.get("origen", "etl"),
            "origen_label": origen_label,
            "archivo": archivo,
            "zona": ev.get("zona") or zona,
            "autor": autor,
            "modificado_en": modificado_en,
            "cambios": ev["cambios"],
            "resumen": ev["resumen"],
        }
    else:
        destacados = [
            {
                "pedido": e["pedido"],
                "zona": e.get("zona") or zona,
                "resumen": e["resumen"],
            }
            for e in eventos_cambio[:8]
        ]
        payload = {
            "modo": "lote",
            "count": len(eventos_cambio),
            "origen": origen_info.get("origen", "etl"),
            "origen_label": origen_label,
            "archivo": archivo,
            "zona": zona,
            "autor": autor,
            "modificado_en": modificado_en,
            "cambios_destacados": destacados,
        }

    await broadcast_chat_event("dato_modificado", payload)

    # Si el ETL corre como worker independiente sin suscriptores SSE locales, intentar reenvío interno opcional
    if not SSE_SUBSCRIBERS:
        backend_url = (os.getenv("FASTAPI_URL") or os.getenv("BACKEND_URL") or "").strip().rstrip("/")
        internal_key = os.getenv("INTERNAL_API_KEY", "").strip()
        if backend_url and internal_key:
            try:
                client = get_http_client()
                await client.post(
                    f"{backend_url}/api/ingest/notify-cambio",
                    headers={"X-Internal-API-Key": internal_key},
                    json=payload,
                    timeout=5.0,
                )
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/services/cambios_service.py:295] Error no bloqueante: %s", type(_exc).__name__)


async def registrar_cambios_lote(
    eventos_cambio: List[Dict[str, Any]],
    origen_info: Optional[Dict[str, Any]] = None,
    client=None,
    headers: Optional[Dict[str, str]] = None,
    emitir_sse: bool = True
) -> int:
    """
    Inserta en Supabase (pedidos_historial) todos los cambios detectados en un lote
    y emite la alerta en tiempo real vía SSE.
    """
    if not eventos_cambio:
        return 0

    info = origen_info or {}
    sb_url, base_headers = _get_supabase_config(headers)
    if not sb_url:
        return 0

    origen_label = construir_origen_label(info)
    autor = info.get("last_modified_by") or info.get("autor") or ""
    archivo = info.get("archivo") or ""
    modificado_excel_en = info.get("modified_at") or ""

    rows = []
    for ev in eventos_cambio:
        meta_json = {
            "origen": info.get("origen", "etl"),
            "origen_label": origen_label,
            "archivo": archivo,
            "zona": ev.get("zona") or info.get("zona") or "",
            "hoja": ev.get("hoja") or "",
            "autor": autor,
            "modificado_excel_en": modificado_excel_en,
            "cambios": ev["cambios"],
        }
        rows.append({
            "pedido": str(ev["pedido"]),
            "tipo_evento": "CAMBIO_DATO",
            "identificado": origen_label,
            "accion_realizada": ev["resumen"],
            "resultado": json.dumps(meta_json, ensure_ascii=False),
            "comentario_final": f"Archivo: {archivo}" if archivo else None,
            "gestor": autor or origen_label,
        })

    http_client = client or get_http_client()
    historial_url = f"{sb_url}/rest/v1/pedidos_historial"
    post_headers = {**base_headers, "Prefer": "return=minimal"}

    insertados = 0
    chunk_size = 200
    for i in range(0, len(rows), chunk_size):
        chunk = rows[i:i + chunk_size]
        try:
            resp = await http_client.post(historial_url, headers=post_headers, json=chunk)
            if resp.status_code == 400 and "Could not find the" in resp.text:
                missing_cols = re.findall(r"Could not find the '([^']+)' column", resp.text)
                if missing_cols:
                    cleaned_chunk = [
                        {k: v for k, v in r.items() if k not in missing_cols}
                        for r in chunk
                    ]
                    resp = await http_client.post(historial_url, headers=post_headers, json=cleaned_chunk)
            if resp.status_code in (200, 201, 204):
                insertados += len(chunk)
            else:
                print(f"[Cambios] Error guardando historial lote (HTTP {resp.status_code}): {resp.text[:200]}")
        except Exception as e:
            print(f"[Cambios] Error de red guardando historial lote: {e}")

    if emitir_sse:
        await _notificar_cambio_sse(eventos_cambio, info, origen_label)

    return insertados


def _parse_dt(val: Optional[str]) -> Optional[datetime]:
    if not val or not isinstance(val, str):
        return None
    s = val.strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def formatear_duracion(desde_iso: Optional[str], hasta_iso: Optional[str] = None) -> str:
    """Devuelve una duración legible entre dos timestamps ISO (ej: '3 d 4 h' o '25 min')."""
    d1 = _parse_dt(desde_iso)
    if not d1:
        return ""
    d2 = _parse_dt(hasta_iso) if hasta_iso else datetime.now(timezone.utc)
    if not d2:
        return ""
    secs = int((d2 - d1).total_seconds())
    if secs < 0:
        return ""
    mins = secs // 60
    if mins < 1:
        return "< 1 min"
    if mins < 60:
        return f"{mins} min"
    hours = mins // 60
    rem_mins = mins % 60
    if hours < 24:
        return f"{hours} h {rem_mins} m" if rem_mins else f"{hours} h"
    days = hours // 24
    rem_hours = hours % 24
    return f"{days} d {rem_hours} h" if rem_hours else f"{days} d"


def _parse_json_seguro(raw: Any) -> Optional[Dict[str, Any]]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip().startswith("{"):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return None
    return None


def construir_linea_tiempo_cambios(
    pedido_actual: Optional[Dict[str, Any]],
    historial: List[Dict[str, Any]]
) -> Dict[str, Any]:
    """
    Reconstruye a partir de pedidos_historial:
    1. 'por_campo': para cada campo modificado, todos sus valores con 'desde' -> 'hasta' y duración.
    2. 'eventos': lista cronológica (más reciente primero) de eventos CAMBIO_DATO.
    3. 'solicitudes': lista de solicitudes de corrección vinculadas con su respuesta si ya cambió.
    """
    eventos_cambio: List[Dict[str, Any]] = []
    solicitudes_raw: List[Dict[str, Any]] = []

    for ev in historial or []:
        tipo = (ev.get("tipo_evento") or "").upper()
        meta = _parse_json_seguro(ev.get("campos_modificados")) or _parse_json_seguro(ev.get("resultado")) or {}

        if tipo == "CAMBIO_DATO" and isinstance(meta.get("cambios"), dict):
            eventos_cambio.append({
                "id": ev.get("id"),
                "creado_en": ev.get("creado_en"),
                "modificado_excel_en": meta.get("modificado_excel_en") or "",
                "origen": meta.get("origen") or "etl",
                "origen_label": meta.get("origen_label") or ev.get("identificado") or "Sincronización",
                "archivo": meta.get("archivo") or "",
                "zona": meta.get("zona") or "",
                "hoja": meta.get("hoja") or "",
                "autor": meta.get("autor") or ev.get("gestor") or ev.get("usuario_email") or "",
                "resumen": ev.get("accion_realizada") or ev.get("detalle") or "",
                "cambios": meta["cambios"],
            })
        elif tipo == "SOLICITUD_CORRECCION":
            solicitudes_raw.append({
                "id": ev.get("id"),
                "creado_en": ev.get("creado_en"),
                "campo": meta.get("campo") or "general",
                "campo_label": meta.get("campo_label") or CAMPOS_VIGILADOS.get(meta.get("campo", ""), meta.get("campo") or "General"),
                "valor_esperado": meta.get("valor_esperado") or "",
                "valor_al_solicitar": meta.get("valor_al_solicitar") or "",
                "nota": meta.get("nota") or ev.get("accion_realizada") or "",
                "zona_destino": meta.get("zona_destino") or "",
                "solicitado_por": meta.get("solicitado_por") or ev.get("gestor") or ev.get("usuario_email") or "",
            })

    # Ordenar eventos de cambio de más antiguo a más reciente para construir periodos "desde -> hasta"
    eventos_asc = sorted(eventos_cambio, key=lambda x: x.get("creado_en") or "")

    fecha_creacion = (pedido_actual or {}).get("creado_en")
    historial_por_campo: Dict[str, List[Dict[str, Any]]] = {}

    for ev in eventos_asc:
        ts = ev.get("creado_en")
        for campo, cinfo in ev["cambios"].items():
            if not isinstance(cinfo, dict):
                continue
            label = cinfo.get("label") or CAMPOS_VIGILADOS.get(campo, campo)
            antes = cinfo.get("antes", "(vacío)")
            despues = cinfo.get("despues", "(vacío)")

            lista = historial_por_campo.setdefault(campo, [])
            if not lista:
                # Periodo inicial antes del primer cambio detectado
                lista.append({
                    "campo": campo,
                    "label": label,
                    "valor": antes,
                    "desde": fecha_creacion,
                    "hasta": ts,
                    "duracion_texto": formatear_duracion(fecha_creacion, ts),
                    "es_actual": False,
                    "origen_label": "Registro previo",
                    "autor": "",
                    "archivo": "",
                    "hoja": "",
                    "modificado_excel_en": "",
                })
            else:
                # Cerrar el periodo anterior en ts
                lista[-1]["hasta"] = ts
                lista[-1]["duracion_texto"] = formatear_duracion(lista[-1].get("desde"), ts)
                lista[-1]["es_actual"] = False

            lista.append({
                "campo": campo,
                "label": label,
                "valor": despues,
                "desde": ts,
                "hasta": None,
                "duracion_texto": formatear_duracion(ts, None),
                "es_actual": True,
                "origen_label": ev.get("origen_label") or "",
                "autor": ev.get("autor") or "",
                "archivo": ev.get("archivo") or "",
                "hoja": ev.get("hoja") or "",
                "modificado_excel_en": ev.get("modificado_excel_en") or "",
            })

    por_campo = []
    for campo, periodos in historial_por_campo.items():
        # Ordenar periodos dejando los más recientes primero o cronológico (enviamos cronológico ascendente + último cambio)
        por_campo.append({
            "campo": campo,
            "label": CAMPOS_VIGILADOS.get(campo, periodos[0]["label"]),
            "total_cambios": max(len(periodos) - 1, 0),
            "valor_actual": periodos[-1]["valor"] if periodos else "",
            "ultimo_cambio_en": periodos[-1]["desde"] if periodos else None,
            "periodos": periodos,
        })

    por_campo.sort(key=lambda x: x.get("ultimo_cambio_en") or "", reverse=True)

    # Vincular solicitudes de corrección con el primer cambio posterior de ese campo
    solicitudes = []
    for sol in solicitudes_raw:
        sol_dt = _parse_dt(sol.get("creado_en"))
        campo_sol = sol.get("campo", "general")
        match_ev = None
        for ev in eventos_asc:
            ev_dt = _parse_dt(ev.get("creado_en"))
            if sol_dt and ev_dt and ev_dt < sol_dt:
                continue
            if campo_sol == "general" or campo_sol in ev["cambios"]:
                match_ev = ev
                break

        item = dict(sol)
        if match_ev:
            cambio_match = match_ev["cambios"].get(campo_sol) if campo_sol in match_ev["cambios"] else None
            item["atendida"] = True
            item["atendida_en"] = match_ev.get("creado_en")
            item["tiempo_respuesta_texto"] = formatear_duracion(sol.get("creado_en"), match_ev.get("creado_en"))
            item["origen_respuesta"] = match_ev.get("origen_label") or ""
            item["autor_respuesta"] = match_ev.get("autor") or ""
            item["valor_nuevo"] = cambio_match.get("despues") if cambio_match else match_ev.get("resumen")
        else:
            item["atendida"] = False
            item["atendida_en"] = None
            item["tiempo_respuesta_texto"] = formatear_duracion(sol.get("creado_en"), None)
            item["origen_respuesta"] = ""
            item["autor_respuesta"] = ""
            item["valor_nuevo"] = ""
        solicitudes.append(item)

    eventos_desc = sorted(eventos_cambio, key=lambda x: x.get("creado_en") or "", reverse=True)

    return {
        "pedido": (pedido_actual or {}).get("pedido") or "",
        "creado_en": fecha_creacion,
        "total_cambios": len(eventos_desc),
        "por_campo": por_campo,
        "eventos": eventos_desc,
        "solicitudes": solicitudes,
    }


def es_valor_vacio_bd(val: Any) -> bool:
    """Determina si un campo almacenado en Supabase está vacío o contiene un marcador placeholder."""
    if val is None:
        return True
    if isinstance(val, str):
        return val.strip().upper() in _VALORES_VACIOS
    return False


_CAMPOS_TEXTO_DESCRIPTIVO = {"nombre_destino", "lugar_destino", "lugar_origen", "cargador", "conductor", "ajeno"}
_CAMPOS_MATRICULA_TEXTO = {"remolque", "matricula_tms"}


def es_valor_basura_campo(campo: str, val: Any) -> bool:
    """
    Detecta valores basura/placeholder (como '1', '0', '2' heredados de columnas desplazadas
    en cargas masivas) que NO deben bloquear el enriquecimiento desde Zonas/TMS
    ni guardarse como texto real de destino, teléfono o matrícula.
    """
    if es_valor_vacio_bd(val):
        return True
    s = str(val).strip()
    if campo in _CAMPOS_TEXTO_DESCRIPTIVO:
        # Un destino/conductor/transportista nunca es solo 1-3 dígitos ('1', '1.0', '0', '12.0') ni 1 solo símbolo
        if re.fullmatch(r"\d{1,3}(?:[.,]0+)?", s):
            return True
        if len(s) == 1 and not s.isalpha():
            return True
    elif campo == "telefono":
        digits = re.sub(r"\D", "", s)
        if len(digits) < 6:
            return True
    elif campo in _CAMPOS_MATRICULA_TEXTO:
        alnum = re.sub(r"[^A-Za-z0-9]", "", s)
        if len(alnum) < 3:
            return True
    return False


_CAMPOS_ASIGNACION_WEB = {"gestor", "responsable"}
_CAMPOS_RESPALDO_ZONA = {"nombre_destino", "lugar_destino", "lugar_origen", "cargador", "matricula_tms", "peso"}
_CAMPOS_NUMERICOS_PEDIDOS = {"precio", "ingreso", "margen", "peso", "distancia_km"}

# Límites exactos de columnas VARCHAR(N) en database/schema.sql para evitar HTTP 400 (22001) en Supabase
_LIMITES_VARCHAR_PEDIDOS_CONSULTA: Dict[str, int] = {
    "cliente": 50,
    "hora_comentario": 50,
    "estado_transporte": 50,
    "estado_pedido": 50,
    "ventana_descarga_inicio": 50,
    "ventana_descarga_fin": 50,
    "cumplimiento_horario": 50,
    "eta_estimada": 50,
    "estado_albaran": 50,
    "contraste_descarga": 50,
    "modo_vigilancia_bot": 50,
    "pedido": 100,
    "telefono": 100,
    "remolque": 100,
    "zona": 100,
    "origen_hoja": 100,
    "hora_drive": 100,
    "hora_entrega_drive": 100,
    "periodo_descarga_tms": 100,
    "matricula_tms": 100,
    "estado": 100,
    "canal_gestion": 100,
    "alerta": 100,
    "estado_pedido_gestion": 100,
    "ventana_descarga_texto": 100,
    "numero_albaran": 100,
    "responsable": 100,
    "jefe_trafico": 100,
    "referencia": 150,
    "alias": 150,
    "estado_event_management": 150,
    "gestor": 150,
    "usuario_contraste_descarga": 150,
    "ajeno": 200,
    "archivo_origen": 200,
    "lugar_destino": 200,
    "cargador": 200,
    "conductor": 200,
    "nombre_destino": 300,
}

COLUMNAS_VALIDAS_PEDIDOS_CONSULTA = frozenset({
    "actualizado_en", "ajeno", "albaran_documento_url", "alerta", "alerta2", "alias",
    "archivo_origen", "canal_gestion", "carga_confirmada_top", "cargador", "cliente",
    "comentario", "comentario_final", "comentario_transporte_interno", "conductor",
    "conteo", "contraste_descarga", "creado_en", "cumplimiento_horario", "distancia_km",
    "estado", "estado_albaran", "estado_event_management", "estado_pedido",
    "estado_pedido_gestion", "estado_transporte", "eta_estimada", "fecha_base",
    "fecha_carga_tms", "fecha_contraste_descarga", "fecha_descarga_real",
    "fecha_descarga_tms", "fecha_drive", "fecha_entrega_drive", "fecha_gestion",
    "fecha_recepcion_albaran", "formula_whatsapp", "gestor", "hora_comentario",
    "hora_drive", "hora_entrega_drive", "ingreso", "jefe_trafico", "lugar_destino",
    "margen", "matricula_tms", "modo_vigilancia_bot", "nombre_destino",
    "numero_albaran", "observaciones", "origen_hoja", "pedido",
    "periodo_descarga_tms", "peso", "precio", "referencia", "remolque",
    "responsable", "telefono", "tiempo_estimado_minutos", "tiene_albaran",
    "usuario_contraste_descarga", "ventana_descarga_fin", "ventana_descarga_inicio",
    "ventana_descarga_texto", "zona",
})


def _sanitizar_num_pedido_db(val: Any) -> Optional[float]:
    """Normaliza campos NUMERIC de pedidos_consulta evitando NaN, Inf o cadenas vacías."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        fval = float(val)
        return None if (math.isnan(fval) or math.isinf(fval)) else fval
    s = str(val).replace("€", "").strip()
    if not s or s.upper() in _VALORES_VACIOS:
        return None
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        fval = float(s)
        return None if (math.isnan(fval) or math.isinf(fval)) else fval
    except (ValueError, TypeError):
        return None


def sanitizar_registro_pedidos_consulta(rec: Dict[str, Any]) -> Dict[str, Any]:
    """
    Mapea alias ETL ('matricula'/'tractora' -> 'matricula_tms', 'lugar_origen' -> 'cargador'),
    descarta claves inexistentes en Supabase y sanea campos numéricos antes del UPSERT.
    Para registros provenientes de Excels de Zona, evita contaminar 'matricula_tms' si ya
    existe 'remolque' en la fila de Zona (usando 'matricula' como respaldo de 'remolque' si 'remolque' está vacío).
    """
    if not rec or not isinstance(rec, dict):
        return {}
    clean = dict(rec)
    es_zona = _es_registro_zona(clean)

    origen_alt = clean.pop("lugar_origen", None)
    if origen_alt and es_valor_vacio_bd(clean.get("cargador")):
        clean["cargador"] = origen_alt

    for alias_mat in ("matricula", "tractora"):
        mat_alt = clean.pop(alias_mat, None)
        if not mat_alt:
            continue
        if es_zona:
            if es_valor_vacio_bd(clean.get("remolque")):
                clean["remolque"] = mat_alt
            elif es_valor_vacio_bd(clean.get("matricula_tms")):
                clean["matricula_tms"] = mat_alt
        elif es_valor_vacio_bd(clean.get("matricula_tms")):
            clean["matricula_tms"] = mat_alt

    clean.pop("id", None)

    out: Dict[str, Any] = {}
    for k, v in clean.items():
        if k not in COLUMNAS_VALIDAS_PEDIDOS_CONSULTA:
            continue
        if k in _CAMPOS_NUMERICOS_PEDIDOS:
            out[k] = _sanitizar_num_pedido_db(v)
        elif hasattr(v, "isoformat"):
            out[k] = v.isoformat()
        elif isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            out[k] = None
        elif isinstance(v, str):
            if k in (_CAMPOS_TEXTO_DESCRIPTIVO | _CAMPOS_MATRICULA_TEXTO | {"telefono"}) and es_valor_basura_campo(k, v):
                out[k] = None
            else:
                max_len = _LIMITES_VARCHAR_PEDIDOS_CONSULTA.get(k)
                out[k] = v.strip()[:max_len] if (max_len and len(v.strip()) > max_len) else v
        else:
            out[k] = v
    return out


async def post_upsert_pedidos_resiliente(
    client,
    url: str,
    headers: Dict[str, str],
    merged_batch: List[Dict[str, Any]],
    max_retries: int = 5,
):
    """
    Envía un lote UPSERT a PostgREST reintentando automáticamente si el esquema
    de Supabase reporta alguna columna inexistente ('Could not find the ... column').
    """
    batch_curr = [dict(rec) for rec in merged_batch]
    response = await client.post(url, headers=headers, json=batch_curr)
    attempts = 0
    while attempts < max_retries and response.status_code == 400 and "Could not find the" in response.text:
        missing_cols = re.findall(r"Could not find the '([^']+)' column", response.text)
        if not missing_cols:
            break
        print(f"[Ingest/Supabase] Columnas ausentes en DB {missing_cols}; reintentando lote sin ellas.")
        for rec in batch_curr:
            for mc in missing_cols:
                rec.pop(mc, None)
        attempts += 1
        response = await client.post(url, headers=headers, json=batch_curr)
    return response


def _es_registro_zona(entrante: Dict[str, Any]) -> bool:
    """True cuando el diccionario proviene de un Excel de Zona (sin campos exclusivos de TMS/Consolidado)."""
    if not entrante or not str(entrante.get("zona") or "").strip():
        return False
    archivo_up = str(entrante.get("archivo_origen") or "").upper()
    hoja_up = str(entrante.get("origen_hoja") or "").upper()
    if "CONSOLIDADO" in archivo_up or "CONSOLIDADO" in hoja_up:
        return False
    if any(
        entrante.get(k)
        for k in (
            "fecha_descarga_tms",
            "fecha_carga_tms",
            "cargador",
            "estado_event_management",
            "matricula_tms",
        )
    ):
        return False
    return True


def _es_estado_seguimiento(val: Any) -> bool:
    s = str(val or "").strip().lower()
    return "seguimiento" in s or "curso" in s or "asignado" in s


def merge_pedido_existente(
    existente: Dict[str, Any],
    entrante: Dict[str, Any],
    modo_consolidado: str = "completo"
) -> Tuple[Dict[str, Any], bool]:
    """
    Fusiona un registro entrante sobre el existente en BD respetando reglas críticas de albarán/cierre
    y sin re-asignar gestor/responsable/estado de seguimiento sobre pedidos ya liberados en web.
    Si modo_consolidado == 'solo_huecos', solo rellena campos vacíos sin sobrescribir datos existentes.
    Devuelve (merged_dict, hubo_cambio_o_actualizacion).
    """
    merged = dict(existente)
    hubo_relleno = False
    es_zona = _es_registro_zona(entrante)

    entrante_eff = dict(entrante)
    origen_alt = entrante_eff.pop("lugar_origen", None)
    if origen_alt and es_valor_vacio_bd(entrante_eff.get("cargador")):
        entrante_eff["cargador"] = origen_alt
    for alias_mat in ("matricula", "tractora"):
        mat_alt = entrante_eff.pop(alias_mat, None)
        if not mat_alt:
            continue
        if es_zona:
            if es_valor_vacio_bd(entrante_eff.get("remolque")):
                entrante_eff["remolque"] = mat_alt
        elif es_valor_vacio_bd(entrante_eff.get("matricula_tms")):
            entrante_eff["matricula_tms"] = mat_alt

    if modo_consolidado == "solo_huecos":
        for k, v in entrante_eff.items():
            if k in _CAMPOS_ASIGNACION_WEB:
                continue
            if k == "estado" and _es_estado_seguimiento(v):
                continue
            if v is None:
                continue
            if isinstance(v, str) and not v.strip():
                continue
            if k in _CAMPOS_NUMERICOS_PEDIDOS and _sanitizar_num_pedido_db(v) is None:
                continue
            if k in (_CAMPOS_TEXTO_DESCRIPTIVO | _CAMPOS_MATRICULA_TEXTO | {"telefono"}) and es_valor_basura_campo(k, v):
                continue
            if es_valor_basura_campo(k, existente.get(k)):
                merged[k] = v.isoformat() if hasattr(v, "isoformat") else v
                hubo_relleno = True
    else:
        for k, v in entrante_eff.items():
            if k in _CAMPOS_ASIGNACION_WEB:
                continue
            if k == "estado" and _es_estado_seguimiento(v):
                continue
            if es_zona and k in _CAMPOS_RESPALDO_ZONA and not es_valor_basura_campo(k, existente.get(k)):
                continue
            if k in _CAMPOS_NUMERICOS_PEDIDOS and _sanitizar_num_pedido_db(v) is None:
                continue
            if k in (_CAMPOS_TEXTO_DESCRIPTIVO | _CAMPOS_MATRICULA_TEXTO | {"telefono"}) and es_valor_basura_campo(k, v):
                continue
            if v is not None:
                if isinstance(v, str) and not v.strip() and merged.get(k):
                    continue
                merged[k] = v.isoformat() if hasattr(v, "isoformat") else v

    if existente.get("tiene_albaran") is True:
        merged["tiene_albaran"] = True
    if existente.get("estado_albaran") in ["Validado", "Aprobado", "Recibido"] and not entrante.get("estado_albaran"):
        merged["estado_albaran"] = existente["estado_albaran"]
    if existente.get("estado") == "Finalizado":
        merged["estado"] = "Finalizado"

    merged = sanitizar_registro_pedidos_consulta(merged)
    debe_actualizar = (modo_consolidado != "solo_huecos") or hubo_relleno
    return merged, debe_actualizar


async def insertar_eventos_historicos_dedup(
    eventos_historicos: List[Dict[str, Any]],
    client=None,
    headers: Optional[Dict[str, str]] = None
) -> int:
    """
    Inserta en pedidos_historial los eventos históricos de un Consolidado evitando duplicados
    si el archivo vuelve a procesarse automáticamente en rondas posteriores del ETL.
    """
    if not eventos_historicos:
        return 0

    sb_url, base_headers = _get_supabase_config(headers)
    if not sb_url:
        return 0

    http_client = client or get_http_client()
    historial_url = f"{sb_url}/rest/v1/pedidos_historial"

    def _norm_key(ev: Dict[str, Any]) -> Tuple[str, str, str, str]:
        ped = str(ev.get("pedido") or "").strip()
        tipo = str(ev.get("tipo_evento") or "").strip().upper()
        accion = str(ev.get("accion_realizada") or "").strip()
        ts = str(ev.get("creado_en") or "")[:19]
        return (ped, tipo, ts, accion)

    # Consultar claves ya existentes para los pedidos involucrados
    pedidos_unicos = sorted({str(ev.get("pedido") or "").strip() for ev in eventos_historicos if ev.get("pedido")})
    existentes_keys = set()
    for i in range(0, len(pedidos_unicos), 80):
        chunk_ids = pedidos_unicos[i:i + 80]
        ids_str = ",".join(f'"{p}"' for p in chunk_ids)
        try:
            resp = await http_client.get(
                historial_url,
                headers=base_headers,
                params={
                    "select": "pedido,tipo_evento,creado_en,accion_realizada",
                    "pedido": f"in.({ids_str})",
                    "limit": "5000",
                },
            )
            if resp.status_code == 200:
                for row in resp.json():
                    existentes_keys.add(_norm_key(row))
        except Exception as e:
            print(f"[Cambios/Dedup] Advertencia consultando historial previo: {e}")

    nuevos = []
    for ev in eventos_historicos:
        k = _norm_key(ev)
        if k not in existentes_keys:
            existentes_keys.add(k)
            nuevos.append(ev)

    if not nuevos:
        return 0

    post_headers = {**base_headers, "Prefer": "return=minimal"}
    insertados = 0
    for i in range(0, len(nuevos), 200):
        chunk = nuevos[i:i + 200]
        try:
            resp = await http_client.post(historial_url, headers=post_headers, json=chunk)
            if resp.status_code == 400 and "Could not find the" in resp.text:
                missing_cols = re.findall(r"Could not find the '([^']+)' column", resp.text)
                if missing_cols:
                    cleaned = [{ck: cv for ck, cv in r.items() if ck not in missing_cols} for r in chunk]
                    resp = await http_client.post(historial_url, headers=post_headers, json=cleaned)
            if resp.status_code in (200, 201, 204):
                insertados += len(chunk)
            else:
                print(f"[Cambios/Historial] Error lote (HTTP {resp.status_code}): {resp.text[:200]}")
        except Exception as e:
            print(f"[Cambios/Historial] Error de red insertando historial: {e}")

    return insertados



def _extraer_campos_evento(ev: Dict[str, Any], meta: Dict[str, Any]) -> List[str]:
    """Extrae las etiquetas legibles de campos afectados en un evento de historial."""
    campos: List[str] = []
    tipo = ev.get("tipo_evento")
    if tipo == "SOLICITUD_CORRECCION":
        lbl = meta.get("campo_label") or CAMPOS_VIGILADOS.get(str(meta.get("campo") or ""), "")
        if lbl and isinstance(lbl, str):
            campos.append(lbl.strip())
    else:
        cambios_dict = meta.get("cambios")
        if isinstance(cambios_dict, dict) and cambios_dict:
            for campo, info in cambios_dict.items():
                lbl = (info.get("label") if isinstance(info, dict) else None) or CAMPOS_VIGILADOS.get(campo, campo)
                if lbl and str(lbl).strip():
                    campos.append(str(lbl).strip())
        else:
            resumen = str(ev.get("accion_realizada") or ev.get("detalle") or "")
            for seg in resumen.split(" | "):
                if ":" in seg and ("→" in seg or "->" in seg):
                    prefix = seg.split(":", 1)[0].strip()
                    if 1 <= len(prefix) <= 60:
                        campos.append(prefix)

    vistos = set()
    unicos: List[str] = []
    for c in campos:
        if c and c not in vistos:
            vistos.add(c)
            unicos.append(c)
    return unicos


def _construir_alerta_resumen(tipo_evento: str, total_eventos: int, campos_afectados: List[str]) -> str:
    """Genera una línea de alerta concisa por pedido sin volcar los valores antes/después."""
    if tipo_evento == "SOLICITUD_CORRECCION" and total_eventos == 1:
        if campos_afectados:
            return f"Solicitud de corrección · {campos_afectados[0]}"
        return "Solicitud de corrección registrada · Abre la ficha para ver el detalle"

    n = len(campos_afectados)
    if n == 1:
        return f"Alerta de cambio · 1 campo modificado ({campos_afectados[0]})"
    if 2 <= n <= 3:
        return f"Alerta de cambio · {n} campos modificados ({', '.join(campos_afectados)})"
    if n > 3:
        return f"Alerta de cambio · {n} campos modificados ({', '.join(campos_afectados[:3])} y {n - 3} más)"
    return "Alerta de cambio · Abre la ficha para ver todo lo que cambió"


def agrupar_alertas_cambios_por_pedido(rows: List[Dict[str, Any]], limit: int = 50) -> List[Dict[str, Any]]:
    """
    Agrupa los eventos recientes de pedidos_historial para devolver una sola alerta por pedido.
    Conserva la información más reciente (rows viene ordenado por creado_en.desc).
    """
    if not rows:
        return []

    max_items = max(1, limit)
    grouped: Dict[str, Dict[str, Any]] = {}
    order_keys: List[str] = []

    for ev in rows:
        ped_id = str(ev.get("pedido") or "").strip()
        if not ped_id:
            continue

        raw_res = ev.get("campos_modificados") or ev.get("resultado")
        meta: Dict[str, Any] = {}
        if isinstance(raw_res, dict):
            meta = raw_res
        elif isinstance(raw_res, str) and raw_res.strip().startswith("{"):
            try:
                parsed = json.loads(raw_res)
                if isinstance(parsed, dict):
                    meta = parsed
            except Exception:
                meta = {}

        campos_ev = _extraer_campos_evento(ev, meta)

        if ped_id not in grouped:
            if len(order_keys) >= max_items:
                continue
            grouped[ped_id] = {
                "id": ev.get("id"),
                "pedido": ped_id,
                "tipo_evento": ev.get("tipo_evento"),
                "origen_label": meta.get("origen_label") or ev.get("identificado") or "Sincronización",
                "archivo": meta.get("archivo") or "",
                "zona": meta.get("zona") or meta.get("zona_destino") or "",
                "autor": meta.get("autor") or meta.get("solicitado_por") or ev.get("gestor") or "",
                "resumen": ev.get("accion_realizada") or ev.get("detalle") or "",
                "cambios": meta.get("cambios") or {},
                "creado_en": ev.get("creado_en"),
                "total_eventos": 1,
                "campos_afectados": list(campos_ev),
                "tiene_solicitud_correccion": ev.get("tipo_evento") == "SOLICITUD_CORRECCION",
            }
            order_keys.append(ped_id)
        else:
            entry = grouped[ped_id]
            entry["total_eventos"] += 1
            for lbl in campos_ev:
                if lbl not in entry["campos_afectados"]:
                    entry["campos_afectados"].append(lbl)
            if ev.get("tipo_evento") == "SOLICITUD_CORRECCION":
                entry["tiene_solicitud_correccion"] = True

    result: List[Dict[str, Any]] = []
    for ped_id in order_keys:
        entry = grouped[ped_id]
        entry["total_campos"] = len(entry["campos_afectados"])
        entry["alerta_resumen"] = _construir_alerta_resumen(
            entry.get("tipo_evento") or "",
            entry["total_eventos"],
            entry["campos_afectados"],
        )
        result.append(entry)

    return result
