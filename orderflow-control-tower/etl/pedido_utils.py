# ==============================================================================
# NORMALIZACIÓN DEL NÚMERO DE PEDIDO (clave de enlace TMS <-> Zonas)
# TMS: "Números adicionales del cargador" | Zonas: TRANSPORTE / TTE / PEDIDO
# Ambos se guardan como `pedido`; el enlace es por coincidencia exacta de texto,
# por lo que deben normalizarse igual en todos los orígenes.
# ==============================================================================

import re
from datetime import datetime, date
from typing import Any, Optional
import polars as pl

# Un pedido válido es numérico, de 7 a 9 dígitos y empieza por 2 (p. ej. 27946557).
# Descarta matrículas, teléfonos (empiezan por 6/7/9), nombres y códigos de recurso.
# Acepta pedidos CLIENTE_A y CLIENTE_B (7-9 dígitos empezando por 2 o 3, ej. 28xxxxxx y 38xxxxxxx).
PATRON_PEDIDO_VALIDO = r"^[23][0-9]{6,8}$"
_RE_PEDIDO_VALIDO = re.compile(PATRON_PEDIDO_VALIDO)

_VALORES_HORA_VACIOS = {
    "", "SIN DATOS", "SIN HORA", "SIN FECHA", "SIN REFERENCIA", "SIN INFORMACION",
    "SIN INFORMACIÓN", "SIN INFO", "SIN TELEFONO", "SIN TELÉFONO",
    "-", "0", "0.0", "NAT", "NAN", "NONE", "NULL", "N/A", "N/D", "S/D", "S/R"
}

_RE_EPOCH_DATE = re.compile(
    r"(?:\b1899[-/]12[-/](?:30|31)|\b1900[-/]0?1[-/]0?[01]|\b(?:30|31)[/-]12[/-]1899|\b0?[01][/-]0?1[/-]1900)(?:[T\s]+)?"
)


def sanitizar_anio_fecha(year: int, month: int, day: int) -> Optional[str]:
    """
    Valida y sanea una fecha (año, mes, día):
    - Rechaza fechas época de Excel / históricas corruptas (año < 2020 -> None).
    - Corrige años futuros anómalos por error tipográfico (ej. 2029 -> año actual).
    """
    if not (1 <= month <= 12 and 1 <= day <= 31):
        return None
    if year < 2020:
        return None
    curr_year = datetime.now().year
    if year > curr_year + 1:
        year = curr_year
    if month == 2 and day == 29:
        try:
            date(year, month, day)
        except ValueError:
            day = 28
    try:
        return date(year, month, day).strftime("%Y-%m-%d")
    except ValueError:
        return None


def normalizar_hora_excel(valor: Any) -> Optional[str]:
    """
    Normaliza cadenas de hora o ventana procedentes de Excel:
    - Convierte objetos datetime o fracciones decimales de día (0.25 -> '06:00').
    - Elimina fechas época corruptas de Excel ('1899-12-31 ', '31/12/1899 ') antes de separar por '/'.
    - Recorta segundos ':00' y normaliza a formato HH:MM.
    """
    if valor is None:
        return None
    if isinstance(valor, float) and (valor != valor):
        return None
    if isinstance(valor, datetime):
        return valor.strftime("%H:%M")

    s = re.sub(r"\s+", " ", str(valor)).strip()
    if s.upper() in _VALORES_HORA_VACIOS:
        return None

    # Fracción decimal de día de Excel (ej: 0.25 -> 06:00, 0.75 -> 18:00)
    if re.match(r"^0(?:\.\d+)?$", s) and s != "0":
        try:
            total_min = round(float(s) * 24 * 60) % (24 * 60)
            return f"{total_min // 60:02d}:{total_min % 60:02d}"
        except Exception:
            pass

    # Eliminar prefijos de época Excel ANTES de dividir posibles multiparadas por '/'
    s = _RE_EPOCH_DATE.sub("", s).strip()
    if not s or s.upper() in _VALORES_HORA_VACIOS:
        return None

    # H:MM:SS -> HH:MM (si hora en 0..23)
    def _pad_hms(m):
        h_val = int(m.group(1))
        if 0 <= h_val <= 23:
            return f"{h_val:02d}:{m.group(2)}"
        return m.group(0)

    s = re.sub(r"\b(\d{1,2}):(\d{2}):\d{2}\b", _pad_hms, s)
    # Un solo dígito en hora H:MM -> 0H:MM
    s = re.sub(r"\b(\d):(\d{2})\b", lambda m: f"0{m.group(1)}:{m.group(2)}", s)

    # Limpiar barras y espacios alrededor de '/' descartando segmentos vacíos
    segmentos = [re.sub(r"\s+", " ", seg).strip() for seg in s.split("/")]
    segmentos = [seg for seg in segmentos if seg and seg.upper() not in _VALORES_HORA_VACIOS]
    if not segmentos:
        return None
    return " / ".join(segmentos)


def normalizar_pedido(valor) -> str:
    """Quita espacios, ceros a la izquierda ('0028043523' -> '28043523') y el sufijo decimal '.0' de Excel (28019794.0 -> 28019794)."""
    if valor is None:
        return ""
    s = str(valor).strip()
    s = re.sub(r"\.0+$", "", s)
    s = s.lstrip("0")
    return s


def es_pedido_valido(valor) -> bool:
    """True si el valor normalizado tiene forma de número de pedido."""
    return bool(_RE_PEDIDO_VALIDO.match(normalizar_pedido(valor)))


def expr_normalizar_pedido(col: str = "pedido") -> pl.Expr:
    """Expresión Polars equivalente a normalizar_pedido para una columna."""
    return (
        pl.col(col).cast(pl.Utf8, strict=False)
        .str.strip_chars()
        .str.replace(r"\.0+$", "")
        .str.strip_chars_start("0")
        .alias(col)
    )
