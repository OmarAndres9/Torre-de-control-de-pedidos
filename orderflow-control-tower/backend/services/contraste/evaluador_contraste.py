# ==============================================================================
# ORQUESTADOR PRINCIPAL DE CONTRASTE DE CARGA (BACKEND)
# ==============================================================================

from datetime import datetime, timedelta
from typing import Dict, Any, Optional

from .hora_espanola import obtener_hora_actual_espana
from .turno_detector import obtener_turno_actual
from .top_detector import es_destino_top
from .carga_detector import ha_cargado_pedido
from .ventana_parser import extraer_minutos_fin_ventana, es_ventana_dia_completo
from .reglas_turnos import evaluar_regla_mom1, evaluar_regla_mom2

def evaluar_contraste_carga(
    pedido: Dict[str, Any], 
    fecha_ref: Optional[datetime] = None, 
    fecha_hoy_operativa: Optional[str] = None
) -> Dict[str, Any]:
    """Evalúa si el pedido requiere 'CONTRASTAR CARGA' según turno y gobernanza."""
    if not pedido:
        return {"requiere_contraste": False, "turno": "", "motivo": "", "es_top": False, "ha_cargado": False}

    cargado = ha_cargado_pedido(pedido)
    nombre_destino = pedido.get("nombre_destino") or pedido.get("lugar_destino") or ""
    es_top = es_destino_top(nombre_destino)

    if cargado:
        return {"requiere_contraste": False, "turno": "", "motivo": "Carga ya efectuada", "es_top": es_top, "ha_cargado": True}

    tiempo_esp = obtener_hora_actual_espana(fecha_ref)
    turno = obtener_turno_actual(tiempo_esp["minutos_dia"])

    base_hoy = fecha_hoy_operativa or tiempo_esp["fecha_yyyymmdd"]
    d_base = datetime.strptime(base_hoy, "%Y-%m-%d")
    fecha_manana = (d_base + timedelta(days=1)).strftime("%Y-%m-%d")

    fecha_ped = pedido.get("fecha_entrega_drive") or pedido.get("fecha_drive") or pedido.get("fecha_base") or pedido.get("fecha_descarga_tms") or ""

    # VALIDACIÓN PRIORITARIA TOP: Hoy o Mañana sin cargar
    if es_top and fecha_ped in [base_hoy, fecha_manana]:
        return {
            "requiere_contraste": True,
            "turno": turno["codigo"],
            "etiqueta_turno": f"⭐ TOP ({turno['nombre']})",
            "motivo": f"Gran Cuenta TOP ({nombre_destino}) sin confirmación de carga",
            "es_top": True,
            "ha_cargado": False
        }

    # REGLAS POR TURNO CLIENTES GENERALES
    texto_ventana = pedido.get("hora_entrega_drive") or pedido.get("periodo_descarga_tms") or ""
    min_fin = extraer_minutos_fin_ventana(texto_ventana)
    dia_completo = es_ventana_dia_completo(texto_ventana)

    res_mom = None
    if turno["codigo"] == "MOM1":
        res_mom = evaluar_regla_mom1(fecha_ped, base_hoy, min_fin)
    elif turno["codigo"] == "MOM2":
        res_mom = evaluar_regla_mom2(fecha_ped, base_hoy, fecha_manana, min_fin, dia_completo)

    if res_mom:
        return {**res_mom, "es_top": False, "ha_cargado": False}

    return {"requiere_contraste": False, "turno": turno["codigo"], "motivo": "", "es_top": False, "ha_cargado": False}
