# ==============================================================================
# SERVICIO DE CONSOLIDADO WEB (ACTUAL + HISTÓRICO) Y EXPORTACIÓN EXCEL (.XLSX)
# Gestiona el ciclo vivo (Consolidado Actual), el archivo histórico acumulativo
# (Consolidado Histórico), la programación por fecha del líder y la generación
# de libros Excel descargables con hojas bien estructuradas.
# ==============================================================================

import logging
import asyncio
import calendar
import json
import os
import re
import threading
from datetime import datetime, date, time as dt_time, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from backend import config
from backend.events import broadcast_chat_event
from backend.http_client import get_http_client
from backend.repositories.chat_repo import ahora_operativa_madrid

_CONSOLIDADO_STATE_FILE = Path(__file__).resolve().parent.parent / "data" / "consolidado_state.json"
_STATE_LOCK = threading.Lock()
_CUT_ASYNC_LOCK = asyncio.Lock()

COLUMNAS_CONSOLIDADO_DEF: List[Tuple[str, str]] = [
    ("FECHA_GESTION", "Fecha de Gestión"),
    ("ESTADO", "Estado"),
    ("GESTOR", "Gestor"),
    ("HORA_COMENTARIO", "Hora de comentario"),
    ("COMENTARIO", "Comentario"),
    ("COMENTARIO_FINAL", "Comentario Final"),
    ("CANAL_GESTION", "Canal de gestión"),
    ("CONTEO", "Conteo"),
    ("ESTADO_EVENT_MANAGEMENT", "Estado (Nivel de entrega) - Event Management"),
    ("COMENTARIO_TRANSPORTE_INTERNO", "Comentario de transporte interno"),
    ("PEDIDO", "Números adicionales del cargador"),
    ("NOMBRE_DESTINO", "Nombre de la empresa - Destino"),
    ("LUGAR_DESTINO", "Lugar - Destino"),
    ("FECHA_DESCARGA", "Fecha de descarga"),
    ("PERIODO_DESCARGA", "Periodo de descarga"),
    ("OBSERVACIONES", "OBSERVACIONES"),
    ("ALERTA", "ALERTA"),
    ("TELEFONO", "TELEFONO"),
    ("ZONA", "ZONA"),
    ("AJENO", "AJENO"),
    ("REMOLQUE", "REMOLQUE"),
    ("MATRICULA", "MATRICULA"),
    ("CONDUCTOR", "CONDUCTOR"),
    ("FECHA_DRIVE", "FECHA_DRIVE"),
    ("HORA_DRIVE", "HORA_DRIVE"),
    ("REFERENCIA", "REFERENCIA"),
    ("ESTADO_PEDIDO", "ESTADO_PEDIDO"),
    ("ESTADO_ALBARAN", "ESTADO_ALBARAN"),
    ("ALERTA2", "ALERTA2"),
    ("FECHA_BASE", "FECHA_BASE"),
    ("ORIGEN_HOJA", "ORIGEN_HOJA"),
    ("CLIENTE", "CLIENTE"),
    ("CICLO", "CICLO"),
    ("ARCHIVADO_EN", "ARCHIVADO_EN"),
]

COLUMNAS_ECONOMICAS_DEF: List[Tuple[str, str]] = [
    ("PRECIO_EUR", "PRECIO_EUR"),
    ("INGRESO_EUR", "INGRESO_EUR"),
    ("MARGEN_EUR", "MARGEN_EUR"),
]

COLUMNAS_CONSOLIDADO: List[str] = [k for k, _ in COLUMNAS_CONSOLIDADO_DEF]

COLUMNAS_ECONOMICAS: List[str] = [k for k, _ in COLUMNAS_ECONOMICAS_DEF]

_MODOS_VALIDOS = {"manual", "fecha_exacta", "diario", "semanal", "mensual"}


def _default_state() -> Dict[str, Any]:
    now_str = ahora_operativa_madrid().strftime("%Y-%m-%d %H:%M")
    return {
        "config": {
            "modo_programacion": "manual",
            "fecha_corte_programada": None,
            "hora_corte": "23:59",
            "dia_semana": 6,
            "dia_mes": "ultimo",
            "solo_finalizados": False,
            "ciclo_actual_nombre": "Ciclo Actual",
            "ciclo_actual_inicio": now_str,
            "actualizado_por": None,
            "actualizado_en": None,
        },
        "pedidos_archivados_en_actual": {},
        "historico_rows": [],
        "historial_cortes": [],
    }


