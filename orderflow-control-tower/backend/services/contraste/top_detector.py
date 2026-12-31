# ==============================================================================
# DETECCIÓN DE DESTINOS PRIORITARIOS TOP (ORDERFLOW CONTROL TOWER)
# ==============================================================================

import re
import unicodedata
from typing import Optional

TOP_KEYWORDS = [
    "HIPERMERCADO NORTE",
    "MERCADOS IBERICOS",
    "SUPERCADENA CENTRAL",
    "DISTRIBUIDORA SUR",
    "GRUPO COMERCIAL ESTE",
    "GCE",
    "CADENA GLOBAL"
]

def normalizar_texto(txt: Optional[str]) -> str:
    """Quita tildes, caracteres especiales y convierte a mayúsculas."""
    if not txt:
        return ""
    txt_norm = unicodedata.normalize("NFD", str(txt))
    txt_sin_tildes = "".join(c for c in txt_norm if unicodedata.category(c) != "Mn")
    return txt_sin_tildes.upper().strip()

def es_destino_top(nombre_destino: Optional[str]) -> bool:
    """Determina si el destino corresponde a una cuenta TOP de gran volumen."""
    if not nombre_destino:
        return False
    texto_norm = normalizar_texto(nombre_destino)
    for kw in TOP_KEYWORDS:
        kw_norm = normalizar_texto(kw)
        patron = rf"\b{re.escape(kw_norm)}\b"
        if re.search(patron, texto_norm, re.IGNORECASE):
            return True
    return False
