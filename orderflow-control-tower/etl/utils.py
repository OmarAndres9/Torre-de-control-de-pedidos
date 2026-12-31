import os
import glob
import json
import httpx
from typing import List, Dict, Any, Optional
from . import config
from .pedido_utils import normalizar_pedido
from backend.repositories.pedido_repo import PedidoRepository
from backend.services.zonas_service import resolver_zona_pedido
from backend.services.cambios_service import (
    detectar_cambios_pedido,
    construir_resumen_cambios,
    registrar_cambios_lote,
    merge_pedido_existente,
    insertar_eventos_historicos_dedup,
    sanitizar_registro_pedidos_consulta,
    post_upsert_pedidos_resiliente,
)
from backend.http_client import get_http_client

def _scan_dirs_for_files(
    dirs_to_scan: List[str],
    patterns: List[str],
    is_consolidado_query: bool,
    is_tms_query: bool,
) -> List[str]:
    """Escanea una lista de directorios buscando archivos compatibles con alguno de los patrones."""
    all_found: List[str] = []
    clean_patterns = [p.strip("*").lower() for p in patterns if p and p.strip("*")]

    for d in dirs_to_scan:
        if not d or not os.path.exists(d):
            continue

        # 1. Búsqueda directa con glob por cada patrón
        for raw_pat in patterns:
            search_path = os.path.join(d, raw_pat)
            for f in glob.glob(search_path):
                bname = os.path.basename(f)
                bname_low = bname.lower()
                if (
                    os.path.isfile(f)
                    and not bname.startswith("~$")
                    and not bname.startswith(".")
                    and not bname_low.endswith(".orderflow_tmp")
                    and not bname_low.endswith(".lock")
                    and f not in all_found
                ):
                    all_found.append(f)

        # 2. Búsqueda insensible a mayúsculas y recursiva (hasta 3 niveles de profundidad)
        for root, dirs, files in os.walk(d):
            dirs[:] = [sub for sub in dirs if sub not in (".git", "node_modules", "dist", "__pycache__", ".venv", "venv")]
            try:
                rel = os.path.relpath(root, d)
                if rel != "." and len(rel.split(os.sep)) > 3:
                    continue
            except Exception:
                pass

            path_segments = [seg.strip().lower() for seg in os.path.normpath(root).split(os.sep)]
            in_consolidado_dir = is_consolidado_query and ("consolidado" in path_segments)
            in_tms_dir = is_tms_query and ("tms" in path_segments)

            for item in files:
                item_lower = item.lower()
                if item.startswith("~$") or item.startswith(".") or item_lower.endswith(".orderflow_tmp") or item_lower.endswith(".lock"):  # Ignorar temporales y locks
                    continue
                if is_tms_query and ("consolidado" in item_lower or "contrastac" in item_lower):
                    continue
                if is_consolidado_query and ("transpor" in item_lower or "asignado" in item_lower):
                    continue
                if not (
                    item_lower.endswith(".xlsx")
                    or item_lower.endswith(".xlsb")
                    or item_lower.endswith(".xlsm")
                    or item_lower.endswith(".xls")
                    or ((is_consolidado_query or is_tms_query) and item_lower.endswith(".csv"))
                ):
                    continue
                matched_pat = any(cp in item_lower for cp in clean_patterns)
                if matched_pat or in_consolidado_dir or in_tms_dir:
                    full_p = os.path.join(root, item)
                    if os.path.isfile(full_p) and full_p not in all_found:
                        all_found.append(full_p)

    return all_found


