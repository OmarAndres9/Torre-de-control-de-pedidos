import os
import io
import re
import unicodedata
from datetime import datetime
import polars as pl
from python_calamine import CalamineWorkbook
from typing import Union, Optional, List, Dict, Any, Set, Tuple
from .base import IngestaStrategy
from etl.pedido_utils import (
    expr_normalizar_pedido,
    PATRON_PEDIDO_VALIDO,
    normalizar_hora_excel,
    sanitizar_anio_fecha,
)


_VALORES_VACIOS_TEXTO = {
    "", "SIN DATOS", "SIN HORA", "SIN REFERENCIA", "SIN INFORMACIÓN", "SIN INFORMACION",
    "SIN INFO", "SIN TELEFONO", "SIN TELÉFONO", "NO TIENE", "N/A", "N/D", "S/D", "S/R",
    "-", "NAN", "NONE", "NULL",
}

_VALORES_VACIOS_TELEFONO = _VALORES_VACIOS_TEXTO | {"0", "0.0"}

_EXACT_PEDIDO = {
    "TRANSPORTE", "1 2 TRANSPORTE", "TTE", "PEDIDO", "N PEDIDO", "NO PEDIDO",
    "NUM PEDIDO", "NUMERO PEDIDO", "N TRANSPORTE", "NO TRANSPORTE",
    "NUM TRANSPORTE", "NUMERO TRANSPORTE", "ID PEDIDO", "ID TRANSPORTE",
    "COD PEDIDO", "CODIGO PEDIDO", "EXPEDICION", "N EXPEDICION",
    "NUM EXPEDICION", "CARGA", "N CARGA", "NUM CARGA", "ORDEN",
    "ORDEN CARGA", "N ORDEN", "NUMEROS ADICIONALES DEL CARGADOR",
    "NUMERO ADICIONAL DE CARGA", "NUMEROS ADICIONALES DE CARGA",
    "NUMERO ADICIONAL DEL CARGADOR", "N ADICIONAL DE CARGA",
    "N ADICIONAL DEL CARGADOR", "NUM ADICIONAL DE CARGA",
    "NUM ADICIONAL DEL CARGADOR",
    "PEDIDO CLIENTE", "PEDIDO CLIENTE", "TRANSPORTE CLIENTE", "TTE CLIENTE", "PED",
}

_EXACT_TELEFONO = {
    "TELEFONO", "TELEF", "TELF", "TLF", "TFNO", "TFN", "TEL", "TF",
    "MOVIL", "CELULAR", "WHATSAPP", "WSP", "TELEFONO CONDUCTOR",
    "TELEFONO CHOFER", "TELEFONO CONTACTO", "TFN CONDUCTOR", "TFN CHOFER",
    "TFNO CONDUCTOR", "TFNO CHOFER", "TELF CONDUCTOR", "TELF CHOFER",
    "TLF CONDUCTOR", "TLF CHOFER", "TEL CONDUCTOR", "TEL CHOFER",
    "MOVIL CONDUCTOR", "MOVIL CHOFER", "N TELEFONO", "NUM TELEFONO",
    "NUMERO TELEFONO", "TELEFONO 1", "TFN 1", "TFNO 1", "TELF 1", "TLF 1",
    "TEL 1", "MOVIL 1", "TELEFONO TRANSPORTISTA", "TELEFONO COLABORADOR",
    "TELEFONO 2", "TFN 2", "MOVIL 2",
}

_EXACT_ALIAS = {
    "ALIAS", "ALIAS CONDUCTOR", "ALIAS CHOFER", "CODIGO CONDUCTOR",
    "COD CONDUCTOR", "ID CONDUCTOR",
}
_EXACT_ALIAS_P2 = {"CODIGO", "COD", "RECURSO", "UNIDAD"}

_EXACT_AJENO = {
    "AJENO", "AJENOS", "COLABORADOR", "COLABORADORES", "COLAB",
    "TRANSPORTISTA", "TRANSPORTISTAS", "EMPRESA", "EMPRESA TRANSPORTE",
    "EMPRESA TRANSPORTISTA", "EMP TRANSPORTE", "EMP", "FLOTA", "PROVEEDOR",
    "AGENCIA", "AGENCIA TRANSPORTE", "SUBCONTRATA", "SUBCONTRATADO",
    "SUBCONTRATISTA", "TERCERO", "TERCEROS", "EXTERNO", "CARRIER",
    "OPERADOR LOGISTICO", "SOCIO", "TRANSPORTE EXTERNO", "PROPIO AJENO",
    "PROPIO O AJENO", "AJENO COLABORADOR", "COLABORADOR AJENO",
    "COLABORADOR TRANSPORTISTA", "TRANSPORTISTA AJENO",
    "NOMBRE TRANSPORTISTA", "NOMBRE COLABORADOR", "NOMBRE EMPRESA",
    "RAZON SOCIAL", "AUTONOMO", "COMPANIA", "TRANS",
}

