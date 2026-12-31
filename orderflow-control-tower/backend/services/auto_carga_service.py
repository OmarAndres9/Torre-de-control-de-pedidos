# ==============================================================================
# SERVICIO DE COLAS OPERATIVAS DE CARGA Y DESCARGA (HORA ESPAÑA)
# - Carga SIN hora de carga: envío automático discreto WhatsApp 12h antes (anti-spam + trazabilidad).
# - Carga CON hora de carga: cola de llamadas con alerta 90 min antes; si no contesta -> skip + WhatsApp + trazabilidad.
# - Descarga (con hora): cola de llamadas con alertas/notificaciones 90 min antes; si no contesta -> skip + WhatsApp + trazabilidad.
# ==============================================================================

import logging
import asyncio
import json
import os
import random
import re
import time as _time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Awaitable, Dict, List, Optional, Tuple

from backend import config
from backend.http_client import get_http_client
from backend.services.contraste.hora_espanola import obtener_hora_actual_espana
from backend.services.contraste.carga_detector import ha_cargado_pedido
from backend.services.seguimiento_service import es_pedido_cerrado_o_finalizado
from backend.services.bot_service import (
    es_pedido_o_telefono_de_prueba,
    is_bot_paused,
)
from backend.services.whatsapp_service import (
    WhatsAppSendDirectProxy,
    normalizar_telefono_whatsapp,
    send_whatsapp_direct,
)
from backend.services.telefonos_excluidos_service import is_phone_excluded

# Archivo local de estado y configuración persistente
_STATE_FILE = Path(__file__).resolve().parent.parent / "auto_carga_state.json"

# Límites duros de seguridad (para proteger la cuenta de WhatsApp)
MIN_DELAY_FLOOR_SEC = 25
MAX_DELAY_CEIL_SEC = 600
MAX_HOURLY_CEIL = 40
MAX_DAILY_CEIL = 200

DEFAULT_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "test_only": True,                 # Por seguridad inicial, arranca en Modo Solo TEST para el auto-WA 12h
    "minutos_antes": 90,               # 1 hora y media antes para cola de llamadas de carga (con hora)
    "minutos_despues": 45,             # Margen posterior para cola de carga
    "minutos_antes_descarga": 90,      # 1 hora y media antes para cola de llamadas de descarga
    "minutos_despues_descarga": 60,    # Margen posterior para cola de descarga
    "horas_antes_sin_hora": 12,        # 12 horas antes para carga SIN hora de carga (auto-WhatsApp)
    "delay_min_seg": 45,               # Mínimo irregular entre envíos automáticos
    "delay_max_seg": 165,              # Máximo irregular entre envíos (~2m 45s)
    "pausa_lote_cada": 7,              # Descanso largo cada ~7 envíos (±1 aleatorio)
    "pausa_lote_min_seg": 180,         # 3 minutos mínimo de descanso de lote
    "pausa_lote_max_seg": 360,         # 6 minutos máximo de descanso de lote
    "max_por_hora": 22,                # Tope duro por hora (ventana deslizante 60 min)
    "max_por_dia": 120,                # Tope duro por día
    "simular_escribiendo": True,       # Enviar estado 'composing' 2.2s - 4.8s
    "updated_by": None,
    "updated_at": None,
}


def _empty_call_queue_bucket() -> Dict[str, Any]:
    return {
        "carga": {
            "gestionados": {},   # pedido_id -> info gestion (contesto | no_contesto_wa)
            "pospuestos": {},    # pedido_id -> epoch hasta cuando se pospuso
            "notificados": [],   # lista de pedido_id ya alertados por SSE hoy
        },
        "descarga": {
            "gestionados": {},
            "pospuestos": {},
            "notificados": [],
        },
    }


# Estado en memoria del servicio
_CONFIG: Dict[str, Any] = dict(DEFAULT_CONFIG)
_STATE_LOADED = False
_SENT_DATE: str = ""
_SENT_PEDIDOS: Dict[str, Dict[str, Any]] = {}   # pedido_id -> info envío automático 12h de hoy
_SENT_TIMESTAMPS: List[float] = []              # timestamps epoch de envíos recientes
_BATCH_SENT_COUNT: int = 0
_BATCH_NEXT_THRESHOLD: int = 7
_LAST_SENT_PHONE: str = ""
_CALL_QUEUE_STATE: Dict[str, Any] = _empty_call_queue_bucket()

_RUNTIME: Dict[str, Any] = {
    "status": "disabled",          # disabled | idle | waiting_delay | batch_cooldown | sending | rate_limited | error
    "next_send_at": None,          # ISO UTC o None
    "next_send_epoch": None,       # float o None
    "next_delay_sec": None,        # int o None
    "next_is_batch_pause": False,
    "last_scan_at": None,
    "last_sent_at": None,
    "last_sent_pedido": None,
    "last_error": None,
    "queue_preview": [],           # Cola de carga SIN hora (auto-WA 12h)
    "last_eligible_count": 0,
    "call_queue_carga_preview": [],
    "call_queue_descarga_preview": [],
}

_WAKEUP_EVENT: Optional[asyncio.Event] = None


def _get_wakeup_event() -> asyncio.Event:
    global _WAKEUP_EVENT
    if _WAKEUP_EVENT is None:
        _WAKEUP_EVENT = asyncio.Event()
    return _WAKEUP_EVENT


def _signal_wakeup():
    if _WAKEUP_EVENT is not None:
        _WAKEUP_EVENT.set()


