# ==============================================================================
# ROUTER: /api/ingest  — Endpoint de ingesta para Power Automate y worker local
# Recibe archivos Excel (TMS o Zonas) y los procesa con las estrategias ETL
# ==============================================================================

import logging
import os
import io
import re
import json
import secrets
import fnmatch
import asyncio
import polars as pl

from fastapi import APIRouter, UploadFile, File, Header, HTTPException, Form
from fastapi.responses import JSONResponse
from typing import Optional, List, Dict, Any

from etl.strategies.tms_excel import TmsExcelStrategy
from etl.strategies.zone_excel import ZoneExcelStrategy
from etl import utils, config
from etl.pedido_utils import normalizar_hora_excel
from backend.dependencies.auth import obtener_info_usuario
from backend.http_client import get_http_client
from backend.services.zonas_service import resolver_zona_pedido
from backend.services.cambios_service import (
    extraer_metadatos_excel,
    detectar_cambios_pedido,
    construir_resumen_cambios,
    registrar_cambios_lote,
    merge_pedido_existente,
    insertar_eventos_historicos_dedup,
    sanitizar_registro_pedidos_consulta,
    post_upsert_pedidos_resiliente,
)
from backend.events import broadcast_chat_event
from backend.repositories.pedido_repo import PedidoRepository
from backend.services.excel_reverse_sync_service import programar_sync_inversa_pedido
from backend.services.gobernanza_datos_service import evaluar_merge_transporte_zona

PATRON_PEDIDO_VALIDO = r"^[23][0-9]{6,8}$"


def normalizar_pedido(valor: Any) -> str:
    """Quita espacios, ceros a la izquierda ('0028043523' -> '28043523') y el sufijo '.0' de Excel."""
    if valor is None:
        return ""
    s = str(valor).strip()
    s = re.sub(r"\.0+$", "", s)
    s = s.lstrip("0")
    return s


def expr_normalizar_pedido(col: str = "pedido") -> pl.Expr:
    return (
        pl.col(col)
        .cast(pl.Utf8, strict=False)
        .str.strip_chars()
        .str.replace(r"\.0+$", "")
        .str.strip_chars_start("0")
        .alias(col)
    )


router = APIRouter(prefix="/api/ingest", tags=["ingest"])
MAX_INGEST_BYTES = int(os.getenv("MAX_INGEST_BYTES", str(30 * 1024 * 1024)))


# ─── Autenticación de la ingesta (Power Automate, gateway y usuarios web) ─────
async def _check_api_key(
    x_api_key: Optional[str],
    x_internal_api_key: Optional[str],
    authorization: Optional[str],
):
    """
    Autoriza la ingesta únicamente si:
      1. La cabecera X-API-Key / X-Internal-API-Key coincide EXACTAMENTE con INTERNAL_API_KEY (.env), o
      2. El Bearer corresponde a una sesión válida con rol 'administrator'.
    Nunca se aceptan palabras fijas ni cadenas arbitrarias.
    """
    configured_key = os.getenv("INTERNAL_API_KEY", "").strip()
    for candidate in (x_api_key, x_internal_api_key):
        clean = (candidate or "").strip()
        if configured_key and clean and secrets.compare_digest(clean, configured_key):
            return

    if authorization and authorization.startswith("Bearer "):
        # Lanza HTTPException 401/403 si la sesión no es válida
        user_info = await obtener_info_usuario(authorization=authorization, x_internal_api_key=None)
        if user_info.get("role") != "administrator":
            raise HTTPException(
                status_code=403,
                detail="Acceso denegado: solo los administradores pueden ejecutar ingestas o sincronizaciones manuales.",
            )
        return

    raise HTTPException(status_code=401, detail="Clave de autorización o API interna inválida o ausente.")


def _detect_file_type(filename: str) -> str:
    """
    Detecta automáticamente si el archivo es TMS, Consolidado/Tablas Hermanas o una Zona
    basándose en el nombre del archivo.
    """
    fname_upper = filename.upper()
    if (
        "CONSOLIDADO" in fname_upper
        or "CONTRASTAC" in fname_upper
        or "TABLAS_HERMANAS" in fname_upper
        or "TABLAS HERMANAS" in fname_upper
        or "ESTADO_ACTUAL" in fname_upper
        or "ESTADO ACTUAL" in fname_upper
        or "BITACORA" in fname_upper
    ):
        return "consolidado"
    if fnmatch.fnmatch(fname_upper, "*TRANSPOR*") or "ASIGNADO" in fname_upper:
        return "tms"
    for zone_name, zone_cfg in config.ZONES_CONFIG.items():
        pattern = zone_cfg.get("pattern", "").upper().strip("*")
        if pattern and pattern in fname_upper:
            return f"zona:{zone_name}"
    return "desconocido"