_EXACT_CONDUCTOR = {
    "CONDUCTOR", "CHOFER", "NOMBRE CONDUCTOR", "NOMBRE CHOFER",
    "CHOFER CONDUCTOR", "CONDUCTOR CHOFER", "DRIVER", "MOTORISTA",
    "PILOTO", "COND", "CHOF", "CONDUCTOR 1", "CHOFER 1",
    "CONDUCTOR ASIGNADO", "CHOFER ASIGNADO", "DATOS CONDUCTOR",
    "NOMBRE Y APELLIDOS", "APELLIDOS Y NOMBRE",
}

_EXACT_REMOLQUE = {
    "REMOLQUE", "SEMI", "SEMIREMOLQUE", "SEMIRREMOLQUE", "SEMI REMOLQUE",
    "REMOLQUE SEMI", "MATRICULA REMOLQUE", "MATRICULA SEMI",
    "MAT REMOLQUE", "MAT SEMI", "PLATAFORMA", "REM", "REMO", "FRIGO",
    "FRIGORIFICO", "TAUTLINER", "LONA", "BANERA", "GONDOLA", "CISTERNA",
    "TRAILER", "N REMOLQUE", "NUM REMOLQUE",
}

_EXACT_MATRICULA = {
    "TRACTORA", "MATRICULA TRACTORA", "MAT TRACTORA", "CABEZA",
    "CABEZA TRACTORA", "CABINA", "MATRICULA", "MATRICULAS", "MAT",
    "PLACA", "CAMION", "VEHICULO", "MATRICULA CAMION", "MATRICULA VEHICULO",
    "N MATRICULA", "NUM MATRICULA", "TRACTORA REMOLQUE", "MATRICULA CONJUNTO",
}

_EXACT_REFERENCIA = {
    "REFERENCIA", "REFERENCIAS", "REF", "REF CLIENTE", "REF CARGA",
    "REF DESCARGA", "REF ENTREGA", "REF PEDIDO", "REFERENCIA CLIENTE",
    "REFERENCIA PEDIDO", "REFERENCIA CARGA", "REFERENCIA DESCARGA",
    "ALBARAN", "N ALBARAN", "NO ALBARAN", "NUM ALBARAN", "NUMERO ALBARAN",
    "ALB", "BOOKING", "LOCALIZADOR", "REF CLIENTE", "N ENTREGA", "NUM ENTREGA",
}

_EXACT_FECHA_P1 = {
    "FECHA ENTREGA", "FECHA DESCARGA", "F ENTREGA", "F DESCARGA",
    "FEC ENTREGA", "FEC DESCARGA", "DIA ENTREGA", "DIA DESCARGA",
    "FECHA CITA", "FECHA LLEGADA", "FECHA SERVICIO", "FECHA DRIVE",
    "FECHA PREVISTA", "FECHA PREF ENTREGA", "FECHA PREFERENTE ENTREGA",
}
_EXACT_FECHA_P2 = {
    "FECHA", "DIA", "FECHA CARGA", "F CARGA", "FEC CARGA",
    "FECHA TRANSPORTE", "FECHA PEDIDO", "FECHA RUTA",
}

_EXACT_HORA_P1 = {
    "HORA ENTREGA", "HORA DESCARGA", "H ENTREGA", "H DESCARGA",
    "HR ENTREGA", "HR DESCARGA", "HORARIO ENTREGA", "HORARIO DESCARGA",
    "HORA CITA", "CITA DESCARGA", "CITA ENTREGA", "VENTANA DESCARGA",
    "VENTANA ENTREGA", "VENTANA HORARIA", "PERIODO DESCARGA",
    "FRANJA HORARIA", "HORA DRIVE", "HORA LLEGADA", "SLOT", "SLOT DESCARGA",
    "H ENTREGA DESEADA", "HORA ENTREGA DESEADA", "HORA DESEADA",
}
_EXACT_HORA_P2 = {
    "HORA", "HORARIO", "CITA", "VENTANA", "HORA CARGA", "H CARGA",
    "TRAMO", "TURNO",
}

_EXACT_NOMBRE_DESTINO = {
    "DESTINARIO", "DESTINATARIO", "DESTINO", "NOMBRE DESTINO",
    "NOMBRE DE LA EMPRESA DESTINO", "NOMBRE EMPRESA DESTINO",
    "NOMBRE SOLICITANTE", "CLIENTE DESTINO",
}
_EXACT_LUGAR_DESTINO = {
    "LOCALIDAD", "POBLACION", "CIUDAD", "MUNICIPIO", "LUGAR DESTINO",
    "LUGAR DE DESTINO", "LUGAR DESCARGA", "LUGAR DE DESCARGA",
    "PROVINCIA DESTINO",
}
_EXACT_LUGAR_ORIGEN = {
    "ORIGEN", "LUGAR ORIGEN", "LUGAR DE ORIGEN", "LUGAR CARGA",
    "LUGAR DE CARGA", "PLANTA ORIGEN", "PLANTA CARGA", "FABRICA",
}
_EXACT_PRECIO = {
    "PRECIO", "PRECIO EUR", "PAGO", "COSTE", "COSTO", "TARIFA", "IMPORTE PAGO",
}
_EXACT_INGRESO = {
    "INGRESO", "INGRESO EUR", "INGRESOS", "FACTURACION", "VENTA",
}
_EXACT_MARGEN = {
    "MARGEN", "MARGEN EUR", "BENEFICIO",
}
_EXACT_PESO = {
    "PESO", "PESO TOTAL", "KILOS", "KG", "PESO KG", "PESO BRUTO",
}