def _sanitize_config(raw: Dict[str, Any], base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    cfg = dict(base or DEFAULT_CONFIG)
    if not isinstance(raw, dict):
        return cfg

    if "enabled" in raw:
        cfg["enabled"] = bool(raw["enabled"])
    if "test_only" in raw:
        cfg["test_only"] = bool(raw["test_only"])
    if "simular_escribiendo" in raw:
        cfg["simular_escribiendo"] = bool(raw["simular_escribiendo"])

    def _clamp_int(key: str, lo: int, hi: int):
        if key in raw and raw[key] is not None:
            try:
                cfg[key] = max(lo, min(hi, int(raw[key])))
            except (TypeError, ValueError):
                pass

    _clamp_int("minutos_antes", 15, 240)
    _clamp_int("minutos_despues", 0, 180)
    _clamp_int("minutos_antes_descarga", 15, 240)
    _clamp_int("minutos_despues_descarga", 0, 180)
    _clamp_int("horas_antes_sin_hora", 2, 36)
    _clamp_int("delay_min_seg", MIN_DELAY_FLOOR_SEC, MAX_DELAY_CEIL_SEC)
    _clamp_int("delay_max_seg", MIN_DELAY_FLOOR_SEC, MAX_DELAY_CEIL_SEC)
    if cfg["delay_max_seg"] < cfg["delay_min_seg"] + 10:
        cfg["delay_max_seg"] = min(MAX_DELAY_CEIL_SEC, cfg["delay_min_seg"] + 30)

    _clamp_int("pausa_lote_cada", 3, 20)
    _clamp_int("pausa_lote_min_seg", 60, 900)
    _clamp_int("pausa_lote_max_seg", 90, 1200)
    if cfg["pausa_lote_max_seg"] < cfg["pausa_lote_min_seg"] + 30:
        cfg["pausa_lote_max_seg"] = min(1200, cfg["pausa_lote_min_seg"] + 60)

    _clamp_int("max_por_hora", 1, MAX_HOURLY_CEIL)
    _clamp_int("max_por_dia", 5, MAX_DAILY_CEIL)

    if "updated_by" in raw:
        cfg["updated_by"] = raw["updated_by"]
    if "updated_at" in raw:
        cfg["updated_at"] = raw["updated_at"]
    return cfg


def _obtener_hora_espana_segura(fecha_ref: Optional[datetime] = None) -> Dict[str, Any]:
    """Obtiene hora España (Europe/Madrid) con fallback seguro si Windows local no tiene tzdata."""
    try:
        return obtener_hora_actual_espana(fecha_ref)
    except Exception:
        tz_fallback = timezone(timedelta(hours=1))
        if fecha_ref is None:
            ahora = datetime.now(tz_fallback)
        elif fecha_ref.tzinfo is None:
            ahora = fecha_ref.replace(tzinfo=tz_fallback)
        else:
            ahora = fecha_ref.astimezone(tz_fallback)
        return {
            "hora": ahora.hour,
            "minutos": ahora.minute,
            "minutos_dia": ahora.hour * 60 + ahora.minute,
            "fecha_yyyymmdd": ahora.strftime("%Y-%m-%d"),
            "hora_str": f"{ahora.hour:02d}:{ahora.minute:02d}",
            "datetime": ahora,
        }


def _ensure_today_bucket(fecha_hoy: Optional[str] = None):
    global _SENT_DATE, _SENT_PEDIDOS, _SENT_TIMESTAMPS, _BATCH_SENT_COUNT, _BATCH_NEXT_THRESHOLD, _CALL_QUEUE_STATE
    hoy = fecha_hoy or _obtener_hora_espana_segura()["fecha_yyyymmdd"]
    if _SENT_DATE != hoy:
        _SENT_DATE = hoy
        _SENT_PEDIDOS = {}
        _CALL_QUEUE_STATE = _empty_call_queue_bucket()
        _BATCH_SENT_COUNT = 0
        _BATCH_NEXT_THRESHOLD = _next_batch_threshold(_CONFIG.get("pausa_lote_cada", 7))
        cutoff = _time.time() - 3600.0
        _SENT_TIMESTAMPS = [ts for ts in _SENT_TIMESTAMPS if ts >= cutoff]


def _next_batch_threshold(base_cada: int) -> int:
    jitter = random.choice([-1, 0, 0, 1])
    return max(3, int(base_cada) + jitter)


def _normalize_call_queue_state(raw_cq: Any) -> Dict[str, Any]:
    base = _empty_call_queue_bucket()
    if not isinstance(raw_cq, dict):
        return base
    for tipo in ("carga", "descarga"):
        src = raw_cq.get(tipo)
        if not isinstance(src, dict):
            continue
        if isinstance(src.get("gestionados"), dict):
            base[tipo]["gestionados"] = dict(src["gestionados"])
        if isinstance(src.get("pospuestos"), dict):
            base[tipo]["pospuestos"] = {
                str(k): float(v)
                for k, v in src["pospuestos"].items()
                if isinstance(v, (int, float))
            }
        if isinstance(src.get("notificados"), list):
            base[tipo]["notificados"] = [str(x) for x in src["notificados"]]
    return base


def _load_state_file():
    global _STATE_LOADED, _CONFIG, _SENT_DATE, _SENT_PEDIDOS, _SENT_TIMESTAMPS, _CALL_QUEUE_STATE
    if _STATE_LOADED:
        return
    _STATE_LOADED = True
    if not _STATE_FILE.exists():
        _ensure_today_bucket()
        return
    try:
        raw = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            if isinstance(raw.get("config"), dict):
                _CONFIG = _sanitize_config(raw["config"], DEFAULT_CONFIG)
            hoy = _obtener_hora_espana_segura()["fecha_yyyymmdd"]
            if raw.get("sent_date") == hoy:
                _SENT_DATE = hoy
                _SENT_PEDIDOS = raw["sent_pedidos"] if isinstance(raw.get("sent_pedidos"), dict) else {}
                _CALL_QUEUE_STATE = _normalize_call_queue_state(raw.get("call_queue_state"))
            else:
                _SENT_DATE = hoy
                _SENT_PEDIDOS = {}
                _CALL_QUEUE_STATE = _empty_call_queue_bucket()
            cutoff = _time.time() - 3600.0
            ts_list = raw.get("sent_timestamps")
            if isinstance(ts_list, list):
                _SENT_TIMESTAMPS = [float(t) for t in ts_list if isinstance(t, (int, float)) and float(t) >= cutoff]
    except Exception as e:
        print(f"[AutoCarga] Advertencia leyendo estado local: {e}")
        _ensure_today_bucket()


def _save_state_file():
    try:
        _ensure_today_bucket()
        cutoff = _time.time() - 3600.0
        payload = {
            "config": _CONFIG,
            "sent_date": _SENT_DATE,
            "sent_pedidos": _SENT_PEDIDOS,
            "sent_timestamps": [ts for ts in _SENT_TIMESTAMPS if ts >= cutoff],
            "call_queue_state": _CALL_QUEUE_STATE,
        }
        tmp = _STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _STATE_FILE)
    except Exception as e:
        print(f"[AutoCarga] Advertencia guardando estado local: {e}")


async def hydrate_auto_carga_from_supabase() -> None:
    """Sincroniza la configuración desde Supabase (whatsapp_gateway_state) al arrancar."""
    global _CONFIG
    _load_state_file()
    if not (config.SUPABASE_URL and config.SUPABASE_KEY):
        return
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.auto_carga_config&select=id,status,phone,updated_at"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(url, headers=headers, timeout=3.0)
        if res.status_code == 200:
            rows = res.json()
            if rows and isinstance(rows[0], dict):
                raw_json = rows[0].get("phone")
                if raw_json:
                    try:
                        parsed = json.loads(raw_json)
                        if isinstance(parsed, dict):
                            _CONFIG = _sanitize_config(parsed, _CONFIG)
                            _save_state_file()
                    except Exception as _exc:
                        logging.getLogger(__name__).warning("[backend/services/auto_carga_service.py:300] Error no bloqueante: %s", type(_exc).__name__)
    except Exception as e:
        print(f"[AutoCarga] Advertencia hidratando desde Supabase: {e}")


