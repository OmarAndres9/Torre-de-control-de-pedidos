# ==============================================================================
# ESTRATEGIA ETL PARA ARCHIVOS CONSOLIDADOS (CONSOLIDADO_OPERATIVO / CLIENTE_B)
# Lee .xlsx, .xlsb o .csv desde memoria RAM, normaliza las columnas oficiales
# y extrae tanto el estado más reciente de cada pedido como su historial de
# cambios/gestiones cuando un mismo pedido aparece múltiples veces.
# ==============================================================================

import io
import os
import re
import json
import unicodedata
from datetime import datetime, date, timezone, timedelta
from typing import Union, Optional, List, Dict, Any, Tuple

import polars as pl

from .base import IngestaStrategy
from etl.pedido_utils import (
    normalizar_pedido,
    normalizar_hora_excel,
    sanitizar_anio_fecha,
)
from backend.services.cambios_service import (
    CAMPOS_VIGILADOS,
    detectar_cambios_pedido,
    construir_resumen_cambios,
)

_VALORES_VACIOS = {
    "", "SIN DATOS", "SIN HORA", "SIN FECHA", "SIN REFERENCIA", "SIN INFORMACION",
    "SIN INFORMACIÓN", "SIN INFO", "SIN TELEFONO", "SIN TELÉFONO",
    "-", "0", "0.0", "NAT", "NAN", "NONE", "NULL", "N/A", "N/D", "S/D", "S/R",
    "#N/A", "#NA", "#VALUE!", "#REF!", "#NAME?", "#DIV/0!"
}


def _clean_header_key(name: str) -> str:
    """Normaliza un nombre de columna quitando tildes, signos y espacios dobles."""
    if not name:
        return ""
    s = unicodedata.normalize("NFKD", str(name))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^A-Za-z0-9]+", " ", s).strip().upper()
    return s


def _parse_date_val(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, float) and (val != val or val == 0.0):
        return None
    if isinstance(val, (datetime, date)):
        return sanitizar_anio_fecha(val.year, val.month, val.day)

    s = str(val).strip()
    if not s or s.upper() in _VALORES_VACIOS:
        return None

    try:
        num = float(s)
        if 30000 < num < 90000:
            dt = datetime(1899, 12, 30) + timedelta(days=num)
            return sanitizar_anio_fecha(dt.year, dt.month, dt.day)
    except (ValueError, TypeError):
        pass

    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_iso:
        y, m, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        return sanitizar_anio_fecha(y, m, d)

    m_es = re.match(r"^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})", s)
    if m_es:
        d, m, y = int(m_es.group(1)), int(m_es.group(2)), int(m_es.group(3))
        return sanitizar_anio_fecha(y, m, d)

    for cand in (s, s.split()[0]):
        for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y", "%Y/%m/%d", "%d/%m/%y"):
            try:
                dt_p = datetime.strptime(cand, fmt)
                return sanitizar_anio_fecha(dt_p.year, dt_p.month, dt_p.day)
            except ValueError:
                continue
    return None


def _build_iso_timestamp(fecha_str: Optional[str], hora_str: Optional[str]) -> Optional[str]:
    """Construye un timestamp ISO UTC aproximado a partir de fecha y hora del consolidado."""
    if not fecha_str or not re.match(r"^\d{4}-\d{2}-\d{2}$", str(fecha_str)):
        return None
    hh, mm = 9, 0
    if hora_str:
        m = re.search(r"\b(\d{1,2}):(\d{2})\b", str(hora_str))
        if m:
            h_val, m_val = int(m.group(1)), int(m.group(2))
            if 0 <= h_val <= 23 and 0 <= m_val <= 59:
                hh, mm = h_val, m_val
    try:
        dt = datetime.fromisoformat(f"{fecha_str}T{hh:02d}:{mm:02d}:00+00:00")
        return dt.isoformat()
    except Exception:
        return None