_RE_TEL_WORD = re.compile(
    r"\b(TELEFONO|TELEFONOS|TELEF|TELF|TLF|TFNO|TFN|MOVIL|MOVILES|CELULAR|WHATSAPP|WSP|TEL|TF)\b"
)
_RE_AJENO_WORD = re.compile(
    r"\b(AJENO|AJENOS|COLABORADOR|COLABORADORES|COLAB|TRANSPORTISTA|TRANSPORTISTAS|PROVEEDOR|SUBCONTRAT\w*|AGENCIA|CARRIER|FLOTA|AUTONOMO|TERCERO|TERCEROS|EXTERNO)\b"
)
_RE_CONDUCTOR_WORD = re.compile(
    r"\b(CONDUCTOR|CONDUCTORES|CHOFER|CHOFERES|DRIVER|MOTORISTA)\b"
)
_RE_REMOLQUE_WORD = re.compile(
    r"\b(REMOLQUE|REMOLQUES|SEMI|SEMIREMOLQUE|SEMIRREMOLQUE|PLATAFORMA|TAUTLINER|FRIGO|FRIGORIFICO|CISTERNA|TRAILER)\b"
)
_RE_MATRICULA_WORD = re.compile(
    r"\b(TRACTORA|MATRICULA|MATRICULAS|PLACA|CABEZA|CABINA)\b"
)
_RE_REFERENCIA_WORD = re.compile(
    r"\b(REFERENCIA|REFERENCIAS|REF|ALBARAN|ALBARANES|ALB|BOOKING|LOCALIZADOR)\b"
)
_RE_HORA_WORD = re.compile(r"\b(HORA|HORARIO|CITA|VENTANA|SLOT|FRANJA)\b")


def _normalizar_nombre_columna(valor: Any) -> str:
    """
    Normaliza nombres de columnas de Excel eliminando BOM, tildes, símbolos 'º'/'°',
    saltos de línea, puntos y signos para comparación uniforme.
    """
    if valor is None:
        return ""
    s = str(valor).replace("\ufeff", "").replace("º", " ").replace("°", " ")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^A-Za-z0-9]+", " ", s).strip().upper()
    return s


def _limpiar_telefono_zona(valor: Any) -> Optional[str]:
    """Limpia un teléfono leído de zona, quitando sufijo '.0' y marcadores vacíos."""
    if valor is None:
        return None
    if isinstance(valor, float) and valor != valor:
        return None
    s = re.sub(r"\s+", " ", str(valor)).strip()
    if s.upper() in _VALORES_VACIOS_TELEFONO:
        return None
    s = re.sub(r"^(\d+)\.0+$", r"\1", s)
    return s if s and s.upper() not in _VALORES_VACIOS_TELEFONO else None


def _parse_float_zona(valor: Any) -> Optional[float]:
    """Convierte valores numéricos de Excel (incluidos importes europeos '452,28 €') a float."""
    if valor is None:
        return None
    if isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)):
        return None if (valor != valor) else float(valor)
    s = re.sub(r"\s+", "", str(valor)).replace("€", "").strip()
    if not s or s.upper() in _VALORES_VACIOS_TEXTO:
        return None
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        num = float(s)
        return None if (num != num) else num
    except (ValueError, TypeError):
        return None


