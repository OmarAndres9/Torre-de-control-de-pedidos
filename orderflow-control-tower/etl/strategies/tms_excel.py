import os
import io
import polars as pl
from typing import Union, Optional
from .base import IngestaStrategy
from etl.pedido_utils import expr_normalizar_pedido

def _normalizar_cabecera(texto: str) -> str:
    return (
        str(texto or "")
        .replace("\ufeff", "")
        .replace("º", "")
        .replace("°", "")
        .replace("á", "a").replace("é", "e").replace("í", "i").replace("ó", "o").replace("ú", "u")
        .replace("Á", "A").replace("É", "E").replace("Í", "I").replace("Ó", "O").replace("Ú", "U")
        .strip()
    )


def _leer_csv_tms(raw_bytes: bytes) -> pl.DataFrame:
    texto = None
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin1"):
        try:
            texto = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if texto is None:
        texto = raw_bytes.decode("latin1", errors="replace")

    sample_lines = [ln for ln in texto.splitlines()[:10] if ln.strip()]
    sample = "\n".join(sample_lines)
    counts = {sep: sample.count(sep) for sep in (";", ",", "\t")}
    sep = max(counts, key=counts.get)
    if counts[sep] == 0:
        sep = ";"

    return pl.read_csv(
        io.BytesIO(texto.encode("utf-8")),
        separator=sep,
        infer_schema_length=0,
        truncate_ragged_lines=True,
    )