async def _sync_config_to_supabase():
    if not (config.SUPABASE_URL and config.SUPABASE_KEY):
        return
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates,return=minimal",
        }
        body = {
            "id": "auto_carga_config",
            "status": "enabled" if _CONFIG.get("enabled") else "disabled",
            "phone": json.dumps(_CONFIG, ensure_ascii=False),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        await client.post(url, json=body, headers=headers, timeout=3.0)
    except Exception as e:
        print(f"[AutoCarga] Advertencia sincronizando config a Supabase: {e}")


def get_auto_carga_config() -> Dict[str, Any]:
    _load_state_file()
    return dict(_CONFIG)


async def update_auto_carga_config(patch: Dict[str, Any], updated_by: Optional[str] = None) -> Dict[str, Any]:
    global _CONFIG, _BATCH_NEXT_THRESHOLD
    _load_state_file()
    merged = _sanitize_config(patch, _CONFIG)
    merged["updated_by"] = updated_by or merged.get("updated_by")
    merged["updated_at"] = datetime.now(timezone.utc).isoformat()
    _CONFIG = merged
    _BATCH_NEXT_THRESHOLD = _next_batch_threshold(_CONFIG.get("pausa_lote_cada", 7))
    if not _CONFIG["enabled"]:
        _RUNTIME["status"] = "disabled"
        _RUNTIME["next_send_at"] = None
        _RUNTIME["next_send_epoch"] = None
        _RUNTIME["next_delay_sec"] = None
    _save_state_file()
    await _sync_config_to_supabase()
    _signal_wakeup()
    return dict(_CONFIG)


def reset_auto_carga_sent(only_test: bool = True) -> Dict[str, Any]:
    """Limpia el registro de enviados de hoy (por defecto solo TEST-*, útil para repetir pruebas)."""
    global _SENT_PEDIDOS, _BATCH_SENT_COUNT, _SENT_TIMESTAMPS
    _load_state_file()
    _ensure_today_bucket()
    removed = 0
    if only_test:
        keys_to_del = [
            k for k, v in _SENT_PEDIDOS.items()
            if es_pedido_o_telefono_de_prueba(pedido_id=k, phone=v.get("phone"))
        ]
        for k in keys_to_del:
            del _SENT_PEDIDOS[k]
            removed += 1
        # También limpiar de colas de llamada solo los TEST-*
        for tipo in ("carga", "descarga"):
            gest = _CALL_QUEUE_STATE[tipo]["gestionados"]
            test_g = [
                k for k, v in gest.items()
                if es_pedido_o_telefono_de_prueba(pedido_id=k, phone=v.get("phone"))
            ]
            for k in test_g:
                del gest[k]
                removed += 1
            _CALL_QUEUE_STATE[tipo]["notificados"] = [
                pid for pid in _CALL_QUEUE_STATE[tipo]["notificados"]
                if not es_pedido_o_telefono_de_prueba(pedido_id=pid)
            ]
    else:
        removed = len(_SENT_PEDIDOS)
        _SENT_PEDIDOS = {}
        _SENT_TIMESTAMPS = []
        _BATCH_SENT_COUNT = 0
        for tipo in ("carga", "descarga"):
            removed += len(_CALL_QUEUE_STATE[tipo]["gestionados"])
        _CALL_QUEUE_STATE.update(_empty_call_queue_bucket())
    _save_state_file()
    _signal_wakeup()
    return {"removed": removed, "remaining": len(_SENT_PEDIDOS)}


# ─── PARSEO DE FECHAS Y HORARIOS DE CARGA Y DESCARGA (HORA ESPAÑA) ────────────

def _extraer_fecha_yyyymmdd(val: Any) -> Optional[str]:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    m_iso = re.search(r"\b(20\d{2})-(\d{2})-(\d{2})\b", s)
    if m_iso:
        return f"{m_iso.group(1)}-{m_iso.group(2)}-{m_iso.group(3)}"
    m_es = re.search(r"\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b", s)
    if m_es:
        d, mo, y = int(m_es.group(1)), int(m_es.group(2)), int(m_es.group(3))
        if 1 <= d <= 31 and 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return None


def _parsear_horario_fuentes(fuentes: List[str]) -> Optional[Dict[str, Any]]:
    for raw in fuentes:
        matches = re.findall(r"\b(\d{1,2}):(\d{2})\b", raw)
        if not matches:
            continue
        vals: List[int] = []
        for h_s, m_s in matches:
            h, m = int(h_s), int(m_s)
            if 0 <= h <= 23 and 0 <= m <= 59:
                vals.append(h * 60 + m)
        if not vals:
            continue
        inicio = min(vals)
        fin = max(vals)
        # Ignorar ventanas genéricas de 24h (00:00 - 23:59)
        if len(vals) >= 2 and inicio <= 5 and fin >= 23 * 60 + 50:
            continue
        hora_txt = f"{inicio // 60:02d}:{inicio % 60:02d}"
        if len(vals) >= 2 and fin > inicio:
            hora_txt = f"{inicio // 60:02d}:{inicio % 60:02d} - {fin // 60:02d}:{fin % 60:02d}"
        return {
            "inicio": inicio,
            "fin": fin,
            "texto": hora_txt,
        }
    return None


def extraer_fecha_carga_pedido(pedido: Dict[str, Any]) -> Optional[str]:
    if not isinstance(pedido, dict):
        return None
    for campo in (
        "fecha_carga_tms",
        "fecha_carga",
        "fecha_drive",
        "fecha_base",
        "fecha",
    ):
        f = _extraer_fecha_yyyymmdd(pedido.get(campo))
        if f:
            return f
    return None


def extraer_horario_carga_pedido(pedido: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Extrae la hora de carga en minutos del día (0..1439) y su texto legible.
    """
    if not isinstance(pedido, dict):
        return None

    fuentes: List[str] = []
    for campo in (
        "hora_drive",
        "hora_carga_drive",
        "hora_carga",
        "ventana_carga_texto",
        "periodo_carga",
        "periodo_carga_tms",
    ):
        val = pedido.get(campo)
        if val is not None and str(val).strip():
            fuentes.append(str(val).strip())

    # Solo usar fecha_carga_tms si trae hora explícita distinta de 00:00
    fct = pedido.get("fecha_carga_tms")
    if isinstance(fct, str) and re.search(r"\b(?!00:00)\d{1,2}:\d{2}\b", fct):
        fuentes.append(fct.strip())

    return _parsear_horario_fuentes(fuentes)


def extraer_fecha_descarga_pedido(pedido: Dict[str, Any]) -> Optional[str]:
    if not isinstance(pedido, dict):
        return None
    for campo in (
        "fecha_descarga_tms",
        "fecha_entrega_drive",
        "fecha_descarga",
        "fecha_base",
        "fecha_drive",
        "fecha",
    ):
        f = _extraer_fecha_yyyymmdd(pedido.get(campo))
        if f:
            return f
    return None


def extraer_horario_descarga_pedido(pedido: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Extrae la hora de descarga en minutos del día (0..1439) y su texto legible.
    Ignora ventanas abiertas 00:00 - 23:59.
    """
    if not isinstance(pedido, dict):
        return None

    fuentes: List[str] = []
    v_ini = str(pedido.get("ventana_descarga_inicio") or "").strip()
    v_fin = str(pedido.get("ventana_descarga_fin") or "").strip()

    for campo in (
        "hora_entrega_drive",
        "ventana_descarga_texto",
        "periodo_descarga",
        "periodo_descarga_tms",
    ):
        val = pedido.get(campo)
        if val is not None and str(val).strip():
            fuentes.append(str(val).strip())

    if v_ini and v_fin:
        fuentes.append(f"{v_ini} - {v_fin}")
    elif v_ini:
        fuentes.append(v_ini)

    fdt = pedido.get("fecha_descarga_tms")
    if isinstance(fdt, str) and re.search(r"\b(?!00:00)\d{1,2}:\d{2}\b", fdt):
        fuentes.append(fdt.strip())

    return _parsear_horario_fuentes(fuentes)


def es_pedido_descargado_o_cerrado(pedido: Dict[str, Any]) -> bool:
    if not isinstance(pedido, dict):
        return False
    if es_pedido_cerrado_o_finalizado(pedido):
        return True
    est_alb = str(pedido.get("estado_albaran") or "").strip().lower()
    if (
        pedido.get("tiene_albaran")
        or pedido.get("albaran_documento_url")
        or pedido.get("foto_albaran")
        or est_alb in ("recibido", "validado", "aprobado", "requiere nueva foto")
    ):
        return True
    texto_est = " ".join(
        str(pedido.get(k) or "")
        for k in ("estado", "estado_pedido", "estado_transporte", "estado_event_management")
    ).lower()
    return bool(re.search(r"(descargad|fin de descarga|finaliz|cerrad|completad|entregad)", texto_est))


def _construir_datetime_espana(fecha_yyyymmdd: str, minutos_dia: int, tzinfo) -> Optional[datetime]:
    try:
        y, mo, d = map(int, fecha_yyyymmdd.split("-"))
        h = (minutos_dia // 60) % 24
        m = minutos_dia % 60
        return datetime(y, mo, d, h, m, tzinfo=tzinfo)
    except Exception:
        return None


def extraer_telefono_valido_pedido(pedido: Dict[str, Any]) -> str:
    if not isinstance(pedido, dict):
        return ""
    for campo in ("telefono", "telefono_tms", "telefono_conductor", "movil"):
        raw = str(pedido.get(campo) or "").strip()
        if not raw:
            continue
        low = raw.lower()
        if "sin datos" in low or "sin tel" in low or low in ("n/a", "none", "null", "-"):
            continue
        norm = normalizar_telefono_whatsapp(raw)
        if norm and not norm.endswith("@g.us"):
            digits = re.sub(r"\D", "", norm)
            if len(digits) >= 9:
                return norm
    return ""


# ─── GENERADOR DE INTERVALOS IRREGULARES Y VARIANTES DE MENSAJE ───────────────

def calcular_espera_irregular(
    cfg: Dict[str, Any],
    batch_count: int,
    batch_threshold: int,
) -> Tuple[int, bool]:
    """
    Calcula una espera genuinamente irregular (nunca fija) para imitar a un humano.
    """
    if batch_count > 0 and batch_count >= max(3, batch_threshold):
        lo = int(cfg.get("pausa_lote_min_seg", 180))
        hi = max(lo + 30, int(cfg.get("pausa_lote_max_seg", 360)))
        mode = random.uniform(lo + (hi - lo) * 0.25, lo + (hi - lo) * 0.75)
        val = int(round(random.triangular(lo, hi, mode)))
        return max(lo, min(hi, val)), True

    lo = max(MIN_DELAY_FLOOR_SEC, int(cfg.get("delay_min_seg", 45)))
    hi = max(lo + 15, int(cfg.get("delay_max_seg", 165)))

    perfil = random.random()
    if perfil < 0.35:
        sub_hi = lo + (hi - lo) * 0.45
        val = random.uniform(lo, sub_hi)
    elif perfil < 0.78:
        mode = random.uniform(lo + (hi - lo) * 0.3, lo + (hi - lo) * 0.75)
        val = random.triangular(lo, hi, mode)
    else:
        sub_lo = lo + (hi - lo) * 0.55
        val = random.uniform(sub_lo, hi)

    val = int(round(val)) + random.randint(-4, 4)
    return max(lo, min(hi, val)), False


def _saludo_segun_hora(hora_espana: int) -> str:
    if 6 <= hora_espana < 13:
        return random.choice(["Buenos días", "Buen día", "Hola, buenos días"])
    if 13 <= hora_espana < 20:
        return random.choice(["Buenas tardes", "Hola, buenas tardes", "Hola"])
    return random.choice(["Buenas noches", "Hola"])


def construir_mensaje_carga_discreto(pedido: Dict[str, Any], hora_carga_txt: str, hora_actual_espana: int) -> str:
    """
    Genera una de 5 variantes naturales del mensaje de seguimiento de carga.
    Todas incluyen frases clave ('ya cargaste' / 'ya estás cargado') para que
    whatsapp_service arme automáticamente el contexto ESPERANDO_CONFIRMACION_CARGA.
    """
    pid = str(pedido.get("pedido") or "S/N").strip()
    destino = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "tu destino").strip()
    saludo = _saludo_segun_hora(hora_actual_espana)
    hora_str = hora_carga_txt or "tu ventana asignada"

    variantes = [
        (
            f"{saludo}, te escribimos de OrderFlow Tráfico por el viaje *#{pid}* hacia *{destino}* (carga prevista {hora_str}).\n"
            f"¿Cómo vas de llegada y si ya cargaste en origen?\n\n"
            f"✅ Cuando estés cargado, responde *SÍ* o *YA CARGUÉ*.\n"
            f"⏳ Si estás esperando muelle o ves demora, avísanos por aquí."
        ),
        (
            f"{saludo} 👋 Desde OrderFlow Tráfico te consultamos por la carga del pedido *#{pid}* con destino *{destino}* ({hora_str}).\n"
            f"¿Ya estás cargado o sigues pendiente de muelle?\n\n"
            f"Responde *YA CARGUÉ* / *SÍ* en cuanto salgas, o cuéntanos si hay alguna demora."
        ),
        (
            f"{saludo}, somos de OrderFlow Tráfico respecto al viaje *#{pid}* ({destino}, hora de carga {hora_str}).\n"
            f"Te escribimos para confirmar si ya cargaste o si estás en camino al punto de carga.\n\n"
            f"▫️ Si ya cargaste: responde *SÍ* o *YA CARGUÉ*.\n"
            f"▫️ Si tienes retraso o espera: indícanos por aquí para coordinarlo."
        ),
        (
            f"{saludo} 🚛 Te contactamos de OrderFlow Tráfico por tu carga *#{pid}* hacia *{destino}* (prevista a las {hora_str}).\n"
            f"Por favor confírmanos si ya estás cargado o cómo vas en origen.\n\n"
            f"Con responder *SÍ* / *YA CARGUÉ* o avisarnos si hay espera nos ayudas mucho."
        ),
        (
            f"{saludo}, seguimiento de OrderFlow Tráfico para el pedido *#{pid}* rumbo a *{destino}* (carga {hora_str}).\n"
            f"¿Nos puedes confirmar si ya cargaste en origen?\n\n"
            f"Si ya saliste cargado responde *YA CARGUÉ* (o *SÍ*); si sigues esperando muelle, dínoslo por aquí."
        ),
    ]
    return random.choice(variantes)


def construir_mensaje_carga_sin_hora_12h(pedido: Dict[str, Any], ref_txt: str, hora_actual_espana: int) -> str:
    """
    Mensaje automático enviado 12 horas antes (hora España) cuando el pedido NO tiene hora de carga definida.
    Activa el contexto ESPERANDO_CONFIRMACION_CARGA en whatsapp_service.
    """
    pid = str(pedido.get("pedido") or "S/N").strip()
    origen = str(pedido.get("cargador") or pedido.get("lugar_origen") or "origen").strip()
    destino = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "tu destino").strip()
    saludo = _saludo_segun_hora(hora_actual_espana)
    ref_clause = f" (entrega prevista {ref_txt})" if ref_txt else ""

    variantes = [
        (
            f"{saludo}, te escribimos de OrderFlow Tráfico por el pedido *#{pid}* ({origen} → *{destino}*){ref_clause}.\n"
            f"Como no figura una hora exacta de carga, te escribimos con antelación para confirmar a qué hora estimas cargar o si ya cargaste.\n\n"
            f"✅ Si ya cargaste responde *YA CARGUÉ* o *SÍ*.\n"
            f"🕐 Si aún vas a cargar, indícanos por aquí tu hora prevista de carga."
        ),
        (
            f"{saludo} 👋 Desde OrderFlow Tráfico consultamos por el viaje *#{pid}* hacia *{destino}*{ref_clause}.\n"
            f"¿Nos puedes indicar a qué hora tienes prevista la carga en *{origen}* o confirmar si ya estás cargado?\n\n"
            f"Responde *YA CARGUÉ* si ya saliste, o cuéntanos tu horario estimado."
        ),
        (
            f"{saludo} 🚛 Seguimiento previo de OrderFlow Tráfico para el pedido *#{pid}* ({origen} → *{destino}*){ref_clause}.\n"
            f"No tenemos registrada hora fija de carga: ¿nos confirmas si ya cargaste o a qué hora entrarás a cargar?\n\n"
            f"Muchas gracias por avisarnos por aquí."
        ),
    ]
    return random.choice(variantes)


def construir_mensaje_carga_no_contesto(pedido: Dict[str, Any], hora_carga_txt: str, hora_actual_espana: int) -> str:
    """
    Mensaje de respaldo por WhatsApp cuando el gestor llamó en Cola de Carga (90m antes) y el conductor no contestó.
    """
    pid = str(pedido.get("pedido") or "S/N").strip()
    origen = str(pedido.get("cargador") or pedido.get("lugar_origen") or "origen").strip()
    destino = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "tu destino").strip()
    saludo = _saludo_segun_hora(hora_actual_espana)
    hora_str = hora_carga_txt or "tu cita asignada"
    return (
        f"{saludo}, te acabamos de llamar desde OrderFlow Tráfico por el pedido *#{pid}* ({origen} → *{destino}*, carga prevista {hora_str}) y no pudimos contactar.\n"
        f"Por favor confírmanos por aquí si llegas a tiempo a la carga o si ya cargaste.\n\n"
        f"✅ Si ya estás cargado, responde *YA CARGUÉ* o *SÍ*.\n"
        f"⏳ Si hay retraso o espera en muelle, indícanos por aquí."
    )