def _clasificar_columna_zona(col_raw: Any) -> Optional[Tuple[str, int]]:
    """
    Clasifica un encabezado de hoja de zona a (campo_canonico, prioridad).
    Menor prioridad numérica indica mayor precisión de coincidencia.
    """
    key = _normalizar_nombre_columna(col_raw)
    if not key:
        return None

    # Fase 1: Coincidencias exactas prioritarias (antes del bloqueo de textos largos y regex)
    if key in _EXACT_PEDIDO:
        return ("pedido", 1)
    if key in _EXACT_TELEFONO:
        return ("telefono", 1)
    if key == "CONTACTO":
        return ("telefono", 3)
    if key in _EXACT_ALIAS:
        return ("alias", 1)
    if key in _EXACT_ALIAS_P2:
        return ("alias", 2)
    if key in _EXACT_NOMBRE_DESTINO:
        return ("nombre_destino", 1)
    if key in _EXACT_LUGAR_DESTINO:
        return ("lugar_destino", 1)
    if key in _EXACT_LUGAR_ORIGEN:
        return ("lugar_origen", 1)
    if key in _EXACT_AJENO:
        return ("ajeno", 1)
    if key in _EXACT_CONDUCTOR:
        return ("conductor", 1)
    if key == "NOMBRE":
        return ("conductor", 3)
    if key in _EXACT_REMOLQUE:
        return ("remolque", 1)
    if key in _EXACT_MATRICULA:
        return ("matricula", 1)
    if key in _EXACT_REFERENCIA:
        return ("referencia", 1)
    if key in _EXACT_FECHA_P1:
        return ("fecha_entrega_drive", 1)
    if key in _EXACT_FECHA_P2:
        return ("fecha_entrega_drive", 2)
    if key in _EXACT_HORA_P1:
        return ("hora_entrega_drive", 1)
    if key in _EXACT_HORA_P2:
        return ("hora_entrega_drive", 2)
    if key in _EXACT_PRECIO:
        return ("precio", 1)
    if key in _EXACT_INGRESO:
        return ("ingreso", 1)
    if key in _EXACT_MARGEN:
        return ("margen", 1)
    if key in _EXACT_PESO:
        return ("peso", 1)

    # Bloquear textos largos / notas operativas antes de aplicar heurísticas regex/subcadena
    if len(key) > 55 or len(key.split()) > 8:
        return None

    # Fase 2: Coincidencias por patrón / subcadena
    if (
        ("TRANSPORTE" in key and not any(ex in key for ex in ("TIPO", "EMPRESA", "COMENTARIO", "ESTADO", "AGENCIA", "COSTE", "PRECIO", "OBSERVACION")))
        or ("PEDIDO" in key and not any(ex in key for ex in ("ESTADO", "TIPO", "FECHA", "OBSERVACION", "COMENTARIO")))
        or (
            bool(re.search(r"\bTTE\b", key))
            and len(key.split()) <= 3
            and not any(ex in key for ex in ("GASTO", "NOTA", "OBSERV", "COMENTAR", "REPALET", "TIPO", "PRECIO", "COSTE"))
        )
        or "EXPEDICION" in key
        or bool(re.search(r"\bNUMER\w*\s+ADICIONAL\w*\b|\bADICIONAL(?:ES)?\s+DE(?:L)?\s+CARGA(?:DOR)?\b|\bN\s+ADICIONAL\b", key))
    ):
        return ("pedido", 2)

    if _RE_TEL_WORD.search(key):
        return ("telefono", 2)
    if re.search(r"\bCONTACTO\b", key) and not any(ex in key for ex in ("NOMBRE", "EMAIL", "CORREO", "MAIL")):
        return ("telefono", 3)

    if _RE_AJENO_WORD.search(key) or (re.search(r"\bEMPRESA\b", key) and not any(ex in key for ex in ("DESTINO", "CLIENTE", "CARGADOR"))):
        return ("ajeno", 2)

    if _RE_CONDUCTOR_WORD.search(key) and not any(ex in key for ex in ("DNI", "NIF", "EMAIL", "CORREO", "MAIL", "ALIAS", "TELEFONO", "TFN", "TFNO", "TELF", "TLF", "TEL", "MOVIL")):
        return ("conductor", 2)

    if _RE_REMOLQUE_WORD.search(key):
        return ("remolque", 2)

    if _RE_MATRICULA_WORD.search(key):
        return ("matricula", 2)

    if _RE_REFERENCIA_WORD.search(key) and not any(ex in key for ex in ("ESTADO", "FOTO", "TIENE", "URL", "PDF")):
        return ("referencia", 2)

    if re.search(r"\b(FECHA|FEC)\b", key) and re.search(r"\b(ENTREGA|DESCARGA|CITA|DRIVE|SERVICIO|LLEGADA)\b", key):
        return ("fecha_entrega_drive", 1)
    if re.search(r"\bFECHA\b", key) and not any(ex in key for ex in ("CREACION", "ALTA", "FACTURA", "GESTION", "MODIFICACION", "ACTUALIZACION")):
        return ("fecha_entrega_drive", 2)

    if _RE_HORA_WORD.search(key) and not any(ex in key for ex in ("COMENTARIO", "REGISTRO", "ACTUALIZACION", "CREACION")):
        return ("hora_entrega_drive", 3)

    return None


def _expr_limpiar_texto_zona(col_name: str) -> pl.Expr:
    """Limpia espacios y convierte marcadores vacíos en nulo real para coalescencia."""
    stripped = pl.col(col_name).cast(pl.Utf8, strict=False).str.replace_all(r"\s+", " ").str.strip_chars()
    return (
        pl.when(stripped.str.to_uppercase().is_in(list(_VALORES_VACIOS_TEXTO)))
        .then(None)
        .otherwise(stripped)
    )


def _sanitizar_fecha_str(val: Optional[str]) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_iso:
        return sanitizar_anio_fecha(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3)))
    m_es = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})", s)
    if m_es:
        d, m, y = int(m_es.group(1)), int(m_es.group(2)), int(m_es.group(3))
        if y < 100:
            y += 2000
        return sanitizar_anio_fecha(y, m, d)
    return None

MESES_ES = {
    "ENERO": 1, "FEBRERO": 2, "MARZO": 3, "ABRIL": 4, "MAYO": 5, "JUNIO": 6,
    "JULIO": 7, "AGOSTO": 8, "SEPTIEMBRE": 9, "SETIEMBRE": 9, "OCTUBRE": 10,
    "NOVIEMBRE": 11, "DICIEMBRE": 12
}

