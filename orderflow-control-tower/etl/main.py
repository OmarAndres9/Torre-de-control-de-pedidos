# ==============================================================================
# MOTOR DE INGESTA CONTINUA ASÍNCRONA (ETL 100% EN MEMORIA RAM)
# Descarga y procesa Excels desde SharePoint directamente en RAM sin tocar disco
# ==============================================================================

from __future__ import annotations

import os
import io
import time
import asyncio
import fnmatch
import polars as pl
import sys
from datetime import datetime
from typing import Optional, List, Dict, Any, Union

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass

from etl import config, utils
from etl.strategies.zone_excel import ZoneExcelStrategy
from etl.strategies.tms_excel import TmsExcelStrategy
from etl.imap_ingest import poll_imap_inbox_once
from backend.services.cambios_service import extraer_metadatos_excel

try:
    from etl.strategies.consolidado_excel import ConsolidadoExcelStrategy
except Exception as _consolidado_import_err:
    ConsolidadoExcelStrategy = None
    print(f"[ETL] Advertencia cargando ConsolidadoExcelStrategy: {_consolidado_import_err}")
# Removed SharePoint client import as SharePoint integration has been eliminated

# Registro en memoria de la última versión de cada archivo (TimeLastModified o mtime)
FILE_MOD_TIMES = {}
_MISSING_LOGGED = set()

# Conjunto global de pedidos activos en TMS / Consolidado (Regla de negocio: no subir zonas huérfanas)
ACTIVE_TMS_PEDIDOS = set()
_LAST_TR_SYNC = 0.0

async def _sync_active_tms_pedidos(force: bool = False):
    """
    Sincroniza los pedidos confirmados en TMS o Consolidado directamente desde Supabase.
    Evita bloqueos en el procesamiento de Zonas si TMS/Consolidado fue cargado vía Web o API externa.
    """
    global ACTIVE_TMS_PEDIDOS, _LAST_TR_SYNC
    now_mono = time.monotonic()
    if not force and ACTIVE_TMS_PEDIDOS and (now_mono - _LAST_TR_SYNC) < 300.0:
        return
    try:
        from backend.http_client import get_http_client
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/pedidos_consulta"
        params = {
            "select": "pedido",
            "or": "(fecha_descarga_tms.not.is.null,cargador.not.is.null,matricula_tms.not.is.null,archivo_origen.ilike.*CONSOLIDADO*,origen_hoja.ilike.*CONSOLIDADO*)",
            "order": "pedido.desc",
        }
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        pedidos_db = set()
        for page in range(30):
            start = page * 1000
            end = start + 999
            resp = await client.get(url, headers={**headers, "Range": f"{start}-{end}"}, params=params, timeout=15.0)
            if resp.status_code in (200, 206):
                rows = resp.json()
                if not rows:
                    break
                for item in rows:
                    if item.get("pedido"):
                        pedidos_db.add(str(item["pedido"]).strip().lstrip("0"))
                if len(rows) < 1000:
                    break
            else:
                break
        pedidos_db.discard("")
        if pedidos_db:
            ACTIVE_TMS_PEDIDOS.update(pedidos_db)
            _LAST_TR_SYNC = now_mono
            print(f"[ETL Sync] Sincronizados {len(ACTIVE_TMS_PEDIDOS)} pedidos activos de TMS/Consolidado desde base de datos.")
    except Exception as e:
        print(f"[ETL Sync] Advertencia sincronizando pedidos de transporte desde BD: {e}")