ALLOWED_INGEST_EXTENSIONS = {".xlsx", ".xls", ".xlsb", ".csv"}
MAX_INGEST_BYTES = 25 * 1024 * 1024  # 25 MB


def _sanitize_ingest_filename(filename: str) -> str:
    """Devuelve solo el nombre base seguro del archivo sin secuencias de ruta."""
    from pathlib import Path
    raw = str(filename or "archivo.xlsx").replace("\\", "/")
    safe_name = Path(raw).name.strip()
    if not safe_name or safe_name in (".", ".."):
        safe_name = "archivo.xlsx"
    return safe_name


def _guardar_archivo_tms(file_bytes: bytes, filename: str):
    """
    Guarda una copia física segura del archivo TMS en la carpeta dedicada del servidor.
    Previene Path Traversal validando nombre base, extensión permitida y contención en target_dir.
    """
    try:
        from pathlib import Path
        from etl import config as etl_cfg
        safe_name = _sanitize_ingest_filename(filename)
        ext = Path(safe_name).suffix.lower()
        if ext not in ALLOWED_INGEST_EXTENSIONS:
            print(f"[Ingest] Extensión no permitida para copia física: '{safe_name}'")
            return
        target_dir = Path(
            getattr(etl_cfg, "TMS_SAVE_DIR", os.path.join(etl_cfg.PROJECT_ROOT, "downloads_tms"))
        ).resolve()
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = (target_dir / safe_name).resolve()
        if not target_path.is_relative_to(target_dir):
            print(f"[Ingest] Bloqueado intento de path traversal: '{filename}'")
            return
        target_path.write_bytes(file_bytes)
        print(f"[Ingest] Archivo TMS guardado exitosamente en servidor: '{target_path}'")
        # Rotación automática: conservar como máximo las 3 copias más recientes para no acumular archivos en disco
        try:
            saved_files = sorted(
                (p for p in target_dir.iterdir() if p.is_file() and p.suffix.lower() in ALLOWED_INGEST_EXTENSIONS),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            for old_file in saved_files[3:]:
                try:
                    old_file.unlink()
                except OSError:
                    pass
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/ingest.py:174] Error no bloqueante: %s", type(_exc).__name__)
    except Exception as e:
        print(f"[Ingest] Advertencia: No se pudo guardar copia de TMS en disco: {e}")


