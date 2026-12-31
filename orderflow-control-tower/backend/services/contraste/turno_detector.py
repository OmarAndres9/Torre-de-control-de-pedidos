# ==============================================================================
# DETECCIÓN DE TURNO OPERATIVO HORARIO (ORDERFLOW CONTROL TOWER)
# ==============================================================================

from typing import Dict, Any

def obtener_turno_actual(minutos_dia: int) -> Dict[str, str]:
    """
    Calcula el turno operativo según la hora oficial en España:
    - MOM1 / Mañana: 06:00 – 13:59 (minutos: 360 – 839)
    - MOM2 / Tarde:  14:00 – 21:59 (minutos: 840 – 1319)
    - Nocturno / TOP: 22:00 – 05:59 (minutos: 1320 – 1440 y 0 – 359)
    """
    if 360 <= minutos_dia < 840:
        return {
            "codigo": "MOM1",
            "nombre": "MOM1 / Turno Mañana",
            "franja": "06:00 – 13:59 HE"
        }
    if 840 <= minutos_dia < 1320:
        return {
            "codigo": "MOM2",
            "nombre": "MOM2 / Turno Tarde",
            "franja": "14:00 – 21:59 HE"
        }
    return {
        "codigo": "NOCTURNO",
        "nombre": "Nocturno / TOP",
        "franja": "22:00 – 05:59 HE"
    }