def find_latest_file(pattern: str, base_dir: str) -> str:
    """
    Busca el archivo más reciente que coincide con el patrón glob (admite variantes separadas por '|')
    en las carpetas activas sincronizadas y, solo como respaldo si están vacías, en carpetas locales de archivo.
    """
    if not base_dir:
        base_dir = "."

    base_dir = str(base_dir).strip().strip('"').strip("'").rstrip("/\\")
    patterns = [p.strip() for p in str(pattern or "").split("|") if p.strip()]
    if not patterns:
        patterns = ["*"]
    clean_patterns = [p.strip("*").lower() for p in patterns if p.strip("*")]
    is_consolidado_query = any("consolidado" in cp for cp in clean_patterns)
    is_tms_query = any(cp in ("transpor", "asignado") or "transpor" in cp for cp in clean_patterns)

    fallback_only_dirs = set()
    if hasattr(config, "SHAREPOINT_DOWNLOAD_DIR") and config.SHAREPOINT_DOWNLOAD_DIR:
        fallback_only_dirs.add(os.path.abspath(config.SHAREPOINT_DOWNLOAD_DIR))
    if hasattr(config, "TMS_SAVE_DIR") and config.TMS_SAVE_DIR:
        fallback_only_dirs.add(os.path.abspath(config.TMS_SAVE_DIR))

    primary_dirs: List[str] = [base_dir]

    # Tolerancia a variaciones comunes de nombre de carpeta (ej. PEDIOS <-> PEDIDOS)
    if not os.path.exists(base_dir):
        if "PEDIOS" in base_dir:
            alt = base_dir.replace("PEDIOS", "PEDIDOS")
            if os.path.exists(alt):
                primary_dirs.append(alt)
        elif "PEDIDOS" in base_dir:
            alt = base_dir.replace("PEDIDOS", "PEDIOS")
            if os.path.exists(alt):
                primary_dirs.append(alt)

    # Si es búsqueda de TMS, asegurar que también revisa ONEDRIVE_LOCAL_PATH/TMS y ONEDRIVE_LOCAL_PATH
    if is_tms_query:
        onedrive_root = getattr(config, "ONEDRIVE_LOCAL_PATH", "")
        if onedrive_root:
            sub_tr = os.path.join(onedrive_root, "TMS")
            if os.path.exists(sub_tr) and sub_tr not in primary_dirs:
                primary_dirs.append(sub_tr)
            if os.path.exists(onedrive_root) and onedrive_root not in primary_dirs:
                primary_dirs.append(onedrive_root)

    # Añadir directorio padre si base_dir es una subcarpeta (ej. .../TMS -> también buscar en ...)
    for d in list(primary_dirs):
        if os.path.exists(d):
            parent_d = os.path.dirname(os.path.abspath(d))
            if parent_d and os.path.exists(parent_d) and parent_d not in primary_dirs and os.path.abspath(parent_d) not in fallback_only_dirs:
                primary_dirs.append(parent_d)

    for known_d in getattr(config, "KNOWN_SOURCE_DIRS", []):
        if known_d and os.path.exists(known_d) and known_d not in primary_dirs and os.path.abspath(known_d) not in fallback_only_dirs:
            primary_dirs.append(known_d)

    # Buscar primero exclusivamente en carpetas activas sincronizadas (para evitar que copias viejas en el contenedor eclipsen el SMB)
    live_primary = [d for d in primary_dirs if os.path.abspath(d) not in fallback_only_dirs]
    found_primary = _scan_dirs_for_files(live_primary, patterns, is_consolidado_query, is_tms_query)
    if found_primary:
        found_primary.sort(key=lambda x: os.path.getmtime(x), reverse=True)
        return found_primary[0]

    # Respaldo únicamente si no hay archivos en las carpetas activas sincronizadas
    fallback_dirs: List[str] = []
    if is_tms_query and hasattr(config, "TMS_SAVE_DIR"):
        tr_dir = config.TMS_SAVE_DIR
        if tr_dir and os.path.exists(tr_dir) and tr_dir not in fallback_dirs:
            fallback_dirs.append(tr_dir)
    if hasattr(config, "SHAREPOINT_DOWNLOAD_DIR"):
        sp_dir = config.SHAREPOINT_DOWNLOAD_DIR
        if sp_dir and os.path.exists(sp_dir) and sp_dir not in fallback_dirs:
            fallback_dirs.append(sp_dir)

    found_fallback = _scan_dirs_for_files(fallback_dirs, patterns, is_consolidado_query, is_tms_query)
    if not found_fallback:
        return ""

    found_fallback.sort(key=lambda x: os.path.getmtime(x), reverse=True)
    return found_fallback[0]