def _extraer_y_upsert(file_bytes: bytes, filename: str, file_type: str):
    """
    Ejecuta la estrategia ETL correspondiente sobre los bytes del archivo
    y devuelve el DataFrame resultante junto con las advertencias de auditoría temporal.
    """
    if file_type == "consolidado" or file_type.startswith("consolidado:"):
        from etl.strategies.consolidado_excel import ConsolidadoExcelStrategy
        strategy = ConsolidadoExcelStrategy()
        try:
            df = strategy.extraer_datos(file_bytes, filename)
        except Exception as e:
            return None, [], f"Error procesando Consolidado '{filename}': {e}", []
        advertencias = getattr(strategy, "advertencias", [])
        eventos_hist = getattr(strategy, "eventos_historicos", [])
        if df is None or df.height == 0:
            return None, advertencias, f"El archivo '{filename}' no contiene registros válidos de Consolidado.", []
        return df, advertencias, None, eventos_hist

    if file_type == "tms":
        strategy = TmsExcelStrategy()
    elif file_type.startswith("zona:"):
        zone_name = file_type.split(":", 1)[1]
        strategy = ZoneExcelStrategy(zone_name)
    else:
        return None, [], f"Tipo de archivo no reconocido para: {filename}", []

    try:
        df = strategy.extraer_datos(file_bytes, filename)
    except Exception as e:
        return None, [], f"Error procesando Excel '{filename}': {e}", []

    advertencias = getattr(strategy, "advertencias", [])

    if df is None or df.height == 0:
        return None, advertencias, f"El archivo '{filename}' no contiene registros válidos.", []

    # Normalizar pedido (quita espacios, '.0' y ceros a la izquierda) y exigir formato válido (7-9 dígitos empezando por 2)
    df = df.with_columns(
        expr_normalizar_pedido("pedido")
    ).filter(pl.col("pedido").is_not_null() & pl.col("pedido").str.contains(PATRON_PEDIDO_VALIDO))

    if df.height == 0:
        return None, advertencias, f"El archivo '{filename}' no contiene pedidos válidos tras normalizar.", []

    # Limpieza adicional garantizada en backend (independiente de la versión de /app/etl en el contenedor)
    limpieza_cols = ["referencia", "telefono", "ajeno", "conductor", "remolque", "matricula", "alias", "hora_entrega_drive"]
    for lc in limpieza_cols:
        if lc in df.columns:
            df = df.with_columns([
                pl.when(
                    pl.col(lc).cast(pl.Utf8, strict=False).str.to_uppercase().str.strip_chars().is_in([
                        "SIN DATOS", "SIN HORA", "SIN REFERENCIA", "SIN INFORMACIÓN", "SIN INFO", "SIN TELEFONO", "SIN TELÉFONO", "-", ""
                    ])
                )
                .then(None)
                .otherwise(pl.col(lc).cast(pl.Utf8, strict=False).str.strip_chars())
                .alias(lc)
            ])

    if "telefono" in df.columns:
        df = df.with_columns([
            pl.col("telefono").cast(pl.Utf8, strict=False).str.replace(r"\.0+$", "").alias("telefono")
        ])

    for col_upper in ("remolque", "matricula"):
        if col_upper in df.columns:
            df = df.with_columns([pl.col(col_upper).str.to_uppercase().alias(col_upper)])

    for tc in ("hora_entrega_drive", "periodo_descarga_tms"):
        if tc in df.columns:
            df = df.with_columns([
                pl.col(tc)
                .cast(pl.Utf8, strict=False)
                .map_elements(normalizar_hora_excel, return_dtype=pl.Utf8)
                .alias(tc)
            ])

    if "fecha_entrega_drive" in df.columns:
        df = df.with_columns([
            pl.col("fecha_entrega_drive").alias("fecha_drive"),
            pl.col("fecha_entrega_drive").alias("fecha_base"),
        ])
    elif "fecha_descarga_tms" in df.columns and "fecha_base" not in df.columns:
        df = df.with_columns([
            pl.col("fecha_descarga_tms").alias("fecha_base"),
        ])

    return df, advertencias, None, []


async def _fetch_existing_pedidos(pedido_ids: List[str], client, headers: dict) -> Dict[str, Dict[str, Any]]:
    existing_map: Dict[str, Dict[str, Any]] = {}
    chunk_size = 100
    for i in range(0, len(pedido_ids), chunk_size):
        chunk = pedido_ids[i:i + chunk_size]
        ids_str = ",".join(f'"{p}"' for p in chunk)
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/pedidos_consulta?pedido=in.({ids_str})"
        try:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                for item in resp.json():
                    ped = normalizar_pedido(item.get("pedido"))
                    if ped:
                        existing_map[ped] = item
        except Exception as e:
            print(f"[Ingest/Supabase] Advertencia consultando pedidos existentes: {e}")
    return existing_map