# Mapa de encabezados normalizados (sin tildes, mayúsculas) -> columna de BD
_CONSOLIDADO_COL_MAP: Dict[str, str] = {
    "FECHA BASE": "fecha_base",
    "ORIGEN HOJA": "origen_hoja",
    "FECHA DE GESTION": "fecha_gestion",
    "FECHA DE GESTIN": "fecha_gestion",
    "FECHA GESTION": "fecha_gestion",
    "ESTADO": "estado",
    "GESTOR": "gestor",
    "GESTOR NOMBRE": "gestor",
    "RESPONSABLE": "responsable",
    "HORA DE COMENTARIO": "hora_comentario",
    "HORA COMENTARIO": "hora_comentario",
    "HORA": "hora_comentario",
    "COMENTARIO": "comentario",
    "COMENTARIO FINAL": "comentario_final",
    "CANAL DE GESTION": "canal_gestion",
    "CANAL DE GESTIN": "canal_gestion",
    "CANAL GESTION": "canal_gestion",
    "CONTEO": "conteo",
    "ESTADO NIVEL DE ENTREGA EVENT MANAGEMENT": "estado_event_management",
    "ESTADO EVENT MANAGEMENT": "estado_event_management",
    "EVENT MANAGEMENT": "estado_event_management",
    "COMENTARIO DE TRANSPORTE INTERNO": "comentario_transporte_interno",
    "COMENTARIO TRANSPORTE INTERNO": "comentario_transporte_interno",
    "PEDIDO": "pedido",
    "N PEDIDO": "pedido",
    "N DE PEDIDO": "pedido",
    "NO PEDIDO": "pedido",
    "NO DE PEDIDO": "pedido",
    "NUMERO PEDIDO": "pedido",
    "NUMERO DE PEDIDO": "pedido",
    "TRANSPORTE": "pedido",
    "TTE": "pedido",
    "NUMEROS ADICIONALES DEL CARGADOR": "pedido",
    "NMEROS ADICIONALES DEL CARGADOR": "pedido",
    "N MEROS ADICIONALES DEL CARGADOR": "pedido",
    "NUMERO ADICIONAL DEL CARGADOR": "pedido",
    "N ADICIONAL DEL CARGADOR": "pedido",
    "NUM ADICIONAL DEL CARGADOR": "pedido",
    "NUMERO ADICIONAL DE CARGA": "pedido",
    "NUMEROS ADICIONALES DE CARGA": "pedido",
    "N ADICIONAL DE CARGA": "pedido",
    "NUM ADICIONAL DE CARGA": "pedido",
    "NMEROS ADICIONALES DE CARGA": "pedido",
    "NMERO ADICIONAL DE CARGA": "pedido",
    "N MEROS ADICIONALES DE CARGA": "pedido",
    "N MERO ADICIONAL DE CARGA": "pedido",
    "NOMBRE DE LA EMPRESA DESTINO": "nombre_destino",
    "NOMBRE EMPRESA DESTINO": "nombre_destino",
    "NOMBRE DESTINO": "nombre_destino",
    "LUGAR DESTINO": "lugar_destino",
    "FECHA DE DESCARGA": "fecha_descarga_tms",
    "FECHA DESCARGA": "fecha_descarga_tms",
    "PERIODO DE DESCARGA": "periodo_descarga_tms",
    "PERIODO DESCARGA": "periodo_descarga_tms",
    "FECHA DE CARGA": "fecha_carga_tms",
    "CARGADOR": "cargador",
    "LUGAR ORIGEN": "lugar_origen",
    "LUGAR DE ORIGEN": "lugar_origen",
    "LUGAR CARGA": "lugar_origen",
    "LUGAR DE CARGA": "lugar_origen",
    "MATRICULA": "matricula_tms",
    "MATRICULA TRACTORA": "matricula_tms",
    "MATRICULA TMS": "matricula_tms",
    "OBSERVACIONES": "observaciones",
    "OBSERVACION": "observaciones",
    "OBSERVACIN": "observaciones",
    "ALERTA": "alerta",
    "TELEFONO": "telefono",
    "TELEFONO CONDUCTOR": "telefono",
    "MOVIL": "telefono",
    "TFNO": "telefono",
    "TFN": "telefono",
    "TELF": "telefono",
    "TLF": "telefono",
    "TEL": "telefono",
    "TF": "telefono",
    "FORMULA WHATSAPP": "formula_whatsapp",
    "FRMULA WHATSAPP": "formula_whatsapp",
    "ZONA": "zona",
    "AJENO": "ajeno",
    "COLABORADOR": "ajeno",
    "COLAB": "ajeno",
    "TRANSPORTISTA": "ajeno",
    "SUBCONTRATA": "ajeno",
    "AGENCIA": "ajeno",
    "PROVEEDOR": "ajeno",
    "REMOLQUE": "remolque",
    "SEMI": "remolque",
    "MATRICULA REMOLQUE": "remolque",
    "CONDUCTOR": "conductor",
    "CHOFER": "conductor",
    "FECHA DRIVE": "fecha_drive",
    "HORA DRIVE": "hora_drive",
    "FECHA ENTREGA": "fecha_entrega_drive",
    "FECHA ENTREGA DRIVE": "fecha_entrega_drive",
    "HORA ENTREGA": "hora_entrega_drive",
    "HORA ENTREGA DRIVE": "hora_entrega_drive",
    "VENTANA DESCARGA": "ventana_descarga_texto",
    "VENTANA DE DESCARGA": "ventana_descarga_texto",
    "REFERENCIA": "referencia",
    "ESTADO PEDIDO": "estado_pedido_gestion",
    "ESTADO ALBARAN": "estado_albaran",
    "ALERTA2": "alerta2",
    "CERRADO": "alerta2",
    "CLIENTE": "cliente",
    "PRECIO EUR": "precio",
    "INGRESO EUR": "ingreso",
    "MARGEN EUR": "margen",
    "PRECIO": "precio",
    "INGRESO": "ingreso",
    "MARGEN": "margen",
}


