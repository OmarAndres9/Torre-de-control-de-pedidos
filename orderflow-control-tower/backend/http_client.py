import asyncio
import httpx
from typing import Optional

# Cliente HTTP asíncrono global singleton con connection pooling y keep-alive
_client: Optional[httpx.AsyncClient] = None
_client_loop: Optional[asyncio.AbstractEventLoop] = None

def get_http_client() -> httpx.AsyncClient:
    """
    Retorna un cliente httpx.AsyncClient persistente reutilizando conexiones TCP/SSL (Keep-Alive).
    Verifica que el event loop actual esté activo y coincida para evitar errores de 'Event loop is closed'.
    """
    global _client, _client_loop
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if (
        _client is None 
        or _client.is_closed 
        or (_client_loop is not None and (_client_loop.is_closed() or _client_loop != current_loop))
    ):
        limits = httpx.Limits(
            max_keepalive_connections=30,
            max_connections=100,
            keepalive_expiry=30.0
        )
        timeout = httpx.Timeout(30.0, connect=10.0)
        _client = httpx.AsyncClient(limits=limits, timeout=timeout)
        _client_loop = current_loop
    return _client

async def close_http_client():
    """Cierra el pool de conexiones al apagar el servidor."""
    global _client
    if _client is not None and not _client.is_closed:
        await _client.aclose()
        _client = None