async def _upsert_pedidos_directo(
    records: List[Dict[str, Any]],
    meta_origen: Optional[Dict[str, Any]] = None,
    modo_consolidado: str = "completo",
    emitir_sse: bool = True,
    eventos_historicos: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    UPSERT aditivo directo en Supabase con retorno garantizado de métricas
    (insertados, actualizados, omitidos, cambios_detectados, historial_importado) y registro de cambios.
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

    batch_size = min(getattr(config, "BATCH_SIZE", 500), 500)
    client = get_http_client()
    origen_actual = str((meta_origen or {}).get("origen") or "").strip().lower()
    es_origen_enriquecimiento = origen_actual != "consolidado"
    try:
        max_reverse_sync_lote = max(0, int(os.getenv("EXCEL_REVERSE_SYNC_MAX_ZONE_BATCH", "25").strip() or "25"))
    except ValueError:
        max_reverse_sync_lote = 25
    reverse_sync_programados = 0
    from datetime import date as _date_cls, timedelta as _td_cls
    fecha_corte_reciente = (_date_cls.today() - _td_cls(days=7)).isoformat()

    for i in range(0, len(records), batch_size):
        batch = records[i:i + batch_size]

        seen_pedidos: Dict[Any, Dict[str, Any]] = {}
        for r in batch:
            ped = normalizar_pedido(r.get("pedido"))
            if ped:
                r["pedido"] = ped
                seen_pedidos[ped] = r
            else:
                seen_pedidos[id(r)] = r
        dedup_batch = list(seen_pedidos.values())

        pedido_ids = [str(r["pedido"]).strip() for r in dedup_batch if r.get("pedido")]
        existing_map = await _fetch_existing_pedidos(pedido_ids, client, headers)

        merged_batch = []
        cambios_batch = []
        conflictos_zona_batch = []
        reverse_sync_candidates = []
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
                # El pedido ya existe: solo enriquecer si el existente en BD o el entrante es valido segun gobernanza TMS
                es_valido_existente = PedidoRepository._es_pedido_valido_gobernanza(existing_map[ped])
                es_valido_nuevo = PedidoRepository._es_pedido_valido_gobernanza(r)
                if not es_valido_existente and not es_valido_nuevo:
                    resultado["omitidos"] += 1
                    if len(resultado["detalle_omitidos"]) < 50:
                        resultado["detalle_omitidos"].append({
                            "pedido": ped,
                            "motivo": "Rechazado por gobernanza: Si no está en TMS no se permite su carga"
                        })
                    continue

                r_para_merge = r
                if origen_actual == "zona_excel":
                    r_para_merge, conflictos_ped = evaluar_merge_transporte_zona(
                        ped,
                        existing_map[ped],
                        r,
                        meta_origen=meta_origen,
                    )
                    if conflictos_ped:
                        conflictos_zona_batch.extend(conflictos_ped)

                merged, debe_actualizar = merge_pedido_existente(existing_map[ped], r_para_merge, modo_consolidado=modo_consolidado)
                if debe_actualizar:
                    batch_actualizados += 1
                else:
                    continue
            else:
                # PEDIDO NUEVO: REGLA ESTRICTA DE GOBERNANZA TMS
                # Si el pedido no proviene de TMS (o no es excepcion autorizada CLIENTE_B/Manual), NO SE INSERTA
                if not PedidoRepository._es_pedido_valido_gobernanza(r):
                    resultado["omitidos"] += 1
                    if len(resultado["detalle_omitidos"]) < 50:
                        resultado["detalle_omitidos"].append({
                            "pedido": ped,
                            "motivo": "Rechazado por gobernanza: Si no está en TMS no se permite su carga"
                        })
                    continue

                merged = {}
                for k, v in r.items():
                    if v is not None:
                        merged[k] = v.isoformat() if hasattr(v, "isoformat") else v
                    else:
                        merged[k] = None
                merged["creado_en"] = "now()"
                batch_nuevos += 1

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
                    if es_origen_enriquecimiento and max_reverse_sync_lote > 0:
                        f_ped_iso = str(
                            merged.get("fecha_descarga_tms")
                            or merged.get("fecha_entrega_drive")
                            or merged.get("fecha_base")
                            or ""
                        )[:10]
                        if not f_ped_iso or f_ped_iso >= fecha_corte_reciente:
                            reverse_sync_candidates.append(dict(merged))

            merged_batch.append(merged)

        if conflictos_zona_batch:
            eventos_conflicto = []
            for cf in conflictos_zona_batch:
                eventos_conflicto.append({
                    "pedido": cf["pedido"],
                    "tipo_evento": "CONFLICTO_DATO_ZONA",
                    "identificado": f"Excel Zona {cf.get('zona') or ''} · {cf.get('archivo') or ''}".strip(" ·"),
                    "accion_realizada": (
                        f"Propuesta de Zona en {cf['label']}: {cf['valor_zona']} "
                        f"(se mantiene protegido: {cf['valor_actual']})"
                    ),
                    "resultado": json.dumps(cf, ensure_ascii=False),
                    "gestor": cf.get("autor_zona") or "Zona Excel",
                })
            try:
                await insertar_eventos_historicos_dedup(eventos_conflicto, client=client, headers=headers)
            except Exception as e_cf:
                print(f"[Ingest/Gobernanza] Advertencia guardando conflicto en historial: {e_cf}")
            if emitir_sse:
                for cf in conflictos_zona_batch:
                    await broadcast_chat_event("zona_conflict_detected", cf)

        if not merged_batch:
            continue

        all_keys = set().union(*(rec.keys() for rec in merged_batch))
        all_keys.discard("id")
        for rec in merged_batch:
            for k in all_keys:
                if k not in rec:
                    rec[k] = None

        try:
            response = await post_upsert_pedidos_resiliente(client, url, headers, merged_batch)
            if response.status_code in [200, 201]:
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
                if reverse_sync_candidates and reverse_sync_programados < max_reverse_sync_lote:
                    disponibles = max_reverse_sync_lote - reverse_sync_programados
                    for rec_sync in reverse_sync_candidates[:disponibles]:
                        programar_sync_inversa_pedido(
                            rec_sync,
                            canal_hint="Contrastación TMS",
                        )
                        reverse_sync_programados += 1
            else:
                err_txt = f"HTTP {response.status_code}: {response.text[:300]}"
                print(f"[Ingest/Supabase] Error en batch ({err_txt})")
                resultado["errores_batch"].append(err_txt)
        except Exception as e:
            err_txt = str(e)
            print(f"[Ingest/Supabase] Error de red al realizar UPSERT: {err_txt}")
            resultado["errores_batch"].append(err_txt)

    if eventos_historicos:
        resultado["historial_importado"] = await insertar_eventos_historicos_dedup(eventos_historicos, client=client, headers=headers)

    return resultado


@router.post("/excel")
async def ingest_excel(
    file: UploadFile = File(...),
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    tipo: Optional[str] = Form(None),  # override manual: "tms" | "zona:Norte" | "consolidado"
    modo_consolidado: Optional[str] = Form("solo_huecos")  # "solo_huecos" | "completo"
):
    await _check_api_key(x_api_key, x_internal_api_key, authorization)

    filename = file.filename or "archivo.xlsx"
    file_type = tipo or _detect_file_type(filename)
    es_consolidado = file_type == "consolidado" or file_type.startswith("consolidado:")
    es_tms = file_type == "tms"

    ext_ok = (
        filename.lower().endswith(".xlsx")
        or filename.lower().endswith(".xlsb")
        or filename.lower().endswith(".xlsm")
        or ((es_consolidado or es_tms) and filename.lower().endswith(".csv"))
    )
    if not ext_ok:
        raise HTTPException(status_code=400, detail=f"Formato de archivo no soportado: {filename}. Usa .xlsx, .xlsb, .xlsm" + (" o .csv." if (es_consolidado or es_tms) else "."))

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="El archivo recibido está vacío.")
    if len(file_bytes) > MAX_INGEST_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"El archivo excede el tamaño máximo permitido ({MAX_INGEST_BYTES // (1024 * 1024)} MB).",
        )

    print(f"[Ingest] Recibido '{filename}' ({len(file_bytes)} bytes) -> tipo detectado: {file_type}")

    # Si es TMS, guardar copia física en la carpeta dedicada del servidor
    if es_tms or "transpor" in filename.lower() or "asignado" in filename.lower():
        _guardar_archivo_tms(file_bytes, filename)

    loop = asyncio.get_running_loop()
    df, advertencias, error, eventos_hist = await loop.run_in_executor(None, _extraer_y_upsert, file_bytes, filename, file_type)

    if error:
        print(f"[Ingest] Error: {error}")
        raise HTTPException(status_code=422, detail=error)

    excel_meta = extraer_metadatos_excel(file_bytes=file_bytes)
    meta_origen = {
        "origen": "consolidado" if es_consolidado else ("tms" if file_type == "tms" else "zona_excel"),
        "archivo": filename,
        "tipo": file_type,
        "zona": file_type.split(":", 1)[1] if file_type.startswith("zona:") else "",
        **excel_meta,
    }

    records = df.to_dicts()
    modo_efectivo = (modo_consolidado or "solo_huecos") if es_consolidado else "completo"
    stats = await _upsert_pedidos_directo(
        records,
        meta_origen=meta_origen,
        modo_consolidado=modo_efectivo,
        emitir_sse=not es_consolidado,
        eventos_historicos=eventos_hist if es_consolidado else None,
    )

    try:
        from backend.facades.buscador_facade import SEARCH_CACHE
        from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
        SEARCH_CACHE.clear()
        limpiar_raw_pedidos_cache(force_clear=True)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/ingest.py:597] Error no bloqueante: %s", type(_exc).__name__)

    insertados = stats.get("insertados", 0)
    actualizados = stats.get("actualizados", 0)
    omitidos = stats.get("omitidos", 0)
    cambios_detectados = stats.get("cambios_detectados", 0)
    historial_importado = stats.get("historial_importado", 0)
    detalle_omitidos = stats.get("detalle_omitidos", [])

    if insertados > 0 or actualizados > 0:
        await broadcast_chat_event("pedidos_bulk_created", {
            "count": insertados + actualizados,
            "insertados": insertados,
            "actualizados": actualizados,
            "archivo": filename,
            "origen": meta_origen["origen"],
        })

    print(f"[Ingest] OK - {df.height} registros procesados de '{filename}' (Nuevos: {insertados}, Actualizados: {actualizados}, Cambios: {cambios_detectados}, Historial: {historial_importado}, Omitidos: {omitidos}).")
    msg = (
        f"{df.height} pedidos procesados de '{filename}': {insertados} nuevos, {actualizados} actualizados"
        + (f", {historial_importado} eventos históricos importados" if historial_importado else "")
        + (f" ({cambios_detectados} con cambios)" if cambios_detectados else "")
        + f", {omitidos} omitidos."
    )
    res_content = {
        "status": "ok",
        "archivo": filename,
        "tipo": file_type,
        "registros_procesados": df.height,
        "insertados": insertados,
        "actualizados": actualizados,
        "cambios_detectados": cambios_detectados,
        "historial_importado": historial_importado,
        "omitidos": omitidos,
        "detalle_omitidos": detalle_omitidos,
        "mensaje": msg,
    }
    if advertencias:
        res_content["advertencias"] = advertencias
    return JSONResponse(content=res_content)