def _load_state() -> Dict[str, Any]:
    with _STATE_LOCK:
        if not _CONSOLIDADO_STATE_FILE.exists():
            return _default_state()
        try:
            raw = json.loads(_CONSOLIDADO_STATE_FILE.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return _default_state()
            base = _default_state()
            if isinstance(raw.get("config"), dict):
                base["config"].update(raw["config"])
            if isinstance(raw.get("pedidos_archivados_en_actual"), dict):
                base["pedidos_archivados_en_actual"] = dict(raw["pedidos_archivados_en_actual"])
            if isinstance(raw.get("historico_rows"), list):
                base["historico_rows"] = list(raw["historico_rows"])
            if isinstance(raw.get("historial_cortes"), list):
                base["historial_cortes"] = list(raw["historial_cortes"])
            return base
        except Exception as e:
            print(f"[Consolidado] Advertencia leyendo estado local: {e}")
            return _default_state()


def _save_state(state: Dict[str, Any]) -> None:
    with _STATE_LOCK:
        _CONSOLIDADO_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = _CONSOLIDADO_STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, _CONSOLIDADO_STATE_FILE)


_STATE_HYDRATED_FROM_CLOUD = False


async def _hydrate_state_from_supabase() -> None:
    """Restaura config y estado del Consolidado desde Supabase si el filesystem local está vacío."""
    global _STATE_HYDRATED_FROM_CLOUD
    if _STATE_HYDRATED_FROM_CLOUD:
        return
    _STATE_HYDRATED_FROM_CLOUD = True
    if _CONSOLIDADO_STATE_FILE.exists():
        return
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(
            url,
            headers=headers,
            params={"id": "in.(consolidado_state_snapshot,consolidado_config)"},
            timeout=5.0,
        )
        if res.status_code != 200:
            return
        rows = res.json() or []
        by_id = {r.get("id"): r for r in rows if isinstance(r, dict)}
        snap_row = by_id.get("consolidado_state_snapshot")
        cfg_row = by_id.get("consolidado_config")
        restored = _default_state()
        loaded_any = False
        if snap_row and snap_row.get("qr"):
            try:
                parsed = json.loads(snap_row["qr"])
                if isinstance(parsed, dict):
                    if isinstance(parsed.get("config"), dict):
                        restored["config"].update(parsed["config"])
                    if isinstance(parsed.get("pedidos_archivados_en_actual"), dict):
                        restored["pedidos_archivados_en_actual"] = parsed["pedidos_archivados_en_actual"]
                    if isinstance(parsed.get("historico_rows"), list):
                        restored["historico_rows"] = parsed["historico_rows"]
                    if isinstance(parsed.get("historial_cortes"), list):
                        restored["historial_cortes"] = parsed["historial_cortes"]
                    loaded_any = True
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/services/consolidado_service.py:181] Error no bloqueante: %s", type(_exc).__name__)
        if not loaded_any and cfg_row and cfg_row.get("qr"):
            try:
                parsed_cfg = json.loads(cfg_row["qr"])
                if isinstance(parsed_cfg, dict):
                    restored["config"].update(parsed_cfg)
                    loaded_any = True
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/services/consolidado_service.py:189] Error no bloqueante: %s", type(_exc).__name__)
        if loaded_any:
            _save_state(restored)
            print(f"[Consolidado] Estado restaurado desde Supabase ({len(restored['historico_rows'])} filas históricas).")
    except Exception as e:
        print(f"[Consolidado] Advertencia restaurando estado desde Supabase: {e}")


