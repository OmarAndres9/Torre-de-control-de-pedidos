import os
import asyncio
import polars as pl
import pandas as pd
from etl import config, utils

def parse_date_val(val):
    if val is None:
        return None
    # Check para NaN o Cero
    if isinstance(val, float) and (val != val or val == 0.0):
        return None
    
    # Si ya es un objeto datetime o date
    if hasattr(val, "strftime"):
        return val.strftime("%Y-%m-%d")
        
    # Si es un número serial de fecha de Excel (ej: 46235)
    try:
        num = float(val)
        if num > 30000:
            dt = pd.to_datetime(num, unit='D', origin='1899-12-30')
            return dt.strftime("%Y-%m-%d")
    except (ValueError, TypeError):
        pass
        
    # Si es un string
    val_str = str(val).strip()
    if not val_str or val_str.upper() in ["SIN DATOS", "SIN FECHA", "SIN HORA", "-", "0", "NAT", "NAN"]:
        return None
        
    try:
        dt = pd.to_datetime(val_str, errors='coerce')
        if pd.notna(dt):
            return dt.strftime("%Y-%m-%d")
    except:
        pass
        
    return None


def load_xlsb_sheet(filepath: str, sheet_name: str) -> pl.DataFrame:
    print(f"[History] Cargando hoja {sheet_name} de {os.path.basename(filepath)}...")
    try:
        df = pl.read_excel(filepath, sheet_name=sheet_name, engine="calamine")
        print(f"[History] Hoja {sheet_name} cargada con {df.height} filas.")
        return df
    except Exception as e:
        print(f"[History] Error leyendo hoja {sheet_name}: {e}")
        return pl.DataFrame()

def normalize_history(df: pl.DataFrame, cliente: str) -> pl.DataFrame:
    if df.height == 0:
        return df

    # Mapeo de columnas de Consolidado a base de datos
    mapping = {
        "FECHA_BASE": "fecha_base",
        "ORIGEN_HOJA": "origen_hoja",
        "Fecha de Gestin": "fecha_gestion",
        "Fecha de Gestión": "fecha_gestion",
        "Estado": "estado",
        "Gestor": "gestor",
        "GESTOR_NOMBRE": "gestor",
        "Hora de comentario": "hora_comentario",
        "Comentario": "comentario",
        "Comentario Final": "comentario_final",
        "Canal de gestin": "canal_gestion",
        "Canal de gestión": "canal_gestion",
        "Conteo": "conteo",
        "Estado (Nivel de entrega) - Event Management": "estado_event_management",
        "Comentario de transporte interno": "comentario_transporte_interno",
        "PEDIDO": "pedido",
        "Nombre de la empresa - Destino": "nombre_destino",
        "Lugar - Destino": "lugar_destino",
        "Fecha de descarga": "fecha_descarga_tms",
        "Periodo de descarga": "periodo_descarga_tms",
        "OBSERVACIONES": "observaciones",
        "ALERTA": "alerta",
        "TELEFONO": "telefono",
        "Frmula WhatsApp": "formula_whatsapp",
        "Fórmula WhatsApp": "formula_whatsapp",
        "ZONA": "zona",
        "AJENO": "ajeno",
        "Remolque": "remolque",
        "FECHA DRIVE": "fecha_drive",
        "HORA DRIVE": "hora_drive",
        "REFERENCIA": "referencia",
        "ESTADO PEDIDO": "estado_pedido_gestion",
        "ALERTA2": "alerta2"
    }

    # Renombrar columnas que existan en el DataFrame
    rename_dict = {}
    for k, v in mapping.items():
        if k in df.columns:
            # Si existen tanto 'Gestor' como 'GESTOR_NOMBRE', priorizamos 'Gestor'
            if v == "gestor" and "Gestor" in df.columns and k == "GESTOR_NOMBRE":
                continue
            rename_dict[k] = v
            
    df_renamed = df.rename(rename_dict)


    # Asegurar que tenemos la columna pedido
    if "pedido" not in df_renamed.columns:
        print("[History] Error: No se encontró la columna de Pedido en la hoja consolidada.")
        return pl.DataFrame()

    # Agregar columna cliente
    df_renamed = df_renamed.with_columns([
        pl.lit(cliente).alias("cliente")
    ])

    # Convertir pedido a string, recortar espacios y limpiar nulos
    df_renamed = df_renamed.with_columns([
        pl.col("pedido").cast(pl.Utf8).str.strip_chars().alias("pedido")
    ])

    # Filtrar pedidos vacíos
    df_renamed = df_renamed.filter(
        pl.col("pedido").is_not_null() & (pl.col("pedido") != "") & (pl.col("pedido") != "0")
    )

    # Convertir columnas de fecha a string con formato YYYY-MM-DD
    date_cols = ["fecha_base", "fecha_drive", "fecha_descarga_tms", "fecha_carga_tms", "fecha_entrega_drive", "fecha_gestion"]
    for col in date_cols:
        if col in df_renamed.columns:
            # Reemplazar la columna mapeándola con parse_date_val
            df_renamed = df_renamed.with_columns([
                pl.col(col).map_elements(parse_date_val, return_dtype=pl.Utf8).alias(col)
            ])

    # Rellenar columnas que falten en el esquema de base de datos

    db_cols = [
        "pedido", "cliente", "referencia", "telefono", "ajeno", "remolque", 
        "alias", "zona", "archivo_origen", "origen_hoja", "fecha_base", 
        "fecha_drive", "hora_drive", "fecha_entrega_drive", "hora_entrega_drive",
        "estado_event_management", "comentario_transporte_interno", 
        "fecha_descarga_tms", "periodo_descarga_tms", 
        "fecha_carga_tms", "nombre_destino", "lugar_destino", 
        "peso", "cargador", "matricula_tms", "estado", "gestor", 
        "hora_comentario", "comentario", "comentario_final", "canal_gestion", 
        "conteo", "observaciones", "alerta", "alerta2", "formula_whatsapp", 
        "estado_pedido_gestion", "fecha_gestion"
    ]

    select_exprs = []
    for col in db_cols:
        if col in df_renamed.columns:
            # Casts especiales
            if col == "alerta2":
                # Convertir a booleano de forma segura
                select_exprs.append(
                    pl.col(col).cast(pl.Utf8)
                    .str.to_uppercase()
                    .str.strip_chars()
                    .is_in(["TRUE", "1", "YES"])
                    .alias(col)
                )
            elif col in ["fecha_base", "fecha_drive", "fecha_descarga_tms", "fecha_carga_tms", "fecha_entrega_drive", "fecha_gestion"]:
                # Convertir fechas de número Excel (float) a Date
                # O si ya vienen como texto/timestamp, normalizarlas.
                # Nota: En Polars, el casting de Excel date (float) a Date se hace mediante operaciones aritméticas
                # o dejándolo al driver. Como python-calamine a veces devuelve datetime de Python, intentamos cast simple.
                select_exprs.append(pl.col(col))
            else:
                select_exprs.append(pl.col(col))
        else:
            select_exprs.append(pl.lit(None).alias(col))

    df_final = df_renamed.select(select_exprs)
    
    # Limpiar textos de marcadores de datos vacíos en Excel
    str_cols = [c for c in df_final.columns if df_final[c].dtype == pl.Utf8]
    for c in str_cols:
        df_final = df_final.with_columns([
            pl.when(
                pl.col(c).str.to_uppercase().str.strip_chars().is_in([
                    "SIN DATOS", "SIN HORA", "SIN REFERENCIA", "SIN INFORMACIÓN", "SIN INFO", "SIN TELEFONO", "-", "0"
                ])
            )
            .then(None)
            .otherwise(pl.col(c))
            .alias(c)
        ])

    return df_final

