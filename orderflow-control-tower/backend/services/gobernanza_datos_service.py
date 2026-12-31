# ==============================================================================
# SERVICIO DE GOBERNANZA DE DATOS (HÍBRIDO A + B: ZONAS vs GESTOR WEB)
# Resuelve el conflicto clásico de Torre de Control en Teléfono / Remolque / Ajeno / Conductor:
#   - Bloque 1 (Cliente/Cita): manda TMS (protegido en _CAMPOS_RESPALDO_ZONA).
#   - Bloque 2 (Gestión/Cierre): manda la App / Gestor (protegido en merge_pedido_existente).
#   - Bloque 3 (Transporte: telefono, remolque, ajeno, conductor): Híbrido A + B:
#       * Sin candado manual -> la Zona actualiza automáticamente y vuelve a TablaEstadoActual.
#       * Con candado manual (editado por gestor en App):
#           - Si la Zona sigue trayendo su mismo valor anterior -> se ignora en silencio (Opción A).
#           - Si la Zona SÍ cambió a un valor nuevo distinto -> NO pisa el dato del gestor y
#             crea una propuesta/alerta en 1 clic (Aceptar dato de Zona / Mantener actual) (Opción B).
# ==============================================================================

from __future__ import annotations

import asyncio
import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend import config
from backend.http_client import get_http_client
from backend.services.cambios_service import (
    CAMPOS_VIGILADOS,
    es_valor_vacio_bd,
    normalizar_valor_comparacion,
    valor_legible,
)

CAMPOS_TRANSPORTE_PROTEGIDOS = ("telefono", "remolque", "ajeno", "conductor")

_STATE_FILE = Path(__file__).resolve().parent.parent / "data" / "gobernanza_datos_state.json"
_STATE_LOCK = threading.Lock()
_CLOUD_ROW_ID = "gobernanza_datos_state_v1"
_MAX_PEDIDOS_STATE = 5000

_STATE: Dict[str, Any] = {
    "manual_locks": {},       # pedido -> { campo: {valor, norm, autor, en} }
    "last_zone_values": {},   # pedido -> { campo: norm_val }
    "pending_conflicts": {},  # pedido -> { campo: {campo, label, valor_actual, valor_zona, zona, archivo, autor_zona, detectado_en} }
}
_LOADED_LOCAL = False
_HYDRATED_CLOUD = False


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _prune_dict(d: Dict[str, Any], max_items: int = _MAX_PEDIDOS_STATE) -> None:
    if len(d) <= max_items:
        return
    overflow = len(d) - max_items
    for k in list(d.keys())[:overflow]:
        d.pop(k, None)


def _ensure_loaded_local() -> None:
    global _LOADED_LOCAL
    if _LOADED_LOCAL:
        return
    with _STATE_LOCK:
        if _LOADED_LOCAL:
            return
        try:
            if _STATE_FILE.exists():
                raw = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    for key in ("manual_locks", "last_zone_values", "pending_conflicts"):
                        if isinstance(raw.get(key), dict):
                            _STATE[key] = raw[key]
        except Exception as e:
            print(f"[GobernanzaDatos] Advertencia leyendo estado local: {e}")
        _LOADED_LOCAL = True


def _persist_local_and_schedule_cloud() -> None:
    with _STATE_LOCK:
        _prune_dict(_STATE["manual_locks"])
        _prune_dict(_STATE["last_zone_values"])
        _prune_dict(_STATE["pending_conflicts"])
        snapshot = {
            "manual_locks": _STATE["manual_locks"],
            "last_zone_values": _STATE["last_zone_values"],
            "pending_conflicts": _STATE["pending_conflicts"],
        }
        try:
            _STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = _STATE_FILE.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, _STATE_FILE)
        except Exception as e:
            print(f"[GobernanzaDatos] Advertencia guardando estado local: {e}")

    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_sync_state_to_supabase(snapshot))
    except RuntimeError:
        pass


async def _sync_state_to_supabase(snapshot: Dict[str, Any]) -> None:
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?on_conflict=id"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates,return=minimal",
        }
        payload_json = json.dumps(snapshot, ensure_ascii=False)
        res = await client.post(
            url,
            headers=headers,
            json={"id": _CLOUD_ROW_ID, "status": "ok", "qr": payload_json},
            timeout=5.0,
        )
        if res.status_code not in (200, 201, 204):
            print(f"[GobernanzaDatos] Error persistiendo estado en Supabase (HTTP {res.status_code})")
    except Exception as e:
        print(f"[GobernanzaDatos] Excepción persistiendo estado en Supabase: {e}")