async def _sync_state_snapshot_to_supabase(state: Dict[str, Any], actor: str) -> bool:
    """Persiste respaldo del estado de Consolidado en Supabase para sobrevivir reinicios del servidor."""
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return False
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        }
        snapshot_payload = {
            "config": state.get("config") or {},
            "pedidos_archivados_en_actual": state.get("pedidos_archivados_en_actual") or {},
            "historial_cortes": (state.get("historial_cortes") or [])[:50],
            "historico_rows": (state.get("historico_rows") or [])[:2500],
        }
        payload = {
            "id": "consolidado_state_snapshot",
            "status": str((state.get("config") or {}).get("modo_programacion") or "manual"),
            "phone": str(actor or "sistema@orderflow.demo"),
            "qr": json.dumps(snapshot_payload, ensure_ascii=False),
            "reconnect_attempts": len(snapshot_payload["historico_rows"]),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        res = await client.post(url, headers=headers, json=payload, timeout=5.0)
        return res.status_code in [200, 201, 204]
    except Exception as e:
        print(f"[Consolidado] Advertencia sincronizando snapshot a Supabase: {e}")
        return False


async def _sync_config_to_supabase(cfg: Dict[str, Any], actor: str) -> bool:
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return False
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        }
        payload = {
            "id": "consolidado_config",
            "status": str(cfg.get("modo_programacion") or "manual"),
            "phone": str(actor or cfg.get("actualizado_por") or "lider@orderflow.demo"),
            "qr": json.dumps(cfg, ensure_ascii=False),
            "reconnect_attempts": 0,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        res = await client.post(url, headers=headers, json=payload, timeout=3.0)
        return res.status_code in [200, 201, 204]
    except Exception as e:
        print(f"[Consolidado] Advertencia sincronizando config a Supabase: {e}")
        return False


def _parse_iso_dt(val: Any) -> Optional[datetime]:
    if not val:
        return None
    if isinstance(val, datetime):
        return val if val.tzinfo else val.replace(tzinfo=timezone.utc)
    s = str(val).strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            tz_ref = ahora_operativa_madrid().tzinfo or timezone.utc
            dt = dt.replace(tzinfo=tz_ref)
        return dt
    except Exception:
        return None


def _parse_hora_corte(hora_str: Optional[str]) -> Tuple[int, int]:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*$", str(hora_str or "23:59"))
    if m:
        hh, mm = int(m.group(1)), int(m.group(2))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return hh, mm
    return 23, 59


def calcular_proxima_fecha_corte(
    modo: str,
    hora_corte: str = "23:59",
    dia_semana: int = 6,
    dia_mes: Any = "ultimo",
    fecha_exacta: Optional[str] = None,
    ahora: Optional[datetime] = None,
) -> Optional[str]:
    """
    Calcula la próxima fecha/hora de corte en formato 'YYYY-MM-DDTHH:MM' (huso Europe/Madrid).
    """
    ahora_dt = ahora or ahora_operativa_madrid()
    modo_clean = str(modo or "manual").strip().lower()
    if modo_clean == "manual":
        return None

    if modo_clean == "fecha_exacta":
        if not fecha_exacta:
            return None
        s = str(fecha_exacta).strip()[:16]
        if re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", s):
            return s
        dt_parsed = _parse_iso_dt(fecha_exacta)
        return dt_parsed.strftime("%Y-%m-%dT%H:%M") if dt_parsed else None

    hh, mm = _parse_hora_corte(hora_corte)
    tz = ahora_dt.tzinfo

    if modo_clean == "diario":
        candidato = datetime.combine(ahora_dt.date(), dt_time(hh, mm), tzinfo=tz)
        if candidato <= ahora_dt:
            candidato += timedelta(days=1)
        return candidato.strftime("%Y-%m-%dT%H:%M")

    if modo_clean == "semanal":
        target_wd = max(0, min(6, int(dia_semana if dia_semana is not None else 6)))
        days_ahead = (target_wd - ahora_dt.weekday()) % 7
        candidato_date = ahora_dt.date() + timedelta(days=days_ahead)
        candidato = datetime.combine(candidato_date, dt_time(hh, mm), tzinfo=tz)
        if candidato <= ahora_dt:
            candidato += timedelta(days=7)
        return candidato.strftime("%Y-%m-%dT%H:%M")

    if modo_clean == "mensual":
        y, m = ahora_dt.year, ahora_dt.month
        last_day = calendar.monthrange(y, m)[1]
        if str(dia_mes).lower() == "ultimo":
            target_day = last_day
        else:
            try:
                target_day = max(1, min(last_day, int(dia_mes)))
            except Exception:
                target_day = last_day
        candidato = datetime.combine(date(y, m, target_day), dt_time(hh, mm), tzinfo=tz)
        if candidato <= ahora_dt:
            next_m = m + 1 if m < 12 else 1
            next_y = y if m < 12 else y + 1
            next_last = calendar.monthrange(next_y, next_m)[1]
            next_day = next_last if str(dia_mes).lower() == "ultimo" else max(1, min(next_last, int(dia_mes or 1)))
            candidato = datetime.combine(date(next_y, next_m, next_day), dt_time(hh, mm), tzinfo=tz)
        return candidato.strftime("%Y-%m-%dT%H:%M")

    return None


def _es_pedido_cerrado(p: Dict[str, Any]) -> bool:
    est = str(p.get("estado") or "").lower()
    est_ped = str(p.get("estado_pedido") or "").lower()
    est_alb = str(p.get("estado_albaran") or "").lower()
    if est_alb in ("aprobado", "validado"):
        return True
    if est_alb in ("recibido", "requiere nueva foto", "pendiente", "solicitado"):
        return "finaliz" in est or "cerrad" in est
    return (
        bool(p.get("tiene_albaran"))
        or "finaliz" in est
        or "cerrad" in est
        or "finaliz" in est_ped
        or "cerrad" in est_ped
    )


def _resolver_fecha_operativa_pedido(p: Dict[str, Any]) -> str:
    for campo in ("fecha_descarga_tms", "fecha_descarga", "fecha_entrega_drive", "fecha_drive", "fecha_base"):
        val = str(p.get(campo) or "").strip()
        if val and re.match(r"^\d{4}-\d{2}-\d{2}", val):
            return val[:10]
    return ""


def _es_zona_valida(zona: Any) -> str:
    z = str(zona or "").strip()
    if not z or z.lower().endswith(".xlsx") or z.lower().endswith(".xlsb") or z.lower().endswith(".xlsm"):
        return ""
    return z


def normalizar_pedido_a_fila_consolidado(
    ped: Dict[str, Any],
    ciclo_nombre: str = "Ciclo Actual",
    archivado_en: str = "",
    include_economicos: bool = False,
) -> Dict[str, Any]:
    fecha_desc = _resolver_fecha_operativa_pedido(ped)
    fecha_base = str(ped.get("fecha_base") or ped.get("fecha_carga_tms") or fecha_desc or "").strip()
    row: Dict[str, Any] = {
        "CICLO": ciclo_nombre,
        "ARCHIVADO_EN": archivado_en,
        "CLIENTE": str(ped.get("cliente") or "CLIENTE_A"),
        "PEDIDO": str(ped.get("pedido") or ""),
        "FECHA_BASE": fecha_base[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", fecha_base) else fecha_base,
        "ORIGEN_HOJA": str(ped.get("origen_hoja") or _es_zona_valida(ped.get("zona")) or "BASE_CLIENTE_A"),
        "FECHA_GESTION": str(ped.get("fecha_gestion") or ped.get("fecha_carga_tms") or fecha_base or ""),
        "ESTADO": str(ped.get("estado") or ped.get("estado_pedido") or ""),
        "GESTOR": str(ped.get("responsable") or ped.get("gestor") or ""),
        "HORA_COMENTARIO": str(ped.get("hora_comentario") or ""),
        "COMENTARIO": str(ped.get("comentario") or ""),
        "COMENTARIO_FINAL": str(ped.get("comentario_final") or ""),
        "CANAL_GESTION": str(ped.get("canal_gestion") or "WHATSAPP"),
        "CONTEO": int(ped.get("conteo") or 0) if str(ped.get("conteo") or "").strip().isdigit() else (ped.get("conteo") or 0),
        "ESTADO_EVENT_MANAGEMENT": str(ped.get("estado_event_management") or ""),
        "COMENTARIO_TRANSPORTE_INTERNO": str(ped.get("comentario_transporte_interno") or ""),
        "NOMBRE_DESTINO": str(ped.get("nombre_destino") or ped.get("lugar_destino") or ""),
        "LUGAR_DESTINO": str(ped.get("lugar_destino") or ""),
        "FECHA_DESCARGA": fecha_desc,
        "PERIODO_DESCARGA": str(ped.get("ventana_descarga_texto") or ped.get("periodo_descarga_tms") or ped.get("periodo_descarga") or "00:00 - 23:59"),
        "OBSERVACIONES": str(ped.get("observaciones") or ""),
        "ALERTA": str(ped.get("alerta") or ("INCIDENCIA" if ped.get("alerta2") else "OK")),
        "TELEFONO": str(ped.get("telefono") or ""),
        "ZONA": _es_zona_valida(ped.get("zona")) or str(ped.get("origen_hoja") or ""),
        "AJENO": str(ped.get("ajeno") or ""),
        "REMOLQUE": str(ped.get("remolque") or ""),
        "MATRICULA": str(ped.get("matricula") or ped.get("matricula_tms") or ""),
        "CONDUCTOR": str(ped.get("conductor") or ped.get("chofer") or ""),
        "FECHA_DRIVE": str(ped.get("fecha_drive") or ped.get("fecha_entrega_drive") or ""),
        "HORA_DRIVE": str(ped.get("hora_drive") or ped.get("hora_entrega_drive") or ""),
        "REFERENCIA": str(ped.get("referencia") or ""),
        "ESTADO_PEDIDO": str(ped.get("estado_pedido") or ped.get("estado") or ""),
        "ESTADO_ALBARAN": str(ped.get("estado_albaran") or ""),
        "ALERTA2": "true" if ped.get("alerta2") else "false",
    }
    if include_economicos:
        row["PRECIO_EUR"] = float(ped.get("precio") or 0)
        row["INGRESO_EUR"] = float(ped.get("ingreso") or 0)
        row["MARGEN_EUR"] = float(ped.get("margen") or 0)
    return row


def _deduplicar_y_ordenar_historico(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    by_key: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for r in rows:
        ciclo = str(r.get("CICLO") or "Histórico").strip()
        ped = str(r.get("PEDIDO") or "").strip()
        if not ped:
            continue
        by_key[(ciclo, ped)] = r
    ordenadas = sorted(
        by_key.values(),
        key=lambda r: (
            str(r.get("FECHA_DESCARGA") or ""),
            str(r.get("ARCHIVADO_EN") or ""),
            str(r.get("ZONA") or ""),
            str(r.get("PEDIDO") or ""),
        ),
        reverse=True,
    )
    return ordenadas


def _filtrar_filas(
    rows: List[Dict[str, Any]],
    cliente: str = "TODOS",
    q: str = "",
    include_economicos: bool = False,
) -> List[Dict[str, Any]]:
    cli_up = str(cliente or "TODOS").strip().upper()
    q_low = str(q or "").strip().lower()
    out: List[Dict[str, Any]] = []
    for r in rows:
        if cli_up != "TODOS":
            c_val = str(r.get("CLIENTE") or "CLIENTE_A").upper()
            if cli_up not in c_val:
                continue
        if q_low:
            haystack = " ".join([
                str(r.get("PEDIDO") or ""),
                str(r.get("CICLO") or ""),
                str(r.get("ZONA") or ""),
                str(r.get("NOMBRE_DESTINO") or ""),
                str(r.get("LUGAR_DESTINO") or ""),
                str(r.get("CONDUCTOR") or ""),
                str(r.get("AJENO") or ""),
                str(r.get("REMOLQUE") or ""),
                str(r.get("MATRICULA") or ""),
                str(r.get("TELEFONO") or ""),
                str(r.get("GESTOR") or ""),
                str(r.get("REFERENCIA") or ""),
                str(r.get("OBSERVACIONES") or ""),
            ]).lower()
            if q_low not in haystack:
                continue
        if not include_economicos:
            clean = {k: v for k, v in r.items() if k not in COLUMNAS_ECONOMICAS}
            out.append(clean)
        else:
            out.append(dict(r))
    return out


def construir_filas_actual(
    pedidos: List[Dict[str, Any]],
    state: Optional[Dict[str, Any]] = None,
    include_economicos: bool = False,
) -> List[Dict[str, Any]]:
    st = state or _load_state()
    archivados = st.get("pedidos_archivados_en_actual") or {}
    ciclo_nombre = str((st.get("config") or {}).get("ciclo_actual_nombre") or "Ciclo Actual")

    filas: List[Dict[str, Any]] = []
    seen_pedidos = set()

    for ped in pedidos:
        ped_num = str(ped.get("pedido") or "").strip()
        if not ped_num or ped_num in seen_pedidos:
            continue
        seen_pedidos.add(ped_num)

        archived_at_raw = archivados.get(ped_num)
        if archived_at_raw:
            archived_dt = _parse_iso_dt(archived_at_raw)
            updated_dt = _parse_iso_dt(ped.get("actualizado_en"))
            # Si el pedido ya fue archivado y NO ha sido actualizado después del corte, no reaparece en Actual
            if archived_dt is None or updated_dt is None or updated_dt <= (archived_dt + timedelta(seconds=2)):
                continue

        filas.append(
            normalizar_pedido_a_fila_consolidado(
                ped,
                ciclo_nombre=ciclo_nombre,
                archivado_en="",
                include_economicos=include_economicos,
            )
        )

    filas.sort(
        key=lambda r: (
            str(r.get("FECHA_DESCARGA") or ""),
            str(r.get("ZONA") or ""),
            str(r.get("PEDIDO") or ""),
        ),
        reverse=True,
    )
    return filas


async def actualizar_programacion_consolidado(
    modo_programacion: str,
    fecha_corte_programada: Optional[str] = None,
    hora_corte: str = "23:59",
    dia_semana: int = 6,
    dia_mes: Any = "ultimo",
    solo_finalizados: bool = False,
    ciclo_actual_nombre: Optional[str] = None,
    actor: str = "lider@orderflow.demo",
) -> Dict[str, Any]:
    modo_norm = str(modo_programacion or "manual").strip().lower()
    if modo_norm not in _MODOS_VALIDOS:
        modo_norm = "manual"

    ahora = ahora_operativa_madrid()
    proxima = calcular_proxima_fecha_corte(
        modo=modo_norm,
        hora_corte=hora_corte,
        dia_semana=dia_semana,
        dia_mes=dia_mes,
        fecha_exacta=fecha_corte_programada,
        ahora=ahora,
    )

    await _hydrate_state_from_supabase()
    async with _CUT_ASYNC_LOCK:
        state = _load_state()
        cfg = state["config"]
        cfg["modo_programacion"] = modo_norm
        cfg["fecha_corte_programada"] = proxima
        cfg["hora_corte"] = str(hora_corte or "23:59").strip()
        cfg["dia_semana"] = int(dia_semana if dia_semana is not None else 6)
        cfg["dia_mes"] = str(dia_mes if dia_mes is not None else "ultimo")
        cfg["solo_finalizados"] = bool(solo_finalizados)
        if ciclo_actual_nombre and str(ciclo_actual_nombre).strip():
            cfg["ciclo_actual_nombre"] = str(ciclo_actual_nombre).strip()
        cfg["actualizado_por"] = actor
        cfg["actualizado_en"] = ahora.isoformat()

        _save_state(state)
        await _sync_config_to_supabase(cfg, actor)
        await _sync_state_snapshot_to_supabase(state, actor)
    await broadcast_chat_event("consolidado_updated", {"tipo": "programacion", "config": cfg})
    return dict(cfg)


def _marca_archivo_pedido(ahora: datetime, ped_orig: Optional[Dict[str, Any]]) -> str:
    """
    Calcula la marca temporal de archivo del pedido usando max(ahora, actualizado_en)
    para evitar que un pequeño desfase horario con Supabase haga reaparecer el pedido en Actual.
    """
    updated_dt = _parse_iso_dt((ped_orig or {}).get("actualizado_en"))
    if updated_dt is not None and updated_dt > ahora:
        return updated_dt.isoformat()
    return ahora.isoformat()


async def enviar_actual_a_historico(
    pedidos: List[Dict[str, Any]],
    ejecutado_por: str = "lider@orderflow.demo",
    tipo: str = "MANUAL",
    nombre_ciclo: Optional[str] = None,
    solo_finalizados: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Transfiere los pedidos de Consolidado Actual -> Consolidado Histórico y deja
    Consolidado Actual vacío para iniciar el nuevo ciclo sin crear una tercera hoja.
    """
    async with _CUT_ASYNC_LOCK:
        state = _load_state()
        cfg = state["config"]
        ahora = ahora_operativa_madrid()
        archivado_label = ahora.strftime("%Y-%m-%d %H:%M")

        usar_solo_fin = cfg.get("solo_finalizados", False) if solo_finalizados is None else bool(solo_finalizados)
        ciclo_label = (
            str(nombre_ciclo).strip()
            if nombre_ciclo and str(nombre_ciclo).strip()
            else f"{cfg.get('ciclo_actual_nombre') or 'Ciclo'} ({ahora.strftime('%Y-%m-%d %H:%M')})"
        )

        # Incluir campos económicos internamente para preservar integridad administrativa en el histórico
        actual_rows = construir_filas_actual(pedidos, state=state, include_economicos=True)

        # Mapa rápido por número de pedido para comprobar si está finalizado
        ped_map = {str(p.get("pedido") or "").strip(): p for p in pedidos if p.get("pedido")}

        filas_a_archivar: List[Dict[str, Any]] = []
        for row in actual_rows:
            ped_num = str(row.get("PEDIDO") or "").strip()
            ped_orig = ped_map.get(ped_num)
            if usar_solo_fin and ped_orig and not _es_pedido_cerrado(ped_orig):
                continue
            row_hist = dict(row)
            row_hist["CICLO"] = ciclo_label
            row_hist["ARCHIVADO_EN"] = archivado_label
            filas_a_archivar.append(row_hist)

        for r in filas_a_archivar:
            ped_num = str(r.get("PEDIDO") or "").strip()
            if ped_num:
                state["pedidos_archivados_en_actual"][ped_num] = _marca_archivo_pedido(ahora, ped_map.get(ped_num))

        state["historico_rows"] = _deduplicar_y_ordenar_historico(
            list(state.get("historico_rows") or []) + filas_a_archivar
        )

        corte_entry = {
            "id_corte": f"corte-{ahora.strftime('%Y%m%d%H%M%S')}",
            "ciclo": ciclo_label,
            "ejecutado_en": archivado_label,
            "ejecutado_por": ejecutado_por,
            "tipo": str(tipo or "MANUAL").upper(),
            "cantidad_pedidos": len(filas_a_archivar),
            "solo_finalizados": usar_solo_fin,
        }
        state["historial_cortes"] = [corte_entry] + list(state.get("historial_cortes") or [])[:49]

        # Reiniciar ciclo actual vacío para lo nuevo y recalcular próxima programación si aplica
        cfg["ciclo_actual_inicio"] = archivado_label
        cfg["ciclo_actual_nombre"] = f"Ciclo desde {ahora.strftime('%d/%m/%Y %H:%M')}"
        if cfg.get("modo_programacion") == "fecha_exacta":
            cfg["modo_programacion"] = "manual"
            cfg["fecha_corte_programada"] = None
        elif cfg.get("modo_programacion") in {"diario", "semanal", "mensual"}:
            cfg["fecha_corte_programada"] = calcular_proxima_fecha_corte(
                modo=cfg["modo_programacion"],
                hora_corte=cfg.get("hora_corte", "23:59"),
                dia_semana=int(cfg.get("dia_semana", 6)),
                dia_mes=cfg.get("dia_mes", "ultimo"),
                ahora=ahora + timedelta(minutes=1),
            )

        _save_state(state)
        await _sync_config_to_supabase(cfg, ejecutado_por)
        await _sync_state_snapshot_to_supabase(state, ejecutado_por)
        await broadcast_chat_event("consolidado_updated", {
            "tipo": "corte_ejecutado",
            "corte": corte_entry,
            "config": cfg,
        })

        return {
            "corte": corte_entry,
            "archivados": len(filas_a_archivar),
            "total_historico": len(state["historico_rows"]),
            "config": dict(cfg),
        }


async def inicializar_historico_hasta_fecha(
    pedidos: List[Dict[str, Any]],
    fecha_limite: str,
    ejecutado_por: str = "lider@orderflow.demo",
) -> Dict[str, Any]:
    """
    Separa hacia Consolidado Histórico los pedidos cuya fecha operativa sea anterior a `fecha_limite`
    (YYYY-MM-DD), dejando en Consolidado Actual únicamente el periodo vigente (>= fecha_limite).
    """
    async with _CUT_ASYNC_LOCK:
        fecha_lim = str(fecha_limite or "").strip()[:10]
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", fecha_lim):
            raise ValueError("La fecha límite debe tener formato YYYY-MM-DD.")

        state = _load_state()
        ahora = ahora_operativa_madrid()
        archivado_label = ahora.strftime("%Y-%m-%d %H:%M")
        ciclo_label = f"Histórico anterior a {fecha_lim}"

        actual_rows = construir_filas_actual(pedidos, state=state, include_economicos=True)
        ped_map = {str(p.get("pedido") or "").strip(): p for p in pedidos if p.get("pedido")}
        movidos: List[Dict[str, Any]] = []
        for row in actual_rows:
            f_desc = str(row.get("FECHA_DESCARGA") or row.get("FECHA_BASE") or "").strip()[:10]
            if f_desc and re.match(r"^\d{4}-\d{2}-\d{2}$", f_desc) and f_desc < fecha_lim:
                r_hist = dict(row)
                r_hist["CICLO"] = ciclo_label
                r_hist["ARCHIVADO_EN"] = archivado_label
                movidos.append(r_hist)
                ped_num = str(r_hist.get("PEDIDO") or "").strip()
                if ped_num:
                    state["pedidos_archivados_en_actual"][ped_num] = _marca_archivo_pedido(ahora, ped_map.get(ped_num))

        state["historico_rows"] = _deduplicar_y_ordenar_historico(
            list(state.get("historico_rows") or []) + movidos
        )

        corte_entry = {
            "id_corte": f"init-{ahora.strftime('%Y%m%d%H%M%S')}",
            "ciclo": ciclo_label,
            "ejecutado_en": archivado_label,
            "ejecutado_por": ejecutado_por,
            "tipo": "INICIALIZACION_POR_FECHA",
            "cantidad_pedidos": len(movidos),
            "solo_finalizados": False,
        }
        state["historial_cortes"] = [corte_entry] + list(state.get("historial_cortes") or [])[:49]
        _save_state(state)
        await _sync_state_snapshot_to_supabase(state, ejecutado_por)

        await broadcast_chat_event("consolidado_updated", {
            "tipo": "inicializacion_historico",
            "corte": corte_entry,
        })

        return {
            "corte": corte_entry,
            "archivados": len(movidos),
            "total_historico": len(state["historico_rows"]),
            "config": dict(state["config"]),
        }


async def verificar_y_ejecutar_corte_programado(pedidos_provider) -> Optional[Dict[str, Any]]:
    """
    Comprueba si la fecha programada por el líder ya venció y ejecuta el traspaso
    automático de Consolidado Actual -> Consolidado Histórico (protegido contra cortes duplicados).
    """
    await _hydrate_state_from_supabase()
    state = _load_state()
    cfg = state.get("config") or {}
    modo = str(cfg.get("modo_programacion") or "manual").lower()
    fecha_prog_str = cfg.get("fecha_corte_programada")
    if modo == "manual" or not fecha_prog_str:
        return None

    ahora = ahora_operativa_madrid()
    target_dt = _parse_iso_dt(fecha_prog_str)
    if target_dt is None or ahora < target_dt:
        return None

    # Re-verificar bajo lock antes de disparar el corte para impedir dobles cortes concurrentes
    async with _CUT_ASYNC_LOCK:
        state_check = _load_state()
        cfg_check = state_check.get("config") or {}
        if str(cfg_check.get("modo_programacion") or "manual").lower() == "manual":
            return None
        target_check = _parse_iso_dt(cfg_check.get("fecha_corte_programada"))
        if target_check is None or ahora_operativa_madrid() < target_check:
            return None

    pedidos = await pedidos_provider()
    return await enviar_actual_a_historico(
        pedidos=pedidos,
        ejecutado_por=f"Sistema (Programado: {cfg.get('actualizado_por') or 'Líder'})",
        tipo="PROGRAMADO",
    )


async def obtener_estado_consolidado(
    pedidos: List[Dict[str, Any]],
    role: str = "operador",
    cliente: str = "TODOS",
    q: str = "",
    limit: int = 300,
) -> Dict[str, Any]:
    await _hydrate_state_from_supabase()
    include_econ = (role == "administrator")
    state = _load_state()
    actual_all = construir_filas_actual(pedidos, state=state, include_economicos=include_econ)
    historico_all = list(state.get("historico_rows") or [])

    actual_filtered = _filtrar_filas(actual_all, cliente=cliente, q=q, include_economicos=include_econ)
    historico_filtered = _filtrar_filas(historico_all, cliente=cliente, q=q, include_economicos=include_econ)

    return {
        "config": dict(state.get("config") or {}),
        "conteo_actual": len(actual_filtered),
        "conteo_actual_total": len(actual_all),
        "conteo_historico": len(historico_filtered),
        "conteo_historico_total": len(historico_all),
        "actual_rows": actual_filtered[:limit] if limit > 0 else actual_filtered,
        "historico_rows": historico_filtered[:limit] if limit > 0 else historico_filtered,
        "historial_cortes": list(state.get("historial_cortes") or []),
    }


def _sanitizar_celda_excel(val: Any) -> Any:
    if val is None:
        return ""
    if isinstance(val, (int, float)):
        return val
    s = str(val)
    if s and s[0] in ("=", "+", "-", "@") and not re.match(r"^[-+]?\d+([.,]\d+)?$", s):
        return f"'{s}"
    return s


def _escribir_hoja_consolidado(
    ws,
    col_defs: List[Tuple[str, str]],
    rows: List[Dict[str, Any]],
    header_hex: str,
) -> None:
    headers = [label for _, label in col_defs]
    ws.append(headers)
    font_header = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    fill_header = PatternFill(start_color=header_hex, end_color=header_hex, fill_type="solid")
    border_header = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="medium", color="94A3B8"),
    )

    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = font_header
        cell.fill = fill_header
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = border_header
    ws.row_dimensions[1].height = 26

    for r in rows:
        ws.append([_sanitizar_celda_excel(r.get(key, "")) for key, _ in col_defs])

    ws.freeze_panes = "A2"
    last_col = get_column_letter(len(headers))
    last_row = max(1, len(rows) + 1)
    ws.auto_filter.ref = f"A1:{last_col}{last_row}"

    sample_rows = rows[:200]
    for col_idx, (key, header_name) in enumerate(col_defs, start=1):
        max_len = len(str(header_name))
        for sr in sample_rows:
            val_len = len(str(sr.get(key, "") or ""))
            if val_len > max_len:
                max_len = val_len
        ws.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 3, 12), 48)


def generar_excel_consolidado(
    pedidos: List[Dict[str, Any]],
    role: str = "operador",
    alcance: str = "completo",
    cliente: str = "TODOS",
) -> BytesIO:
    """
    Genera el libro Excel (.xlsx) real con hojas estructuradas:
    - Consolidado_Actual (siempre conserva encabezados aunque esté vacío)
    - Consolidado_Historico
    - Resumen_Ciclos (cuando alcance == 'completo')
    """
    include_econ = (role == "administrator")
    col_defs = list(COLUMNAS_CONSOLIDADO_DEF) + (list(COLUMNAS_ECONOMICAS_DEF) if include_econ else [])

    state = _load_state()
    actual_all = construir_filas_actual(pedidos, state=state, include_economicos=include_econ)
    historico_all = list(state.get("historico_rows") or [])

    actual_rows = _filtrar_filas(actual_all, cliente=cliente, include_economicos=include_econ)
    historico_rows = _filtrar_filas(historico_all, cliente=cliente, include_economicos=include_econ)
    cortes = list(state.get("historial_cortes") or [])

    alcance_norm = str(alcance or "completo").strip().lower()
    wb = openpyxl.Workbook()
    first_sheet_used = False

    if alcance_norm in ("completo", "actual"):
        ws_actual = wb.active
        ws_actual.title = "Consolidado_Actual"
        _escribir_hoja_consolidado(ws_actual, col_defs, actual_rows, header_hex="1E293B")
        first_sheet_used = True

    if alcance_norm in ("completo", "historico"):
        ws_hist = wb.create_sheet("Consolidado_Historico") if first_sheet_used else wb.active
        ws_hist.title = "Consolidado_Historico"
        _escribir_hoja_consolidado(ws_hist, col_defs, historico_rows, header_hex="0F172A")
        first_sheet_used = True

    if alcance_norm == "completo":
        ws_resumen = wb.create_sheet("Resumen_Ciclos")
        resumen_defs = [
            ("ID_CORTE", "ID_CORTE"),
            ("CICLO", "CICLO"),
            ("EJECUTADO_EN", "EJECUTADO_EN"),
            ("EJECUTADO_POR", "EJECUTADO_POR"),
            ("TIPO_CORTE", "TIPO_CORTE"),
            ("CANTIDAD_PEDIDOS", "CANTIDAD_PEDIDOS"),
            ("SOLO_FINALIZADOS", "SOLO_FINALIZADOS"),
        ]
        resumen_rows = [
            {
                "ID_CORTE": c.get("id_corte", ""),
                "CICLO": c.get("ciclo", ""),
                "EJECUTADO_EN": c.get("ejecutado_en", ""),
                "EJECUTADO_POR": c.get("ejecutado_por", ""),
                "TIPO_CORTE": c.get("tipo", ""),
                "CANTIDAD_PEDIDOS": c.get("cantidad_pedidos", 0),
                "SOLO_FINALIZADOS": "SI" if c.get("solo_finalizados") else "NO",
            }
            for c in cortes
        ]
        _escribir_hoja_consolidado(ws_resumen, resumen_defs, resumen_rows, header_hex="312E81")

    output = BytesIO()
    wb.save(output)
    output.seek(0)
    return output