_HOJAS_AUXILIARES = (
    "ARCHIVOS_TRAFICO", "CONFIG", "BUSCADOR", "DUPLICAR_ANTES_BASE",
    "C CLIENTE_B", "VALIDACION", "AJENO", "REVISAR DATOS MOM",
    "RESUMEN", "PORTADA", "LEYENDA", "GRAFIC", "TP-META", "PLANTILLA",
)


def _normalizar_zona_consolidado(valor: Any) -> Optional[str]:
    """Convierte nombres de archivo de zona (ej. 'Z. CENTRO AGOSTO 2026.xlsx') en el nombre canónico."""
    if valor is None:
        return None
    s = re.sub(r"\s+", " ", str(valor)).strip()
    su = s.upper()
    if not s or su in _VALORES_VACIOS:
        return None
    if "NORTE" in su:
        return "Norte"
    if "SUR" in su:
        return "Sur"
    if "CENTRO" in su:
        return "Centro"
    if "LEVANTE" in su:
        return "Levante"
    if "CATALU" in su:
        return "Cataluña"
    if "OESTE" in su:
        return "Oeste"
    if "INTERCOMPANY" in su:
        return "Intercompany"
    return s


def _inferir_fecha_desde_hoja(sheet_name: str, filename: str = "") -> Optional[str]:
    """Infiere YYYY-MM-DD desde nombres de hoja como 'BASE_31_08', 'BASE_CLIENTE_B_30_11', 'ESTADO_ACTUAL_07_12' o 'BITACORA_07_12'."""
    if not sheet_name:
        return None
    m = re.search(
        r"(?:BASE(?:[_\s\-]+CLIENTE_B)?|CARGAS|ESTADO[_\s\-]+ACTUAL(?:[_\s\-]+(?:CLIENTE_A|CLIENTE_B))?|BITACORA(?:[_\s\-]+(?:TRAZABILIDAD|CLIENTE_A|CLIENTE_B))?)[_\s\-]+(\d{1,2})[_\-\s]+(\d{1,2})(?:[_\-\s]+(\d{2,4}))?\b",
        str(sheet_name).strip(),
        re.IGNORECASE,
    )
    if not m:
        return None
    dia, mes = int(m.group(1)), int(m.group(2))
    yr_raw = m.group(3)
    if yr_raw:
        anio = int(yr_raw)
        if anio < 100:
            anio += 2000
    else:
        ym = re.search(r"\b(20\d{2})\b", f"{sheet_name} {filename}")
        if ym:
            anio = int(ym.group(1))
        else:
            now_dt = datetime.now()
            anio = now_dt.year
            if mes == 12 and now_dt.month <= 2:
                anio -= 1
            elif mes == 1 and now_dt.month >= 11:
                anio += 1
    return sanitizar_anio_fecha(anio, mes, dia)