@router.post("/excel/base64")
async def ingest_excel_base64(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    payload: dict = None
):
    await _check_api_key(x_api_key, x_internal_api_key, authorization)

    if not payload:
        raise HTTPException(status_code=400, detail="Body JSON vacío.")

    import base64
    from pathlib import Path
    filename = _sanitize_ingest_filename(payload.get("filename", "archivo.xlsx"))
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_INGEST_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Extensión no permitida '{ext}'. Solo .xlsx, .xls, .xlsb o .csv.")
    content_b64 = payload.get("content_base64", "")
    tipo = payload.get("tipo")

    if not content_b64:
        raise HTTPException(status_code=400, detail="Campo 'content_base64' requerido.")

    try:
        file_bytes = base64.b64decode(content_b64)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Error decodificando Base64: {e}")

    if len(file_bytes) > MAX_INGEST_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el tamaño máximo permitido (25 MB).")

    file_type = tipo or _detect_file_type(filename)
    print(f"[Ingest/B64] Recibido '{filename}' ({len(file_bytes)} bytes) -> tipo: {file_type}")

    loop = asyncio.get_running_loop()
    df, advertencias, error, eventos_hist = await loop.run_in_executor(None, _extraer_y_upsert, file_bytes, filename, file_type)

    if error:
        raise HTTPException(status_code=422, detail=error)

    # Guardar copia física únicamente después de validar y parsear el archivo correctamente
    if file_type == "tms" or "transpor" in filename.lower() or "asignado" in filename.lower():
        await loop.run_in_executor(None, _guardar_archivo_tms, file_bytes, filename)

    es_consolidado = file_type == "consolidado" or file_type.startswith("consolidado:")
    modo_consolidado = payload.get("modo_consolidado", "solo_huecos") if es_consolidado else "completo"
    excel_meta = extraer_metadatos_excel(file_bytes=file_bytes)
    meta_origen = {
        "origen": "consolidado" if es_consolidado else ("tms" if file_type == "tms" else "zona_excel"),
        "archivo": filename,
        "tipo": file_type,
        "zona": file_type.split(":", 1)[1] if file_type.startswith("zona:") else "",
        **excel_meta,
    }

    records = df.to_dicts()
    stats = await _upsert_pedidos_directo(
        records,
        meta_origen=meta_origen,
        modo_consolidado=modo_consolidado,
        emitir_sse=not es_consolidado,
        eventos_historicos=eventos_hist if es_consolidado else None,
    )

    try:
        from backend.facades.buscador_facade import SEARCH_CACHE
        from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
        SEARCH_CACHE.clear()
        limpiar_raw_pedidos_cache(force_clear=True)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/ingest.py:711] Error no bloqueante: %s", type(_exc).__name__)

    insertados = stats.get("insertados", 0)
    actualizados = stats.get("actualizados", 0)
    omitidos = stats.get("omitidos", 0)
    cambios_detectados = stats.get("cambios_detectados", 0)
    detalle_omitidos = stats.get("detalle_omitidos", [])

    if insertados > 0 or actualizados > 0:
        await broadcast_chat_event("pedidos_bulk_created", {
            "count": insertados + actualizados,
            "insertados": insertados,
            "actualizados": actualizados,
            "archivo": filename,
            "origen": meta_origen["origen"],
        })

    print(f"[Ingest/B64] OK - {df.height} registros procesados de '{filename}' (Nuevos: {insertados}, Actualizados: {actualizados}, Cambios: {cambios_detectados}, Omitidos: {omitidos}).")
    res_content = {
        "status": "ok",
        "archivo": filename,
        "tipo": file_type,
        "registros_procesados": df.height,
        "insertados": insertados,
        "actualizados": actualizados,
        "cambios_detectados": cambios_detectados,
        "omitidos": omitidos,
        "detalle_omitidos": detalle_omitidos,
        "mensaje": f"{df.height} filas procesadas de '{filename}': {insertados} nuevos, {actualizados} actualizados ({cambios_detectados} con cambios), {omitidos} omitidos por gobernanza/formato."
    }
    if advertencias:
        res_content["advertencias"] = advertencias
    return JSONResponse(content=res_content)


