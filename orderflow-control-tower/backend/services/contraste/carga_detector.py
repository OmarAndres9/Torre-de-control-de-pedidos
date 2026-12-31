# ==============================================================================
# DETECCIÓN DE CARGA EFECTUADA Y ESTADO OPERATIVO
# ==============================================================================

from typing import Dict, Any

def ha_cargado_pedido(pedido: Dict[str, Any]) -> bool:
    """Comprueba de forma robusta si el camión ya ha cargado o está en tránsito."""
    if not pedido or not isinstance(pedido, dict):
        return False

    # 1. Confirmaciones explícitas o registro de hora
    if pedido.get("carga_confirmada_top") is True or pedido.get("haRecogido") is True:
        return True
    if bool(pedido.get("hora_cargue")):
        return True

    # 2. Albarán tramitado
    est_albaran = (pedido.get("estado_albaran") or "").lower().strip()
    if pedido.get("tiene_albaran") or pedido.get("albaran_documento_url") or est_albaran in ["validado", "aprobado", "recibido"]:
        return True

    # 3. Estado de pedido
    ep = (pedido.get("estado_pedido") or "").lower().strip()
    if any(st in ep for st in ["recogido", "en tránsito", "en transito", "en destino", "descargando", "descargado", "finalizado"]):
        return True

    # 4. Estado de transporte
    et = (pedido.get("estado_transporte") or "").lower().strip()
    if any(st in et for st in ["en ruta", "en transito", "en tránsito", "llegando", "en destino", "descargando", "completado", "finalizado"]):
        return True

    # 5. Estado general
    eg = (pedido.get("estado") or "").lower().strip()
    if any(st in eg for st in ["cargado", "recogido", "en ruta", "en transito", "en tránsito", "finalizado", "cerrado"]):
        return True

    # 6. Event Management (TMS)
    em = (pedido.get("estado_event_management") or "").lower().strip()
    hitos_em = ["fin de carga", "salida del lugar de carga", "salida de carga", "en transito", "en tránsito", "llegada al lugar de descarga", "descargando", "descargado", "finalizado"]
    if any(st in em for st in hitos_em):
        return True

    # 7. Observaciones del pedido
    obs = f"{pedido.get('observaciones') or ''} {pedido.get('comentario_transporte_interno') or ''}".lower()
    if any(kw in obs for kw in ["pedido cargado", "cargado, en tránsito", "cargado y en ruta", "salida de carga"]):
        return True

    return False
