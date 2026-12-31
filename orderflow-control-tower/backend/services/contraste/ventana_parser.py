# ==============================================================================
# PARSER ATÓMICO DE LÍMITES DE VENTANA DE DESCARGA
# ==============================================================================

import re
from typing import Dict, Any, Optional

def extraer_minutos_fin_ventana(texto_ventana: Optional[str]) -> int:
    """
    Extrae la hora final de descarga en minutos desde las 00:00 (0 a 1439).
    Si no encuentra hora final, devuelve 1439 (23:59).
    """
    if not texto_ventana:
        return 1439
    
    texto = str(texto_ventana).strip()
    # Buscar formato HH:MM o H:MM (ej. 17:59, 12:00, 8:00 - 12:00)
    horas = re.findall(r"\b([0-2]?[0-9]):([0-5][0-9])\b", texto)
    if not horas:
        return 1439

    # Si hay rango (ej. 08:00 - 12:00), la última hora es la hora final
    h_str, m_str = horas[-1]
    h, m = int(h_str), int(m_str)
    return min(h * 60 + m, 1439)

def es_ventana_dia_completo(texto_ventana: Optional[str]) -> bool:
    """Verifica si la ventana es genérica de 24 horas (00:00 - 23:59)."""
    if not texto_ventana:
        return False
    t = str(texto_ventana).strip()
    return "00:00" in t and ("23:59" in t or "24:00" in t)