@router.post("/sync-consolidado")
async def sync_consolidado_servidor(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    payload: Optional[dict] = None,
):
    """Reingesta inmediatamente el archivo Consolidado más reciente disponible en la carpeta del servidor."""
    await _check_api_key(x_api_key, x_internal_api_key, authorization)

    file_path = utils.find_latest_file(
        config.CONSOLIDADO_FILE_CONFIG["pattern"],
        config.CONSOLIDADO_LOCAL_PATH,
    )
    if not file_path or not os.path.isfile(file_path):
        raise HTTPException(
            status_code=404,
            detail="No se encontró ningún archivo Consolidado en la carpeta del servidor. Verifica la carpeta o sube el archivo manualmente.",
        )

    filename = os.path.basename(file_path)
    modo_consolidado = (payload or {}).get("modo_consolidado") or config.CONSOLIDADO_SYNC_MODE or "solo_huecos"

    with open(file_path, "rb") as f:
        file_bytes = f.read()

    loop = asyncio.get_running_loop()
    df, advertencias, error, eventos_hist = await loop.run_in_executor(
        None, _extraer_y_upsert, file_bytes, filename, "consolidado"
    )
    if error:
        raise HTTPException(status_code=422, detail=error)

    excel_meta = extraer_metadatos_excel(file_bytes=file_bytes)
    meta_origen = {
        "origen": "consolidado",
        "archivo": filename,
        "tipo": "consolidado",
        "zona": "",
        **excel_meta,
    }

    records = df.to_dicts()
    stats = await _upsert_pedidos_directo(
        records,
        meta_origen=meta_origen,
        modo_consolidado=modo_consolidado,
        emitir_sse=False,
        eventos_historicos=eventos_hist,
    )

    try:
        from backend.facades.buscador_facade import SEARCH_CACHE
        from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
        SEARCH_CACHE.clear()
        limpiar_raw_pedidos_cache(force_clear=True)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/ingest.py:803] Error no bloqueante: %s", type(_exc).__name__)

    insertados = stats.get("insertados", 0)
    actualizados = stats.get("actualizados", 0)
    omitidos = stats.get("omitidos", 0)
    cambios_detectados = stats.get("cambios_detectados", 0)
    historial_importado = stats.get("historial_importado", 0)
    detalle_omitidos = stats.get("detalle_omitidos", [])

    if insertados > 0 or actualizados > 0:
        await broadcast_chat_event("pedidos_bulk_created", {
            "count": insertados + actualizados,
            "insertados": insertados,
            "actualizados": actualizados,
            "archivo": filename,
            "origen": "consolidado",
        })

    msg = (
        f"{df.height} pedidos procesados de '{filename}': {insertados} nuevos, {actualizados} actualizados"
        + (f", {historial_importado} eventos históricos importados" if historial_importado else "")
        + (f" ({cambios_detectados} con cambios)" if cambios_detectados else "")
        + f", {omitidos} omitidos."
    )
    res_content = {
        "status": "ok",
        "archivo": filename,
        "tipo": "consolidado",
        "registros_procesados": df.height,
        "insertados": insertados,
        "actualizados": actualizados,
        "cambios_detectados": cambios_detectados,
        "historial_importado": historial_importado,
        "omitidos": omitidos,
        "detalle_omitidos": detalle_omitidos,
        "mensaje": msg,
    }
    if advertencias:
        res_content["advertencias"] = advertencias
    return JSONResponse(content=res_content)