async def _fetch_existing_pedidos(pedido_ids: List[str], client: httpx.AsyncClient, headers: dict) -> Dict[str, Dict[str, Any]]:
    """
    Obtiene los registros existentes en Supabase para una lista de pedidos.
    Divide la consulta en bloques de 100 pedidos para evitar sobrepasar límites de longitud de URL.
    """
    existing_map = {}
    CHUNK_SIZE = 100
    for i in range(0, len(pedido_ids), CHUNK_SIZE):
        chunk = pedido_ids[i:i + CHUNK_SIZE]
        ids_str = ",".join(f'"{p}"' for p in chunk)
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/pedidos_consulta?pedido=in.({ids_str})"
        try:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                for item in resp.json():
                    ped = str(item.get("pedido", "")).strip()
                    if ped:
                        existing_map[ped] = item
        except Exception as e:
            print(f"[Supabase] Advertencia consultando pedidos existentes: {e}")
    return existing_map


async def upsert_pedidos_to_supabase(
    records: List[Dict[str, Any]],
    meta_origen: Optional[Dict[str, Any]] = None,
    modo_consolidado: str = "completo",
    emitir_sse: bool = True,
    eventos_historicos: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Inserta o actualiza registros de pedidos en Supabase de forma asíncrona usando PostgREST API.
    Aplica fusión no-destructiva (Additive Upsert) y registra cambios campo a campo en pedidos_historial.
    """
    resultado = {
        "insertados": 0,
        "actualizados": 0,
        "omitidos": 0,
        "cambios_detectados": 0,
        "historial_importado": 0,
        "detalle_omitidos": [],
        "errores_batch": [],
    }

    if not records and not eventos_historicos:
        return resultado

    url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/pedidos_consulta?on_conflict=pedido"

    headers = {
        "apikey": config.SUPABASE_KEY,
        "Authorization": f"Bearer {config.SUPABASE_KEY}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates, return=representation"
    }

    # Procesar en lotes de tamaño configurable (máximo 500 por lote para eficiencia y latencia)
    batch_size = min(config.BATCH_SIZE, 500)
    client = get_http_client()

    for i in range(0, len(records), batch_size):
        batch = records[i:i + batch_size]

        # 1. Deduplicar por clave 'pedido' dentro del lote para evitar error de PostgreSQL
        # "ON CONFLICT DO UPDATE command cannot affect row a second time"
        seen_pedidos = {}
        for r in batch:
            ped = normalizar_pedido(r.get("pedido"))
            if ped:
                r["pedido"] = ped
            if ped:
                seen_pedidos[ped] = r
            else:
                seen_pedidos[id(r)] = r
        dedup_batch = list(seen_pedidos.values())

        pedido_ids = [str(r["pedido"]).strip() for r in dedup_batch if r.get("pedido")]

        # 2. Consultar registros preexistentes en Supabase para fusión no-destructiva
        existing_map = await _fetch_existing_pedidos(pedido_ids, client, headers)

        # 3. Fusión aditiva en memoria
        merged_batch = []
        cambios_batch = []
        batch_nuevos = 0
        batch_actualizados = 0

        for r in dedup_batch:
            ped = str(r.get("pedido", "")).strip()
            if not ped:
                resultado["omitidos"] += 1
                resultado["detalle_omitidos"].append({
                    "pedido": "",
                    "motivo": "Número de pedido vacío o nulo"
                })
                continue

            if ped in existing_map:
                merged, debe_actualizar = merge_pedido_existente(existing_map[ped], r, modo_consolidado=modo_consolidado)

                if not merged.get("zona"):
                    merged["zona"] = resolver_zona_pedido(merged)
                if not merged.get("cliente"):
                    merged["cliente"] = "CLIENTE_A"
                if not merged.get("estado"):
                    merged["estado"] = "Pendiente"
                if not merged.get("estado_pedido"):
                    merged["estado_pedido"] = "Pendiente"
                if not merged.get("estado_transporte"):
                    merged["estado_transporte"] = "Disponible"
                if not merged.get("estado_albaran"):
                    merged["estado_albaran"] = "Pendiente"
                if debe_actualizar:
                    batch_actualizados += 1
                else:
                    continue
            else:
                # Pedido nuevo: inicializar con valores provistos
                # REGLA DE ORO DE GOBERNANZA:
                # Para CLIENTE_A, TMS y Consolidado son fuentes aprobadas; Rutas de Zona solo enriquecen.
                if not PedidoRepository._es_pedido_valido_gobernanza(r):
                    resultado["omitidos"] += 1
                    if len(resultado["detalle_omitidos"]) < 50:
                        resultado["detalle_omitidos"].append({
                            "pedido": ped,
                            "motivo": "Descartado por gobernanza: Si no está en TMS ni Consolidado no se permite su carga"
                        })
                    print(f"[Gobernanza] Pedido nuevo {ped} omitido: no existe en TMS A ni es Consolidado/CLIENTE_B.")
                    continue

                merged = {}
                for k, v in r.items():
                    if v is not None:
                        if hasattr(v, "isoformat"):
                            merged[k] = v.isoformat()
                        else:
                            merged[k] = v
                    else:
                        merged[k] = None

                if not merged.get("zona"):
                    merged["zona"] = resolver_zona_pedido(merged)
                if not merged.get("cliente"):
                    merged["cliente"] = "CLIENTE_A"
                if not merged.get("estado"):
                    merged["estado"] = "Pendiente"
                if not merged.get("estado_pedido"):
                    merged["estado_pedido"] = "Pendiente"
                if not merged.get("estado_transporte"):
                    merged["estado_transporte"] = "Disponible"
                if not merged.get("estado_albaran"):
                    merged["estado_albaran"] = "Pendiente"
                merged["creado_en"] = "now()"
                batch_nuevos += 1

            if not merged.get("fecha_drive") and merged.get("fecha_entrega_drive"):
                merged["fecha_drive"] = merged["fecha_entrega_drive"]
            if not merged.get("fecha_base"):
                merged["fecha_base"] = merged.get("fecha_entrega_drive") or merged.get("fecha_descarga_tms")
            merged["actualizado_en"] = "now()"
            merged = sanitizar_registro_pedidos_consulta(merged)

            if ped in existing_map:
                cambios_ped = detectar_cambios_pedido(existing_map[ped], merged)
                if cambios_ped:
                    cambios_batch.append({
                        "pedido": ped,
                        "zona": merged.get("zona") or existing_map[ped].get("zona") or "",
                        "hoja": r.get("origen_hoja") or "",
                        "cambios": cambios_ped,
                        "resumen": construir_resumen_cambios(cambios_ped),
                    })

            merged_batch.append(merged)

        if not merged_batch:
            continue

        # 4. Armonizar claves para satisfacer PGRST102 ("All object keys must match")
        all_keys = set().union(*(rec.keys() for rec in merged_batch))
        all_keys.discard("id")
        for rec in merged_batch:
            for k in all_keys:
                if k not in rec:
                    rec[k] = None

        # 5. Enviar UPSERT a PostgREST con resiliencia de columnas
        try:
            response = await post_upsert_pedidos_resiliente(client, url, headers, merged_batch)
            if response.status_code in [200, 201]:
                print(f"[Supabase] Batch exitoso: {len(merged_batch)} registros insertados/actualizados sin pérdida de datos.")
                resultado["insertados"] += batch_nuevos
                resultado["actualizados"] += batch_actualizados
                if cambios_batch:
                    await registrar_cambios_lote(
                        cambios_batch,
                        origen_info=meta_origen,
                        client=client,
                        headers=headers,
                        emitir_sse=emitir_sse,
                    )
                    resultado["cambios_detectados"] += len(cambios_batch)
            else:
                err_txt = f"HTTP {response.status_code}: {response.text[:300]}"
                print(f"[Supabase] Error en batch ({err_txt})")
                resultado["errores_batch"].append(err_txt)
        except Exception as e:
            err_txt = str(e)
            print(f"[Supabase] Error de red o conexión al realizar UPSERT: {err_txt}")
            resultado["errores_batch"].append(err_txt)

    if eventos_historicos:
        resultado["historial_importado"] = await insertar_eventos_historicos_dedup(
            eventos_historicos,
            client=client,
            headers=headers,
        )

    return resultado
