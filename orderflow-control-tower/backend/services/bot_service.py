# ==============================================================================
# SERVICIO DEL BOT Y GESTIÓN DE ESTADO
# Pausa en memoria (Human Takeover), parseo de retrasos y subida a Supabase Storage
# ==============================================================================

import logging
import asyncio
import json
import os
import re
import time as _time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from backend import config
from backend.http_client import get_http_client

# ─── Interruptor Global del Bot (Compartido entre todos los usuarios) ─────────
_GLOBAL_BOT_STATE_FILE = Path(__file__).resolve().parent.parent / "bot_global_state.json"
_GLOBAL_BOT_CACHE: Dict[str, Any] = {
    "enabled": True,
    "test_only": False,  # TEMPORAL: Modo Solo TEST (solo responde a pedidos TEST-* / teléfono de prueba)
    "updated_by": None,
    "updated_at": None,
    "last_sync_ts": 0.0,
}
_GLOBAL_BOT_CACHE_TTL = 30.0
_GLOBAL_BOT_FILE_LOADED = False

# TEMPORAL: Teléfonos de prueba autorizados cuando test_only=True
_TEST_ONLY_PHONES_SUFFIX = ("3228343847",)


def es_pedido_o_telefono_de_prueba(
    pedido_dict: Optional[Dict[str, Any]] = None,
    pedido_id: Optional[str] = None,
    phone: Optional[str] = None,
) -> bool:
    """TEMPORAL: Verifica si el mensaje/pedido corresponde a un registro de pruebas (TEST-* o número de prueba)."""
    digits = re.sub(r"\D", "", str(phone or ""))
    if digits and any(digits.endswith(suf) for suf in _TEST_ONLY_PHONES_SUFFIX):
        return True
    pid = str(pedido_id or (pedido_dict or {}).get("pedido") or "").strip().upper()
    if pid.startswith("TEST") or "PRUEBA" in pid:
        return True
    if isinstance(pedido_dict, dict):
        cond = str(pedido_dict.get("conductor") or "").lower()
        obs = str(pedido_dict.get("observaciones") or "").lower()
        dest = str(pedido_dict.get("nombre_destino") or "").lower()
        if "prueba bot" in dest or "prueba whatsapp" in cond or "testear bot whatsapp" in obs:
            return True
    return False


def _load_global_bot_file():
    global _GLOBAL_BOT_FILE_LOADED
    if _GLOBAL_BOT_FILE_LOADED:
        return
    _GLOBAL_BOT_FILE_LOADED = True
    if _GLOBAL_BOT_STATE_FILE.exists():
        try:
            raw = json.loads(_GLOBAL_BOT_STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "enabled" in raw:
                _GLOBAL_BOT_CACHE["enabled"] = bool(raw.get("enabled", True))
                _GLOBAL_BOT_CACHE["test_only"] = bool(raw.get("test_only", False))
                _GLOBAL_BOT_CACHE["updated_by"] = raw.get("updated_by")
                _GLOBAL_BOT_CACHE["updated_at"] = raw.get("updated_at")
        except Exception as e:
            print(f"[BotGlobal] Advertencia leyendo estado global local: {e}")


def _save_global_bot_file():
    try:
        payload = {
            "enabled": bool(_GLOBAL_BOT_CACHE.get("enabled", True)),
            "test_only": bool(_GLOBAL_BOT_CACHE.get("test_only", False)),
            "updated_by": _GLOBAL_BOT_CACHE.get("updated_by"),
            "updated_at": _GLOBAL_BOT_CACHE.get("updated_at"),
        }
        tmp = _GLOBAL_BOT_STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, _GLOBAL_BOT_STATE_FILE)
    except Exception as e:
        print(f"[BotGlobal] Advertencia guardando estado global local: {e}")


def get_global_bot_state_sync() -> Dict[str, Any]:
    _load_global_bot_file()
    return {
        "enabled": bool(_GLOBAL_BOT_CACHE.get("enabled", True)),
        "test_only": bool(_GLOBAL_BOT_CACHE.get("test_only", False)),
        "updated_by": _GLOBAL_BOT_CACHE.get("updated_by"),
        "updated_at": _GLOBAL_BOT_CACHE.get("updated_at"),
    }


async def get_global_bot_state(force_refresh: bool = False) -> Dict[str, Any]:
    """
    Obtiene el estado global del bot (compartido entre todos los usuarios).
    Consulta la fila 'bot_global_config' en whatsapp_gateway_state con TTL de 5s
    y fallback resiliente a caché y disco.
    """
    _load_global_bot_file()
    now_ts = _time.time()
    if not force_refresh and (now_ts - float(_GLOBAL_BOT_CACHE.get("last_sync_ts") or 0.0)) < _GLOBAL_BOT_CACHE_TTL:
        return get_global_bot_state_sync()

    if config.SUPABASE_URL and config.SUPABASE_KEY:
        try:
            client = get_http_client()
            url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.bot_global_config&select=id,status,phone,updated_at"
            headers = {
                "apikey": config.SUPABASE_KEY,
                "Authorization": f"Bearer {config.SUPABASE_KEY}",
            }
            res = await client.get(url, headers=headers, timeout=2.5)
            if res.status_code == 200:
                rows = res.json()
                _GLOBAL_BOT_CACHE["last_sync_ts"] = _time.time()
                if rows:
                    row = rows[0]
                    st_raw = str(row.get("status") or "enabled").lower()
                    _GLOBAL_BOT_CACHE["enabled"] = st_raw != "disabled"
                    _GLOBAL_BOT_CACHE["test_only"] = st_raw == "test_only"
                    _GLOBAL_BOT_CACHE["updated_by"] = row.get("phone")
                    _GLOBAL_BOT_CACHE["updated_at"] = row.get("updated_at")
                    _save_global_bot_file()
        except Exception as e:
            print(f"[BotGlobal] Error consultando estado en Supabase: {e}")

    return get_global_bot_state_sync()


async def is_bot_globally_enabled(force_refresh: bool = False) -> bool:
    state = await get_global_bot_state(force_refresh=force_refresh)
    return bool(state.get("enabled", True))


