# ==============================================================================
# SERVICIO DE GESTIÓN Y LIBERACIÓN MASIVA DE SEGUIMIENTOS
# Registra auditoría histórica inmutable (quién realizó el seguimiento previo)
# antes de liberar los pedidos activos en seguimiento hacia "Pedidos del Día".
# ==============================================================================

import logging
import asyncio
import json
import re
import weakref
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from backend.events import broadcast_chat_event
from backend.http_client import get_http_client


class LiberacionEnCursoError(RuntimeError):
    """Se lanza si ya existe una liberación masiva en ejecución."""


_LIBERACION_LOCKS: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()


def _get_liberacion_lock() -> asyncio.Lock:
    """Devuelve un asyncio.Lock ligado al event loop actual."""
    loop = asyncio.get_running_loop()
    lock = _LIBERACION_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _LIBERACION_LOCKS[loop] = lock
    return lock


def es_pedido_cerrado_o_finalizado(p: Optional[Dict[str, Any]]) -> bool:
    """Determina si un pedido ya está cerrado/finalizado (espejo exacto del frontend)."""
    if not p or not isinstance(p, dict):
        return False

    est = str(p.get("estado") or "").lower()
    est_em = str(p.get("estado_event_management") or "").lower()
    est_ped = str(p.get("estado_pedido") or "").lower()
    est_gest = str(p.get("estado_pedido_gestion") or "").lower()
    est_tte = str(p.get("estado_transporte") or "").lower()
    est_alb = str(p.get("estado_albaran") or "").lower()

    if est_alb in {"aprobado", "validado"}:
        return True

    if est_alb in {"requiere nueva foto", "rechazado"}:
        return "finaliz" in est or "cerrad" in est

    cerrado_por_estado = (
        "finaliz" in est
        or "cerrad" in est
        or "finaliz" in est_ped
        or "cerrad" in est_ped
        or "cerrad" in est_gest
        or "finaliz" in est_gest
        or "entregad" in est_gest
        or "finaliz" in est_tte
        or "completad" in est_tte
        or "salida del lugar de descarga" in est_em
        or "finaliz" in est_em
    )
    if cerrado_por_estado:
        return True

    if est_alb == "recibido":
        return False

    return bool(
        p.get("tiene_albaran")
        or p.get("albaran_documento_url")
        or p.get("foto_albaran")
        or p.get("url_albaran")
    )


def tiene_seguimiento_activo(p: Optional[Dict[str, Any]]) -> bool:
    """Identifica pedidos abiertos actualmente en Seguimiento Activo."""
    if not p or es_pedido_cerrado_o_finalizado(p):
        return False

    resp = str(p.get("responsable") or "").strip()
    gest = str(p.get("gestor") or "").strip()
    tiene_responsable = bool(resp and resp.lower() != "sin asignar")
    tiene_gestor = bool(gest and gest.lower() != "sin asignar")

    est = str(p.get("estado") or "").lower()
    est_em = str(p.get("estado_event_management") or "").lower()
    tiene_estado = (
        "seguimiento" in est
        or "curso" in est
        or "asignado" in est
        or "seguimiento" in est_em
        or "gesti" in est_em
    )
    return tiene_responsable or tiene_gestor or tiene_estado


def necesita_reset_estado_em(p: Optional[Dict[str, Any]]) -> bool:
    """Indica si estado_event_management mantendría al pedido en seguimiento si no se resetea."""
    if not p or not isinstance(p, dict):
        return False
    em = str(p.get("estado_event_management") or "").lower()
    return "seguimiento" in em or "gesti" in em


def resolver_quien_hizo_seguimiento(p: Optional[Dict[str, Any]]) -> str:
    """Devuelve la identidad legible de quién realizó el seguimiento previo del pedido."""
    if not p or not isinstance(p, dict):
        return "Sin gestor asignado"

    resp = str(p.get("responsable") or "").strip()
    if resp.lower() == "sin asignar":
        resp = ""
    gest = str(p.get("gestor") or "").strip()
    if gest.lower() == "sin asignar":
        gest = ""

    if resp and gest and resp.lower() != gest.lower():
        return f"{resp} (Gestor: {gest})"
    if resp:
        return resp
    if gest:
        return gest
    return "Sin gestor asignado"