async def hydrate_gobernanza_from_supabase() -> None:
    """Restaura candados de gestor y conflictos pendientes desde Supabase tras reinicio de contenedor."""
    global _HYDRATED_CLOUD
    _ensure_loaded_local()
    if _HYDRATED_CLOUD:
        return
    _HYDRATED_CLOUD = True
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
            params={"id": f"eq.{_CLOUD_ROW_ID}", "select": "id,qr"},
            timeout=5.0,
        )
        if res.status_code != 200:
            return
        rows = res.json() or []
        if not rows:
            return
        raw_qr = rows[0].get("qr")
        if isinstance(raw_qr, str) and raw_qr.strip():
            cloud = json.loads(raw_qr)
        elif isinstance(raw_qr, dict):
            cloud = raw_qr
        else:
            return
        if not isinstance(cloud, dict):
            return
        with _STATE_LOCK:
            for key in ("manual_locks", "last_zone_values", "pending_conflicts"):
                if isinstance(cloud.get(key), dict):
                    merged_map = dict(cloud[key])
                    merged_map.update(_STATE[key])
                    _STATE[key] = merged_map
    except Exception as e:
        print(f"[GobernanzaDatos] Advertencia hidratando desde Supabase: {e}")


def registrar_edicion_manual_campos(
    pedido: str,
    campos_nuevos: Dict[str, Any],
    autor: str = "",
    registro_previo: Optional[Dict[str, Any]] = None,
) -> List[str]:
    """
    Marca el candado de gestor (Opción B) cuando un operador edita manualmente
    Teléfono, Remolque, Ajeno o Conductor desde la App Web.
    """
    _ensure_loaded_local()
    ped = str(pedido or "").strip()
    if not ped or not isinstance(campos_nuevos, dict):
        return []

    bloqueados: List[str] = []
    changed = False
    with _STATE_LOCK:
        locks_ped = _STATE["manual_locks"].setdefault(ped, {})
        zone_ped = _STATE["last_zone_values"].setdefault(ped, {})
        conf_ped = _STATE["pending_conflicts"].get(ped)

        for campo in CAMPOS_TRANSPORTE_PROTEGIDOS:
            if campo not in campos_nuevos:
                continue
            val_nuevo = valor_legible(campos_nuevos.get(campo))
            norm_nuevo = normalizar_valor_comparacion(campo, val_nuevo)

            # Guardar el valor previo conocido como último valor de zona si aún no existía snapshot,
            # para que un re-envío del Excel de Zona con el dato antiguo se ignore en silencio (Opción A).
            if registro_previo and campo not in zone_ped:
                prev_norm = normalizar_valor_comparacion(campo, registro_previo.get(campo))
                if prev_norm and prev_norm != norm_nuevo:
                    zone_ped[campo] = prev_norm

            if not norm_nuevo:
                # Si el gestor vació el campo manualmente, liberar candado para que Zona pueda rellenar
                if campo in locks_ped:
                    locks_ped.pop(campo, None)
                    changed = True
            else:
                locks_ped[campo] = {
                    "valor": val_nuevo,
                    "norm": norm_nuevo,
                    "autor": str(autor or "").strip(),
                    "en": _now_iso(),
                }
                bloqueados.append(campo)
                changed = True

            # Si había un conflicto pendiente sobre este campo y el gestor lo editó manualmente, cerrarlo
            if isinstance(conf_ped, dict) and campo in conf_ped:
                conf_ped.pop(campo, None)
                if not conf_ped:
                    _STATE["pending_conflicts"].pop(ped, None)
                changed = True

        if not locks_ped:
            _STATE["manual_locks"].pop(ped, None)
        if not zone_ped:
            _STATE["last_zone_values"].pop(ped, None)

    if changed:
        _persist_local_and_schedule_cloud()
    return bloqueados