@router.post("/sync-tms")
async def sync_tms_servidor(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
):
    """Reingesta inmediatamente el archivo TMS más reciente disponible en la carpeta del servidor."""
    await _check_api_key(x_api_key, x_internal_api_key, authorization)

    tr_base = (
        config.get_tms_local_path()
        if hasattr(config, "get_tms_local_path")
        else config.TMS_LOCAL_PATH
    )
    file_path = utils.find_latest_file(
        config.TMS_FILE_CONFIG["pattern"],
        tr_base,
    )
    if not file_path or not os.path.isfile(file_path):
        raise HTTPException(
            status_code=404,
            detail="No se encontró ningún archivo TMS en la carpeta del servidor. Verifica la carpeta o sube el archivo manualmente.",
        )

    filename = os.path.basename(file_path)
    with open(file_path, "rb") as f:
        file_bytes = f.read()

    loop = asyncio.get_running_loop()
    df, advertencias, error, _ = await loop.run_in_executor(
        None, _extraer_y_upsert, file_bytes, filename, "tms"
    )
    if error:
        raise HTTPException(status_code=422, detail=error)

    excel_meta = extraer_metadatos_excel(file_bytes=file_bytes)
    meta_origen = {
        "origen": "tms",
        "archivo": filename,
        "tipo": "tms",
        "zona": "",
        **excel_meta,
    }

    records = df.to_dicts()
    stats = await _upsert_pedidos_directo(
        records,
        meta_origen=meta_origen,
        modo_consolidado="completo",
        emitir_sse=True,
    )

    try:
        from backend.facades.buscador_facade import SEARCH_CACHE
        from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
        SEARCH_CACHE.clear()
        limpiar_raw_pedidos_cache(force_clear=True)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/ingest.py:903] Error no bloqueante: %s", type(_exc).__name__)

    insertados = stats.get("insertados", 0)
    actualizados = stats.get("actualizados", 0)
    omitidos = stats.get("omitidos", 0)
    cambios_detectados = stats.get("cambios_detectados", 0)
    detalle_omitidos = stats.get("detalle_omitidos", [])

    if insertados > 0 or actualizados > 0:
        await broadcast_chat_event("pedidos_bulk_created", {
            "count": insertados + actualizados,
            "insertados": insertados,
            "actualizados": actualizados,
            "archivo": filename,
            "origen": "tms",
        })

    msg = (
        f"{df.height} pedidos procesados de '{filename}': {insertados} nuevos, {actualizados} actualizados"
        + (f" ({cambios_detectados} con cambios)" if cambios_detectados else "")
        + f", {omitidos} omitidos."
    )
    res_content = {
        "status": "ok",
        "archivo": filename,
        "ruta": file_path,
        "tipo": "tms",
        "registros_procesados": df.height,
        "insertados": insertados,
        "actualizados": actualizados,
        "cambios_detectados": cambios_detectados,
        "omitidos": omitidos,
        "detalle_omitidos": detalle_omitidos,
        "mensaje": msg,
    }
    if advertencias:
        res_content["advertencias"] = advertencias
    return JSONResponse(content=res_content)