# ─── 1. PROCESAMIENTO EN MEMORIA RAM (SHAREPOINT CLOUD) ───────────────────────
async def process_cloud_file_task(
    name: str,
    strategy,
    pattern: str,
    sp_files: list,
    sp_client: Any,
    queue: asyncio.Queue
):
    """
    Busca el archivo que coincida con el patrón en SharePoint, comprueba si cambió
    y lo procesa 100% en la memoria RAM (sin escribir en disco).
    Aplica la regla estricta: si el pedido no existe en el archivo de transporte, no se sube.
    """
    global ACTIVE_TMS_PEDIDOS
    candidates = [
        f for f in sp_files 
        if fnmatch.fnmatch(f.get("Name", "").upper(), pattern.upper())
    ]

    if not candidates:
        print(f"[{name}] No se encontró ningún archivo que coincida con el patrón: {pattern}")
        return

    # Procesar todos los archivos que coincidan y hayan cambiado (ej: ayer actualizado y hoy)
    for matching_file in candidates:
        fname = matching_file.get("Name", "")
        mod_time = matching_file.get("TimeLastModified") or matching_file.get("Length")
        file_signature = f"{fname}_{mod_time}_{matching_file.get('Length', 0)}"

        # Si este archivo específico ya fue procesado con esta firma, omitir
        if FILE_MOD_TIMES.get(fname) == file_signature:
            continue

        print(f"[{name}] [RAM] Detectado archivo actualizado en la nube: {fname} (Modificado: {mod_time}, Tamaño: {matching_file.get('Length')} bytes)")

        # Descarga directa a bytes en memoria RAM
        file_bytes = await sp_client.fetch_file_bytes(fname)
        if not file_bytes:
            continue

        try:
            loop = asyncio.get_running_loop()
            df = await loop.run_in_executor(None, strategy.extraer_datos, file_bytes, fname)
            
            if df is not None and df.height > 0:
                # Normalizar pedido (quitar ceros a la izquierda para emparejar formatos)
                df = df.with_columns(
                    pl.col("pedido").cast(pl.Utf8).str.strip_chars().str.strip_chars_start("0").alias("pedido")
                ).filter(pl.col("pedido").is_not_null() & (pl.col("pedido") != ""))

                if name == "TMS":
                    # Guardar copia física en la carpeta dedicada del servidor
                    try:
                        target_dir = getattr(config, "TMS_SAVE_DIR", os.path.join(config.PROJECT_ROOT, "downloads_tms"))
                        os.makedirs(target_dir, exist_ok=True)
                        target_path = os.path.join(target_dir, fname)
                        with open(target_path, "wb") as f:
                            f.write(file_bytes)
                        print(f"[TMS] Archivo guardado localmente en servidor: '{target_path}'")
                    except Exception as e:
                        print(f"[TMS] Advertencia al guardar copia local: {e}")

                    # Registrar pedidos que tienen transporte asignado
                    pedidos_tr = set(df["pedido"].to_list())
                    ACTIVE_TMS_PEDIDOS.update(pedidos_tr)
                    print(f"[TMS] Registrados {len(ACTIVE_TMS_PEDIDOS)} pedidos con transporte activo.")
                else:
                    # REGLA ESTRICTA: Si el pedido no existe en transporte, no se sube (excepto CLIENTE_B)
                    if not ACTIVE_TMS_PEDIDOS:
                        await _sync_active_tms_pedidos()
                    if ACTIVE_TMS_PEDIDOS:
                        total_orig = df.height
                        cond_valida = pl.col("pedido").is_in(ACTIVE_TMS_PEDIDOS)
                        if "cliente" in df.columns:
                            cond_valida = cond_valida | pl.col("cliente").cast(pl.Utf8).str.to_uppercase().str.contains("CLIENTE_B")
                        df = df.filter(cond_valida)
                        print(f"[{name}] Filtro Transporte: {total_orig} volúmenes -> {df.height} pedidos coincidentes con TMS.")
                    else:
                        print(f"[{name}] TMS aún no ha cargado. Omitiendo volúmenes sin transporte.")
                        df = pl.DataFrame()

                if df.height > 0:
                    excel_meta = extraer_metadatos_excel(file_bytes=file_bytes)
                    meta_origen = {
                        "origen": "tms" if name == "TMS" else "zona_excel",
                        "archivo": fname,
                        "zona": "" if name == "TMS" else name,
                        **excel_meta,
                    }
                    await queue.put((name, df, meta_origen))
                    FILE_MOD_TIMES[fname] = file_signature
                    print(f"[{name}] {df.height} registros procesados en RAM y en cola de inserción.")
                else:
                    print(f"[{name}] Omitido: Ningún pedido cumplía con asignación de transporte.")
            else:
                print(f"[{name}] El archivo '{fname}' no contenía registros válidos.")
        except Exception as e:
            print(f"[{name}] Error procesando archivo '{fname}' en RAM: {e}")

