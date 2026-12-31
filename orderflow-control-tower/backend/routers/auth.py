# ==============================================================================
# ROUTER: /api/auth — Autenticación y Perfil de Usuario
# Login con límite de intentos por IP y par (IP, cuenta), XFF solo detrás de proxy de confianza
# ==============================================================================

import ipaddress
import os
import time
from collections import deque
from typing import Optional, Dict, Deque
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Header, Depends, Request

from backend.dependencies.auth import obtener_info_usuario, user_repo
from backend.repositories.user_repo import GENERIC_LOGIN_ERROR_DETAIL

router = APIRouter(prefix="/api/auth", tags=["auth"])

# Ventana deslizante en memoria para limitar fuerza bruta sin permitir DoS de bloqueo por terceros:
# - _LOGIN_ATTEMPTS_BY_IP: frena credential stuffing desde una misma IP.
# - _LOGIN_ATTEMPTS_BY_IP_ACCOUNT: frena fuerza bruta contra una cuenta desde esa IP sin bloquear a usuarios en otras IPs.
_LOGIN_ATTEMPTS_BY_IP: Dict[str, Deque[float]] = {}
_LOGIN_ATTEMPTS_BY_IP_ACCOUNT: Dict[str, Deque[float]] = {}


def _get_rate_limit_config() -> tuple[int, int, int]:
    """Devuelve (max_por_ip_y_cuenta, max_por_ip, ventana_segundos)."""
    try:
        max_acc = max(1, int(os.getenv("LOGIN_MAX_ATTEMPTS_ACCOUNT", "5")))
    except ValueError:
        max_acc = 5
    try:
        max_ip = max(1, int(os.getenv("LOGIN_MAX_ATTEMPTS_IP", "15")))
    except ValueError:
        max_ip = 15
    try:
        window_s = max(10, int(os.getenv("LOGIN_WINDOW_SECONDS", "900")))
    except ValueError:
        window_s = 900
    return max_acc, max_ip, window_s


def _is_trusted_proxy(peer_host: str) -> bool:
    """Devuelve True solo si la IP/host directa del socket figura en TRUSTED_PROXIES."""
    raw = os.getenv("TRUSTED_PROXIES", "").strip()
    if not raw or not peer_host:
        return False
    entries = [e.strip() for e in raw.split(",") if e.strip()]
    if peer_host in entries:
        return True
    try:
        peer_ip = ipaddress.ip_address(peer_host)
    except ValueError:
        return False
    for entry in entries:
        try:
            if "/" in entry:
                if peer_ip in ipaddress.ip_network(entry, strict=False):
                    return True
            else:
                if peer_ip == ipaddress.ip_address(entry):
                    return True
        except ValueError:
            continue
    return False


def _extract_client_ip(request: Optional[Request]) -> str:
    """
    Obtiene la IP del cliente. Solo confía en X-Forwarded-For cuando la conexión
    directa proviene de un proxy listado en TRUSTED_PROXIES (evita spoofing de cabecera).
    """
    if request is None:
        return "unknown"
    peer_host = str(request.client.host) if (request.client and request.client.host) else "unknown"
    if _is_trusted_proxy(peer_host):
        xff = (request.headers.get("x-forwarded-for") or "").strip()
        if xff:
            first_hop = xff.split(",")[0].strip()
            if first_hop:
                return first_hop
    return peer_host


def _prune_attempts(bucket: Deque[float], now: float, window_s: int) -> None:
    cutoff = now - window_s
    while bucket and bucket[0] <= cutoff:
        bucket.popleft()