def _df_desde_matriz(rows: List[List[Any]]) -> Optional[pl.DataFrame]:
    """Construye un DataFrame de Polars a partir de filas crudas devueltas por CalamineWorkbook."""
    if not rows or len(rows) < 2:
        return None
    max_cols = max(len(r) for r in rows[:20])
    if max_cols == 0:
        return None

    headers_raw = list(rows[0]) + [""] * max(0, max_cols - len(rows[0]))
    seen: Dict[str, int] = {}
    uniq_cols: List[str] = []
    for idx, h in enumerate(headers_raw[:max_cols]):
        base = str(h).strip() if h is not None and str(h).strip() != "" else f"Col_{idx}"
        if base in seen:
            seen[base] += 1
            uniq_cols.append(f"{base}_{seen[base]}")
        else:
            seen[base] = 0
            uniq_cols.append(base)

    normalized_rows: List[List[Any]] = []
    for r in rows[1:]:
        if not any(cell is not None and str(cell).strip() != "" for cell in r):
            continue
        padded = list(r[:max_cols]) + [None] * max(0, max_cols - len(r))
        normalized_rows.append(padded)

    if not normalized_rows:
        return None

    col_data = {}
    for c_idx in range(max_cols):
        vals = []
        for row in normalized_rows:
            cell = row[c_idx]
            if cell is None:
                vals.append(None)
            elif hasattr(cell, "isoformat"):
                vals.append(cell.isoformat())
            else:
                vals.append(str(cell))
        col_data[uniq_cols[c_idx]] = vals
    return pl.DataFrame(col_data, strict=False)