NOMBRES_MES = {v: k.capitalize() for k, v in MESES_ES.items() if k != "SETIEMBRE"}

class ZoneExcelStrategy(IngestaStrategy):
    def __init__(self, zona_name: str):
        """
        Args:
            zona_name (str): Nombre de la zona ('Norte', 'Sur', 'Centro', 'Oeste', 'Intercompany')
        """
        self.zona_name = zona_name
        self.advertencias: List[str] = []
        self.metadatos_auditoria: Dict[str, Any] = {}

    def _auditar_temporalidad(self, filename: str, sheet_names: List[str]) -> List[str]:
        """
        Analiza si el mes expresado en los nombres de las hojas coincide con el mes
        nominal del archivo o con la jornada operativa actual, previniendo el uso de plantillas desfasadas.
        """
        advertencias = []
        fname_upper = filename.upper()
        mes_archivo = None
        for mes_nombre, mes_num in MESES_ES.items():
            if mes_nombre in fname_upper:
                mes_archivo = mes_num
                break

        meses_encontrados: Set[int] = set()
        patron_ddmm = re.compile(r"^([0-3][0-9])([0-1][0-9])$")
        patron_sep = re.compile(r"^([0-3]?[0-9])[-_/\. ]([0-1]?[0-9])")

        for s in sheet_names:
            s_clean = s.strip()
            m = patron_ddmm.match(s_clean)
            if m:
                dia, mes = int(m.group(1)), int(m.group(2))
                if 1 <= dia <= 31 and 1 <= mes <= 12:
                    meses_encontrados.add(mes)
                    continue
            m_sep = patron_sep.match(s_clean)
            if m_sep:
                dia, mes = int(m_sep.group(1)), int(m_sep.group(2))
                if 1 <= dia <= 31 and 1 <= mes <= 12:
                    meses_encontrados.add(mes)

        mes_actual = datetime.now().month

        if mes_archivo and meses_encontrados:
            if mes_archivo not in meses_encontrados:
                nombres_hojas = [NOMBRES_MES.get(m, str(m)) for m in sorted(meses_encontrados)]
                msg = (
                    f"Discrepancia temporal: El archivo indica en su nombre '{NOMBRES_MES.get(mes_archivo)}', "
                    f"pero sus hojas operativas corresponden a {', '.join(nombres_hojas)}. "
                    f"Los pedidos del mes actual no se verán reflejados."
                )
                advertencias.append(msg)
        elif not mes_archivo and meses_encontrados:
            if mes_actual not in meses_encontrados:
                nombres_hojas = [NOMBRES_MES.get(m, str(m)) for m in sorted(meses_encontrados)]
                msg = (
                    f"Aviso de temporalidad: Las hojas operativas del archivo corresponden a "
                    f"{', '.join(nombres_hojas)}, mientras que el mes operativo en curso es {NOMBRES_MES.get(mes_actual)}. "
                    f"Verifique si requiere procesar el libro de tráfico de la jornada actual."
                )
                advertencias.append(msg)

        self.metadatos_auditoria = {
            "mes_archivo": mes_archivo,
            "meses_hojas": sorted(list(meses_encontrados)),
            "mes_actual": mes_actual
        }
        self.advertencias.extend(advertencias)
        return advertencias

    def extraer_datos(self, file_input: Union[str, bytes, io.BytesIO], filename: Optional[str] = None) -> pl.DataFrame:
        self.advertencias = []
        self.metadatos_auditoria = {}
        if isinstance(file_input, (bytes, bytearray)):
            file_buffer = io.BytesIO(file_input)
            fname = filename or f"{self.zona_name}.xlsx"
            print(f"[{self.zona_name}] Procesando archivo en MEMORIA RAM: {fname}")
        elif isinstance(file_input, io.BytesIO):
            file_buffer = file_input
            fname = filename or f"{self.zona_name}.xlsx"
            print(f"[{self.zona_name}] Procesando archivo en MEMORIA RAM: {fname}")
        elif isinstance(file_input, str):
            if not os.path.exists(file_input):
                print(f"[{self.zona_name}] Archivo no encontrado: {file_input}")
                return pl.DataFrame()
            file_buffer = file_input
            fname = filename or os.path.basename(file_input)
            print(f"[{self.zona_name}] Procesando archivo: {file_input}")
        else:
            return pl.DataFrame()
        
        try:
            if isinstance(file_buffer, io.BytesIO):
                file_buffer.seek(0)
                workbook = CalamineWorkbook.from_filelike(file_buffer)
            else:
                workbook = CalamineWorkbook.from_path(file_buffer)
            sheet_names = workbook.sheet_names
            # Auditoría semántica de temporalidad (mes de hojas vs mes de archivo/sistema)
            advs = self._auditar_temporalidad(fname, sheet_names)
            for adv in advs:
                print(f"[{self.zona_name}] [ALERTA TEMPORAL] {adv}")
        except Exception as e:
            print(f"[{self.zona_name}] Error leyendo hojas con Calamine: {e}")
            return pl.DataFrame()

        all_dfs = []

        IGNORAR_HOJAS = [
            "RESUMEN", "PORTADA", "LEYENDA", "GRAFICO", "GRAFICA", "INSTRUCCION",
            "CONFIG", "TOTAL", "PLANTILLA", "CONDUCTOR", "CHOFER", "FLOTA",
            "DPCACHE", "CACHE", "FACTURAR", "PRECIO", "PROVEEDOR", "RECURSO",
            "APUNTE", "INFORMACION GENERAL", "INCIDENC", "CAMIONES CAMP",
            "TABLA TRANSPORTISTA", "ENVASES", "HOJA1", "SHEET1",
        ]
        for sheet in sheet_names:
            sheet_clean = sheet.strip()
            sheet_upper = _normalizar_nombre_columna(sheet_clean)

            # Descartar hojas de metadatos o listas auxiliares sin tráfico operativo
            if any(ign in sheet_upper for ign in IGNORAR_HOJAS):
                continue

            # Filtrar hojas según las reglas del Power Query M para Intercompany
            if self.zona_name == "Intercompany":
                if "-" not in sheet:
                    continue

            # Leer la hoja
            try:
                if isinstance(file_buffer, io.BytesIO):
                    file_buffer.seek(0)

                if self.zona_name == "Intercompany":
                    # M code para Intercompany: Skip 1 fila y quitar la primera columna
                    df_raw = pl.read_excel(file_buffer, sheet_name=sheet, has_header=False)
                    if df_raw.height <= 2:
                        continue
                    
                    # Saltar primera fila (skip 1) y eliminar primera columna
                    df_clean = df_raw.slice(2) # En Polars slice(offset, length=None)
                    col_names = df_clean.columns
                    df_clean = df_clean.drop(col_names[0])
                    
                    # Usar la fila 1 como encabezados (promover encabezados únicos)
                    headers = df_raw.slice(1, 1).rows()[0][1:]
                    unique_headers = []
                    seen_headers = {}
                    for i, h in enumerate(headers):
                        name = str(h).strip() if h is not None and str(h).strip() else f"Col_{i}"
                        if name in seen_headers:
                            seen_headers[name] += 1
                            unique_headers.append(f"{name}_{seen_headers[name]}")
                        else:
                            seen_headers[name] = 0
                            unique_headers.append(name)
                    df_clean.columns = unique_headers
                else:
                    # Hojas normales
                    df_clean = pl.read_excel(file_buffer, sheet_name=sheet, has_header=True)
            except Exception as e:
                print(f"[{self.zona_name}] Error leyendo hoja {sheet}: {e}")
                continue

            if df_clean.height == 0:
                continue

            # Estandarizar columnas del DataFrame
            df_norm = self._normalizar_columnas(df_clean, sheet, fname)
            if df_norm is not None and df_norm.height > 0:
                all_dfs.append(df_norm)

        if not all_dfs:
            return pl.DataFrame()

        # Combinar todos los dataframes de las hojas
        res_df = pl.concat(all_dfs, how="diagonal")
        return self._consolidar_multiparadas(res_df)

    def _consolidar_multiparadas(self, df: pl.DataFrame) -> pl.DataFrame:
        """
        Consolida pedidos que tienen múltiples paradas/descargas (más de una referencia u horario).
        Agrupa por 'pedido' y concatena las referencias distintas, horarios y hojas de carga.
        """
        if df.height == 0 or "pedido" not in df.columns:
            return df

        agg_exprs = []
        if "referencia" in df.columns:
            agg_exprs.append(
                pl.col("referencia").cast(pl.Utf8).filter(pl.col("referencia").is_not_null() & (pl.col("referencia").str.strip_chars() != "")).unique(maintain_order=True).str.join(", ").alias("referencia")
            )
        if "hora_entrega_drive" in df.columns:
            agg_exprs.append(
                pl.col("hora_entrega_drive").cast(pl.Utf8).filter(pl.col("hora_entrega_drive").is_not_null() & (pl.col("hora_entrega_drive").str.strip_chars() != "")).unique(maintain_order=True).str.join(" / ").alias("hora_entrega_drive")
            )
        for c in ["fecha_entrega_drive", "fecha_drive", "fecha_base", "remolque", "matricula", "telefono", "ajeno", "conductor", "alias", "nombre_destino", "lugar_destino", "lugar_origen", "zona", "archivo_origen"]:
            if c in df.columns:
                agg_exprs.append(pl.col(c).cast(pl.Utf8).filter(pl.col(c).is_not_null()).first().alias(c))
        for c_num in ["precio", "ingreso", "margen", "peso"]:
            if c_num in df.columns:
                agg_exprs.append(pl.col(c_num).cast(pl.Float64, strict=False).filter(pl.col(c_num).is_not_null()).first().alias(c_num))
        if "origen_hoja" in df.columns:
            agg_exprs.append(
                pl.col("origen_hoja").cast(pl.Utf8).filter(pl.col("origen_hoja").is_not_null()).unique(maintain_order=True).str.join(", ").alias("origen_hoja")
            )

        try:
            return df.group_by("pedido").agg(agg_exprs)
        except Exception as e:
            print(f"[{self.zona_name}] Advertencia al consolidar multiparadas: {e}")
            return df.unique(subset=["pedido"], keep="first")

    def _detectar_fila_encabezados(self, df: pl.DataFrame) -> pl.DataFrame:
        """
        Si los encabezados actuales no contienen columna de pedido, escanea hasta
        las primeras 8 filas buscando la fila real de encabezados tras posibles banners.
        """
        tiene_pedido_actual = any(
            (clf := _clasificar_columna_zona(c)) is not None and clf[0] == "pedido"
            for c in df.columns
        )
        if tiene_pedido_actual or df.height <= 1:
            return df

        best_row_idx: Optional[int] = None
        best_score: Tuple[int, int] = (-1, -1)
        max_scan = min(8, df.height - 1)

        for r_idx in range(max_scan):
            row_vals = df.row(r_idx)
            targets_found: Set[str] = set()
            for cell in row_vals:
                clf = _clasificar_columna_zona(cell)
                if clf is not None:
                    targets_found.add(clf[0])
            if "pedido" in targets_found:
                score = (1 if len(targets_found) >= 2 else 0, len(targets_found))
                if score > best_score:
                    best_score = score
                    best_row_idx = r_idx
                if len(targets_found) >= 4:
                    break

        if best_row_idx is None:
            return df

        raw_headers = [
            re.sub(r"\s+", " ", str(x)).strip() if x is not None and str(x).strip() else f"Col_{i}"
            for i, x in enumerate(df.row(best_row_idx))
        ]
        unique_headers: List[str] = []
        seen_headers: Dict[str, int] = {}
        for h in raw_headers:
            if h in seen_headers:
                seen_headers[h] += 1
                unique_headers.append(f"{h}_{seen_headers[h]}")
            else:
                seen_headers[h] = 0
                unique_headers.append(h)

        df_slice = df.slice(best_row_idx + 1)
        df_slice.columns = unique_headers
        return df_slice

    def _normalizar_columnas(self, df: pl.DataFrame, sheet_name: str, filename: str) -> Optional[pl.DataFrame]:
        df = self._detectar_fila_encabezados(df)

        # Clasificar cada columna con su prioridad y posición original
        candidates_by_target: Dict[str, List[Tuple[int, int, str]]] = {}
        unmapped_cols: List[str] = []
        for idx, col_name in enumerate(df.columns):
            clf = _clasificar_columna_zona(col_name)
            if clf is None:
                unmapped_cols.append(col_name)
                continue
            target, priority = clf
            candidates_by_target.setdefault(target, []).append((priority, idx, col_name))

        if "pedido" not in candidates_by_target:
            return None

        for target_list in candidates_by_target.values():
            target_list.sort(key=lambda item: (item[0], item[1]))

        coalesce_targets = {
            "telefono", "ajeno", "conductor", "remolque", "matricula",
            "referencia", "nombre_destino", "lugar_destino", "lugar_origen",
        }
        numeric_targets = {"precio", "ingreso", "margen", "peso"}
        target_cols = [
            "pedido", "referencia", "telefono", "ajeno", "conductor", "remolque",
            "matricula", "fecha_entrega_drive", "hora_entrega_drive", "alias",
            "nombre_destino", "lugar_destino", "lugar_origen",
            "precio", "ingreso", "margen", "peso",
        ]

        select_exprs: List[pl.Expr] = []
        for tc in target_cols:
            cands = candidates_by_target.get(tc, [])
            if not cands:
                dtype_lit = pl.Float64 if tc in numeric_targets else pl.Utf8
                select_exprs.append(pl.lit(None).cast(dtype_lit).alias(tc))
            elif tc in coalesce_targets and len(cands) > 1:
                cleaned_exprs = [_expr_limpiar_texto_zona(col_orig) for _, _, col_orig in cands]
                select_exprs.append(pl.coalesce(cleaned_exprs).alias(tc))
            else:
                select_exprs.append(pl.col(cands[0][2]).alias(tc))

        df_final = df.select(select_exprs)

        # Retrocompatibilidad: si solo existe MATRICULA/TRACTORA (sin columna REMOLQUE aparte),
        # poblar también 'remolque' como hacía históricamente y conservar 'matricula'.
        if "remolque" not in candidates_by_target and "matricula" in candidates_by_target:
            df_final = df_final.with_columns([pl.col("matricula").alias("remolque")])

        # Normalizar la clave de enlace (quita espacios y el sufijo '.0' de Excel: 28019794.0 -> 28019794)
        df_final = df_final.with_columns([expr_normalizar_pedido("pedido")])

        # Un pedido válido es numérico (7-9 dígitos, empieza por 2). Todo lo demás (matrículas,
        # teléfonos, nombres de transportista, códigos de recurso) NO es un pedido y se descarta.
        es_valido = pl.col("pedido").is_not_null() & pl.col("pedido").str.contains(PATRON_PEDIDO_VALIDO)
        filas_invalidas = df_final.filter(~es_valido)
        if filas_invalidas.height > 0:
            muestras_descarte = filas_invalidas["pedido"].to_list()[:5]
            print(f"[{self.zona_name} - {sheet_name}] Descartadas {filas_invalidas.height} filas cuyo 'pedido' no es un número de pedido válido (ejemplos: {muestras_descarte})")

        df_final = df_final.filter(es_valido)

        if df_final.height == 0:
            return None

        # Limpiar textos de "SIN DATOS", marcadores y espacios vacíos convirtiéndolos en None
        limpieza_cols = [
            "referencia", "ajeno", "conductor", "remolque", "matricula", "alias",
            "hora_entrega_drive", "nombre_destino", "lugar_destino", "lugar_origen",
        ]
        df_final = df_final.with_columns([_expr_limpiar_texto_zona(lc).alias(lc) for lc in limpieza_cols if lc in df_final.columns])

        for nc in numeric_targets:
            if nc in df_final.columns:
                df_final = df_final.with_columns([
                    pl.col(nc)
                    .cast(pl.Utf8, strict=False)
                    .map_elements(_parse_float_zona, return_dtype=pl.Float64)
                    .alias(nc)
                ])

        if "telefono" in df_final.columns:
            df_final = df_final.with_columns([
                pl.col("telefono")
                .cast(pl.Utf8, strict=False)
                .map_elements(_limpiar_telefono_zona, return_dtype=pl.Utf8)
                .alias("telefono")
            ])

        for col_upper in ("remolque", "matricula"):
            if col_upper in df_final.columns:
                df_final = df_final.with_columns([pl.col(col_upper).str.to_uppercase().alias(col_upper)])

        if "hora_entrega_drive" in df_final.columns:
            df_final = df_final.with_columns([
                pl.col("hora_entrega_drive")
                .cast(pl.Utf8, strict=False)
                .map_elements(normalizar_hora_excel, return_dtype=pl.Utf8)
                .alias("hora_entrega_drive")
            ])

        # Validar y limpiar fecha_entrega_drive (rechaza épocas < 2020 y corrige años futuros anómalos)
        if "fecha_entrega_drive" in df_final.columns:
            df_final = df_final.with_columns([
                pl.col("fecha_entrega_drive")
                .cast(pl.Utf8, strict=False)
                .map_elements(_sanitizar_fecha_str, return_dtype=pl.Utf8)
                .alias("fecha_entrega_drive")
            ])

        # Inferir fecha a partir del nombre de la hoja si fecha_entrega_drive es nula (ej: '0610' -> 2026-10-06)
        m_hoja = re.search(r"\b([0-3][0-9])([0-1][0-9])\b", sheet_name)
        if m_hoja:
            dia_int, mes_int = int(m_hoja.group(1)), int(m_hoja.group(2))
            if 1 <= dia_int <= 31 and 1 <= mes_int <= 12:
                dia, mes = f"{dia_int:02d}", f"{mes_int:02d}"
                anio_hoja = datetime.now().year
                fecha_infe = f"{anio_hoja}-{mes}-{dia}"
                if "fecha_entrega_drive" in df_final.columns:
                    df_final = df_final.with_columns([
                        pl.when(pl.col("fecha_entrega_drive").is_null())
                        .then(pl.lit(fecha_infe))
                        .otherwise(pl.col("fecha_entrega_drive"))
                        .alias("fecha_entrega_drive")
                    ])
                else:
                    df_final = df_final.with_columns([pl.lit(fecha_infe).alias("fecha_entrega_drive")])

        # Poblar también fecha_drive y fecha_base con el mismo valor para compatibilidad bidireccional
        if "fecha_entrega_drive" in df_final.columns:
            df_final = df_final.with_columns([
                pl.col("fecha_entrega_drive").alias("fecha_drive"),
                pl.col("fecha_entrega_drive").alias("fecha_base")
            ])

        # Diagnóstico conciso si hay pedidos válidos sin columnas clave mapeadas
        faltantes = [c for c in ("telefono", "ajeno", "conductor") if c in df_final.columns and df_final[c].null_count() == df_final.height]
        if faltantes and unmapped_cols:
            print(
                f"[{self.zona_name} - {sheet_name}] Aviso de mapeo: pedidos={df_final.height}, "
                f"sin datos en {faltantes}. Encabezados no mapeados: {unmapped_cols}"
            )

        # Asegurar tipos homogéneos (Utf8 para campos de texto/fechas heterogéneas, Float64 para numéricos)
        # para evitar SchemaError al concatenar distintas hojas del mismo Excel
        cast_exprs = []
        for c in df_final.columns:
            if c in numeric_targets:
                cast_exprs.append(pl.col(c).cast(pl.Float64, strict=False).alias(c))
            elif c not in ["zona", "archivo_origen", "origen_hoja"]:
                cast_exprs.append(pl.col(c).cast(pl.Utf8, strict=False).alias(c))
        if cast_exprs:
            df_final = df_final.with_columns(cast_exprs)

        # Agregar columnas de metadatos
        df_final = df_final.with_columns([
            pl.lit(self.zona_name).alias("zona"),
            pl.lit(filename).alias("archivo_origen"),
            pl.lit(sheet_name).alias("origen_hoja")
        ])

        return df_final