async def set_global_bot_state(
    enabled: Optional[bool] = None,
    updated_by: str = "gestor@orderflow.demo",
    test_only: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Activa, apaga o pone en modo Solo TEST (temporal) el bot automático globalmente.
    Persiste inmediatamente en memoria, disco y Supabase (whatsapp_gateway_state).
    """
    _load_global_bot_file()
    now_iso = datetime.now(timezone.utc).isoformat()
    clean_actor = str(updated_by or "gestor@orderflow.demo").strip()

    if enabled is False and test_only is not True:
        eff_enabled = False
        eff_test_only = False
    elif test_only is True:
        eff_enabled = True
        eff_test_only = True
    else:
        eff_enabled = bool(_GLOBAL_BOT_CACHE.get("enabled", True)) if enabled is None else bool(enabled)
        eff_test_only = bool(_GLOBAL_BOT_CACHE.get("test_only", False)) if test_only is None else bool(test_only)
        if not eff_enabled:
            eff_test_only = False

    _GLOBAL_BOT_CACHE["enabled"] = eff_enabled
    _GLOBAL_BOT_CACHE["test_only"] = eff_test_only
    _GLOBAL_BOT_CACHE["updated_by"] = clean_actor
    _GLOBAL_BOT_CACHE["updated_at"] = now_iso
    _GLOBAL_BOT_CACHE["last_sync_ts"] = _time.time()
    _save_global_bot_file()

    db_status = "disabled" if not eff_enabled else ("test_only" if eff_test_only else "enabled")

    persisted_supabase = False
    if config.SUPABASE_URL and config.SUPABASE_KEY:
        try:
            client = get_http_client()
            url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
            headers = {
                "apikey": config.SUPABASE_KEY,
                "Authorization": f"Bearer {config.SUPABASE_KEY}",
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=representation",
            }
            payload = {
                "id": "bot_global_config",
                "status": db_status,
                "phone": clean_actor,
                "qr": None,
                "reconnect_attempts": 0,
                "updated_at": now_iso,
            }
            res = await client.post(url, headers=headers, json=payload, timeout=3.5)
            persisted_supabase = res.status_code in [200, 201, 204]
            if not persisted_supabase:
                print(f"[BotGlobal] Advertencia HTTP {res.status_code} guardando en Supabase: {res.text}")
        except Exception as e:
            print(f"[BotGlobal] Error guardando estado global en Supabase: {e}")

    print(f"[BotGlobal] Estado global actualizado: status={db_status} por {clean_actor}")
    return {
        "enabled": eff_enabled,
        "test_only": eff_test_only,
        "updated_by": clean_actor,
        "updated_at": now_iso,
        "persisted_supabase": persisted_supabase,
    }

from backend.repositories.chat_repo import normalizar_telefono_chat, variantes_telefono_chat

# ─── Human Takeover: bot pausado por teléfono (Timeout 30 min, persistente en disco + Supabase) ──
_BOT_PAUSED_FILE = Path(__file__).resolve().parent.parent / "bot_paused_state.json"
_BOT_PAUSED_LOADED = False
_BOT_PAUSED_CLOUD_HYDRATED = False
_BOT_PAUSED_SYNC_TASK: Optional[Any] = None
BOT_PAUSED: Dict[str, float] = {}
BOT_PAUSE_DURATION = 30 * 60  # 30 minutos (OrderFlow / Operador)


async def _sync_bot_paused_to_supabase_now() -> bool:
    """Persiste las pausas activas de Human Takeover en Supabase (whatsapp_gateway_state)."""
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return False
    try:
        now = _time.time()
        active = {ph: exp for ph, exp in BOT_PAUSED.items() if exp > now}
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        }
        payload = {
            "id": "bot_paused_state_backup",
            "status": "synced",
            "phone": str(len(active)),
            "qr": json.dumps(active, ensure_ascii=False),
            "reconnect_attempts": 0,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        res = await client.post(url, headers=headers, json=payload, timeout=4.0)
        return res.status_code in [200, 201, 204]
    except Exception as e:
        print(f"[Bot] Advertencia sincronizando pausas en Supabase: {e}")
        return False


def _schedule_bot_paused_cloud_sync():
    global _BOT_PAUSED_SYNC_TASK
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _BOT_PAUSED_SYNC_TASK is not None and not _BOT_PAUSED_SYNC_TASK.done():
        return

    async def _debounced():
        await asyncio.sleep(1.0)
        await _sync_bot_paused_to_supabase_now()

    _BOT_PAUSED_SYNC_TASK = loop.create_task(_debounced())


async def hydrate_bot_paused_from_supabase(force: bool = False) -> int:
    """Restaura pausas activas (Human Takeover) desde Supabase al arrancar el servidor."""
    global _BOT_PAUSED_CLOUD_HYDRATED
    _load_bot_paused_file()
    if _BOT_PAUSED_CLOUD_HYDRATED and not force:
        return len(BOT_PAUSED)
    _BOT_PAUSED_CLOUD_HYDRATED = True
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return len(BOT_PAUSED)
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.bot_paused_state_backup&select=qr"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(url, headers=headers, timeout=4.0)
        if res.status_code != 200:
            return len(BOT_PAUSED)
        rows = res.json() or []
        if not rows or not rows[0].get("qr"):
            return len(BOT_PAUSED)
        parsed = json.loads(rows[0]["qr"])
        now = _time.time()
        restored = 0
        if isinstance(parsed, dict):
            for ph, exp in parsed.items():
                try:
                    exp_f = float(exp)
                    if exp_f > now:
                        clean = normalizar_telefono_chat(ph)
                        if clean and exp_f > float(BOT_PAUSED.get(clean, 0.0)):
                            BOT_PAUSED[clean] = exp_f
                            restored += 1
                except Exception:
                    continue
        if restored > 0:
            _save_bot_paused_file(sync_cloud=False)
            print(f"[Bot] Restauradas {restored} pausas activas desde Supabase.")
    except Exception as e:
        print(f"[Bot] Advertencia restaurando pausas desde Supabase: {e}")
    return len(BOT_PAUSED)


def _load_bot_paused_file():
    global _BOT_PAUSED_LOADED
    if _BOT_PAUSED_LOADED:
        return
    _BOT_PAUSED_LOADED = True
    if _BOT_PAUSED_FILE.exists():
        try:
            raw = json.loads(_BOT_PAUSED_FILE.read_text(encoding="utf-8"))
            now = _time.time()
            if isinstance(raw, dict):
                for ph, exp in raw.items():
                    try:
                        exp_f = float(exp)
                        if exp_f > now:
                            clean = normalizar_telefono_chat(ph)
                            if clean:
                                BOT_PAUSED[clean] = exp_f
                    except Exception:
                        continue
        except Exception as e:
            print(f"[Bot] Advertencia cargando bot_paused_state.json: {e}")


def _save_bot_paused_file(sync_cloud: bool = True):
    try:
        now = _time.time()
        active = {ph: exp for ph, exp in BOT_PAUSED.items() if exp > now}
        tmp = _BOT_PAUSED_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(active, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, _BOT_PAUSED_FILE)
    except Exception as e:
        print(f"[Bot] Advertencia guardando bot_paused_state.json: {e}")
    if sync_cloud:
        _schedule_bot_paused_cloud_sync()


def transfer_bot_pause(old_phone: str, new_phone: str):
    """Transfiere una pausa activa (Human Takeover) al fusionar un chat @lid con un teléfono real."""
    _load_bot_paused_file()
    old_clean = normalizar_telefono_chat(old_phone)
    new_clean = normalizar_telefono_chat(new_phone)
    if not old_clean or not new_clean or old_clean == new_clean:
        return
    moved_exp = 0.0
    for var in variantes_telefono_chat(old_clean):
        exp = BOT_PAUSED.pop(var, None)
        if exp and exp > moved_exp:
            moved_exp = exp
    if moved_exp > _time.time():
        BOT_PAUSED[new_clean] = max(moved_exp, float(BOT_PAUSED.get(new_clean, 0.0)))
        _save_bot_paused_file()


def get_active_paused_count() -> int:
    _load_bot_paused_file()
    now = _time.time()
    expired = [k for k, v in BOT_PAUSED.items() if v <= now]
    for k in expired:
        BOT_PAUSED.pop(k, None)
    if expired:
        _save_bot_paused_file()
    return len(BOT_PAUSED)


def is_bot_paused(phone: str) -> bool:
    _load_bot_paused_file()
    clean = normalizar_telefono_chat(phone)
    expires_at = BOT_PAUSED.get(clean)
    if expires_at is None:
        for var in variantes_telefono_chat(clean):
            if var in BOT_PAUSED:
                expires_at = BOT_PAUSED.get(var)
                break
    if expires_at is None:
        return False
    if _time.time() > expires_at:
        for var in variantes_telefono_chat(clean):
            BOT_PAUSED.pop(var, None)
        _save_bot_paused_file()
        return False
    return True


def pause_bot(phone: str, duration: int = BOT_PAUSE_DURATION):
    _load_bot_paused_file()
    # Cada nuevo mensaje del gestor reinicia el contador de 30 minutos
    clean = normalizar_telefono_chat(phone)
    if not clean or clean.lower().endswith("@g.us"):
        return
    for var in variantes_telefono_chat(clean):
        if var != clean:
            BOT_PAUSED.pop(var, None)
    BOT_PAUSED[clean] = _time.time() + duration
    _save_bot_paused_file()
    print(f"[Bot] [PAUSED] para {clean} hasta dentro de {duration//60} minutos")


def resume_bot(phone: str):
    _load_bot_paused_file()
    clean = normalizar_telefono_chat(phone)
    for var in variantes_telefono_chat(clean):
        BOT_PAUSED.pop(var, None)
    _save_bot_paused_file()
    print(f"[Bot] [RESUMED] para {clean}")


def get_bot_pause_remaining_seconds(phone: str) -> int:
    _load_bot_paused_file()
    clean = normalizar_telefono_chat(phone)
    expires_at = BOT_PAUSED.get(clean)
    if not expires_at:
        for var in variantes_telefono_chat(clean):
            if var in BOT_PAUSED:
                expires_at = BOT_PAUSED.get(var)
                break
    if not expires_at:
        return 0
    remaining = int(expires_at - _time.time())
    if remaining <= 0:
        for var in variantes_telefono_chat(clean):
            BOT_PAUSED.pop(var, None)
        _save_bot_paused_file()
        return 0
    return remaining

# ─── Extractor Regex de Retrasos en Minutos/Horas ──────────────────────────────
def parsear_minutos_retraso(texto: str, strict_context: bool = True) -> Optional[int]:
    """
    Extrae minutos de retraso de un texto.
    En modo strict_context=True (mensaje libre), exige contexto de demora/retraso
    para evitar falsos positivos con horas absolutas ('Llego a las 14h', 'Cita a las 8h').
    """
    if not texto:
        return None
    raw = str(texto).strip()
    lower = raw.lower()

    # Descartar horas absolutas del día ('a las 14h', 'a las 8 horas', 'sobre las 10h')
    if re.search(r"\b(?:a\s+las|sobre\s+las|cita\s+(?:a\s+las)?|ventana)\s*\d{1,2}\s*h\b", lower):
        return None

    if strict_context:
        tiene_contexto_demora = bool(re.search(
            r"\b(retras\w*|tard\w*|demor\w*|atasc\w*|averi\w*|averí\w*|tarde|mas\s+tarde|más\s+tarde|cola|espera\w*|retenid\w*|incidencia)\b",
            lower,
        ))
        if not tiene_contexto_demora:
            return None

    # Descartar valores negativos (ej. '-67 minutos')
    if re.search(r"-\s*\d{1,3}\s*(min|minutos|hora|horas|h)\b", lower):
        return None

    pattern = r'(?:retraso|tardare|tardaré|tardo|demora|atasco|llegare|llegaré|unos|como|de)?\s*(\d{1,3})\s*(min|minutos|hora|horas|h)\b'
    match = re.search(pattern, raw, re.IGNORECASE)
    if not match:
        return None
    cantidad = int(match.group(1))
    if cantidad <= 0:
        return None
    unidad = match.group(2).lower()
    if 'h' in unidad or 'hora' in unidad:
        # Un retraso realista en horas es <= 12h; >12h suele ser una hora del reloj (14h, 18h)
        if strict_context and cantidad > 12:
            return None
        return cantidad * 60
    return cantidad

from datetime import date

def normalizar_fecha_date(val: Optional[object]) -> Optional[date]:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    # ISO YYYY-MM-DD o YYYY/MM/DD
    m_iso = re.match(r'^(\d{4})[/-](\d{1,2})[/-](\d{1,2})', s)
    if m_iso:
        try:
            return date(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3)))
        except ValueError:
            return None
    # Europeo DD/MM/YYYY o DD-MM-YYYY
    m_eur = re.match(r'^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})', s)
    if m_eur:
        try:
            d = int(m_eur.group(1))
            m = int(m_eur.group(2))
            y = int(m_eur.group(3))
            if y < 100:
                y += 2000
            return date(y, m, d)
        except ValueError:
            return None
    return None

# ─── Evaluador de Cumplimiento Horario en Descarga (OTIF) ──────────────────────
def evaluar_cumplimiento_descarga(
    ventana_texto: Optional[str], 
    hora_descarga_str: str,
    fecha_pactada: Optional[object] = None,
    fecha_descarga: Optional[object] = None
) -> str:
    """
    Evalúa si la hora y fecha de descarga se produjo dentro de la ventana pactada.
    Retorna 'Descargó dentro de horario', 'Descargó fuera de horario (+Xm)',
    o 'Descargó fuera de fecha (+Xd)'.
    """
    if not ventana_texto or not hora_descarga_str:
        return "Descargó dentro de horario"

    # 1. Validación de fechas si se proporcionan
    if fecha_pactada and fecha_descarga:
        try:
            d_pact = normalizar_fecha_date(fecha_pactada)
            d_desc = normalizar_fecha_date(fecha_descarga)
            if d_pact and d_desc:
                dif_dias = (d_desc - d_pact).days
                if dif_dias > 0:
                    return f"Descargó fuera de fecha (+{dif_dias}d)"
                elif dif_dias < 0:
                    return "Descargó dentro de horario (anticipado)"
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/services/bot_service.py:531] Error no bloqueante: %s", type(_exc).__name__)

    # 2. Extraer horas en formato HH:MM
    horas = re.findall(r'(\d{1,2}):(\d{2})', str(ventana_texto))
    if not horas:
        return "Descargó dentro de horario"

    # Tomar la última hora encontrada como hora fin / límite de la ventana
    h_fin, m_fin = int(horas[-1][0]), int(horas[-1][1])
    minutos_limite = h_fin * 60 + m_fin

    m_desc = re.match(r'(\d{1,2}):(\d{2})', hora_descarga_str)
    if not m_desc:
        return "Descargó dentro de horario"

    minutos_real = int(m_desc.group(1)) * 60 + int(m_desc.group(2))

    # Si la ventana es de día completo (00:00 - 23:59 o similar)
    if minutos_limite >= 23 * 60 + 50:
        return "Descargó dentro de horario"

    dif = minutos_real - minutos_limite
    if dif > 15:  # Margen de cortesía de 15 minutos
        return f"Descargó fuera de horario (+{dif}m)"
    return "Descargó dentro de horario"

# ─── Subida y Acceso Privado de Albarán en Supabase Storage (Bucket 'albaranes') ─
def extraer_ruta_storage_albaran(url_o_ruta: Optional[str]) -> Optional[str]:
    """
    Extrae la ruta relativa segura dentro del bucket privado 'albaranes' a partir de:
    - Ruta interna autenticada: /api/pedidos/albaranes/<ruta>
    - URL pública heredada: https://<proj>.supabase.co/storage/v1/object/public/albaranes/<ruta>
    - URL autenticada/firmada: .../storage/v1/object/(authenticated|sign)/albaranes/<ruta>
    - Ruta directa: albaranes/<ruta> o <archivo>
    Rechaza cualquier intento de path traversal ('..', '\\', bytes nulos).
    """
    if not url_o_ruta or not isinstance(url_o_ruta, str):
        return None
    raw = url_o_ruta.strip()
    if not raw or "\x00" in raw:
        return None

    from urllib.parse import urlparse, unquote
    if raw.startswith(("http://", "https://")):
        parsed = urlparse(raw)
        path_part = unquote(parsed.path or "")
    else:
        path_part = unquote(raw.split("?", 1)[0])

    rel = None
    for marker in (
        "/api/pedidos/albaranes/",
        "/storage/v1/object/public/albaranes/",
        "/storage/v1/object/authenticated/albaranes/",
        "/storage/v1/object/sign/albaranes/",
        "/storage/v1/object/albaranes/",
    ):
        idx = path_part.find(marker)
        if idx >= 0:
            rel = path_part[idx + len(marker):]
            break

    if rel is None:
        if path_part.startswith("albaranes/"):
            rel = path_part[len("albaranes/"):]
        elif "/" not in path_part and not raw.startswith(("http://", "https://")):
            rel = path_part
        else:
            return None

    rel = rel.lstrip("/")
    if not rel or "\\" in rel or "\x00" in rel:
        return None
    parts = [p for p in rel.split("/") if p]
    if not parts or any(p in (".", "..") for p in parts):
        return None
    return "/".join(parts)


async def subir_albaran_supabase_storage(img_bytes: bytes, filename: str, mime_type: str = "image/jpeg") -> Optional[str]:
    """Sube un albarán al bucket privado 'albaranes' y devuelve la ruta autenticada del backend."""
    safe_path = extraer_ruta_storage_albaran(filename)
    if not safe_path:
        return None
    try:
        client = get_http_client()
        base_url = config.SUPABASE_URL.rstrip('/')
        bucket = "albaranes"
        upload_url = f"{base_url}/storage/v1/object/{bucket}/{safe_path}"

        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": mime_type,
            "x-upsert": "true"
        }

        res = await client.post(upload_url, headers=headers, content=img_bytes)
        if res.status_code in [200, 201]:
            private_url = f"/api/pedidos/albaranes/{safe_path}"
            print(f"[Supabase Storage] Albarán subido a bucket privado: {private_url}")
            return private_url

        # Si el bucket no existe (404), intentar crearlo como bucket PRIVADO
        if res.status_code == 404 or "Bucket not found" in res.text:
            print(f"[Supabase Storage] Creando bucket privado '{bucket}'...")
            create_bucket_url = f"{base_url}/storage/v1/bucket"
            create_res = await client.post(
                create_bucket_url,
                headers={
                    "apikey": config.SUPABASE_KEY,
                    "Authorization": f"Bearer {config.SUPABASE_KEY}",
                    "Content-Type": "application/json"
                },
                json={"id": bucket, "name": bucket, "public": False}
            )
            if create_res.status_code in [200, 201]:
                retry_res = await client.post(upload_url, headers=headers, content=img_bytes)
                if retry_res.status_code in [200, 201]:
                    return f"/api/pedidos/albaranes/{safe_path}"

        print(f"[Supabase Storage] Respuesta no exitosa (HTTP {res.status_code}): {res.text}")
        return None
    except Exception as e:
        print(f"[Supabase Storage] Excepción al subir albarán: {e}")
        return None


async def descargar_albaran_supabase_storage(object_path: str) -> Optional[tuple]:
    """Descarga bytes y Content-Type de un objeto del bucket privado 'albaranes' usando la clave de servidor."""
    safe_path = extraer_ruta_storage_albaran(object_path)
    if not safe_path or not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return None
    try:
        client = get_http_client()
        base_url = config.SUPABASE_URL.rstrip('/')
        download_url = f"{base_url}/storage/v1/object/albaranes/{safe_path}"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(download_url, headers=headers, timeout=20.0)
        if res.status_code == 200 and res.content:
            ctype = (res.headers.get("content-type") or "").split(";")[0].strip()
            if not ctype or ctype == "application/octet-stream":
                low = safe_path.lower()
                if low.endswith(".pdf"):
                    ctype = "application/pdf"
                elif low.endswith(".png"):
                    ctype = "image/png"
                elif low.endswith(".webp"):
                    ctype = "image/webp"
                else:
                    ctype = "image/jpeg"
            return res.content, ctype
        return None
    except Exception as e:
        print(f"[Supabase Storage] Error descargando objeto privado '{safe_path}': {e}")
        return None


async def crear_url_firmada_albaran(object_path: str, expires_in: int = 600) -> Optional[str]:
    """Genera una URL firmada de corta duración en Supabase Storage para descargas temporales (ej. gateway)."""
    safe_path = extraer_ruta_storage_albaran(object_path)
    if not safe_path or not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return None
    ttl = max(60, min(int(expires_in or 600), 3600))
    try:
        client = get_http_client()
        base_url = config.SUPABASE_URL.rstrip('/')
        sign_url = f"{base_url}/storage/v1/object/sign/albaranes/{safe_path}"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
        }
        res = await client.post(sign_url, headers=headers, json={"expiresIn": ttl}, timeout=10.0)
        if res.status_code == 200:
            data = res.json() if res.content else {}
            signed = data.get("signedURL") or data.get("signedUrl") or ""
            if signed:
                if signed.startswith(("http://", "https://")):
                    return signed
                if not signed.startswith("/"):
                    signed = "/" + signed
                if not signed.startswith("/storage/v1"):
                    signed = "/storage/v1" + signed
                return f"{base_url}{signed}"
        return None
    except Exception as e:
        print(f"[Supabase Storage] Error firmando URL temporal para '{safe_path}': {e}")
        return None


# ─── Conector Piloto IA / Azure OpenAI + Ollama Local (Con Fallback Inteligente) ─
def is_azure_ai_configured() -> bool:
    return bool(
        config.AZURE_OPENAI_ENDPOINT
        and config.AZURE_OPENAI_API_KEY
        and config.AZURE_OPENAI_DEPLOYMENT
    )


def is_ollama_configured() -> bool:
    return bool(config.OLLAMA_BASE_URL and config.OLLAMA_MODEL)


# ─── Memoria Few-Shot desde chats reales de gestores humanos (TTL 30 min) ─────
_OLLAMA_MEMORY_CACHE: Dict[str, Any] = {
    "ts": 0.0,
    "examples": [],  # List[Tuple[str, str]] -> (msg_chofer, resp_gestor)
}
_OLLAMA_MEMORY_TTL_SEC = 1800.0

_BOT_TEMPLATE_MARKERS = (
    "tienes ", "has seleccionado el viaje", "orderflow tráfico", "orderflow trafico",
    "opciones disponibles", "opción no válida", "asignación de viaje", "confirmo pedido",
    "¡gracias por avisarnos!", "entendido 👍 le paso", "¡perfecto! marcamos",
    "menú operativo", "transferring your chat", "hemos recibido tu nota de voz",
    "anotado para el viaje", "piloto ia", "guía rápida",
)


_LOGISTICS_MEMORY_KEYWORDS = (
    "carg", "descarg", "muelle", "ruta", "albaran", "albarán", "retras", "demor",
    "cita", "camion", "camión", "remolque", "matricula", "matrícula", "destino",
    "origen", "planta", "viaje", "pedido", "entrega", "hora", "llego", "llegue",
    "llegué", "salgo", "sali", "salí", "puerta", "espera", "trafico", "tráfico",
    "descargo", "almacen", "almacén",
)

_PROFANITY_FILTER = (
    "mierda", "puto", "puta", "puito", "mmgv", "mamada", "pelo", "imbecil",
    "estupido", "idiota", "pendejo", "chupalo", "sapo", "gonorrea", "hp", "mk ",
    "verga", "culo", "coño", "joder",
)


def _es_texto_valido_aprendizaje(texto: str, max_len: int) -> bool:
    t = re.sub(r"\s+", " ", str(texto or "")).strip()
    if len(t) < 8 or len(t) > max_len:
        return False
    low = f" {t.lower()} "
    if any(x in low for x in ("http://", "https://", "🎙", "🎥", "[nota de voz", "[imagen", "[video", "[audio", ".ogg", ".jpg", ".png", ".pdf")):
        return False
    if any(m in low for m in _BOT_TEMPLATE_MARKERS):
        return False
    if any(bad in low for bad in _PROFANITY_FILTER):
        return False
    if re.fullmatch(r"[\d\s?¡!.,\-+*]+", t):
        return False
    return True


def _extraer_pares_aprendizaje(rows: List[Dict[str, Any]], max_examples: int = 6) -> List[Dict[str, str]]:
    """Extrae pares reales de logística (chofer -> gestor humano) con pedido_id real desde mensajes_chat."""
    by_phone: Dict[str, List[Dict[str, Any]]] = {}
    for row in (rows or []):
        tel = str(row.get("telefono") or "").strip()
        if not tel or tel.lower().endswith("@g.us"):
            continue
        pid = str(row.get("pedido_id") or "").strip().upper()
        # Exigir SIEMPRE un pedido real (nunca chats personales con pedido_id vacío ni TEST-*)
        if not pid or pid.startswith("TEST") or "PRUEBA" in pid:
            continue
        by_phone.setdefault(tel, []).append(row)

    pares: List[Dict[str, str]] = []
    seen_replies = set()
    for tel, msgs in by_phone.items():
        msgs_sorted = sorted(msgs, key=lambda x: str(x.get("creado_en") or ""))
        for idx in range(len(msgs_sorted) - 1):
            m_in = msgs_sorted[idx]
            m_out = msgs_sorted[idx + 1]
            if m_in.get("direccion") != "entrada" or m_out.get("direccion") != "salida":
                continue
            txt_in = re.sub(r"\s+", " ", str(m_in.get("texto") or "")).strip()
            txt_out = re.sub(r"\s+", " ", str(m_out.get("texto") or "")).strip()
            if not _es_texto_valido_aprendizaje(txt_in, 120):
                continue
            if not _es_texto_valido_aprendizaje(txt_out, 160):
                continue
            # Exigir vocabulario logístico real en el par para nunca colar charla personal
            par_low = f"{txt_in} {txt_out}".lower()
            if not any(kw in par_low for kw in _LOGISTICS_MEMORY_KEYWORDS):
                continue
            # Verificar proximidad temporal <= 45 min
            try:
                t1 = datetime.fromisoformat(str(m_in.get("creado_en") or "").replace("Z", "+00:00"))
                t2 = datetime.fromisoformat(str(m_out.get("creado_en") or "").replace("Z", "+00:00"))
                diff = (t2 - t1).total_seconds()
                if diff < 0 or diff > 2700:
                    continue
            except Exception:
                continue
            sig = txt_out.lower()[:40]
            if sig in seen_replies:
                continue
            seen_replies.add(sig)
            pares.append({"chofer": txt_in, "gestor": txt_out})
            if len(pares) >= max_examples:
                return pares
    return pares


async def obtener_ejemplos_aprendizaje_gestores(force_refresh: bool = False) -> List[Dict[str, str]]:
    """Carga y cachea (TTL 30 min) ejemplos reales de respuestas humanas de gestores en mensajes_chat."""
    now_ts = _time.time()
    if not force_refresh and (now_ts - float(_OLLAMA_MEMORY_CACHE.get("ts") or 0.0)) < _OLLAMA_MEMORY_TTL_SEC:
        return list(_OLLAMA_MEMORY_CACHE.get("examples") or [])

    if not (config.SUPABASE_URL and config.SUPABASE_KEY):
        return list(_OLLAMA_MEMORY_CACHE.get("examples") or [])

    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/mensajes_chat"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(
            url,
            params={
                "select": "pedido_id,telefono,direccion,texto,creado_en",
                "telefono": "not.ilike.*@g.us",
                "order": "creado_en.desc",
                "limit": "350",
            },
            headers=headers,
            timeout=4.0,
        )
        if res.status_code == 200:
            pares = _extraer_pares_aprendizaje(res.json() or [], max_examples=6)
            _OLLAMA_MEMORY_CACHE["ts"] = _time.time()
            _OLLAMA_MEMORY_CACHE["examples"] = pares
            print(f"[PilotoIA Memoria] Cargados {len(pares)} ejemplos reales de gestores humanos desde mensajes_chat para Ollama.")
            return list(pares)
    except Exception as e:
        print(f"[PilotoIA Memoria] Advertencia cargando ejemplos reales de gestores: {e}")
    return list(_OLLAMA_MEMORY_CACHE.get("examples") or [])


def _mapear_json_ia_a_resultado(
    parsed: Dict[str, Any],
    raw: str,
    ped_num: str,
    orig: str,
    dest: str,
    motor_ia: str,
    label_motor: str,
) -> Optional[Dict[str, Any]]:
    """Convierte el JSON de intención devuelto por Azure OpenAI u Ollama al formato del chatbot."""
    if not isinstance(parsed, dict):
        return None
    intent_ai = str(parsed.get("intent") or "").upper().strip()
    reply_ai_raw = str(parsed.get("reply") or "").strip()
    confidence_ai = str(parsed.get("confidence") or "ALTA").upper().strip()
    stress_level_ai = str(parsed.get("stress_level") or "NINGUNO").upper().strip()
    if stress_level_ai not in ("NINGUNO", "LEVE", "MODERADO", "ALTO"):
        stress_level_ai = "NINGUNO"
    llm_stress_meta = {
        "stress_level": stress_level_ai,
        "stress_reason": str(parsed.get("stress_reason") or "").strip() or None,
        "stress_recommendation": str(parsed.get("stress_recommendation") or "").strip() or None,
    }
    from backend.services.estres_conductor_service import sanitizar_respuesta_sin_delatar_bot
    reply_ai = sanitizar_respuesta_sin_delatar_bot(reply_ai_raw) if reply_ai_raw else ""
    raw_low = str(raw or "").lower().strip()
    reply_low = reply_ai.lower()

    # Si Ollama marca confianza BAJA o responde con incertidumbre ("no sé", "no tengo esa info"),
    # pasar directamente el mando al gestor humano en lugar de improvisar.
    frases_duda_ia = (
        "no tengo esa informaci", "no dispongo de", "no sé ", "no se ",
        "no puedo confirmar", "no tengo acceso", "no cuento con ese dato",
        "no me consta", "te paso con", "un gestor te", "equipo de tráfico te",
    )
    if confidence_ai == "BAJA" or (intent_ai == "CONSULTA" and any(fd in reply_low for fd in frases_duda_ia)):
        intent_ai = "ESCALAR_HUMANO"

    # Guardrails anti-alucinación para modelos 3B (ej. qwen2.5:3b):
    # Nunca mutar el estado de un pedido en BD ante videos/stickers/texto basura sin señal logística real.
    es_media_sin_texto = any(x in raw_low for x in ("[video]", "[sticker]", "[audio]", "[nota de voz]", "🎥", "🎵"))
    if es_media_sin_texto and intent_ai in ("CARGADO", "EN_RUTA", "EN_MUELLE", "DESCARGADO", "CAMINO_A_CARGA"):
        intent_ai = "CONSULTA"

    if intent_ai == "DESCARGADO":
        senales_descarga = ("descarg", "entreg", "vacio", "vacío", "termin", "acab", "cerr", "listo", "albaran", "albarán", "si", "sí")
        if not any(s in raw_low for s in senales_descarga):
            intent_ai = "CONSULTA"
    elif intent_ai in ("CARGADO", "EN_RUTA"):
        senales_carga = ("carg", "ruta", "sali", "salí", "carretera", "viaje", "camino", "listo", "si", "sí", "ok", "vale", "ya")
        if not any(s in raw_low for s in senales_carga):
            intent_ai = "CONSULTA"
    elif intent_ai == "CAMINO_A_CARGA":
        senales_camino = ("camino", "origen", "planta", "muelle", "carg", "llegando", "espera", "cola", "voy", "todavia", "todavía", "aun", "aún", "no")
        if not any(s in raw_low for s in senales_camino):
            intent_ai = "CONSULTA"
    raw_delay = parsed.get("delay_minutes")
    delay_min = None
    try:
        if raw_delay is not None and str(raw_delay).strip() != "":
            d_val = int(float(raw_delay))
            if 1 <= d_val <= 720:
                delay_min = d_val
    except (TypeError, ValueError):
        delay_min = None

    if intent_ai == "ESCALAR_HUMANO":
        return {
            "matched": True,
            "intent": "ESCALAR_HUMANO",
            "escalar_humano": True,
            "new_status": None,
            "update_fields": {
                "alerta2": True,
                "alerta": f"🙋 Requiere gestor: {raw[:90]}",
                "comentario": f"[{label_motor} -> Gestor] Escalado a Tráfico: {raw}",
            },
            "reply_text": reply_ai or "Entendido 👍 Lo reviso ahora mismo con el equipo para darte una respuesta enseguida.",
            "log_detail": f"[{label_motor}] Escalado a gestor humano: '{raw}'",
            "motor_ia": motor_ia,
            "llm_stress": llm_stress_meta,
        }
    if intent_ai == "CAMINO_A_CARGA":
        return {
            "matched": True,
            "intent": "CAMINO_A_CARGA",
            "new_status": None,
            "update_fields": {
                "comentario": f"[{label_motor}] Chofer en camino a origen / pendiente de carga: {raw}",
            },
            "reply_text": reply_ai or f"👍 Anotado para el viaje #{ped_num}: vemos que vas en camino al punto de carga. Avísanos cuando ya estés cargado.",
            "log_detail": f"[{label_motor}] Chofer en camino a carga (aún sin cargar): '{raw}'",
            "motor_ia": motor_ia,
        }
    if intent_ai == "CARGADO":
        return {
            "matched": True,
            "intent": "CARGADO",
            "new_status": "Pedido cargado",
            "update_fields": {
                "carga_confirmada_top": True,
                "estado_pedido": "Recogido",
                "estado_transporte": "En ruta",
            },
            "reply_text": reply_ai or f"✅ Carga confirmada en {orig} para el viaje #{ped_num}. ¡Buen viaje hacia {dest}!",
            "log_detail": f"[{label_motor}] Chofer confirmó carga: '{raw}'",
            "motor_ia": motor_ia,
        }
    if intent_ai == "EN_RUTA":
        return {
            "matched": True,
            "intent": "EN_RUTA",
            "new_status": "Seguimiento 2",
            "update_fields": {
                "carga_confirmada_top": True,
                "estado_pedido": "En tránsito",
                "estado_transporte": "En ruta",
            },
            "reply_text": reply_ai or f"🛣️ Perfecto, registrado en ruta hacia {dest} (#{ped_num}). Avísanos al llegar a descarga.",
            "log_detail": f"[{label_motor}] Chofer confirmó en ruta: '{raw}'",
            "motor_ia": motor_ia,
        }
    if intent_ai == "EN_MUELLE":
        return {
            "matched": True,
            "intent": "EN_MUELLE",
            "new_status": None,
            "update_fields": {
                "carga_confirmada_top": True,
                "contraste_descarga": "Contrastada",
                "estado_pedido": "En destino",
                "estado_transporte": "En destino",
            },
            "reply_text": reply_ai or f"🚛 Registrada tu llegada a {dest} (#{ped_num}). Cuando termines la descarga envíanos foto del albarán.",
            "log_detail": f"[{label_motor}] Chofer confirmó llegada/muelle en destino: '{raw}'",
            "motor_ia": motor_ia,
        }
    if intent_ai == "DESCARGADO":
        return {
            "matched": True,
            "intent": "DESCARGADO",
            "new_status": "En seguimiento",
            "update_fields": {
                "carga_confirmada_top": True,
                "contraste_descarga": "Descargada",
                "estado_pedido": "Descargado",
                "estado_transporte": "En destino",
                "estado_event_management": "Fin de descarga",
            },
            "reply_text": reply_ai or f"✅ Descarga registrada en {dest} (#{ped_num}). 📸 Por favor envíanos foto del albarán firmado para revisión y cierre.",
            "log_detail": f"[{label_motor}] Chofer confirmó descarga (pendiente albarán/revisión): '{raw}'",
            "motor_ia": motor_ia,
        }
    if intent_ai == "RETRASO":
        upd_ret: Dict[str, Any] = {
            "alerta2": True,
            "alerta": f"[Retraso IA{f' +{delay_min}m' if delay_min else ''}] {raw[:100]}",
            "comentario": f"[{label_motor} Retraso{f' +{delay_min} min' if delay_min else ''}] {raw}",
        }
        return {
            "matched": True,
            "intent": "RETRASO",
            "delay_minutes": delay_min,
            "new_status": "Incidencia en carga",
            "update_fields": upd_ret,
            "reply_text": reply_ai or f"⚠️ Anotado tu aviso de retraso para el viaje #{ped_num}. Lo revisamos enseguida.",
            "log_detail": f"[{label_motor}] Chofer reportó retraso/incidencia{f' ({delay_min} min)' if delay_min else ''}: '{raw}'",
            "motor_ia": motor_ia,
            "llm_stress": llm_stress_meta,
        }
    if intent_ai == "CONSULTA" and reply_ai:
        return {
            "matched": True,
            "intent": "CONSULTA",
            "new_status": None,
            "update_fields": {},
            "reply_text": reply_ai,
            "log_detail": f"[{label_motor}] Respuesta a consulta: '{raw}'",
            "motor_ia": motor_ia,
            "llm_stress": llm_stress_meta,
        }
    return None


async def evaluar_sugerencia_piloto_ia(
    pedido: Dict[str, Any],
    historial_chat: Optional[list] = None,
    use_azure: bool = True,
) -> Dict[str, Any]:
    """
    Evalúa el estado del pedido y devuelve el hito actual (¿Cargó o Descargó?),
    la siguiente acción recomendada para un gestor y el mensaje sugerido de WhatsApp.
    Acepta el historial real de WhatsApp para darle contexto a la IA (local o Azure OpenAI).
    """
    ped_num = str(pedido.get("pedido") or "S/N")
    destino = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "destino")
    est_alb = str(pedido.get("estado_albaran") or "").lower()
    tiene_doc = bool(
        pedido.get("tiene_albaran")
        or pedido.get("albaran_documento_url")
        or pedido.get("foto_albaran")
    )
    est_ped = str(pedido.get("estado_pedido") or "").lower()
    est_tr = str(pedido.get("estado_transporte") or "").lower()
    est_em = str(pedido.get("estado_event_management") or "").lower()
    contraste_desc = str(pedido.get("contraste_descarga") or "")
    carga_top = bool(pedido.get("carga_confirmada_top"))

    ya_descargo = (
        est_alb in ("aprobado", "validado", "recibido")
        or tiene_doc
        or contraste_desc == "Descargada"
        or "descargado" in est_ped
        or "fin de descarga" in est_em
        or "salida del lugar de descarga" in est_em
    )
    en_descarga = not ya_descargo and (
        contraste_desc == "Contrastada"
        or "descargando" in est_ped
        or "destino" in est_tr
        or "llegada al lugar de descarga" in est_em
    )
    ya_cargo = not ya_descargo and not en_descarga and (
        carga_top
        or "recogido" in est_ped
        or "ruta" in est_tr
        or "transito" in est_tr
        or "tránsito" in est_tr
        or "fin de carga" in est_em
        or "salida del lugar de carga" in est_em
    )

    if ya_descargo:
        hito = "Ya descargó"
        if est_alb in ("aprobado", "validado"):
            accion = "Viaje completado"
            mensaje_wa = ""
        elif tiene_doc or est_alb == "recibido":
            accion = "Validar albarán"
            mensaje_wa = ""
        else:
            accion = "Pedir albarán"
            mensaje_wa = f"📸 Hola, vemos que ya finalizaste la descarga del viaje #{ped_num} en {destino}. ¿Nos envías por aquí foto del albarán firmado? ¡Gracias!"
    elif en_descarga:
        hito = "Descargando"
        accion = "Verificar descarga"
        mensaje_wa = f"🚛 Hola, seguimiento OrderFlow del viaje #{ped_num} en {destino}. Avísanos en cuanto termines de descargar y envíanos foto del albarán."
    elif ya_cargo:
        hito = "Ya cargó · En ruta"
        accion = "Verificar descarga"
        mensaje_wa = f"🚚 Hola, seguimiento OrderFlow del viaje #{ped_num} hacia {destino}. ¿Cómo vas de ruta para la descarga?"
    else:
        hito = "No cargó aún"
        accion = "Verificar carga"
        mensaje_wa = f"👋 Hola, te escribimos de OrderFlow Tráfico por el pedido #{ped_num} hacia {destino}. ¿Ya has cargado en origen o estás en planta?"

    motor = "piloto_local"

    # Si Azure OpenAI está configurado en .env, consultar al modelo de Azure
    if use_azure and is_azure_ai_configured() and mensaje_wa:
        try:
            client = get_http_client()
            api_ver = config.AZURE_OPENAI_API_VERSION or "2024-02-15-preview"
            endpoint = config.AZURE_OPENAI_ENDPOINT.rstrip("/")
            deployment = config.AZURE_OPENAI_DEPLOYMENT
            url = f"{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={api_ver}"
            headers = {
                "api-key": config.AZURE_OPENAI_API_KEY,
                "Content-Type": "application/json",
            }
            prompt_sys = (
                "Eres el asistente de tráfico de OrderFlow Control Tower. "
                "Redacta un mensaje de WhatsApp breve, cordial y directo (máximo 25 palabras) para el conductor, "
                "teniendo en cuenta el historial reciente del chat para no repetir preguntas."
            )
            resumen_hist = ""
            if historial_chat:
                lineas_h = [
                    f"{'Chofer' if m.get('direccion') == 'entrada' else 'OrderFlow'}: {str(m.get('texto') or '')[:120]}"
                    for m in historial_chat[-5:]
                ]
                resumen_hist = "\nHistorial reciente:\n" + "\n".join(lineas_h)
            prompt_usr = f"Pedido #{ped_num}, Destino: {destino}, Estado actual: {hito}, Objetivo: {accion}.{resumen_hist}"
            res = await client.post(
                url,
                headers=headers,
                json={
                    "messages": [
                        {"role": "system", "content": prompt_sys},
                        {"role": "user", "content": prompt_usr},
                    ],
                    "max_tokens": 80,
                    "temperature": 0.3,
                },
                timeout=3.5,
            )
            if res.status_code == 200:
                data = res.json()
                ai_text = (
                    data.get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                    .strip()
                )
                if ai_text:
                    mensaje_wa = ai_text
                    motor = "azure_openai"
        except Exception as e:
            print(f"[PilotoIA Azure] Fallback a piloto local por error de red/config: {e}")

    return {
        "pedido": ped_num,
        "hito": hito,
        "accion_recomendada": accion,
        "mensaje_sugerido_whatsapp": mensaje_wa,
        "motor_ia": motor,
        "azure_activo": is_azure_ai_configured(),
        "ollama_activo": is_ollama_configured(),
        "ollama_modelo": config.OLLAMA_MODEL or None,
    }


async def interpretar_mensaje_chofer_piloto_ia(
    texto_chofer: str,
    pedido: Optional[Dict[str, Any]] = None,
    historial_chat: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Intérprete NLU del Piloto IA que corre en el servidor (/api/chat/incoming).
    Analiza lenguaje natural del chofer (tanto en modo Piloto Local como con Azure OpenAI
    cuando las variables AZURE_OPENAI_* estén en el .env del servidor).
    """
    if not pedido:
        return {"matched": False}

    raw = (texto_chofer or "").strip()
    lower = raw.lower()
    ped_num = str(pedido.get("pedido") or "N/D")
    orig = str(pedido.get("lugar_origen") or pedido.get("cargador") or "Origen")
    dest = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "Destino")
    # Evaluar hito local SIN disparar una primera llamada HTTP desperdiciada a Azure
    diag = await evaluar_sugerencia_piloto_ia(pedido, use_azure=False)
    hito_actual = diag.get("hito", "No cargó aún")
    accion_actual = diag.get("accion_recomendada", "Verificar carga")

    hora_carga_p = str(pedido.get("hora_drive") or pedido.get("fecha_carga_tms") or "según cita")
    ventana_desc_p = str(pedido.get("periodo_descarga_tms") or pedido.get("hora_entrega_drive") or "según cita")
    remolque_p = str(pedido.get("remolque") or pedido.get("matricula_tms") or "N/D")

    sys_prompt_nlu = (
        "Eres parte del equipo de Tráfico de OrderFlow Control Tower atendiendo por WhatsApp. "
        "Hablas de forma completamente natural, cercana, empática, breve y profesional en español. "
        "NUNCA digas ni insinúes que eres un bot, una IA o un sistema automatizado. "
        "NUNCA le digas al conductor que estás analizando sus emociones, que detectas estrés ni que generaste una alerta interna. "
        "Devuelve SOLO un JSON válido con las claves: "
        '{"intent": "CAMINO_A_CARGA|CARGADO|EN_RUTA|EN_MUELLE|DESCARGADO|RETRASO|ESCALAR_HUMANO|CONSULTA", '
        '"confidence": "ALTA|MEDIA|BAJA", '
        '"delay_minutes": null, '
        '"stress_level": "NINGUNO|LEVE|MODERADO|ALTO", '
        '"stress_reason": null, '
        '"stress_recommendation": null, '
        '"reply": "respuesta natural, empática y breve al conductor (máximo 2 frases)"}. '
        "Reglas estrictas:\n"
        "1. Si el conductor dice que va en camino a cargar, llegando a origen, esperando muelle o aún no cargó -> CAMINO_A_CARGA (NUNCA CARGADO ni EN_RUTA).\n"
        "2. Si confirma que ya cargó o ya salió cargado -> CARGADO.\n"
        "3. Si reporta demora, atasco, cola o avería -> RETRASO (pon delay_minutes solo si menciona un número positivo de minutos, nunca negativo).\n"
        "4. Evalúa stress_level según el CONTEXTO y la EVOLUCIÓN de la conversación (no por una expresión leve aislada):\n"
        "   - NINGUNO: consulta o actualización operativa normal.\n"
        "   - LEVE: inconformidad puntual aislada (ej. 'hay algo de cola').\n"
        "   - MODERADO: frustración clara, cansancio/presión por horas o quejas repetidas sin resolver.\n"
        "   - ALTO: tono agresivo, confrontación creciente, desesperación o amenaza de abandonar carga/descarga.\n"
        "   Si stress_level es MODERADO o ALTO, rellena stress_reason (motivo interno breve) y stress_recommendation (acción sugerida al gestor), "
        "   pero mantén 'reply' totalmente calmado, empático y natural sin mencionar escalamientos ni alertas.\n"
        "5. Pasa el mando al gestor (ESCALAR_HUMANO) cuando pida hablar con una persona, diga que el viaje no es suyo, "
        "   reporte accidente/avería/rechazo/falta de documentación o pregunte algo fuera de los datos del viaje.\n"
        "6. Si pregunta datos que SÍ están arriba (hora, destino, remolque) o saluda -> CONSULTA respondiendo con los datos reales del viaje."
    )
    resumen_hist = ""
    if historial_chat:
        lineas_h = [
            f"{'Chofer' if m.get('direccion') == 'entrada' else 'OrderFlow'}: {str(m.get('texto') or '')[:120]}"
            for m in historial_chat[-6:]
        ]
        resumen_hist = "\nHistorial reciente:\n" + "\n".join(lineas_h)
    usr_prompt_nlu = (
        f"Datos del viaje #{ped_num}: Origen={orig}, Destino={dest}, Hora carga={hora_carga_p}, "
        f"Ventana descarga={ventana_desc_p}, Remolque={remolque_p}, Estado actual={hito_actual} (Objetivo={accion_actual})."
        f"{resumen_hist}\nÚltimo mensaje del conductor: '{raw}'"
    )

    # 1. Si Azure OpenAI está configurado en el servidor, clasificar con el modelo de Azure
    if is_azure_ai_configured() and len(raw) >= 4:
        try:
            client = get_http_client()
            api_ver = config.AZURE_OPENAI_API_VERSION or "2024-02-15-preview"
            endpoint = config.AZURE_OPENAI_ENDPOINT.rstrip("/")
            deployment = config.AZURE_OPENAI_DEPLOYMENT
            url = f"{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={api_ver}"
            headers = {
                "api-key": config.AZURE_OPENAI_API_KEY,
                "Content-Type": "application/json",
            }
            res = await client.post(
                url,
                headers=headers,
                json={
                    "messages": [
                        {"role": "system", "content": sys_prompt_nlu},
                        {"role": "user", "content": usr_prompt_nlu},
                    ],
                    "max_tokens": 210,
                    "temperature": 0.1,
                },
                timeout=3.5,
            )
            if res.status_code == 200:
                content = (
                    res.json()
                    .get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                    .strip()
                )
                m_json = re.search(r"\{.*\}", content, re.DOTALL)
                if m_json:
                    parsed = json.loads(m_json.group(0))
                    mapped = _mapear_json_ia_a_resultado(
                        parsed, raw, ped_num, orig, dest, "azure_openai", "Piloto IA Azure"
                    )
                    if mapped:
                        return mapped
        except Exception as e:
            print(f"[PilotoIA Azure NLU] Fallback a siguiente motor NLU: {e}")

    # 1B. Si Ollama local está configurado en el servidor (ej. qwen2.5:3b), clasificar localmente (incluso respuestas cortas como 'si'/'no')
    if is_ollama_configured() and len(raw) >= 1:
        try:
            ejemplos_gestores = await obtener_ejemplos_aprendizaje_gestores()
            sys_prompt_ollama = sys_prompt_nlu
            if ejemplos_gestores:
                bloque_ej = "\n".join(
                    f'- Chofer: "{e["chofer"]}" -> Gestor: "{e["gestor"]}"'
                    for e in ejemplos_gestores
                )
                sys_prompt_ollama = (
                    f"{sys_prompt_nlu}\n\n"
                    f"Ejemplos reales de cómo responden los gestores humanos de OrderFlow (imita este tono directo y cercano):\n"
                    f"{bloque_ej}"
                )

            t_ollama = _time.perf_counter()
            client = get_http_client()
            ollama_url = f"{config.OLLAMA_BASE_URL.rstrip('/')}/api/chat"
            res = await client.post(
                ollama_url,
                json={
                    "model": config.OLLAMA_MODEL,
                    "messages": [
                        {"role": "system", "content": sys_prompt_ollama},
                        {"role": "user", "content": usr_prompt_nlu},
                    ],
                    "format": "json",
                    "stream": False,
                    "keep_alive": "15m",
                    "options": {
                        "temperature": 0.15,
                        "num_predict": 150,
                    },
                },
                timeout=config.OLLAMA_TIMEOUT_SEC,
            )
            if res.status_code == 200:
                content = str(res.json().get("message", {}).get("content", "")).strip()
                m_json = re.search(r"\{.*\}", content, re.DOTALL)
                if m_json:
                    parsed = json.loads(m_json.group(0))
                    mapped = _mapear_json_ia_a_resultado(
                        parsed, raw, ped_num, orig, dest, f"ollama:{config.OLLAMA_MODEL}", "Piloto IA Ollama"
                    )
                    if mapped:
                        elapsed_ms = int((_time.perf_counter() - t_ollama) * 1000)
                        print(f"[PilotoIA Ollama] model={config.OLLAMA_MODEL} intent={mapped.get('intent')} ({elapsed_ms}ms) -> {str(mapped.get('reply_text') or '')[:90]}")
                        return mapped
        except Exception as e:
            print(f"[PilotoIA Ollama NLU] Fallback a motor NLU local: {e}")

    # 2. Motor NLU Local del Piloto IA (Funciona en el servidor sin necesidad de licencia externa)
    frases_ya_cargo = [
        "ya he cargado", "ya hemos cargado", "terminado de cargar", "termine de cargar",
        "terminé de cargar", "acabo de cargar", "carga lista", "carga completada",
        "carga terminada", "cargado y saliendo", "ya me cargaron", "camion cargado",
        "camión cargado", "sali de cargar", "salí de cargar",
    ]
    frases_en_muelle_destino = [
        "estoy en el cliente", "llegue al cliente", "llegué al cliente",
        "estoy en destino", "llegue a destino", "llegué a destino",
        "esperando muelle", "en puerta", "me dieron muelle", "atracado en muelle",
        "empezando a descargar", "empece a descargar", "empecé a descargar",
        "ya estoy en destino", "acabo de llegar",
    ]
    frases_ya_descargo = [
        "ya he descargado", "acabo de descargar", "termine de descargar",
        "terminé de descargar", "descarga lista", "descarga completada",
        "ya vacie", "ya vacié", "camion vacio", "camión vacío", "ya me descargaron",
        "todo entregado", "mercancia entregada", "mercancía entregada",
    ]

    if any(f in lower for f in frases_ya_descargo):
        return {
            "matched": True,
            "intent": "DESCARGADO",
            "new_status": "En seguimiento",
            "update_fields": {
                "carga_confirmada_top": True,
                "contraste_descarga": "Descargada",
                "estado_pedido": "Descargado",
                "estado_transporte": "En destino",
                "estado_event_management": "Fin de descarga",
            },
            "reply_text": f"🏁 Descarga registrada en *{dest}* (#{ped_num}).\n📸 Por favor envíanos por aquí la foto del albarán sellado para revisión y cierre.",
            "log_detail": f"[Piloto IA] Chofer confirmó descarga en lenguaje natural (pendiente albarán/revisión): '{raw}'",
            "motor_ia": "piloto_local",
        }

    if any(f in lower for f in frases_en_muelle_destino):
        return {
            "matched": True,
            "intent": "EN_MUELLE",
            "new_status": None,
            "update_fields": {
                "carga_confirmada_top": True,
                "contraste_descarga": "Contrastada",
                "estado_pedido": "En destino",
                "estado_transporte": "En destino",
                "estado_event_management": "Llegada al lugar de descarga",
                "comentario": f"[Piloto IA] Chofer en destino/muelle: {raw}",
            },
            "reply_text": f"🚛 Anotada tu llegada a *{dest}* (#{ped_num}).\nAvísanos o envía la foto del albarán en cuanto finalices la descarga.",
            "log_detail": f"[Piloto IA] Chofer reportó llegada a destino/muelle: '{raw}'",
            "motor_ia": "piloto_local",
        }

    if any(f in lower for f in frases_ya_cargo):
        return {
            "matched": True,
            "intent": "CARGADO",
            "new_status": "Pedido cargado",
            "update_fields": {
                "carga_confirmada_top": True,
                "estado_pedido": "Recogido",
                "estado_transporte": "En ruta",
            },
            "reply_text": f"🏭 ¡Perfecto! Carga confirmada en *{orig}* (#{ped_num}).\n🛣️ Quedas registrado en ruta hacia *{dest}*. ¡Buen viaje!",
            "log_detail": f"[Piloto IA] Chofer confirmó carga en lenguaje natural: '{raw}'",
            "motor_ia": "piloto_local",
        }

    # Respuesta contextual natural y clara según la etapa actual del viaje
    if hito_actual == "No cargó aún":
        guia_txt = (
            f"Hola 👋 Tráfico OrderFlow — viaje *#{ped_num}* ({orig} ➔ {dest}).\n"
            f"Aún nos figura pendiente de carga: dime con tus palabras si ya cargaste o si tienes algún retraso en planta."
        )
    elif hito_actual in ("Ya cargó · En ruta", "Descargando"):
        guia_txt = (
            f"Hola 👋 Tráfico OrderFlow — viaje *#{ped_num}* hacia *{dest}*.\n"
            f"Ya tenemos anotada tu carga. Avísanos cuando llegues o descargues (o mándanos la foto del albarán)."
        )
    else:
        guia_txt = (
            f"Hola 👋 Tráfico OrderFlow — viaje *#{ped_num}* ({dest}).\n"
            f"📸 Si todavía no la enviaste, mándanos por aquí la foto del albarán sellado para cerrar el viaje."
        )

    return {
        "matched": True,
        "intent": "GUIAR_SIGUIENTE_PASO",
        "new_status": None,
        "update_fields": {},
        "reply_text": guia_txt,
        "log_detail": f"[Piloto IA] Respuesta contextual guiada ({accion_actual}) ante mensaje: '{raw}'",
        "motor_ia": "piloto_local",
    }