@router.post("/cache-invalidate")
async def cache_invalidate_interno(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    payload: Optional[dict] = None,
):
    """Invalida la caché de pedidos tras una ingesta en el worker ETL y notifica por SSE."""
    await _check_api_key(x_api_key, x_internal_api_key, authorization)
    try:
        from backend.facades.buscador_facade import SEARCH_CACHE
        from backend.repositories.pedido_repo import limpiar_raw_pedidos_cache
        SEARCH_CACHE.clear()
        limpiar_raw_pedidos_cache(force_clear=True)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/routers/ingest.py:958] Error no bloqueante: %s", type(_exc).__name__)
    if payload:
        insertados = payload.get("insertados", 0) or 0
        actualizados = payload.get("actualizados", 0) or 0
        if insertados + actualizados > 0:
            await broadcast_chat_event("pedidos_bulk_created", {
                "count": insertados + actualizados,
                "insertados": insertados,
                "actualizados": actualizados,
                "archivo": payload.get("archivo", ""),
                "origen": payload.get("origen", ""),
            })
    return {"status": "ok"}


@router.post("/notify-cambio")
async def notify_cambio_interno(
    x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
    x_internal_api_key: Optional[str] = Header(None, alias="X-Internal-API-Key"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    payload: dict = None
):
    """Canal interno para retransmitir alertas SSE de cambios detectados por el worker ETL."""
    await _check_api_key(x_api_key, x_internal_api_key, authorization)
    if payload:
        await broadcast_chat_event("dato_modificado", payload)
    return {"status": "ok"}
