# ==============================================================================
# SERVICIO DE TELÉFONOS EXCLUIDOS DE ENVÍO MASIVO / AUTOMÁTICO
# Permite marcar por NÚMERO DE TELÉFONO (no por pedido) a conductores de confianza
# para que ningún pedido actual, nuevo o actualizado con ese número reciba mensajes
# masivos o automáticos innecesarios.
# Persistencia dual: archivo JSON local + Supabase (whatsapp_gateway_state).
# ==============================================================================

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend import config
from backend.http_client import get_http_client
from backend.services.whatsapp_service import normalizar_telefono_whatsapp

_STATE_FILE = Path(__file__).resolve().parent.parent / "excluded_phones_state.json"
_SUPABASE_ROW_ID = "excluded_phones_masivo"

# Mapa en memoria: clave canónica (E.164 sin '+') -> metadatos
_EXCLUDED_PHONES: Dict[str, Dict[str, Any]] = {}
_STATE_LOADED = False


def normalizar_clave_telefono_excluido(phone: Any) -> str:
    """Normaliza un teléfono a su clave canónica E.164 (sin '+')."""
    raw = str(phone or "").strip()
    if not raw:
        return ""
    norm = normalizar_telefono_whatsapp(raw)
    if not norm or norm.endswith("@g.us"):
        return ""
    digits = re.sub(r"\D", "", norm)
    return digits if len(digits) >= 8 else ""


def _ultimos_9(digits: str) -> str:
    return digits[-9:] if len(digits) >= 9 else digits


def _load_state_file() -> None:
    global _STATE_LOADED, _EXCLUDED_PHONES
    if _STATE_LOADED:
        return
    _STATE_LOADED = True
    if not _STATE_FILE.exists():
        return
    try:
        raw = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            cleaned: Dict[str, Dict[str, Any]] = {}
            for k, v in raw.items():
                key = normalizar_clave_telefono_excluido(k)
                if not key:
                    continue
                if isinstance(v, dict):
                    cleaned[key] = {
                        "phone": key,
                        "nombre": str(v.get("nombre") or "").strip(),
                        "motivo": str(v.get("motivo") or "Conductor de confianza").strip(),
                        "excluded_by": str(v.get("excluded_by") or "").strip(),
                        "excluded_at": str(v.get("excluded_at") or ""),
                    }
                else:
                    cleaned[key] = {
                        "phone": key,
                        "nombre": "",
                        "motivo": "Conductor de confianza",
                        "excluded_by": "",
                        "excluded_at": "",
                    }
            _EXCLUDED_PHONES = cleaned
    except Exception as e:
        print(f"[ExcludedPhones] Advertencia leyendo estado local: {e}")


def _save_state_file() -> None:
    try:
        tmp = _STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(_EXCLUDED_PHONES, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _STATE_FILE)
    except Exception as e:
        print(f"[ExcludedPhones] Advertencia guardando estado local: {e}")


async def hydrate_excluded_phones_from_supabase() -> None:
    """Sincroniza la lista de teléfonos excluidos desde Supabase al arrancar."""
    global _EXCLUDED_PHONES
    _load_state_file()
    if not (config.SUPABASE_URL and config.SUPABASE_KEY):
        return
    try:
        client = get_http_client()
        url = (
            f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
            f"?id=eq.{_SUPABASE_ROW_ID}&select=id,phone,updated_at"
        )
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(url, headers=headers, timeout=3.0)
        if res.status_code == 200:
            rows = res.json()
            if rows and isinstance(rows[0], dict) and rows[0].get("phone"):
                parsed = json.loads(rows[0]["phone"])
                if isinstance(parsed, dict):
                    merged = dict(_EXCLUDED_PHONES)
                    for k, v in parsed.items():
                        key = normalizar_clave_telefono_excluido(k)
                        if key and isinstance(v, dict):
                            merged[key] = {
                                "phone": key,
                                "nombre": str(v.get("nombre") or "").strip(),
                                "motivo": str(v.get("motivo") or "Conductor de confianza").strip(),
                                "excluded_by": str(v.get("excluded_by") or "").strip(),
                                "excluded_at": str(v.get("excluded_at") or ""),
                            }
                    _EXCLUDED_PHONES = merged
                    _save_state_file()
    except Exception as e:
        print(f"[ExcludedPhones] Advertencia hidratando desde Supabase: {e}")


async def _sync_to_supabase() -> None:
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
            "id": _SUPABASE_ROW_ID,
            "status": f"count:{len(_EXCLUDED_PHONES)}",
            "phone": json.dumps(_EXCLUDED_PHONES, ensure_ascii=False),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        await client.post(url, json=body, headers=headers, timeout=3.0)
    except Exception as e:
        print(f"[ExcludedPhones] Advertencia sincronizando a Supabase: {e}")


def is_phone_excluded(phone: Any) -> bool:
    """Devuelve True si el número (o sus últimos 9 dígitos) está excluido de envíos masivos/automáticos."""
    _load_state_file()
    key = normalizar_clave_telefono_excluido(phone)
    if not key:
        return False
    if key in _EXCLUDED_PHONES:
        return True
    tail = _ultimos_9(key)
    return any(_ultimos_9(k) == tail for k in _EXCLUDED_PHONES.keys())


def list_excluded_phones() -> List[Dict[str, Any]]:
    _load_state_file()
    items = list(_EXCLUDED_PHONES.values())
    items.sort(key=lambda x: x.get("excluded_at") or "", reverse=True)
    return items


async def set_phone_excluded(
    phone: Any,
    excluded: bool,
    nombre: str = "",
    motivo: str = "Conductor de confianza",
    updated_by: str = "",
) -> Dict[str, Any]:
    """Activa o desactiva la exclusión permanente de un número de teléfono."""
    _load_state_file()
    key = normalizar_clave_telefono_excluido(phone)
    if not key:
        raise ValueError("Número de teléfono inválido o vacío.")

    tail = _ultimos_9(key)
    # Limpiar posibles variantes previas con mismos últimos 9 dígitos
    matching_keys = [k for k in list(_EXCLUDED_PHONES.keys()) if _ultimos_9(k) == tail]

    if excluded:
        for mk in matching_keys:
            if mk != key:
                _EXCLUDED_PHONES.pop(mk, None)
        _EXCLUDED_PHONES[key] = {
            "phone": key,
            "nombre": str(nombre or "").strip()[:120],
            "motivo": str(motivo or "Conductor de confianza").strip()[:160],
            "excluded_by": str(updated_by or "").strip()[:80],
            "excluded_at": datetime.now(timezone.utc).isoformat(),
        }
    else:
        for mk in matching_keys:
            _EXCLUDED_PHONES.pop(mk, None)

    _save_state_file()
    await _sync_to_supabase()
    return {
        "ok": True,
        "phone": key,
        "excluded": bool(excluded),
        "total_excluded": len(_EXCLUDED_PHONES),
        "items": list_excluded_phones(),
    }


def reset_excluded_phones_memoria() -> None:
    """Útil para pruebas unitarias."""
    global _EXCLUDED_PHONES, _STATE_LOADED
    _EXCLUDED_PHONES = {}
    _STATE_LOADED = True