def construir_mensaje_descarga_no_contesto(pedido: Dict[str, Any], hora_descarga_txt: str, hora_actual_espana: int) -> str:
    """
    Mensaje de respaldo por WhatsApp cuando el gestor llamó en Cola de Descarga (90m antes) y el conductor no contestó.
    """
    pid = str(pedido.get("pedido") or "S/N").strip()
    destino = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "tu destino").strip()
    saludo = _saludo_segun_hora(hora_actual_espana)
    hora_str = hora_descarga_txt or "tu cita asignada"
    return (
        f"{saludo}, te acabamos de llamar desde OrderFlow Tráfico por la descarga del pedido *#{pid}* en *{destino}* (cita {hora_str}) y no pudimos contactar.\n"
        f"¿Nos puedes confirmar si llegas a tiempo a la descarga o si ya descargaste?\n\n"
        f"✅ Si ya terminaste, responde *YA DESCARGUÉ* y envíanos la foto del albarán sellado.\n"
        f"⏳ Si prevés algún retraso o espera en destino, avísanos por aquí."
    )


# ─── EVALUACIÓN DE COLAS (HORA ESPAÑA) ────────────────────────────────────────

def evaluar_carga_sin_hora_12h(
    pedidos: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
    ahora_ref: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    """
    Filtra pedidos que NO tienen hora de carga explícita y están dentro de las
    12 horas previas (configurable en `horas_antes_sin_hora`, siempre hora España)
    respecto a su fecha/hora de descarga (o fecha de carga 08:00 si tampoco hay hora de descarga).
    """
    _load_state_file()
    conf = cfg or _CONFIG
    info_hora = _obtener_hora_espana_segura(ahora_ref)
    ahora_dt: datetime = info_hora["datetime"]
    fecha_hoy = info_hora["fecha_yyyymmdd"]
    _ensure_today_bucket(fecha_hoy)

    horas_antes = int(conf.get("horas_antes_sin_hora", 12))
    ventana_antes_min = horas_antes * 60
    test_only = bool(conf.get("test_only", True))

    candidatos: List[Dict[str, Any]] = []
    vistos: set = set()

    for p in (pedidos or []):
        if not isinstance(p, dict):
            continue
        pid = str(p.get("pedido") or "").strip()
        if not pid or pid in vistos:
            continue
        vistos.add(pid)

        # Ya enviado hoy por auto-carga
        if pid in _SENT_PEDIDOS:
            continue

        # Ya cerrado o ya cargó
        if es_pedido_descargado_o_cerrado(p) or ha_cargado_pedido(p):
            continue

        # SOLO pedidos SIN hora de carga explícita (los que SÍ tienen hora van a Cola de Llamadas 90m)
        if extraer_horario_carga_pedido(p) is not None:
            continue

        phone = extraer_telefono_valido_pedido(p)
        if not phone:
            continue

        # Respetar exclusión permanente por número de teléfono (conductor de confianza)
        if is_phone_excluded(phone):
            continue

        if test_only and not es_pedido_o_telefono_de_prueba(pedido_dict=p, pedido_id=pid, phone=phone):
            continue

        if is_bot_paused(phone):
            continue

        # Determinar fecha+hora objetivo (en hora España) para contar 12 horas antes
        horario_desc = extraer_horario_descarga_pedido(p)
        fecha_desc = extraer_fecha_descarga_pedido(p)
        fecha_carga = extraer_fecha_carga_pedido(p)

        ref_dt: Optional[datetime] = None
        ref_txt = ""
        if horario_desc and (fecha_desc or fecha_carga):
            f_ref = fecha_desc or fecha_carga
            ref_dt = _construir_datetime_espana(f_ref, horario_desc["inicio"], ahora_dt.tzinfo)
            ref_txt = f"{f_ref} {horario_desc['texto']}"
        elif fecha_carga or fecha_desc:
            f_ref = fecha_carga or fecha_desc
            # Sin hora de carga ni de descarga: tomar 08:00 del día operativo (12h antes = 20:00 día anterior)
            ref_dt = _construir_datetime_espana(f_ref, 8 * 60, ahora_dt.tzinfo)
            ref_txt = f"{f_ref} (sin hora fija)"

        if ref_dt is None:
            continue

        minutos_para_objetivo = int(round((ref_dt - ahora_dt).total_seconds() / 60.0))
        # Elegible desde 12 horas antes hasta +120 min después del objetivo (si sigue sin cargar)
        if not (-120 <= minutos_para_objetivo <= ventana_antes_min):
            continue

        candidatos.append({
            "pedido_id": pid,
            "pedido": p,
            "phone": phone,
            "ref_txt": ref_txt,
            "hora_carga_txt": "Sin hora (aviso 12h antes)",
            "minutos_para_objetivo": minutos_para_objetivo,
            "minutos_para_carga": minutos_para_objetivo,
            "destino": str(p.get("nombre_destino") or p.get("lugar_destino") or "Sin destino").strip(),
            "origen": str(p.get("cargador") or p.get("lugar_origen") or "Sin origen").strip(),
            "cliente": str(p.get("cliente") or "").strip(),
            "zona": str(p.get("zona") or "").strip(),
        })

    candidatos.sort(key=lambda x: (x["minutos_para_objetivo"], random.random()))

    if len(candidatos) > 1 and _LAST_SENT_PHONE and candidatos[0]["phone"] == _LAST_SENT_PHONE:
        for idx in range(1, len(candidatos)):
            if candidatos[idx]["phone"] != _LAST_SENT_PHONE:
                candidatos[0], candidatos[idx] = candidatos[idx], candidatos[0]
                break

    return candidatos


def evaluar_cola_llamadas_carga(
    pedidos: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
    ahora_ref: Optional[datetime] = None,
    incluir_gestionados: bool = False,
) -> List[Dict[str, Any]]:
    """
    Cola de Llamadas de CARGA (CON hora de carga):
    Entran 90 minutos (hora y media) antes de la hora de carga (hora España)
    hasta `minutos_despues` después si siguen sin cargar.
    """
    _load_state_file()
    conf = cfg or _CONFIG
    info_hora = _obtener_hora_espana_segura(ahora_ref)
    ahora_dt: datetime = info_hora["datetime"]
    fecha_hoy = info_hora["fecha_yyyymmdd"]
    _ensure_today_bucket(fecha_hoy)

    minutos_antes = int(conf.get("minutos_antes", 90))
    minutos_despues = int(conf.get("minutos_despues", 45))
    bucket = _CALL_QUEUE_STATE["carga"]
    gestionados = bucket["gestionados"]
    pospuestos = bucket["pospuestos"]
    now_epoch = _time.time()

    candidatos: List[Dict[str, Any]] = []
    vistos: set = set()

    for p in (pedidos or []):
        if not isinstance(p, dict):
            continue
        pid = str(p.get("pedido") or "").strip()
        if not pid or pid in vistos:
            continue
        vistos.add(pid)

        if not incluir_gestionados and pid in gestionados:
            continue

        if es_pedido_descargado_o_cerrado(p) or ha_cargado_pedido(p):
            continue

        horario = extraer_horario_carga_pedido(p)
        if not horario:
            continue

        fecha_ped = extraer_fecha_carga_pedido(p) or fecha_hoy
        target_dt = _construir_datetime_espana(fecha_ped, horario["inicio"], ahora_dt.tzinfo)
        if target_dt is None:
            continue

        minutos_restantes = int(round((target_dt - ahora_dt).total_seconds() / 60.0))
        if not (-minutos_despues <= minutos_restantes <= minutos_antes):
            continue

        phone = extraer_telefono_valido_pedido(p)
        pospuesto_hasta = float(pospuestos.get(pid) or 0)
        es_pospuesto = pospuesto_hasta > now_epoch

        candidatos.append({
            "tipo": "carga",
            "pedido_id": pid,
            "pedido": p,
            "phone": phone,
            "conductor": str(p.get("conductor") or p.get("ajeno") or "").strip(),
            "matricula": str(p.get("matricula_tms") or p.get("matricula") or "").strip(),
            "origen": str(p.get("cargador") or p.get("lugar_origen") or "Sin origen").strip(),
            "destino": str(p.get("nombre_destino") or p.get("lugar_destino") or "Sin destino").strip(),
            "cliente": str(p.get("cliente") or "").strip(),
            "zona": str(p.get("zona") or "").strip(),
            "gestor": str(p.get("gestor") or p.get("responsable") or "").strip(),
            "fecha_hito": fecha_ped,
            "hora_hito": horario["texto"],
            "hora_carga_min": horario["inicio"],
            "hora_carga_txt": horario["texto"],
            "minutos_restantes": minutos_restantes,
            "minutos_para_carga": minutos_restantes,
            "pospuesto": es_pospuesto,
            "pospuesto_hasta": pospuesto_hasta if es_pospuesto else None,
            "mensaje_wa_sugerido": construir_mensaje_carga_no_contesto(p, horario["texto"], info_hora["hora"]),
        })

    # Primero los no pospuestos, ordenados por urgencia (menos minutos restantes primero)
    candidatos.sort(key=lambda x: (1 if x["pospuesto"] else 0, x["minutos_restantes"], x["pedido_id"]))
    return candidatos


def evaluar_cola_llamadas_descarga(
    pedidos: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
    ahora_ref: Optional[datetime] = None,
    incluir_gestionados: bool = False,
) -> List[Dict[str, Any]]:
    """
    Cola de Llamadas de DESCARGA:
    Entran 90 minutos (hora y media) antes de la hora de descarga (hora España)
    hasta `minutos_despues_descarga` después si siguen sin descargar/cerrar.
    """
    _load_state_file()
    conf = cfg or _CONFIG
    info_hora = _obtener_hora_espana_segura(ahora_ref)
    ahora_dt: datetime = info_hora["datetime"]
    fecha_hoy = info_hora["fecha_yyyymmdd"]
    _ensure_today_bucket(fecha_hoy)

    minutos_antes = int(conf.get("minutos_antes_descarga", 90))
    minutos_despues = int(conf.get("minutos_despues_descarga", 60))
    bucket = _CALL_QUEUE_STATE["descarga"]
    gestionados = bucket["gestionados"]
    pospuestos = bucket["pospuestos"]
    now_epoch = _time.time()

    candidatos: List[Dict[str, Any]] = []
    vistos: set = set()

    for p in (pedidos or []):
        if not isinstance(p, dict):
            continue
        pid = str(p.get("pedido") or "").strip()
        if not pid or pid in vistos:
            continue
        vistos.add(pid)

        if not incluir_gestionados and pid in gestionados:
            continue

        if es_pedido_descargado_o_cerrado(p):
            continue

        horario = extraer_horario_descarga_pedido(p)
        if not horario:
            continue

        fecha_ped = extraer_fecha_descarga_pedido(p) or fecha_hoy
        target_dt = _construir_datetime_espana(fecha_ped, horario["inicio"], ahora_dt.tzinfo)
        if target_dt is None:
            continue

        minutos_restantes = int(round((target_dt - ahora_dt).total_seconds() / 60.0))
        if not (-minutos_despues <= minutos_restantes <= minutos_antes):
            continue

        phone = extraer_telefono_valido_pedido(p)
        pospuesto_hasta = float(pospuestos.get(pid) or 0)
        es_pospuesto = pospuesto_hasta > now_epoch

        candidatos.append({
            "tipo": "descarga",
            "pedido_id": pid,
            "pedido": p,
            "phone": phone,
            "conductor": str(p.get("conductor") or p.get("ajeno") or "").strip(),
            "matricula": str(p.get("matricula_tms") or p.get("matricula") or "").strip(),
            "origen": str(p.get("cargador") or p.get("lugar_origen") or "Sin origen").strip(),
            "destino": str(p.get("nombre_destino") or p.get("lugar_destino") or "Sin destino").strip(),
            "cliente": str(p.get("cliente") or "").strip(),
            "zona": str(p.get("zona") or "").strip(),
            "gestor": str(p.get("gestor") or p.get("responsable") or "").strip(),
            "fecha_hito": fecha_ped,
            "hora_hito": horario["texto"],
            "hora_descarga_min": horario["inicio"],
            "hora_descarga_txt": horario["texto"],
            "minutos_restantes": minutos_restantes,
            "pospuesto": es_pospuesto,
            "pospuesto_hasta": pospuesto_hasta if es_pospuesto else None,
            "mensaje_wa_sugerido": construir_mensaje_descarga_no_contesto(p, horario["texto"], info_hora["hora"]),
        })

    candidatos.sort(key=lambda x: (1 if x["pospuesto"] else 0, x["minutos_restantes"], x["pedido_id"]))
    return candidatos


def evaluar_pedidos_elegibles(
    pedidos: List[Dict[str, Any]],
    cfg: Optional[Dict[str, Any]] = None,
    ahora_ref: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    """
    Compatibilidad: evalúa pedidos con hora de carga en ventana [carga - minutos_antes, carga + minutos_despues]
    aplicando filtros de teléfono, test_only y pausa de bot.
    """
    _load_state_file()
    conf = cfg or _CONFIG
    info_hora = _obtener_hora_espana_segura(ahora_ref)
    fecha_hoy = info_hora["fecha_yyyymmdd"]
    minutos_ahora = info_hora["minutos_dia"]
    _ensure_today_bucket(fecha_hoy)

    minutos_antes = int(conf.get("minutos_antes", 90))
    minutos_despues = int(conf.get("minutos_despues", 45))
    test_only = bool(conf.get("test_only", True))

    candidatos: List[Dict[str, Any]] = []
    vistos: set = set()

    for p in (pedidos or []):
        if not isinstance(p, dict):
            continue
        pid = str(p.get("pedido") or "").strip()
        if not pid or pid in vistos:
            continue
        vistos.add(pid)

        if pid in _SENT_PEDIDOS:
            continue

        if es_pedido_descargado_o_cerrado(p) or ha_cargado_pedido(p):
            continue

        phone = extraer_telefono_valido_pedido(p)
        if not phone:
            continue

        # Respetar exclusión permanente por número de teléfono (conductor de confianza)
        if is_phone_excluded(phone):
            continue

        if test_only and not es_pedido_o_telefono_de_prueba(pedido_dict=p, pedido_id=pid, phone=phone):
            continue

        if is_bot_paused(phone):
            continue

        fecha_ped = extraer_fecha_carga_pedido(p)
        if fecha_ped and fecha_ped != fecha_hoy:
            continue

        horario = extraer_horario_carga_pedido(p)
        if not horario:
            continue
        min_carga = horario["inicio"]
        ventana_inicio = min_carga - minutos_antes
        ventana_fin = min_carga + minutos_despues
        if not (ventana_inicio <= minutos_ahora <= ventana_fin):
            continue

        candidatos.append({
            "pedido_id": pid,
            "pedido": p,
            "phone": phone,
            "hora_carga_min": min_carga,
            "hora_carga_txt": horario["texto"],
            "minutos_para_carga": min_carga - minutos_ahora,
            "destino": str(p.get("nombre_destino") or p.get("lugar_destino") or "Sin destino").strip(),
            "cliente": str(p.get("cliente") or "").strip(),
        })

    candidatos.sort(key=lambda x: (x["hora_carga_min"], random.random()))
    return candidatos


# ─── ACCIONES SOBRE COLAS DE LLAMADAS (CONTESTÓ / NO CONTESTÓ + SKIP + WA) ────

def _serializar_item_cola_llamada(item: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "tipo": item["tipo"],
        "pedido_id": item["pedido_id"],
        "phone": item["phone"],
        "conductor": item["conductor"],
        "matricula": item["matricula"],
        "origen": item["origen"],
        "destino": item["destino"],
        "cliente": item["cliente"],
        "zona": item["zona"],
        "gestor": item["gestor"],
        "fecha_hito": item["fecha_hito"],
        "hora_hito": item["hora_hito"],
        "minutos_restantes": item["minutos_restantes"],
        "pospuesto": item["pospuesto"],
        "mensaje_wa_sugerido": item["mensaje_wa_sugerido"],
    }


async def registrar_accion_cola_llamada(
    tipo: str,
    pedido_id: str,
    accion: str,
    pedido_dict: Optional[Dict[str, Any]] = None,
    user_info: Optional[Dict[str, str]] = None,
    siglas: Optional[str] = None,
    nota: Optional[str] = None,
    mensaje_whatsapp: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Ejecuta una acción operativa en la Cola de Carga (90m) o Cola de Descarga (90m):
    - 'contesto': registra llamada contestada (trazabilidad Telefonía IP + historial + sync inversa) y avanza al siguiente.
    - 'no_contesto_skip_wa': registra intento de llamada no contestada, hace skip y envía automáticamente
      WhatsApp al conductor (trazabilidad WhatsApp + contexto IA + historial + sync inversa) y avanza al siguiente.
    - 'posponer': mueve temporalmente el pedido al final de la cola (15 min) sin enviar WhatsApp.
    - 'reabrir': devuelve un pedido gestionado a la cola pendiente.
    """
    _load_state_file()
    info_hora = _obtener_hora_espana_segura()
    _ensure_today_bucket(info_hora["fecha_yyyymmdd"])

    tipo_norm = str(tipo or "").strip().lower()
    if tipo_norm not in ("carga", "descarga"):
        raise ValueError("El tipo de cola debe ser 'carga' o 'descarga'.")

    accion_norm = str(accion or "").strip().lower()
    if accion_norm not in ("contesto", "no_contesto_skip_wa", "posponer", "reabrir"):
        raise ValueError(f"Acción no soportada: {accion}")

    pid = str(pedido_id or "").strip()
    if not pid:
        raise ValueError("pedido_id es obligatorio.")

    bucket = _CALL_QUEUE_STATE[tipo_norm]

    if accion_norm == "reabrir":
        bucket["gestionados"].pop(pid, None)
        bucket["pospuestos"].pop(pid, None)
        _save_state_file()
        return {"ok": True, "accion": "reabrir", "tipo": tipo_norm, "pedido_id": pid}

    if accion_norm == "posponer":
        bucket["pospuestos"][pid] = _time.time() + 15 * 60
        _save_state_file()
        return {
            "ok": True,
            "accion": "posponer",
            "tipo": tipo_norm,
            "pedido_id": pid,
            "detalle": f"Pedido #{pid} pospuesto 15 minutos en cola de {tipo_norm}.",
        }

    # Cargar pedido si no se pasó
    ped = pedido_dict
    if not ped:
        from backend.repositories.pedido_repo import PedidoRepository
        ped = await PedidoRepository().get_by_pedido(pid)
    ped = ped or {"pedido": pid}

    from backend.repositories.chat_repo import derivar_siglas_usuario_py
    from backend.services.trazabilidad_service import registrar_trazabilidad_automatica_comunicacion
    from backend.facades.buscador_facade import BuscadorPedidosFacade
    from backend.events import broadcast_chat_event

    email = (user_info or {}).get("email") or "operador@orderflow.demo"
    siglas_eff = derivar_siglas_usuario_py(user_info or {}, siglas, fallback="OP")
    phone = extraer_telefono_valido_pedido(ped)
    hito_label = "CARGA" if tipo_norm == "carga" else "DESCARGA"
    horario = extraer_horario_carga_pedido(ped) if tipo_norm == "carga" else extraer_horario_descarga_pedido(ped)
    hora_hito_txt = horario["texto"] if horario else ""
    destino = str(ped.get("nombre_destino") or ped.get("lugar_destino") or "Sin destino").strip()
    nota_limpia = str(nota or "").strip()
    now_iso = datetime.now(timezone.utc).isoformat()

    whatsapp_sent = False
    whatsapp_error: Optional[str] = None
    traza_llamada: Optional[Dict[str, Any]] = None
    detalle_log = ""

    facade = BuscadorPedidosFacade()

    if accion_norm == "contesto":
        traza_llamada = await registrar_trazabilidad_automatica_comunicacion(
            pedido_id=pid,
            telefono=phone,
            siglas=siglas_eff,
            usuario_email=email,
            canal="TELEFONIA_IP",
        )
        nota_extra = f" · Nota: {nota_limpia}" if nota_limpia else ""
        detalle_log = (
            f"[COLA {hito_label} 90m] Llamada contestada por conductor ({info_hora['hora_str']} {siglas_eff}).{nota_extra}"
        )
        try:
            await facade.registrar_evento(
                pedido=pid,
                tipo_evento="SEGUIMIENTO_LLAMADA",
                detalle=detalle_log,
                usuario_email=email,
                identificado=f"COLA_{hito_label}",
                accion_realizada="LLAMADA_CONTESTADA",
                resultado=json.dumps({
                    "cola": tipo_norm,
                    "accion": "contesto",
                    "siglas": siglas_eff,
                    "hora_espana": info_hora["hora_str"],
                    "nota": nota_limpia or None,
                }, ensure_ascii=False),
                gestor=siglas_eff,
            )
        except Exception as e_ev:
            print(f"[ColasOperativas] Error registrando historial llamada contestada #{pid}: {e_ev}")

    elif accion_norm == "no_contesto_skip_wa":
        # 1. Registrar trazabilidad del intento de llamada no contestada
        nota_extra = f" · Nota: {nota_limpia}" if nota_limpia else ""
        detalle_llamada = (
            f"[COLA {hito_label} 90m] No contestó llamada ({info_hora['hora_str']} {siglas_eff}) → Skip + WhatsApp automático.{nota_extra}"
        )
        try:
            await facade.registrar_evento(
                pedido=pid,
                tipo_evento="SEGUIMIENTO_LLAMADA",
                detalle=detalle_llamada,
                usuario_email=email,
                identificado=f"COLA_{hito_label}",
                accion_realizada="LLAMADA_NO_CONTESTADA_SKIP_WA",
                resultado=json.dumps({
                    "cola": tipo_norm,
                    "accion": "no_contesto_skip_wa",
                    "siglas": siglas_eff,
                    "hora_espana": info_hora["hora_str"],
                    "nota": nota_limpia or None,
                }, ensure_ascii=False),
                gestor=siglas_eff,
            )
        except Exception as e_ev:
            print(f"[ColasOperativas] Error registrando historial no contestó #{pid}: {e_ev}")

        # 2. Enviar WhatsApp automáticamente al conductor que no contestó (con trazabilidad automática)
        texto_wa = str(mensaje_whatsapp or "").strip()
        if not texto_wa:
            if tipo_norm == "carga":
                texto_wa = construir_mensaje_carga_no_contesto(ped, hora_hito_txt, info_hora["hora"])
            else:
                texto_wa = construir_mensaje_descarga_no_contesto(ped, hora_hito_txt, info_hora["hora"])

        if not phone:
            whatsapp_error = "El pedido no tiene teléfono válido para enviar WhatsApp."
            # Al menos dejar trazabilidad de llamada en el pedido
            traza_llamada = await registrar_trazabilidad_automatica_comunicacion(
                pedido_id=pid,
                telefono=phone,
                siglas=siglas_eff,
                usuario_email=email,
                canal="TELEFONIA_IP",
            )
        else:
            try:
                proxy_body = WhatsAppSendDirectProxy(
                    phone=phone,
                    text=texto_wa,
                    pedido_id=pid,
                    from_bot=False,
                    pause_bot=False,
                    activate_bot=True,
                    siglas=siglas_eff,
                    registrar_trazabilidad=True,
                    simulate_typing_ms=1500 if _CONFIG.get("simular_escribiendo", True) else 0,
                )
                await send_whatsapp_direct(proxy_body, user_info=user_info or {"email": email})
                whatsapp_sent = True
            except Exception as e_wa:
                whatsapp_error = str(e_wa)

        detalle_log = (
            f"{detalle_llamada}"
            + (" WhatsApp enviado correctamente." if whatsapp_sent else f" (Aviso WA: {whatsapp_error})")
        )

    # Marcar como gestionado en la cola para pasar automáticamente al siguiente
    bucket["pospuestos"].pop(pid, None)
    bucket["gestionados"][pid] = {
        "pedido_id": pid,
        "tipo": tipo_norm,
        "accion": accion_norm,
        "phone": phone,
        "destino": destino,
        "hora_hito": hora_hito_txt,
        "siglas": siglas_eff,
        "gestor_email": email,
        "nota": nota_limpia,
        "whatsapp_sent": whatsapp_sent,
        "whatsapp_error": whatsapp_error,
        "gestionado_at": now_iso,
        "hora_espana": info_hora["hora_str"],
    }
    _save_state_file()

    try:
        await broadcast_chat_event("cola_llamada_actualizada", {
            "tipo": tipo_norm,
            "pedido_id": pid,
            "accion": accion_norm,
            "siglas": siglas_eff,
            "whatsapp_sent": whatsapp_sent,
            "hora_espana": info_hora["hora_str"],
        })
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/services/auto_carga_service.py:1327] Error no bloqueante: %s", type(_exc).__name__)

    return {
        "ok": True,
        "tipo": tipo_norm,
        "pedido_id": pid,
        "accion": accion_norm,
        "whatsapp_sent": whatsapp_sent,
        "whatsapp_error": whatsapp_error,
        "detalle": detalle_log,
        "hora_espana": info_hora["hora_str"],
    }


def _contar_envios_ultima_hora(now_ts: Optional[float] = None) -> int:
    ts = now_ts if now_ts is not None else _time.time()
    cutoff = ts - 3600.0
    return sum(1 for t in _SENT_TIMESTAMPS if t >= cutoff)


def get_auto_carga_status(pedidos_actuales: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """
    Devuelve configuración + métricas en vivo + las 3 colas operativas:
    1. cola_llamadas_carga (con hora de carga, 90 min antes)
    2. cola_llamadas_descarga (con hora de descarga, 90 min antes)
    3. queue_preview / carga_sin_hora_queue (sin hora de carga, auto-WA 12h antes)
    """
    _load_state_file()
    info_hora = _obtener_hora_espana_segura()
    _ensure_today_bucket(info_hora["fecha_yyyymmdd"])

    now_ts = _time.time()
    sent_hour = _contar_envios_ultima_hora(now_ts)
    sent_today_list = sorted(
        _SENT_PEDIDOS.values(),
        key=lambda x: x.get("sent_at") or "",
        reverse=True,
    )

    queue_preview = list(_RUNTIME.get("queue_preview") or [])
    cola_llamadas_carga = list(_RUNTIME.get("call_queue_carga_preview") or [])
    cola_llamadas_descarga = list(_RUNTIME.get("call_queue_descarga_preview") or [])

    if pedidos_actuales is not None:
        elegibles_12h = evaluar_carga_sin_hora_12h(pedidos_actuales, _CONFIG)
        queue_preview = [
            {
                "pedido_id": item["pedido_id"],
                "phone": item["phone"],
                "origen": item["origen"],
                "destino": item["destino"],
                "cliente": item["cliente"],
                "zona": item["zona"],
                "hora_carga": item["ref_txt"] or item["hora_carga_txt"],
                "minutos_para_carga": item["minutos_para_objetivo"],
            }
            for item in elegibles_12h[:40]
        ]

        llamadas_carga = evaluar_cola_llamadas_carga(pedidos_actuales, _CONFIG)
        cola_llamadas_carga = [_serializar_item_cola_llamada(it) for it in llamadas_carga[:50]]

        llamadas_descarga = evaluar_cola_llamadas_descarga(pedidos_actuales, _CONFIG)
        cola_llamadas_descarga = [_serializar_item_cola_llamada(it) for it in llamadas_descarga[:50]]

        _RUNTIME["queue_preview"] = queue_preview
        _RUNTIME["call_queue_carga_preview"] = cola_llamadas_carga
        _RUNTIME["call_queue_descarga_preview"] = cola_llamadas_descarga

    gestionados_carga = sorted(
        _CALL_QUEUE_STATE["carga"]["gestionados"].values(),
        key=lambda x: x.get("gestionado_at") or "",
        reverse=True,
    )
    gestionados_descarga = sorted(
        _CALL_QUEUE_STATE["descarga"]["gestionados"].values(),
        key=lambda x: x.get("gestionado_at") or "",
        reverse=True,
    )

    seconds_until_next = None
    next_epoch = _RUNTIME.get("next_send_epoch")
    if next_epoch and _CONFIG.get("enabled"):
        seconds_until_next = max(0, int(round(next_epoch - now_ts)))

    return {
        "config": dict(_CONFIG),
        "hora_espana": info_hora["hora_str"],
        "fecha_espana": info_hora["fecha_yyyymmdd"],
        "runtime": {
            "status": _RUNTIME["status"] if _CONFIG.get("enabled") else "disabled",
            "next_send_at": _RUNTIME["next_send_at"] if _CONFIG.get("enabled") else None,
            "seconds_until_next": seconds_until_next,
            "next_delay_sec": _RUNTIME["next_delay_sec"],
            "next_is_batch_pause": _RUNTIME["next_is_batch_pause"],
            "last_scan_at": _RUNTIME["last_scan_at"],
            "last_sent_at": _RUNTIME["last_sent_at"],
            "last_sent_pedido": _RUNTIME["last_sent_pedido"],
            "last_error": _RUNTIME["last_error"],
        },
        "metrics": {
            "sent_last_hour": sent_hour,
            "max_por_hora": int(_CONFIG.get("max_por_hora", 22)),
            "sent_today_count": len(_SENT_PEDIDOS),
            "max_por_dia": int(_CONFIG.get("max_por_dia", 120)),
            "batch_progress": _BATCH_SENT_COUNT,
            "batch_threshold": _BATCH_NEXT_THRESHOLD,
            "queued_count": len(queue_preview),
            "llamadas_carga_pendientes": len(cola_llamadas_carga),
            "llamadas_descarga_pendientes": len(cola_llamadas_descarga),
            "llamadas_total_pendientes": len(cola_llamadas_carga) + len(cola_llamadas_descarga),
            "gestionados_carga_hoy": len(gestionados_carga),
            "gestionados_descarga_hoy": len(gestionados_descarga),
        },
        "queue_preview": queue_preview,
        "sent_today": sent_today_list[:50],
        "cola_llamadas_carga": cola_llamadas_carga,
        "cola_llamadas_descarga": cola_llamadas_descarga,
        "gestionados_carga": gestionados_carga[:50],
        "gestionados_descarga": gestionados_descarga[:50],
    }


# ─── ESCANEO DE ALERTAS DE COLAS DE LLAMADAS (SSE) ───────────────────────────

async def _escanear_y_notificar_colas_llamadas(
    pedidos: List[Dict[str, Any]],
    info_hora: Dict[str, Any],
) -> None:
    """
    Evalúa la Cola de Llamadas de Carga (90m) y la Cola de Llamadas de Descarga (90m).
    Emite notificación SSE 'cola_llamada_alerta' cuando entran pedidos nuevos en ventana.
    """
    llamadas_carga = evaluar_cola_llamadas_carga(pedidos, _CONFIG)
    llamadas_descarga = evaluar_cola_llamadas_descarga(pedidos, _CONFIG)

    _RUNTIME["call_queue_carga_preview"] = [_serializar_item_cola_llamada(it) for it in llamadas_carga[:50]]
    _RUNTIME["call_queue_descarga_preview"] = [_serializar_item_cola_llamada(it) for it in llamadas_descarga[:50]]

    from backend.events import broadcast_chat_event

    hubo_cambios_estado = False
    for tipo, lista in (("carga", llamadas_carga), ("descarga", llamadas_descarga)):
        notificados_set = set(_CALL_QUEUE_STATE[tipo]["notificados"])
        nuevos = [it for it in lista if it["pedido_id"] not in notificados_set]
        if nuevos:
            for it in nuevos:
                _CALL_QUEUE_STATE[tipo]["notificados"].append(it["pedido_id"])
            hubo_cambios_estado = True
            try:
                await broadcast_chat_event("cola_llamada_alerta", {
                    "tipo": tipo,
                    "hora_espana": info_hora["hora_str"],
                    "total_carga": len(llamadas_carga),
                    "total_descarga": len(llamadas_descarga),
                    "nuevos": [
                        {
                            "pedido_id": it["pedido_id"],
                            "phone": it["phone"],
                            "destino": it["destino"],
                            "origen": it["origen"],
                            "hora_hito": it["hora_hito"],
                            "minutos_restantes": it["minutos_restantes"],
                        }
                        for it in nuevos[:10]
                    ],
                })
            except Exception as e_sse:
                print(f"[ColasOperativas] Error emitiendo SSE cola_llamada_alerta ({tipo}): {e_sse}")

    if hubo_cambios_estado:
        _save_state_file()


# ─── BUCLE PRINCIPAL DE VIGILANCIA Y ENVÍO DISCRETO (BACKGROUND TASK) ─────────

async def _sleep_interruptible(seconds: float):
    evt = _get_wakeup_event()
    evt.clear()
    try:
        await asyncio.wait_for(evt.wait(), timeout=max(0.5, float(seconds)))
    except asyncio.TimeoutError:
        pass


async def auto_carga_scheduler_loop(obtener_pedidos_fn: Callable[[], Awaitable[List[Dict[str, Any]]]]):
    """
    Bucle asíncrono continuo que:
    1. Vigila SIEMPRE las colas de llamadas (Carga con hora y Descarga, 90 min antes en hora España)
       y dispara alertas SSE en vivo cuando un pedido entra en ventana.
    2. Cuando el motor automático está activado, envía mensajes discretos anti-spam (12h antes,
       hora España) a los pedidos de Carga que NO tienen hora de carga definida, con trazabilidad.
    """
    global _BATCH_SENT_COUNT, _BATCH_NEXT_THRESHOLD, _LAST_SENT_PHONE
    _load_state_file()
    _BATCH_NEXT_THRESHOLD = _next_batch_threshold(_CONFIG.get("pausa_lote_cada", 7))

    await asyncio.sleep(10)

    while True:
        try:
            _load_state_file()
            info_hora = _obtener_hora_espana_segura()
            _ensure_today_bucket(info_hora["fecha_yyyymmdd"])
            _RUNTIME["last_scan_at"] = datetime.now(timezone.utc).isoformat()

            pedidos = await obtener_pedidos_fn()

            # 1. Siempre vigilar colas de llamadas 90m (Carga con hora + Descarga) y notificar por SSE
            await _escanear_y_notificar_colas_llamadas(pedidos, info_hora)

            # 2. Motor automático WhatsApp 12h antes para pedidos SIN hora de carga
            if not _CONFIG.get("enabled"):
                _RUNTIME["status"] = "disabled"
                _RUNTIME["next_send_at"] = None
                _RUNTIME["next_send_epoch"] = None
                _RUNTIME["next_delay_sec"] = None
                await _sleep_interruptible(30)
                continue

            now_ts = _time.time()
            sent_hour = _contar_envios_ultima_hora(now_ts)
            max_hour = int(_CONFIG.get("max_por_hora", 22))
            max_day = int(_CONFIG.get("max_por_dia", 120))
            if sent_hour >= max_hour or len(_SENT_PEDIDOS) >= max_day:
                _RUNTIME["status"] = "rate_limited"
                _RUNTIME["next_send_at"] = None
                _RUNTIME["next_send_epoch"] = None
                await _sleep_interruptible(60)
                continue

            elegibles = evaluar_carga_sin_hora_12h(pedidos, _CONFIG)
            _RUNTIME["last_eligible_count"] = len(elegibles)
            _RUNTIME["queue_preview"] = [
                {
                    "pedido_id": item["pedido_id"],
                    "phone": item["phone"],
                    "origen": item["origen"],
                    "destino": item["destino"],
                    "cliente": item["cliente"],
                    "zona": item["zona"],
                    "hora_carga": item["ref_txt"] or item["hora_carga_txt"],
                    "minutos_para_carga": item["minutos_para_objetivo"],
                }
                for item in elegibles[:40]
            ]

            if not elegibles:
                _RUNTIME["status"] = "idle"
                _RUNTIME["next_send_at"] = None
                _RUNTIME["next_send_epoch"] = None
                _RUNTIME["next_delay_sec"] = None
                await _sleep_interruptible(30)
                continue

            target = elegibles[0]
            pid = target["pedido_id"]
            phone = target["phone"]
            texto = construir_mensaje_carga_sin_hora_12h(
                target["pedido"],
                target["ref_txt"],
                info_hora["hora"],
            )
            typing_ms = random.randint(2200, 4800) if _CONFIG.get("simular_escribiendo", True) else 0

            _RUNTIME["status"] = "sending"
            _RUNTIME["next_send_at"] = None
            _RUNTIME["next_send_epoch"] = None

            proxy_body = WhatsAppSendDirectProxy(
                phone=phone,
                text=texto,
                pedido_id=pid,
                from_bot=True,
                pause_bot=False,
                activate_bot=True,
                siglas="BOT",
                registrar_trazabilidad=True,
                simulate_typing_ms=typing_ms,
            )

            await send_whatsapp_direct(proxy_body, user_info={"email": "autocarga@orderflow.demo"})

            sent_now = _time.time()
            sent_iso = datetime.now(timezone.utc).isoformat()
            _SENT_TIMESTAMPS.append(sent_now)
            cutoff = sent_now - 3600.0
            _SENT_TIMESTAMPS[:] = [t for t in _SENT_TIMESTAMPS if t >= cutoff]

            _BATCH_SENT_COUNT += 1
            _LAST_SENT_PHONE = phone

            delay_sec, is_batch_pause = calcular_espera_irregular(
                _CONFIG,
                _BATCH_SENT_COUNT,
                _BATCH_NEXT_THRESHOLD,
            )
            if is_batch_pause:
                _BATCH_SENT_COUNT = 0
                _BATCH_NEXT_THRESHOLD = _next_batch_threshold(_CONFIG.get("pausa_lote_cada", 7))

            _SENT_PEDIDOS[pid] = {
                "pedido_id": pid,
                "phone": phone,
                "destino": target["destino"],
                "hora_carga": target["ref_txt"] or "Sin hora (12h antes)",
                "sent_at": sent_iso,
                "sent_hora_espana": info_hora["hora_str"],
                "typing_ms": typing_ms,
                "next_delay_sec": delay_sec,
                "was_batch_pause": is_batch_pause,
            }
            _save_state_file()

            _RUNTIME["last_sent_at"] = sent_iso
            _RUNTIME["last_sent_pedido"] = pid
            _RUNTIME["last_error"] = None
            _RUNTIME["status"] = "batch_cooldown" if is_batch_pause else "waiting_delay"
            _RUNTIME["next_delay_sec"] = delay_sec
            _RUNTIME["next_is_batch_pause"] = is_batch_pause
            _RUNTIME["next_send_epoch"] = sent_now + delay_sec
            _RUNTIME["next_send_at"] = datetime.fromtimestamp(sent_now + delay_sec, tz=timezone.utc).isoformat()

            print(
                f"[AutoCarga 12h] Enviado aviso sin hora de carga a pedido #{pid} ({phone[-4:]}) | "
                f"Próxima espera irregular: {delay_sec}s ({'descanso lote' if is_batch_pause else 'goteo'})"
            )

            await _sleep_interruptible(delay_sec)

        except asyncio.CancelledError:
            break
        except Exception as ex:
            _RUNTIME["status"] = "error"
            _RUNTIME["last_error"] = str(ex)
            print(f"[AutoCarga] Error en ciclo de colas operativas: {ex}")
            await _sleep_interruptible(45)