def construir_registro_historial_liberacion(
    p: Dict[str, Any],
    admin_email: str,
    fecha_iso: str,
) -> Dict[str, Any]:
    """Construye la fila inmutable para pedidos_historial conservando quién hizo seguimiento."""
    quien = resolver_quien_hizo_seguimiento(p)
    resp_prev = str(p.get("responsable") or "").strip()
    gest_prev = str(p.get("gestor") or "").strip()
    estado_prev = str(p.get("estado") or "").strip() or "Sin estado"
    em_prev = str(p.get("estado_event_management") or "").strip()

    raw_conteo = p.get("conteo")
    try:
        conteo_prev = int(float(raw_conteo or 0))
    except (TypeError, ValueError):
        conteo_prev = 0

    conteo_txt = f" · Contactos: {conteo_prev}" if conteo_prev > 0 else ""

    return {
        "pedido": str(p.get("pedido") or "").strip(),
        "tipo_evento": "SEGUIMIENTO_LIBERADO",
        "identificado": f"Seguimiento previo: {quien}",
        "accion_realizada": (
            f"Seguimiento liberado masivamente por {admin_email}. "
            f"Seguimiento realizado por: {quien}. "
            f"Estado previo: {estado_prev}{conteo_txt}."
        ),
        "resultado": json.dumps(
            {
                "accion": "liberar_todos_seguimientos",
                "liberado_por": admin_email,
                "seguimiento_realizado_por": quien,
                "responsable_anterior": resp_prev,
                "gestor_anterior": gest_prev,
                "estado_anterior": estado_prev,
                "estado_event_management_anterior": em_prev,
                "conteo_anterior": conteo_prev,
                "fecha_liberacion": fecha_iso,
            },
            ensure_ascii=False,
        ),
        "comentario_final": f"Seguimiento previo: {quien} | Liberado por: {admin_email}",
        "gestor": quien,
    }


async def _post_historial_chunk(
    http_client,
    historial_url: str,
    base_headers: Dict[str, str],
    rows: List[Dict[str, Any]],
) -> bool:
    """Inserta un lote en pedidos_historial tolerando columnas ausentes en esquema."""
    if not rows:
        return True
    post_headers = {**base_headers, "Prefer": "return=minimal"}
    resp = await http_client.post(historial_url, headers=post_headers, json=rows)
    if resp.status_code == 400 and "Could not find the" in resp.text:
        missing_cols = re.findall(r"Could not find the '([^']+)' column", resp.text)
        if missing_cols:
            cleaned = [{k: v for k, v in r.items() if k not in missing_cols} for r in rows]
            resp = await http_client.post(historial_url, headers=post_headers, json=cleaned)
    return resp.status_code in (200, 201, 204)


async def _patch_pedidos_chunk(
    http_client,
    url: str,
    base_headers: Dict[str, str],
    ids_str: str,
    patch_payload: Dict[str, Any],
) -> bool:
    """Ejecuta PATCH por lote tolerando columnas ausentes en esquema Supabase."""
    payload_copy = dict(patch_payload)
    patch_headers = {**base_headers, "Prefer": "return=minimal"}
    resp = await http_client.patch(
        url,
        headers=patch_headers,
        params={"pedido": f"in.({ids_str})"},
        json=payload_copy,
    )
    if resp.status_code == 400 and "Could not find the" in resp.text:
        missing_cols = re.findall(r"Could not find the '([^']+)' column", resp.text)
        if missing_cols:
            for col in missing_cols:
                payload_copy.pop(col, None)
            if any(k != "actualizado_en" for k in payload_copy):
                resp = await http_client.patch(
                    url,
                    headers=patch_headers,
                    params={"pedido": f"in.({ids_str})"},
                    json=payload_copy,
                )
    if resp.status_code not in (200, 201, 204):
        print(
            f"[Seguimiento] Error liberando sublote (HTTP {resp.status_code}): {resp.text[:200]}"
        )
        return False
    return True


