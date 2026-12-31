# ==============================================================================
# REGLAS ESPECÍFICAS DE CONTRASTE POR TURNO (MOM1, MOM2, NOCTURNO)
# ==============================================================================

from typing import Dict, Any, Optional

def evaluar_regla_mom1(fecha_ped: str, base_hoy: str, min_fin: int) -> Optional[Dict[str, Any]]:
    """Regla MOM1 Mañana: Contrastar si descarga hoy entre 12:00 (720m) y 17:59 (1079m) HE."""
    if fecha_ped == base_hoy and (720 <= min_fin <= 1079):
        return {
            "requiere_contraste": True,
            "turno": "MOM1",
            "etiqueta_turno": "MOM1 (Mañana)",
            "motivo": "MOM1: Descarga hoy entre 12:00 y 17:59 HE sin cargar"
        }
    return None

def evaluar_regla_mom2(fecha_ped: str, base_hoy: str, fecha_manana: str, min_fin: int, es_dia_completo: bool) -> Optional[Dict[str, Any]]:
    """Regla MOM2 Tarde: Contrastar pendientes de hoy + mañana hasta 11:59 HE (<=719m)."""
    if fecha_ped == base_hoy:
        return {
            "requiere_contraste": True,
            "turno": "MOM2",
            "etiqueta_turno": "MOM2 (Tarde)",
            "motivo": "MOM2: Pendiente del día de hoy sin cargar"
        }
    if fecha_ped == fecha_manana and min_fin <= 719 and not es_dia_completo:
        return {
            "requiere_contraste": True,
            "turno": "MOM2",
            "etiqueta_turno": "MOM2 (Tarde)",
            "motivo": "MOM2: Entrega mañana hasta 11:59 HE sin cargar"
        }
    return None