def _check_login_rate_limit(ip: str, account: str, now: Optional[float] = None) -> Optional[int]:
    """
    Si la IP o el par (IP, cuenta) excedió el límite de intentos fallidos en la ventana,
    devuelve segundos aproximados hasta reintentar (Retry-After). Si no, None.
    """
    max_acc, max_ip, window_s = _get_rate_limit_config()
    ts = time.monotonic() if now is None else now

    retry_after = 0
    if ip:
        q_ip = _LOGIN_ATTEMPTS_BY_IP.get(ip)
        if q_ip:
            _prune_attempts(q_ip, ts, window_s)
            if len(q_ip) >= max_ip:
                retry_after = max(retry_after, max(1, int(window_s - (ts - q_ip[0]))))
    if ip and account:
        pair_key = f"{ip}|{account}"
        q_pair = _LOGIN_ATTEMPTS_BY_IP_ACCOUNT.get(pair_key)
        if q_pair:
            _prune_attempts(q_pair, ts, window_s)
            if len(q_pair) >= max_acc:
                retry_after = max(retry_after, max(1, int(window_s - (ts - q_pair[0]))))

    return retry_after if retry_after > 0 else None


def _record_failed_login(ip: str, account: str, now: Optional[float] = None) -> None:
    _, _, window_s = _get_rate_limit_config()
    ts = time.monotonic() if now is None else now
    if ip:
        q_ip = _LOGIN_ATTEMPTS_BY_IP.setdefault(ip, deque())
        _prune_attempts(q_ip, ts, window_s)
        q_ip.append(ts)
    if ip and account:
        pair_key = f"{ip}|{account}"
        q_pair = _LOGIN_ATTEMPTS_BY_IP_ACCOUNT.setdefault(pair_key, deque())
        _prune_attempts(q_pair, ts, window_s)
        q_pair.append(ts)


def _clear_account_failed_logins(ip: str, account: str) -> None:
    if ip and account:
        _LOGIN_ATTEMPTS_BY_IP_ACCOUNT.pop(f"{ip}|{account}", None)


def _reset_login_rate_limits() -> None:
    """Utilidad de limpieza para pruebas unitarias."""
    _LOGIN_ATTEMPTS_BY_IP.clear()
    _LOGIN_ATTEMPTS_BY_IP_ACCOUNT.clear()


class LoginRequest(BaseModel):
    email: str
    password: str


@router.post("/login")
async def login_api(req: LoginRequest, request: Request):
    """Inicio de sesión validado contra usuarios_sistema con límite por IP y (IP, cuenta)."""
    client_ip = _extract_client_ip(request)
    clean_account = (req.email or "").lower().strip()

    retry_after = _check_login_rate_limit(client_ip, clean_account)
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail="Demasiados intentos de inicio de sesión. Inténtelo nuevamente más tarde.",
            headers={"Retry-After": str(retry_after)},
        )

    res = await user_repo.login_user(req.email, req.password)
    if not res.get("success"):
        err_code = res.get("error")
        if err_code == "inactive":
            _record_failed_login(client_ip, clean_account)
            raise HTTPException(
                status_code=403,
                detail=res.get("detail", "Su cuenta ha sido deshabilitada temporalmente por un administrador."),
            )
        if err_code == "session_error":
            raise HTTPException(
                status_code=500,
                detail=res.get("detail", "No se pudo iniciar la sesión en la base de datos. Inténtelo de nuevo."),
            )
        _record_failed_login(client_ip, clean_account)
        raise HTTPException(status_code=401, detail=GENERIC_LOGIN_ERROR_DETAIL)

    _clear_account_failed_logins(client_ip, clean_account)
    return res


@router.post("/logout")
async def logout_api(authorization: Optional[str] = Header(None)):
    """Cierra la sesión del usuario invalidando el hash del token en base de datos."""
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split(" ", 1)[1].strip()
        await user_repo.logout_user(token)
    return {"status": "ok", "message": "Sesión cerrada correctamente."}


@router.get("/me")
async def obtener_mi_perfil(user_info: Dict[str, str] = Depends(obtener_info_usuario)) -> Dict[str, str]:
    """Retorna los datos del usuario autenticado actualmente y su rol verificado en tiempo real."""
    return user_info
