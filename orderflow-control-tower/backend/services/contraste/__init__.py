# ==============================================================================
# ARCHIVO BARRIL: SERVICIO DE CONTRASTE Y TURNOS (BACKEND)
# ==============================================================================

from .hora_espanola import obtener_hora_actual_espana
from .turno_detector import obtener_turno_actual
from .top_detector import es_destino_top, TOP_KEYWORDS
from .carga_detector import ha_cargado_pedido
from .ventana_parser import extraer_minutos_fin_ventana, es_ventana_dia_completo
from .evaluador_contraste import evaluar_contraste_carga

__all__ = [
    "obtener_hora_actual_espana",
    "obtener_turno_actual",
    "es_destino_top",
    "TOP_KEYWORDS",
    "ha_cargado_pedido",
    "extraer_minutos_fin_ventana",
    "es_ventana_dia_completo",
    "evaluar_contraste_carga"
]
