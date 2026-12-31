# ==============================================================================
# AUDITORÍA Y TRAZABILIDAD EN SUPABASE (PEDIDOS_HISTORIAL)
# ==============================================================================

import re
import json
from typing import List, Dict, Any, Optional
from backend.http_client import get_http_client

async def get_historial_pedido(base_url: str, headers: dict, pedido: str) -> List[Dict[str, Any]]:
    """Obtiene el historial de auditoría de un pedido desde Supabase o DemoStore."""
    from backend import config
    if config.DEMO_MODE:
        from backend.adapters.demo_store import demo_store
        return demo_store.get_historial(pedido=pedido)
    historial_url = f"{base_url}/rest/v1/pedidos_historial"
    params = {"pedido": f"eq.{pedido}", "order": "creado_en.desc"}
    try:
        client = get_http_client()
        resp = await client.get(historial_url, headers=headers, params=params)
        return resp.json() if resp.status_code == 200 else []
    except Exception as e:
        print(f"[Repo] Error obteniendo historial: {e}")
        return []

async def add_evento_historial(
    base_url: str,
    headers: dict,
    pedido: str,
    tipo_evento: str,
    detalle: Optional[str] = None,
    usuario_email: Optional[str] = None,
    campos_modificados: Optional[Dict[str, Any]] = None,
    identificado: Optional[str] = None,
    accion_realizada: Optional[str] = None,
    resultado: Optional[str] = None,
    comentario_final: Optional[str] = None,
    gestor: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """Registra un evento de auditoría en pedidos_historial en Supabase (<100 líneas)."""
    historial_url = f"{base_url}/rest/v1/pedidos_historial"
    accion_final = accion_realizada or detalle or "Seguimiento operativo registrado"
    resultado_final = resultado or (detalle if detalle != accion_final else None)
    if campos_modificados and not resultado_final:
        resultado_final = json.dumps(campos_modificados, ensure_ascii=False)

    payload = {
        "pedido": pedido,
        "tipo_evento": tipo_evento,
        "identificado": identificado,
        "accion_realizada": accion_final,
        "resultado": resultado_final,
        "comentario_final": comentario_final,
        "gestor": gestor or usuario_email or "operador@orderflow.demo"
    }
    from backend import config
    if config.DEMO_MODE:
        from backend.adapters.demo_store import demo_store
        return demo_store.add_historial(payload)
    h = {**headers, "Prefer": "return=representation"}
    try:
        client = get_http_client()
        resp = await client.post(historial_url, headers=h, json=payload)
        if resp.status_code in [200, 201]:
            data = resp.json()
            return data[0] if data else None
        return None
    except Exception as e:
        print(f"[Repo] Error de red en add_evento_historial: {e}")
        return None