# ─── 2. PROCESAMIENTO LOCAL (RESPALDO / LOCAL MODE) ───────────────────────────
async def process_local_file_task(name: str, strategy, pattern: str, queue: asyncio.Queue, target_dir: Optional[str] = None):
    """Procesa archivos desde la carpeta local cuando SYNC_SOURCE=LOCAL."""
    base_dir = target_dir or config.ONEDRIVE_LOCAL_PATH
    file_path = utils.find_latest_file(pattern, base_dir)
    if not file_path:
        if name not in _MISSING_LOGGED:
            print(f"[{name}] Sin archivo coincidente ('{pattern}') en '{base_dir}' ni carpetas alternativas.")
            _MISSING_LOGGED.add(name)
        return
    _MISSING_LOGGED.discard(name)

    try:
        file_sig = (os.path.getmtime(file_path), os.path.getsize(file_path))
    except OSError:
        return
    if file_sig[1] <= 0 or FILE_MOD_TIMES.get(file_path) == file_sig:
        return

    # Guard de estabilidad (multi-equipo Samba): esperar 1s y verificar que la copia haya terminado
    await asyncio.sleep(1.0)
    try:
        file_sig_after = (os.path.getmtime(file_path), os.path.getsize(file_path))
    except OSError:
        return
    if file_sig_after != file_sig:
        print(f"[{name}] Archivo '{os.path.basename(file_path)}' aún en transferencia por red; esperando siguiente ciclo.")
        return

    print(f"[{name}] Detectado cambio local: {os.path.basename(file_path)} en '{os.path.dirname(file_path)}'")
    try:
        loop = asyncio.get_running_loop()
        df = await loop.run_in_executor(None, strategy.extraer_datos, file_path)
        if df is not None and df.height > 0:
            if "pedido" in df.columns:
                df = df.with_columns(
                    pl.col("pedido").cast(pl.Utf8).str.strip_chars().str.strip_chars_start("0").alias("pedido")
                ).filter(pl.col("pedido").is_not_null() & (pl.col("pedido") != ""))

            if name == "TMS":
                pedidos_tr = set(df["pedido"].to_list())
                ACTIVE_TMS_PEDIDOS.update(pedidos_tr)
                print(f"[TMS] Registrados {len(ACTIVE_TMS_PEDIDOS)} pedidos con transporte activo (local).")
            elif name == "Consolidado":
                # El Consolidado trae pedidos preaprobados (hoy y nuevos); nutrimos ACTIVE_TMS_PEDIDOS con todos.
                pedidos_cons = [str(r["pedido"]).strip() for r in df.to_dicts() if r.get("pedido")]
                ACTIVE_TMS_PEDIDOS.update(pedidos_cons)
                print(f"[Consolidado] {df.height} pedidos leídos automáticamente ({len(getattr(strategy, 'eventos_historicos', []))} eventos históricos).")
            else:
                # REGLA ESTRICTA CLIENTE_A: Si el pedido no existe en TMS/Consolidado, no se sube (excepto CLIENTE_B)
                await _sync_active_tms_pedidos()
                if ACTIVE_TMS_PEDIDOS:
                    total_orig = df.height
                    cond_valida = pl.col("pedido").is_in(ACTIVE_TMS_PEDIDOS)
                    if "cliente" in df.columns:
                        cond_valida = cond_valida | pl.col("cliente").cast(pl.Utf8).str.to_uppercase().str.contains("CLIENTE_B")
                    df = df.filter(cond_valida)
                    print(f"[{name}] Filtro Transporte Local: {total_orig} volúmenes -> {df.height} pedidos coincidentes con TMS.")
                else:
                    # En modo local, si TMS aún no se ha sincronizado, se respeta la regla estricta: NO se suben zonas
                    print(f"[{name}] [Modo Local] TMS no disponible en memoria ni BD. Omitiendo {df.height} pedidos de Zona por gobernanza.")
                    df = pl.DataFrame()

            if df.height > 0:
                excel_meta = extraer_metadatos_excel(file_path=file_path)
                meta_origen = {
                    "origen": "consolidado" if name == "Consolidado" else ("tms" if name == "TMS" else "zona_excel"),
                    "archivo": os.path.basename(file_path),
                    "zona": "" if name in ("TMS", "Consolidado") else name,
                    **excel_meta,
                }
                if name == "Consolidado":
                    meta_origen["__modo_consolidado"] = config.CONSOLIDADO_SYNC_MODE
                    meta_origen["__emitir_sse"] = False
                    meta_origen["__eventos_historicos"] = getattr(strategy, "eventos_historicos", [])
                await queue.put((name, df, meta_origen))
                FILE_MOD_TIMES[file_path] = file_sig
                print(f"[{name}] OK: {df.height} registros procesados de '{os.path.basename(file_path)}' y puestos en cola.")
            else:
                print(f"[{name}] Omitido: El archivo no contenía pedidos válidos.")
        else:
            print(f"[{name}] Advertencia: Archivo '{os.path.basename(file_path)}' leído pero sin registros.")
    except Exception as e:
        print(f"[{name}] Error procesando archivo local '{file_path}': {e}")