class ConsolidadoExcelStrategy(IngestaStrategy):
    """Procesa archivos Consolidado (CONSOLIDADO_OPERATIVO / CONSOLIDADO_CLIENTE_B / Fichero de contrastación / CSV)."""

    def __init__(self):
        self.advertencias: List[str] = []
        self.eventos_historicos: List[Dict[str, Any]] = []

    def _leer_hojas_raw(self, file_bytes: bytes, filename: str) -> List[Tuple[str, str, pl.DataFrame]]:
        """Devuelve una lista de (sheet_name, cliente_default, df_raw)."""
        fname_lower = (filename or "").lower()
        resultados: List[Tuple[str, str, pl.DataFrame]] = []

        if fname_lower.endswith(".csv"):
            text = None
            for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
                try:
                    text = file_bytes.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text:
                first_line = text.splitlines()[0] if text.splitlines() else ""
                sep = ";" if first_line.count(";") >= first_line.count(",") else ","
                df_csv = pl.read_csv(io.BytesIO(text.encode("utf-8")), separator=sep, infer_schema_length=0, ignore_errors=True)
                if df_csv.height > 0:
                    cliente = "CLIENTE_B" if "CLIENTE_B" in fname_lower.upper() else "CLIENTE_A"
                    resultados.append(("CSV", cliente, df_csv))
            return resultados

        buf = io.BytesIO(file_bytes)
        sheet_names: List[str] = []
        calamine_wb = None
        try:
            from python_calamine import CalamineWorkbook
            buf.seek(0)
            calamine_wb = CalamineWorkbook.from_filelike(buf)
            sheet_names = list(calamine_wb.sheet_names)
        except Exception as cal_err:
            try:
                import openpyxl
                buf.seek(0)
                wb_ox = openpyxl.load_workbook(buf, read_only=True, data_only=True)
                sheet_names = list(wb_ox.sheetnames)
                wb_ox.close()
            except Exception as ox_err:
                self.advertencias.append(f"No se pudieron leer las hojas del archivo: {ox_err or cal_err}")
                return resultados

        # Priorizar hojas oficiales CONSOLIDADO_*, Tablas Hermanas (ESTADO_ACTUAL / BITACORA) y hojas diarias BASE_* / CARGAS*
        hojas_objetivo: List[Tuple[str, str]] = []
        hojas_no_aux: List[Tuple[str, str]] = []
        for s in sheet_names:
            su = _clean_header_key(s)
            if any(aux in su for aux in _HOJAS_AUXILIARES):
                continue
            cliente = "CLIENTE_B" if "CLIENTE_B" in su else "CLIENTE_A"
            hojas_no_aux.append((s, cliente))
            if (
                "CONSOLIDADO" in su
                or su.startswith("BASE ")
                or su.startswith("CARGAS")
                or "ESTADO ACTUAL" in su
                or "BITACORA" in su
            ):
                hojas_objetivo.append((s, cliente))

        # Si no coincide el nombre exacto de hoja, inspeccionar el resto de hojas no auxiliares
        if not hojas_objetivo:
            hojas_objetivo = hojas_no_aux

        # Ordenar hojas para leer BITACORA primero (historial) y ESTADO_ACTUAL al final (foto autoritativa)
        def _sheet_read_order(item: Tuple[str, str]) -> int:
            su = _clean_header_key(item[0])
            if "BITACORA" in su:
                return 0
            if "ESTADO ACTUAL" in su:
                return 2
            return 1

        hojas_objetivo.sort(key=_sheet_read_order)

        # Ventana opcional de días recientes para hojas diarias BASE_* (acelera ficheros con 50+ pestañas)
        # CONSOLIDADO_VENTANA_DIAS=0 procesa todas las hojas; p.ej. 14 lee últimos 14 días + todos los días futuros
        ventana_dias_str = os.getenv("CONSOLIDADO_VENTANA_DIAS", "0").strip()
        ventana_dias = int(ventana_dias_str) if ventana_dias_str.isdigit() else 0
        if ventana_dias > 0 and len(hojas_objetivo) > 2:
            limite_iso = (datetime.now() - timedelta(days=ventana_dias)).strftime("%Y-%m-%d")
            filtradas_recientes: List[Tuple[str, str]] = []
            for s_name, cli_def in hojas_objetivo:
                f_hoja = _inferir_fecha_desde_hoja(s_name, filename)
                if not f_hoja or f_hoja >= limite_iso:
                    filtradas_recientes.append((s_name, cli_def))
            if filtradas_recientes:
                hojas_objetivo = filtradas_recientes

        for s_name, cliente_def in hojas_objetivo:
            df_s = None
            if calamine_wb is not None:
                try:
                    raw_rows = calamine_wb.get_sheet_by_name(s_name).to_python(skip_empty_area=False)
                    df_s = _df_desde_matriz(raw_rows)
                except Exception:
                    df_s = None

            if df_s is None:
                try:
                    buf.seek(0)
                    df_s = pl.read_excel(buf, sheet_name=s_name, engine="calamine", infer_schema_length=0)
                except Exception as e:
                    try:
                        buf.seek(0)
                        df_s = pl.read_excel(buf, sheet_name=s_name)
                    except Exception as e2:
                        self.advertencias.append(f"No se pudo leer la hoja '{s_name}': {e2 or e}")
                        df_s = None

            if df_s is not None and df_s.height > 0:
                resultados.append((s_name, cliente_def, df_s))

        return resultados

    def _normalizar_hoja(self, df_raw: pl.DataFrame, sheet_name: str, cliente_default: str, filename: str) -> Optional[pl.DataFrame]:
        if df_raw is None or df_raw.height == 0:
            return None

        # Detectar si la cabecera está en las primeras filas (banner arriba)
        def _mapear_cols(cols: List[str]) -> Dict[str, str]:
            rmap: Dict[str, str] = {}
            used_targets = set()
            for col in cols:
                key = _clean_header_key(col)
                target = _CONSOLIDADO_COL_MAP.get(key)
                if target and target not in used_targets:
                    rmap[col] = target
                    used_targets.add(target)
            return rmap

        rename_dict = _mapear_cols(df_raw.columns)
        if "pedido" not in rename_dict.values() and df_raw.height > 1:
            for r_idx in range(min(10, df_raw.height)):
                row_vals = [str(x or f"Col_{i}").strip() for i, x in enumerate(df_raw.row(r_idx))]
                test_map = _mapear_cols(row_vals)
                if "pedido" in test_map.values():
                    df_slice = df_raw.slice(r_idx + 1)
                    seen = {}
                    uniq_cols = []
                    for h in row_vals:
                        if h in seen:
                            seen[h] += 1
                            uniq_cols.append(f"{h}_{seen[h]}")
                        else:
                            seen[h] = 0
                            uniq_cols.append(h)
                    df_slice.columns = uniq_cols
                    df_raw = df_slice
                    rename_dict = _mapear_cols(df_raw.columns)
                    break

        if "pedido" not in rename_dict.values():
            return None

        # Detección inteligente de columnas genéricas ('Columna1', 'Columna2') por su contenido real:
        # En hojas BASE_DD_MM donde ya existe la columna 'AJENO', 'Columna1' suele contener el teléfono del chofer.
        used_targets_final = set(rename_dict.values())
        for col in df_raw.columns:
            if col in rename_dict:
                continue
            key = _clean_header_key(col)
            if key not in ("COLUMNA1", "COLUMNA 1", "COLUMNA2", "COLUMNA 2"):
                continue
            sample_vals = [
                str(v).strip()
                for v in df_raw[col].head(40).to_list()
                if v is not None and str(v).strip() and str(v).strip().upper() not in _VALORES_VACIOS
            ]
            if not sample_vals:
                continue
            phone_hits = 0
            text_hits = 0
            for sv in sample_vals:
                digits = re.sub(r"\D+", "", sv)
                has_letters = bool(re.search(r"[A-Za-z]", sv))
                if not has_letters and 8 <= len(digits) <= 13:
                    phone_hits += 1
                elif has_letters:
                    text_hits += 1
            if phone_hits > 0 and phone_hits >= text_hits and "telefono" not in used_targets_final:
                rename_dict[col] = "telefono"
                used_targets_final.add("telefono")
            elif text_hits > 0 and "ajeno" not in used_targets_final:
                rename_dict[col] = "ajeno"
                used_targets_final.add("ajeno")

        df_ren = df_raw.rename(rename_dict)
        keep_cols = list(dict.fromkeys(rename_dict.values()))
        df_sub = df_ren.select([c for c in keep_cols if c in df_ren.columns])

        records = df_sub.to_dicts()
        cleaned_rows: List[Dict[str, Any]] = []

        date_cols = (
            "fecha_base", "fecha_drive", "fecha_entrega_drive",
            "fecha_descarga_tms", "fecha_carga_tms", "fecha_gestion"
        )
        time_cols = (
            "hora_drive", "hora_entrega_drive", "periodo_descarga_tms",
            "ventana_descarga_texto", "hora_comentario"
        )

        sheet_key_upper = _clean_header_key(sheet_name)
        sheet_prio = 0 if "BITACORA" in sheet_key_upper else (2 if "ESTADO ACTUAL" in sheet_key_upper else 1)

        for idx, rec in enumerate(records):
            ped = normalizar_pedido(rec.get("pedido"))
            if not ped or ped.upper() in _VALORES_VACIOS or len(ped) < 4:
                continue

            row: Dict[str, Any] = {"pedido": ped, "__row_idx": idx, "__sheet_prio": sheet_prio}

            for k, v in rec.items():
                if k == "pedido":
                    continue
                if k in date_cols:
                    row[k] = _parse_date_val(v)
                elif k in time_cols:
                    row[k] = normalizar_hora_excel(v)
                elif k == "alerta2":
                    sv = str(v or "").strip().upper()
                    row[k] = sv in ("TRUE", "VERDADERO", "1", "YES", "SI", "SÍ")
                elif k == "conteo":
                    try:
                        row[k] = int(float(str(v).replace(",", "."))) if v not in (None, "") else None
                    except Exception:
                        row[k] = None
                elif k in ("precio", "ingreso", "margen"):
                    try:
                        sv = str(v or "").replace("€", "").replace(" ", "").strip()
                        # Soportar formato europeo "1.250,50" y anglosajón "1,250.50"
                        if "," in sv and "." in sv:
                            if sv.rfind(",") > sv.rfind("."):
                                sv = sv.replace(".", "").replace(",", ".")
                            else:
                                sv = sv.replace(",", "")
                        elif "," in sv:
                            sv = sv.replace(",", ".")
                        row[k] = float(sv) if sv else None
                    except Exception:
                        row[k] = None
                elif k == "zona":
                    row[k] = _normalizar_zona_consolidado(v)
                else:
                    if v is None:
                        row[k] = None
                    else:
                        sv = re.sub(r"\s+", " ", str(v)).strip()
                        if sv.upper() in _VALORES_VACIOS:
                            row[k] = None
                        else:
                            if k == "remolque":
                                sv = sv.upper()
                            elif k == "telefono":
                                sv = re.sub(r"^(\d+)\.0+$", r"\1", sv)
                            row[k] = sv

            fecha_hoja = _inferir_fecha_desde_hoja(sheet_name, filename)
            if not row.get("cliente"):
                row["cliente"] = cliente_default
            if not row.get("archivo_origen"):
                row["archivo_origen"] = filename
            if not row.get("origen_hoja"):
                row["origen_hoja"] = sheet_name
            if "CONSOLIDADO" not in str(row.get("archivo_origen") or "").upper() and "CONSOLIDADO" not in str(row.get("origen_hoja") or "").upper():
                row["origen_hoja"] = f"CONSOLIDADO · {row.get('origen_hoja') or sheet_name}"

            # Sincronizar fecha/hora drive <-> fecha/hora entrega drive
            if row.get("fecha_drive") and not row.get("fecha_entrega_drive"):
                row["fecha_entrega_drive"] = row["fecha_drive"]
            elif row.get("fecha_entrega_drive") and not row.get("fecha_drive"):
                row["fecha_drive"] = row["fecha_entrega_drive"]

            if row.get("hora_drive") and not row.get("hora_entrega_drive"):
                row["hora_entrega_drive"] = row["hora_drive"]
            elif row.get("hora_entrega_drive") and not row.get("hora_drive"):
                row["hora_drive"] = row["hora_entrega_drive"]

            if not row.get("fecha_base"):
                row["fecha_base"] = (
                    row.get("fecha_entrega_drive")
                    or row.get("fecha_descarga_tms")
                    or row.get("fecha_carga_tms")
                    or row.get("fecha_gestion")
                    or fecha_hoja
                )

            if not row.get("fecha_descarga_tms") and row.get("fecha_base"):
                row["fecha_descarga_tms"] = (
                    row.get("fecha_entrega_drive")
                    or row.get("fecha_drive")
                    or row["fecha_base"]
                )

            # Descartar filas de plantilla vacías (sin ningún dato operativo ni fecha)
            tiene_dato_real = any(
                row.get(c) not in (None, "", False)
                for c in (
                    "fecha_base", "fecha_descarga_tms", "fecha_gestion",
                    "nombre_destino", "lugar_destino", "estado", "gestor",
                    "comentario", "telefono", "ajeno", "remolque", "referencia",
                    "estado_event_management",
                )
            )
            if not tiene_dato_real:
                continue

            est_gest_up = (row.get("estado_pedido_gestion") or "").upper()
            est_up = (row.get("estado") or "").upper()
            if est_up == "SIN GESTIONAR":
                row["estado"] = "Pendiente"
                est_up = "PENDIENTE"
            if (
                "CERRAD" in est_gest_up
                or "FINALIZ" in est_gest_up
                or "FINALIZ" in est_up
                or row.get("alerta2") is True
            ) and (not est_up or est_up in ("PENDIENTE", "FINALIZADO")):
                row["estado"] = "Finalizado"
                row["estado_pedido"] = "Finalizado"

            cleaned_rows.append(row)

        if not cleaned_rows:
            return None

        return pl.DataFrame(cleaned_rows, infer_schema_length=None)

    def _construir_eventos_historicos(self, rows: List[Dict[str, Any]], filename: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        """
        Agrupa por pedido en orden cronológico:
        - Devuelve la última fila de cada pedido para pedidos_consulta.
        - Reconstruye eventos CAMBIO_DATO / SEGUIMIENTO entre filas repetidas del mismo pedido.
        """
        by_pedido: Dict[str, List[Dict[str, Any]]] = {}
        for r in rows:
            by_pedido.setdefault(r["pedido"], []).append(r)

        latest_rows: List[Dict[str, Any]] = []
        eventos_hist: List[Dict[str, Any]] = []

        for ped, group in by_pedido.items():
            group_sorted = sorted(
                group,
                key=lambda x: (
                    x.get("fecha_gestion") or x.get("fecha_base") or "",
                    x.get("hora_comentario") or "",
                    x.get("__sheet_prio", 1),
                    x.get("__row_idx", 0),
                ),
            )
            # Fusionar metadatos no vacíos a lo largo de todas las filas del pedido para que
            # una fila parcial (ej. BITACORA de 14 cols o Seguimiento de carga) nunca borre
            # Nombre Destino, Lugar Destino, Periodo, Ajeno, Remolque, Teléfono o Referencia.
            last_row: Dict[str, Any] = {}
            for item in group_sorted:
                for mk, mv in item.items():
                    if mk in ("__row_idx", "__sheet_prio"):
                        continue
                    if mv not in (None, ""):
                        last_row[mk] = mv
                    elif mk not in last_row:
                        last_row[mk] = mv
            # Si existe una fila autoritativa de ESTADO_ACTUAL (__sheet_prio == 2), priorizar su foto final
            estado_actual_rows = [g for g in group_sorted if g.get("__sheet_prio") == 2]
            if estado_actual_rows:
                ea_last = estado_actual_rows[-1]
                for mk, mv in ea_last.items():
                    if mk in ("__row_idx", "__sheet_prio"):
                        continue
                    if mv not in (None, ""):
                        last_row[mk] = mv
            latest_rows.append(last_row)

            if len(group_sorted) <= 1:
                continue

            origen_label = f"Consolidado · {filename}"
            prev = group_sorted[0]
            for curr in group_sorted[1:]:
                fecha_ev = curr.get("fecha_gestion") or curr.get("fecha_base")
                hora_ev = curr.get("hora_comentario")
                ts_iso = _build_iso_timestamp(fecha_ev, hora_ev)
                autor = curr.get("gestor") or curr.get("responsable") or "Consolidado"

                cambios = detectar_cambios_pedido(prev, curr)
                if cambios:
                    resumen = construir_resumen_cambios(cambios)
                    meta_json = {
                        "origen": "consolidado",
                        "origen_label": origen_label,
                        "archivo": filename,
                        "zona": curr.get("zona") or prev.get("zona") or "",
                        "hoja": curr.get("origen_hoja") or "",
                        "autor": autor,
                        "modificado_excel_en": ts_iso or "",
                        "cambios": cambios,
                    }
                    ev_row = {
                        "pedido": ped,
                        "tipo_evento": "CAMBIO_DATO",
                        "identificado": origen_label,
                        "accion_realizada": resumen,
                        "resultado": json.dumps(meta_json, ensure_ascii=False),
                        "comentario_final": curr.get("comentario") or f"Archivo: {filename}",
                        "gestor": autor,
                    }
                    if ts_iso:
                        ev_row["creado_en"] = ts_iso
                    eventos_hist.append(ev_row)
                elif curr.get("comentario") and curr.get("comentario") != prev.get("comentario"):
                    ev_row = {
                        "pedido": ped,
                        "tipo_evento": "SEGUIMIENTO",
                        "identificado": origen_label,
                        "accion_realizada": f"[{curr.get('estado') or 'Gestión'}] {curr.get('comentario')}",
                        "resultado": curr.get("comentario_final") or curr.get("estado") or None,
                        "comentario_final": curr.get("comentario_final"),
                        "gestor": autor,
                    }
                    if ts_iso:
                        ev_row["creado_en"] = ts_iso
                    eventos_hist.append(ev_row)

                prev = curr

        # Priorizar pedidos más recientes para que el UPSERT inserte primero hoy/recientes
        latest_rows.sort(
            key=lambda x: (
                x.get("fecha_base") or x.get("fecha_descarga_tms") or x.get("fecha_gestion") or "",
                x.get("hora_comentario") or "",
                x.get("pedido") or "",
            ),
            reverse=True,
        )
        return latest_rows, eventos_hist

    def extraer_datos(self, file_input: Union[str, bytes], filename: Optional[str] = None) -> pl.DataFrame:
        self.advertencias = []
        self.eventos_historicos = []

        fname = filename or (os.path.basename(file_input) if isinstance(file_input, str) else "Consolidado_CLIENTE_A.xlsx")
        if isinstance(file_input, (bytes, bytearray)):
            file_bytes = bytes(file_input)
        elif isinstance(file_input, str):
            with open(file_input, "rb") as f:
                file_bytes = f.read()
        else:
            return pl.DataFrame()

        hojas = self._leer_hojas_raw(file_bytes, fname)
        if not hojas:
            self.advertencias.append("No se encontraron hojas válidas en el archivo Consolidado.")
            return pl.DataFrame()

        all_rows: List[Dict[str, Any]] = []
        for s_name, cliente_def, df_raw in hojas:
            df_norm = self._normalizar_hoja(df_raw, s_name, cliente_def, fname)
            if df_norm is not None and df_norm.height > 0:
                all_rows.extend(df_norm.to_dicts())

        if not all_rows:
            self.advertencias.append("Ninguna hoja contenía columna PEDIDO con registros válidos.")
            return pl.DataFrame()

        latest_rows, eventos_hist = self._construir_eventos_historicos(all_rows, fname)
        self.eventos_historicos = eventos_hist
        return pl.DataFrame(latest_rows, infer_schema_length=None)