async def run_import():
    xlsb_path = os.path.join(config.ONEDRIVE_LOCAL_PATH, "Consolidado_Pedidos_CLIENTE_A_.xlsb")
    if not os.path.exists(xlsb_path):
        print(f"[History] Archivo consolidado no encontrado en: {xlsb_path}")
        return

    print("=============================================================")
    print("  INICIANDO IMPORTACIÓN DE HISTORIAL DE PEDIDOS")
    print("=============================================================")

    # Cargar y normalizar CLIENTE_A
    df_cliente_a_raw = load_xlsb_sheet(xlsb_path, "CONSOLIDADO_OPERATIVO")
    df_cliente_a = normalize_history(df_cliente_a_raw, "CLIENTE_A")

    # Cargar y normalizar CLIENTE_B
    df_cliente_b_raw = load_xlsb_sheet(xlsb_path, "CONSOLIDADO_CLIENTE_B")
    df_cliente_b = normalize_history(df_cliente_b_raw, "CLIENTE_B")

    # Combinar históricos
    dfs_to_concat = []
    if df_cliente_a is not None and df_cliente_a.height > 0:
        dfs_to_concat.append(df_cliente_a)
    if df_cliente_b is not None and df_cliente_b.height > 0:
        dfs_to_concat.append(df_cliente_b)

    if not dfs_to_concat:
        print("[History] No se encontraron registros de historial para importar.")
        return

    df_history = pl.concat(dfs_to_concat, how="diagonal")
    print(f"[History] Registros totales combinados: {df_history.height}")

    # Ordenar cronológicamente para que el registro más reciente quede al final de cada duplicado
    # fecha_gestion puede contener valores nulos, los colocamos al inicio (nulls_last=False)
    df_history = df_history.sort("fecha_gestion", descending=False, nulls_last=False)

    # Deduplicar por el número de pedido conservando únicamente el último (el más reciente)
    df_history = df_history.unique(subset=["pedido"], keep="last")
    print(f"[History] Registros únicos (última gestión) a importar: {df_history.height}")


    # Subir a Supabase
    records = df_history.to_dicts()
    print(f"[History] Iniciando carga de {len(records)} registros en Supabase...")
    await utils.upsert_pedidos_to_supabase(records)
    print("[History] Importación completada.")

if __name__ == "__main__":
    asyncio.run(run_import())