# ─── 3. MERCADOS IBERICOSIDOR DE BASE DE DATOS (BATCH UPSERT EN SUPABASE) ────────────────
async def db_consumer(queue: asyncio.Queue):
    """
    Mercados Ibéricosidor asíncrono que toma lotes de la memoria y los inserta en Supabase.
    """
    print("[Consumer] Iniciando consumidor de base de datos...")
    while True:
        try:
            item = await queue.get()
            if len(item) == 3:
                name, df, meta_origen = item
            else:
                name, df = item
                meta_origen = {"origen": "tms" if name == "TMS" else "zona_excel", "zona": "" if name == "TMS" else name}
            print(f"[Consumer] Procesando lote de {name} ({df.height} registros)...")
            records = df.to_dicts()
            modo_consolidado = meta_origen.pop("__modo_consolidado", "completo")
            emitir_sse = meta_origen.pop("__emitir_sse", True)
            eventos_hist = meta_origen.pop("__eventos_historicos", None)
            stats = await utils.upsert_pedidos_to_supabase(
                records,
                meta_origen=meta_origen,
                modo_consolidado=modo_consolidado,
                emitir_sse=emitir_sse,
                eventos_historicos=eventos_hist,
            )
            try:
                from backend.facades.buscador_facade import SEARCH_CACHE
                from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
                SEARCH_CACHE.clear()
                limpiar_raw_pedidos_cache()
            except Exception:
                pass
            if stats.get("insertados", 0) > 0 or stats.get("actualizados", 0) > 0:
                backend_url = (os.getenv("FASTAPI_URL") or os.getenv("BACKEND_URL") or "").strip().rstrip("/")
                internal_key = os.getenv("INTERNAL_API_KEY", "").strip()
                if backend_url and internal_key:
                    try:
                        from backend.http_client import get_http_client
                        client = get_http_client()
                        await client.post(
                            f"{backend_url}/api/ingest/cache-invalidate",
                            headers={"X-Internal-API-Key": internal_key},
                            json={
                                "insertados": stats.get("insertados", 0),
                                "actualizados": stats.get("actualizados", 0),
                                "archivo": meta_origen.get("archivo", ""),
                                "origen": meta_origen.get("origen", ""),
                            },
                            timeout=5.0,
                        )
                    except Exception:
                        pass
            queue.task_done()
        except asyncio.CancelledError:
            break
        except Exception as e:
            print(f"[Consumer] Error en consumidor: {e}")

