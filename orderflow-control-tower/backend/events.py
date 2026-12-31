# ==============================================================================
# CANAL SSE Y BROADCAST EN TIEMPO REAL (< 10 ms)
# Gestiona las colas de suscriptores web y la emisión instantánea de eventos
# ==============================================================================

import logging
import asyncio
from typing import Set, Any

# Suscriptores activos al canal SSE
SSE_SUBSCRIBERS: Set[asyncio.Queue] = set()
SSE_SHUTTING_DOWN: bool = False


def reset_sse_shutdown():
    """Restablece la bandera de apagado SSE al iniciar un worker."""
    global SSE_SHUTTING_DOWN
    SSE_SHUTTING_DOWN = False


def notify_sse_shutdown():
    """
    Despierta y cierra inmediatamente todas las conexiones SSE activas
    cuando Uvicorn recibe SIGINT/SIGTERM (por ejemplo durante --reload),
    evitando que el worker se quede colgado en 'Waiting for connections to close'.
    """
    global SSE_SHUTTING_DOWN
    SSE_SHUTTING_DOWN = True
    sentinel = {"type": "__shutdown__", "data": None}
    for queue in list(SSE_SUBSCRIBERS):
        try:
            while queue.full():
                try:
                    queue.get_nowait()
                except Exception:
                    break
            queue.put_nowait(sentinel)
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/events.py:37] Error no bloqueante: %s", type(_exc).__name__)


async def broadcast_chat_event(event_type: str, data: Any):
    """
    Transmite instantáneamente un evento a todos los clientes web conectados
    a través del stream SSE sin bloquear la ejecución.
    """
    if SSE_SHUTTING_DOWN or not SSE_SUBSCRIBERS:
        return
    msg = {"type": event_type, "data": data}
    for queue in list(SSE_SUBSCRIBERS):
        try:
            queue.put_nowait(msg)
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/events.py:52] Error no bloqueante: %s", type(_exc).__name__)