class TmsExcelStrategy(IngestaStrategy):
    def extraer_datos(self, file_input: Union[str, bytes, io.BytesIO], filename: Optional[str] = None) -> pl.DataFrame:
        if isinstance(file_input, (bytes, bytearray)):
            file_buffer = io.BytesIO(file_input)
            fname = filename or "Transportes-asignados.xlsx"
            print(f"[TMS] Procesando asignaciones en MEMORIA RAM: {fname}")
        elif isinstance(file_input, io.BytesIO):
            file_buffer = file_input
            fname = filename or "Transportes-asignados.xlsx"
            print(f"[TMS] Procesando asignaciones en MEMORIA RAM: {fname}")
        elif isinstance(file_input, str):
            if not os.path.exists(file_input):
                print(f"[TMS] Archivo no encontrado: {file_input}")
                return pl.DataFrame()
            file_buffer = file_input
            fname = filename or os.path.basename(file_input)
            print(f"[TMS] Procesando asignaciones desde: {file_input}")
        else:
            return pl.DataFrame()

        try:
            if fname.lower().endswith(".csv"):
                if isinstance(file_buffer, str):
                    with open(file_buffer, "rb") as f:
                        raw_bytes = f.read()
                else:
                    file_buffer.seek(0)
                    raw_bytes = file_buffer.read()
                df = _leer_csv_tms(raw_bytes)
            else:
                if isinstance(file_buffer, io.BytesIO):
                    file_buffer.seek(0)
                try:
                    df = pl.read_excel(file_buffer, sheet_name="Transportes-asignados", has_header=True)
                except Exception:
                    if isinstance(file_buffer, io.BytesIO):
                        file_buffer.seek(0)
                    df = pl.read_excel(file_buffer, has_header=True)
        except Exception as e:
            print(f"[TMS] Error leyendo archivo de asignación: {e}")
            return pl.DataFrame()

        if df.height == 0:
            return pl.DataFrame()

        # Diccionario de renombrado de las columnas de TMS a las de base de datos
        rename_map = {
            "Nmeros adicionales del cargador": "pedido",
            "N&uacute;meros adicionales del cargador": "pedido",
            "N\u00fameros adicionales del cargador": "pedido",
            "Números adicionales del cargador": "pedido",
            "Número adicional de carga": "pedido",
            "Números adicionales de carga": "pedido",
            "Numero adicional de carga": "pedido",
            "Numeros adicionales de carga": "pedido",
            "Número adicional del cargador": "pedido",
            "Numero adicional del cargador": "pedido",
            
            "Estado (Nivel de entrega) - Event Management": "estado_event_management",
            "Comentario de transporte interno": "comentario_transporte_interno",
            "Fecha de descarga": "fecha_descarga_tms",
            "Periodo de descarga": "periodo_descarga_tms",
            "Nombre de la empresa - Destino": "nombre_destino",
            "Lugar - Destino": "lugar_destino",
            "Fecha de carga": "fecha_carga_tms",
            "Matrcula": "matricula_tms",
            "Matrícula": "matricula_tms",
            "Matricula": "matricula_tms",
            "Peso": "peso",
            "Cargador": "cargador"
        }

        # Hacer renombrado insensible a caracteres especiales buscando coincidencias
        rename_dict = {}
        for col_name in df.columns:
            # Limpiar nombre para buscar coincidencia en el diccionario
            cleaned = _normalizar_cabecera(col_name)
            
            # Buscar coincidencia aproximada o directa
            matched = False
            for k, v in rename_map.items():
                k_clean = _normalizar_cabecera(k)
                if cleaned.upper() == k_clean.upper():
                    rename_dict[col_name] = v
                    matched = True
                    break
            
            # Si no hace match directo, probar coincidencia exacta
            if not matched and col_name in rename_map:
                rename_dict[col_name] = rename_map[col_name]

        df_renamed = df.rename({k: v for k, v in rename_dict.items() if k in df.columns})

        if "pedido" not in df_renamed.columns:
            print("[TMS] Error: No se encontró la columna de Pedido en las asignaciones.")
            print(f"Columnas disponibles: {df.columns}")
            return pl.DataFrame()

        # Seleccionar sólo las columnas de interés
        target_cols = [
            "pedido", "estado_event_management", "comentario_transporte_interno",
            "fecha_descarga_tms", "periodo_descarga_tms",
            "nombre_destino", "lugar_destino", "fecha_carga_tms",
            "matricula_tms", "peso", "cargador"
        ]

        select_exprs = []
        for tc in target_cols:
            if tc in df_renamed.columns:
                select_exprs.append(pl.col(tc))
            else:
                select_exprs.append(pl.lit(None).alias(tc))

        df_final = df_renamed.select(select_exprs)

        # Convertir columna pedido a String, limpiar nulos y quitar duplicados
        # Misma normalización que en Zonas para que el enlace por 'pedido' coincida exactamente
        df_final = df_final.with_columns([expr_normalizar_pedido("pedido")])

        # Filtrar pedidos vacíos
        df_final = df_final.filter(
            pl.col("pedido").is_not_null() & (pl.col("pedido") != "")
        )

        # Reemplazar valores vacíos o guiones de texto en campos de texto a nulo real
        str_cols = ["estado_event_management", "comentario_transporte_interno", 
                    "periodo_descarga_tms", "nombre_destino", 
                    "lugar_destino", "matricula_tms", "cargador"]
        
        for sc in str_cols:
            if sc in df_final.columns:
                df_final = df_final.with_columns([
                    pl.when(pl.col(sc).cast(pl.Utf8).str.strip_chars() == "-")
                    .then(None)
                    .otherwise(pl.col(sc))
                    .alias(sc)
                ])

        # Consolidar posibles filas con múltiples destinos / multiparadas en TMS
        if df_final.height > 0 and df_final["pedido"].is_duplicated().any():
            agg_exprs = []
            for sc in ["nombre_destino", "lugar_destino", "periodo_descarga_tms"]:
                if sc in df_final.columns:
                    agg_exprs.append(
                        pl.col(sc).cast(pl.Utf8).filter(pl.col(sc).is_not_null() & (pl.col(sc).str.strip_chars() != "")).unique(maintain_order=True).str.join(" / ").alias(sc)
                    )
            for other_col in ["estado_event_management", "comentario_transporte_interno", "fecha_descarga_tms", "fecha_carga_tms", "matricula_tms", "peso", "cargador"]:
                if other_col in df_final.columns:
                    agg_exprs.append(pl.col(other_col).filter(pl.col(other_col).is_not_null()).first().alias(other_col))
            try:
                df_final = df_final.group_by("pedido").agg(agg_exprs)
            except Exception as e:
                print(f"[TMS] Error consolidando multiparadas: {e}")

        return df_final