def evaluar_merge_transporte_zona(
    pedido: str,
    existente: Dict[str, Any],
    entrante: Dict[str, Any],
    meta_origen: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """
    Aplica la regla Híbrido A + B sobre Teléfono, Remolque, Ajeno y Conductor cuando entra un Excel de Zona:
      - Si NO hay candado del gestor -> deja pasar el cambio de Zona (y actualiza snapshot de Zona).
      - Si HAY candado del gestor:
          * Si la Zona trae el mismo valor antiguo (o igual al del gestor) -> bloquea en silencio (Opción A).
          * Si la Zona trae un valor NUEVO distinto al anterior -> bloquea sobrescritura y crea propuesta
            de conflicto en 1 clic (Opción B).
    Devuelve (entrante_filtrado, nuevos_conflictos).
    """
    _ensure_loaded_local()
    ped = str(pedido or "").strip()
    if not ped or not isinstance(entrante, dict):
        return entrante, []

    entrante_out = dict(entrante)
    nuevos_conflictos: List[Dict[str, Any]] = []
    meta = meta_origen or {}
    zona_label = str(meta.get("zona") or entrante.get("zona") or existente.get("zona") or "").strip()
    archivo_label = str(meta.get("archivo") or entrante.get("archivo_origen") or "").strip()
    autor_zona = str(meta.get("last_modified_by") or meta.get("creator") or "").strip()

    state_dirty = False
    with _STATE_LOCK:
        locks_ped = _STATE["manual_locks"].get(ped) or {}
        zone_ped = _STATE["last_zone_values"].setdefault(ped, {})

        for campo in CAMPOS_TRANSPORTE_PROTEGIDOS:
            if campo not in entrante_out:
                continue
            raw_in = entrante_out.get(campo)
            if es_valor_vacio_bd(raw_in):
                continue

            val_in = valor_legible(raw_in)
            norm_in = normalizar_valor_comparacion(campo, val_in)
            if not norm_in:
                continue

            prev_zone_norm = zone_ped.get(campo, "")
            val_exist = valor_legible(existente.get(campo))
            norm_exist = normalizar_valor_comparacion(campo, val_exist)
            lock_info = locks_ped.get(campo)

            # Actualizar siempre el snapshot de lo último que reportó la Zona
            if prev_zone_norm != norm_in:
                zone_ped[campo] = norm_in
                state_dirty = True

            # Si no hay candado manual, o el campo actual en BD está vacío, la Zona entra directo (Opción A)
            if not lock_info or not norm_exist:
                continue

            # Si el dato de la Zona ya coincide con el valor protegido del gestor, no hay conflicto
            if norm_in == norm_exist:
                continue

            # Protección del candado: impedir que la Zona sobrescriba el valor del gestor
            entrante_out.pop(campo, None)

            # Subcaso A (silencioso): la Zona sigue trayendo el mismo valor viejo que antes -> ignorar sin ruido
            if prev_zone_norm and norm_in == prev_zone_norm:
                continue

            # Subcaso B (cambio real nuevo en la Zona): crear propuesta en 1 clic sin pisar el dato del gestor
            conf_ped = _STATE["pending_conflicts"].setdefault(ped, {})
            prev_conf = conf_ped.get(campo)
            if prev_conf and normalizar_valor_comparacion(campo, prev_conf.get("valor_zona")) == norm_in:
                continue

            propuesta = {
                "pedido": ped,
                "campo": campo,
                "label": CAMPOS_VIGILADOS.get(campo, campo.capitalize()),
                "valor_actual": val_exist,
                "valor_zona": val_in,
                "autor_actual": lock_info.get("autor") or "",
                "zona": zona_label,
                "archivo": archivo_label,
                "autor_zona": autor_zona,
                "detectado_en": _now_iso(),
            }
            conf_ped[campo] = propuesta
            nuevos_conflictos.append(propuesta)
            state_dirty = True

        if not zone_ped:
            _STATE["last_zone_values"].pop(ped, None)

    if state_dirty:
        _persist_local_and_schedule_cloud()

    return entrante_out, nuevos_conflictos


def obtener_estado_gobernanza_pedido(pedido: str) -> Dict[str, Any]:
    """Devuelve los campos protegidos por gestor y las propuestas pendientes de Zona de un pedido."""
    _ensure_loaded_local()
    ped = str(pedido or "").strip()
    with _STATE_LOCK:
        locks = dict(_STATE["manual_locks"].get(ped) or {})
        confs_map = _STATE["pending_conflicts"].get(ped) or {}
        conflictos = [dict(v) for v in confs_map.values()]
    return {
        "pedido": ped,
        "campos_protegidos": locks,
        "conflictos": conflictos,
    }


def resolver_conflicto_zona(
    pedido: str,
    campo: str,
    accion: str,
) -> Optional[Dict[str, Any]]:
    """
    Resuelve una propuesta de conflicto de Zona:
      - 'aceptar': devuelve el valor de la Zona para aplicarlo en BD y libera el candado manual.
      - 'mantener': descarta la propuesta manteniendo el candado y el valor actual del gestor.
    """
    _ensure_loaded_local()
    ped = str(pedido or "").strip()
    c = str(campo or "").strip()
    act = str(accion or "").strip().lower()
    if not ped or c not in CAMPOS_TRANSPORTE_PROTEGIDOS or act not in ("aceptar", "mantener"):
        return None

    resuelta: Optional[Dict[str, Any]] = None
    with _STATE_LOCK:
        conf_ped = _STATE["pending_conflicts"].get(ped)
        if not isinstance(conf_ped, dict) or c not in conf_ped:
            return None
        resuelta = dict(conf_ped.pop(c))
        if not conf_ped:
            _STATE["pending_conflicts"].pop(ped, None)

        if act == "aceptar":
            # Al aceptar el dato de Zona, liberamos el candado manual y actualizamos last_zone_values
            locks_ped = _STATE["manual_locks"].get(ped)
            if isinstance(locks_ped, dict):
                locks_ped.pop(c, None)
                if not locks_ped:
                    _STATE["manual_locks"].pop(ped, None)
            zone_ped = _STATE["last_zone_values"].setdefault(ped, {})
            zone_ped[c] = normalizar_valor_comparacion(c, resuelta.get("valor_zona"))
        else:
            # Al mantener el dato actual, recordamos el valor de Zona ya rechazado para no volver a alertar
            zone_ped = _STATE["last_zone_values"].setdefault(ped, {})
            zone_ped[c] = normalizar_valor_comparacion(c, resuelta.get("valor_zona"))

    _persist_local_and_schedule_cloud()
    return resuelta