async def _procesar_chunk_liberacion(
    sem: asyncio.Semaphore,
    http_client,
    pedido_repo,
    chunk: List[Dict[str, Any]],
    admin_email: str,
    fecha_iso: str,
) -> Tuple[int, int, int]:
    """
    Procesa un lote con garantía History-First:
    1) Inserta el historial con quién realizó el seguimiento.
    2) Solo si (1) tuvo éxito, libera los pedidos en pedidos_consulta.
    """
    async with sem:
        valid_items: List[Tuple[str, Dict[str, Any]]] = []
        for p in chunk:
            clean_id = re.sub(r'[,()\[\]{}"*]', "", str(p.get("pedido") or "")).strip()
            if clean_id:
                valid_items.append((clean_id, p))

        if not valid_items:
            return (0, 0, 0)

        historial_url = f"{pedido_repo.base_url}/rest/v1/pedidos_historial"
        hist_rows = [
            construir_registro_historial_liberacion({**p, "pedido": cid}, admin_email, fecha_iso)
            for cid, p in valid_items
        ]

        try:
            hist_ok = await _post_historial_chunk(
                http_client, historial_url, pedido_repo.headers, hist_rows
            )
            if not hist_ok:
                print(
                    f"[Seguimiento] Fallo guardando historial antes de liberar ({len(valid_items)} pedidos). Lote omitido."
                )
                return (0, 0, len(valid_items))
        except Exception as e:
            print(f"[Seguimiento] Error de red guardando historial de liberación: {e}")
            return (0, 0, len(valid_items))

        hist_count = len(valid_items)

        grupo_normal: List[Tuple[str, Dict[str, Any]]] = []
        grupo_con_em: List[Tuple[str, Dict[str, Any]]] = []
        for cid, p in valid_items:
            if necesita_reset_estado_em(p):
                grupo_con_em.append((cid, p))
            else:
                grupo_normal.append((cid, p))

        liberados_chunk = 0
        errores_chunk = 0

        for subgrupo, reset_em in ((grupo_normal, False), (grupo_con_em, True)):
            if not subgrupo:
                continue
            clean_ids = [cid for cid, _ in subgrupo]
            ids_str = ",".join(f'"{pid}"' for pid in clean_ids)
            patch_payload: Dict[str, Any] = {
                "responsable": "",
                "gestor": "",
                "estado": "Pendiente",
                "actualizado_en": "now()",
            }
            if reset_em:
                patch_payload["estado_event_management"] = "Pendiente"

            try:
                patch_ok = await _patch_pedidos_chunk(
                    http_client,
                    pedido_repo.url,
                    pedido_repo.headers,
                    ids_str,
                    patch_payload,
                )
                if patch_ok:
                    liberados_chunk += len(clean_ids)
                else:
                    errores_chunk += len(clean_ids)
            except Exception as e:
                print(f"[Seguimiento] Error de red liberando sublote: {e}")
                errores_chunk += len(clean_ids)

        return (hist_count, liberados_chunk, errores_chunk)


async def liberar_todos_seguimientos_activos(
    pedido_repo,
    admin_email: str,
    client=None,
) -> Dict[str, Any]:
    """
    Libera masivamente todos los pedidos con seguimiento activo, registrando primero en
    pedidos_historial quién realizó el seguimiento de cada uno.
    """
    lock = _get_liberacion_lock()
    if lock.locked():
        raise LiberacionEnCursoError(
            "Ya hay una liberación masiva de seguimientos en curso. Espera unos segundos."
        )

    async with lock:
        all_pedidos = await pedido_repo._fetch_recent_pedidos_uncached(limit=None, raise_on_error=True)
        objetivos = [p for p in all_pedidos if tiene_seguimiento_activo(p)]
        total_detectados = len(objetivos)

        if total_detectados == 0:
            return {
                "status": "ok",
                "total_detectados": 0,
                "liberados": 0,
                "historial_registrado": 0,
                "errores": 0,
                "liberado_por": admin_email,
                "message": "No hay pedidos activos en seguimiento para liberar.",
            }

        http_client = client or get_http_client()
        fecha_iso = datetime.now(timezone.utc).isoformat()
        chunk_size = 100
        sem = asyncio.Semaphore(4)

        tasks = [
            _procesar_chunk_liberacion(
                sem,
                http_client,
                pedido_repo,
                objetivos[i : i + chunk_size],
                admin_email,
                fecha_iso,
            )
            for i in range(0, total_detectados, chunk_size)
        ]

        resultados = await asyncio.gather(*tasks)
        historial_registrado = sum(r[0] for r in resultados)
        liberados = sum(r[1] for r in resultados)
        errores = sum(r[2] for r in resultados)

        try:
            from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache

            limpiar_raw_pedidos_cache(force_clear=True)
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/services/seguimiento_service.py:379] Error no bloqueante: %s", type(_exc).__name__)

        try:
            from backend.facades.buscador_facade import SEARCH_CACHE

            SEARCH_CACHE.clear()
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/services/seguimiento_service.py:386] Error no bloqueante: %s", type(_exc).__name__)

        if liberados > 0:
            try:
                await broadcast_chat_event(
                    "seguimientos_liberados",
                    {
                        "count": liberados,
                        "historial_registrado": historial_registrado,
                        "liberado_por": admin_email,
                    },
                )
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/services/seguimiento_service.py:399] Error no bloqueante: %s", type(_exc).__name__)

        return {
            "status": "ok" if errores == 0 else ("partial" if liberados > 0 else "error"),
            "total_detectados": total_detectados,
            "liberados": liberados,
            "historial_registrado": historial_registrado,
            "errores": errores,
            "liberado_por": admin_email,
            "message": (
                f"Se liberaron {liberados} de {total_detectados} pedidos en seguimiento y se registró "
                f"el historial de quién los gestionó ({historial_registrado} registros)."
            ),
        }
