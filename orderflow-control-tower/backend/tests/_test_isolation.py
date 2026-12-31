"""Aislamiento de red y entorno para pruebas del backend.

Bloquea cualquier conexión TCP/DNS que no apunte a loopback (127.0.0.1 / localhost / ::1)
y garantiza variables de entorno de prueba cuando se ejecutan tests sin .env real.
"""

import asyncio.base_events as _be
import os
import socket

_INSTALLED = False
BLOCKED_EXTERNAL_HOSTS = []
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "0.0.0.0", "testserver", ""}


def _guard_host(host) -> None:
    h = (host.decode() if isinstance(host, bytes) else str(host or "")).strip().lower()
    if h in _LOOPBACK_HOSTS or h.startswith("127."):
        return
    BLOCKED_EXTERNAL_HOSTS.append(h)
    raise OSError(f"[test_isolation] Conexión externa bloqueada en tests: {h}")


def install_test_isolation() -> None:
    global _INSTALLED
    if _INSTALLED:
        return
    _INSTALLED = True

    # Forzar configuración segura de prueba (nunca usar Supabase/Ollama/Gateway reales)
    os.environ["SUPABASE_URL"] = "http://127.0.0.1:9"
    os.environ["SUPABASE_KEY"] = "x"
    os.environ["INTERNAL_API_KEY"] = "k"
    os.environ["RUN_ETL_IN_BACKGROUND"] = "false"
    for var in ("OLLAMA_BASE_URL", "OLLAMA_MODEL", "WHATSAPP_GW_URL"):
        os.environ.pop(var, None)

    _orig_getaddrinfo = socket.getaddrinfo
    _orig_connect = socket.socket.connect
    _orig_create_connection = _be.BaseEventLoop.create_connection

    def _safe_getaddrinfo(host, *args, **kwargs):
        _guard_host(host)
        return _orig_getaddrinfo(host, *args, **kwargs)

    def _safe_connect(self, address):
        if isinstance(address, tuple) and len(address) >= 1:
            _guard_host(address[0])
        return _orig_connect(self, address)

    async def _safe_create_connection(self, protocol_factory, host=None, port=None, **kwargs):
        if host is not None:
            _guard_host(host)
        return await _orig_create_connection(self, protocol_factory, host, port, **kwargs)

    socket.getaddrinfo = _safe_getaddrinfo
    socket.socket.connect = _safe_connect
    _be.BaseEventLoop.create_connection = _safe_create_connection


install_test_isolation()