# ─── 4. BUCLE PRINCIPAL DE MONITOREO Y SINCRONIZACIÓN ─────────────────────────
async def main():
    imap_active = (config.SYNC_SOURCE == "IMAP") or bool(getattr(config, "IMAP_INGEST_ENABLED", False))
    print("=============================================================")
    print("  INICIANDO MOTOR DE INGESTA CONTINUA (ETL)")
    if config.SYNC_SOURCE == "IMAP":
        print(f"  Buzón IMAP: {config.IMAP_HOST or '(sin configurar)'} / {config.IMAP_FOLDER}")
        print(f"  Modo: IMAP (Power Automate -> Correo -> RAM · acción post: {config.IMAP_POST_ACTION})")
    elif config.SYNC_SOURCE == "CLOUD":
        print(f"  SharePoint URL: {config.SHAREPOINT_LINK_URL[:50]}...")
        print("  Modo: CLOUD (Procesamiento en RAM sin tocar disco)")
    else:
        print(f"  Carpeta Local Vigilada: {config.ONEDRIVE_LOCAL_PATH}")
        if imap_active:
            print(f"  Modo: LOCAL + IMAP híbrido (Buzón: {config.IMAP_HOST or '(sin configurar)'})")
        else:
            print("  Modo: LOCAL (Archivos en disco del servidor)")
    print("=============================================================")

    queue = asyncio.Queue()
    consumer_task = asyncio.create_task(db_consumer(queue))

    # Clientes dedicados con sesión autorizada para TMS y Zonas
    # sp_client_tr = SharePointGuestClient(share_url=config.SHAREPOINT_TRANSPORTE_URL)  # Eliminado
    # sp_client_zonas = SharePointGuestClient(share_url=config.SHAREPOINT_ZONAS_URL)  # Eliminado

    sp_client_tr = None
    sp_client_zonas = None

    estrategias_zonas = {
        name: (ZoneExcelStrategy(name), cfg["pattern"])
        for name, cfg in config.ZONES_CONFIG.items()
    }
    
    estrategia_tms = (
        TmsExcelStrategy(),
        config.TMS_FILE_CONFIG["pattern"]
    )

    try:
        while True:
            if imap_active:
                await poll_imap_inbox_once()

            if config.SYNC_SOURCE == "CLOUD":
                if sp_client_tr is None or sp_client_zonas is None:
                    print("[ETL] Modo CLOUD deshabilitado: cambiando ciclo actual a lectura en carpeta local.")
                else:
                    strategy_tr, pattern_tr = estrategia_tms
                    sp_files_tr = await sp_client_tr.list_files()
                    await process_cloud_file_task("TMS", strategy_tr, pattern_tr, sp_files_tr, sp_client_tr, queue)

                    now = datetime.now()
                    meses_map = {
                        1: "ENERO", 2: "FEBRERO", 3: "MARZO", 4: "ABRIL",
                        5: "MAYO", 6: "JUNIO", 7: "JULIO", 8: "AGOSTO",
                        9: "SEPTIEMBRE", 10: "OCTUBRE", 11: "NOVIEMBRE", 12: "DICIEMBRE"
                    }
                    mes_actual = meses_map.get(now.month, "OCTUBRE")
                    prev_month = 12 if now.month == 1 else now.month - 1
                    prev_year = now.year - 1 if now.month == 1 else now.year
                    mes_anterior = meses_map.get(prev_month, "SEPTIEMBRE")
                    carpetas_zonas = list(dict.fromkeys([
                        f"DRIVE {mes_actual} {now.year}",
                        f"DRIVE {mes_anterior} {prev_year}"
                    ]))

                    for carpeta in carpetas_zonas:
                        sp_client_zonas.folder_server_url = f"/sites/ORDERFLOW-OPS/Documentos compartidos/General/{carpeta}"
                        sp_files_zonas = await sp_client_zonas.list_files()
                        if sp_files_zonas:
                            tasks = []
                            for name, (strategy, pattern) in estrategias_zonas.items():
                                tasks.append(process_cloud_file_task(name, strategy, pattern, sp_files_zonas, sp_client_zonas, queue))
                            if tasks:
                                await asyncio.gather(*tasks)

            if config.SYNC_SOURCE not in ("CLOUD", "IMAP") or (config.SYNC_SOURCE == "CLOUD" and sp_client_tr is None):
                strategy_tr, pattern_tr = estrategia_tms
                tr_target_dir = (
                    config.get_tms_local_path()
                    if hasattr(config, "get_tms_local_path")
                    else config.TMS_LOCAL_PATH
                )
                await process_local_file_task("TMS", strategy_tr, pattern_tr, queue, target_dir=tr_target_dir)

                if ConsolidadoExcelStrategy is not None:
                    await process_local_file_task(
                        "Consolidado",
                        ConsolidadoExcelStrategy(),
                        config.CONSOLIDADO_FILE_CONFIG["pattern"],
                        queue,
                        target_dir=config.CONSOLIDADO_LOCAL_PATH,
                    )

                tasks = []
                for name, (strategy, pattern) in estrategias_zonas.items():
                    tasks.append(process_local_file_task(name, strategy, pattern, queue, target_dir=config.ONEDRIVE_LOCAL_PATH))
                if tasks:
                    await asyncio.gather(*tasks)
            
            print(f"[ETL] Esperando {config.WATCH_INTERVAL_SECONDS} segundos para la siguiente ronda...")
            await asyncio.sleep(config.WATCH_INTERVAL_SECONDS)
            
    except KeyboardInterrupt:
        print("[ETL] Interrupción por teclado detectada. Saliendo...")
    finally:
        if config.SYNC_SOURCE == "CLOUD":
            if sp_client_tr is not None:
                await sp_client_tr.close()
            if sp_client_zonas is not None:
                await sp_client_zonas.close()
        consumer_task.cancel()
        await asyncio.gather(consumer_task, return_exceptions=True)
        print("[ETL] Pipeline cerrado correctamente.")

if __name__ == "__main__":
    asyncio.run(main())