def detectar_confusion_o_escalado_chofer(texto: Optional[str]) -> Dict[str, Any]:
    """
    Detecta cuando un conductor:
      - Solicita hablar con un gestor / persona o muestra frustración con el bot ('solicita_humano')
      - Escribe confusión en otro idioma habitual en FTL Europa ('otro_idioma')
      - No entiende lo que dice el bot ('confusion': 'no entendí un rabo', 'queeee', 'qué es eso?', '???', etc.)
    """
    raw = str(texto or "").strip()
    if not raw:
        return {"tipo": None}

    lower = raw.lower()
    # Normalizar acentos y letras repetidas exageradas (ej. 'queeeee' -> 'quee')
    norm = (
        lower.replace("á", "a")
        .replace("é", "e")
        .replace("í", "i")
        .replace("ó", "o")
        .replace("ú", "u")
        .replace("ü", "u")
    )
    compact = re.sub(r"(.)\1{2,}", r"\1\1", norm).strip()
    clean_words = re.sub(r"[¿?¡!.,;:]+", " ", compact).strip()
    clean_words = re.sub(r"\s+", " ", clean_words)

    # 1. Solicitud explícita de persona/gestor, ayuda, frustración o incidencia operativa compleja
    frases_humano = (
        "gestor", "asesor", "asesora", "persona", "humano", "operador", "agente", "alguien real",
        "hablar con alguien", "hablar con trafico", "hablar con un", "hablar contigo",
        "pasame con", "comunicame", "llamame", "llama me", "llamenme", "pueden llamar",
        "eres un bot", "es un bot", "maldito bot", "puto bot", "no quiero bot",
        "no me sirves", "dejame en paz", "deja de mandar", "para ya",
        "necesito ayuda", "imbecil", "estupido", "idiota", "pendejo", "baboso",
        "retrasada", "retrasado", "chupalo", "puito", "no tengo ningun viaje", "no tengo ningun vaije",
        "no tengo viaje", "no deseo actualizar",
        # Incidencias graves / gestiones que SIEMPRE requieren intervención humana
        "accidente", "averia", "pinchazo", "grua", "me quede tirado", "me he quedado tirado",
        "rechazan la carga", "rechazo de mercancia", "mercancia rota", "mercancia danada",
        "palet roto", "no me dejan descargar", "no me dejan cargar",
        "no es mi viaje", "no es mi pedido", "chofer equivocado", "conductor equivocado",
        "codigo de carga", "referencia de carga", "falta documentacion", "falta cmr",
        "cambiar la cita", "cancelar viaje", "cancelar el viaje",
    )
    if clean_words == "ayuda" or any(f in clean_words for f in frases_humano):
        return {"tipo": "solicita_humano", "motivo": raw[:120]}

    # 2. Detección básica de confusión / consulta en otro idioma frecuente en FTL
    idiomas_patrones = {
        "rumano": ("nu inteleg", "nu stiu", "ce este", "cine esti", "nu vorbesc spaniola"),
        "portugués": ("nao entendo", "nao entendi", "o que e isso", "quem e", "falar com alguem"),
        "polaco": ("nie rozumiem", "co to jest", "kto to", "nie mowie po hiszpansku"),
        "inglés": ("don't understand", "dont understand", "i do not understand", "what is this", "who is this", "speak english", "no spanish", "call me"),
        "francés": ("je ne comprends pas", "comprends pas", "c'est quoi", "qui etes vous"),
        "italiano": ("non capisco", "che cosa e", "chi sei"),
    }
    for idioma, patrones in idiomas_patrones.items():
        if any(p in norm for p in patrones):
            return {"tipo": "otro_idioma", "idioma": idioma, "motivo": raw[:120]}

    # 3. Señales de confusión / no entender en español
    frases_confusion = (
        "no entend", "no entiend", "no comprendo", "no comprendi", "no me entero",
        "ni idea", "un rabo", "una mierda", "ni papa", "no se que", "no se de que",
        "que es eso", "que es esto", "que dices", "de que hablas", "de que me hablas",
        "quien eres", "quien es", "quien habla", "habla claro", "hablame claro",
        "explicame", "no me queda claro", "que tengo que hacer", "que hago",
        "como funciona", "a que te refieres", "wtf", "mande",
    )
    exactos_confusion = {
        "que", "quee", "como", "eh", "eeh", "perdon", "perdona", "disculpa",
        "nada", "no se", "what", "huh", "hein",
    }
    solo_interrogaciones = bool(re.fullmatch(r"[¿?\s¡!]+", raw)) and "?" in raw
    if (
        solo_interrogaciones
        or clean_words in exactos_confusion
        or any(f in clean_words for f in frases_confusion)
    ):
        return {"tipo": "confusion", "motivo": raw[:120]}

    return {"tipo": None}


