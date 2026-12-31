# ==============================================================================
# REGLA MAESTRA DE GOBERNANZA CLIENTE_A (FUENTE A VS FUENTE B)
# ==============================================================================

from typing import Dict, Any

def es_pedido_valido_gobernanza(p: Dict[str, Any]) -> bool:
    """
    Regla Maestra de Gobernanza CLIENTE_A:
    1. TMS es la Fuente Maestra de Verdad (A).
    2. Un pedido de CLIENTE_A debe tener confirmación de transporte en TMS.
    3. CLIENTE_B y manuales son excepciones autorizadas.
    4. Huérfanos de zonas se descartan automáticamente.
    """
    if not p or not isinstance(p, dict):
        return False
    cli = (p.get("cliente") or "").upper()
    if "CLIENTE_B" in cli or "CLIENTE_B" in cli:
        return True
    if p.get("origen_hoja") in ["Manual", "MANUAL", "Operador"]:
        return True

    return bool(
        p.get("fecha_descarga_tms") or
        p.get("fecha_carga_tms") or
        p.get("cargador") or
        p.get("estado_event_management") or
        p.get("matricula_tms")
    )
