# ==============================================================================
# DEPENDENCIAS DE AUTENTICACIÓN Y ROLES
# Inyección de dependencias para validar tokens de sesión persistentes, JWT y roles
# ==============================================================================

import logging
import os
import secrets
from typing import Optional, Dict
from fastapi import HTTPException, Header, Depends
from backend import config
from backend.http_client import get_http_client
from backend.repositories.user_repo import UserRepository

user_repo = UserRepository()

INTERNAL_API_KEY = os.getenv("INTERNAL_API_KEY", "")
SUPERADMIN_EMAIL = os.getenv("SUPERADMIN_EMAIL", "").lower().strip()


def _matches_internal_key(candidate: Optional[str]) -> bool:
    expected = (os.getenv("INTERNAL_API_KEY", "") or INTERNAL_API_KEY).strip()
    if not expected or not candidate or not isinstance(candidate, str):
        return False
    return secrets.compare_digest(candidate.strip(), expected)


async def obtener_info_usuario(
    authorization: Optional[str] = Header(None),
    x_internal_api_key: Optional[str] = Header(None, alias="x-internal-api-key")
) -> Dict[str, str]:
    # Normalizar si se invoca manualmente fuera del DI de FastAPI
    internal_key_str = x_internal_api_key if isinstance(x_internal_api_key, str) else None
    has_bearer = bool(authorization and isinstance(authorization, str) and authorization.startswith("Bearer "))

    # 0. Autenticación de servicio a servicio por X-Internal-API-Key SOLO si no hay Bearer de usuario real
    if not has_bearer and _matches_internal_key(internal_key_str):
        return {"role": "administrator", "email": "internal@orderflow.local", "nombre": "Sistema Interno", "id": "internal"}

    if not has_bearer:
        raise HTTPException(status_code=401, detail="No se proporcionó token de autenticación válido.")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Token de autenticación vacío.")

    if _matches_internal_key(token):
        return {"role": "administrator", "email": "internal@orderflow.local", "nombre": "Sistema Interno", "id": "internal"}

    # 1. Búsqueda por hash SHA-256 del token de sesión con verificación de vencimiento
    db_user = await user_repo.get_user_by_token(token)
    if db_user:
        if not db_user.get("activo", True):
            raise HTTPException(status_code=403, detail="Su cuenta ha sido deshabilitada temporalmente. Contacte a un administrador.")
        if db_user.get("session_expires_at"):
            from backend.repositories.user_repo import is_session_expired
            if is_session_expired(db_user.get("session_expires_at")):
                raise HTTPException(status_code=401, detail="Sesión de usuario inválida o expirada.")
        
        email = db_user.get("email", "").lower().strip()
        db_rol = db_user.get("rol", "operador")
        is_admin = (SUPERADMIN_EMAIL and email == SUPERADMIN_EMAIL) or (db_rol == "administrator")
        role = "administrator" if is_admin else "operador"
        return {
            "role": role,
            "email": email,
            "nombre": db_user.get("nombre", ""),
            "id": str(db_user.get("id"))
        }

    # 2. Validación de firma criptográfica de JWT si se configuró SUPABASE_JWT_SECRET
    jwt_secret = os.getenv("SUPABASE_JWT_SECRET")
    if jwt_secret:
        try:
            import jwt
            payload = jwt.decode(token, jwt_secret, algorithms=["HS256"], audience="authenticated")
            email = payload.get("email")
            if email:
                clean_email = email.lower().strip()
                user_found = await user_repo.get_user_by_email(clean_email)
                if user_found and not user_found.get("activo", True):
                    raise HTTPException(status_code=403, detail="Su cuenta ha sido deshabilitada temporalmente. Contacte a un administrador.")
                if not user_found and not (SUPERADMIN_EMAIL and clean_email == SUPERADMIN_EMAIL):
                    raise HTTPException(status_code=403, detail="Usuario no autorizado en la plataforma.")

                # Nunca confiar en user_metadata editable por el propio usuario
                db_rol = user_found.get("rol") if user_found else None
                is_admin = (SUPERADMIN_EMAIL and clean_email == SUPERADMIN_EMAIL) or (db_rol == "administrator")
                role = "administrator" if is_admin else "operador"
                return {"role": role, "email": clean_email, "nombre": user_found.get("nombre", "") if user_found else ""}
        except HTTPException:
            raise
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/dependencies/auth.py:91] Error no bloqueante: %s", type(_exc).__name__)

    # 3. Validación remota oficial con Supabase Auth (/auth/v1/user)
    try:
        url = f"{config.SUPABASE_URL.rstrip('/')}/auth/v1/user"
        headers = {"apikey": config.SUPABASE_KEY, "Authorization": f"Bearer {token}"}
        client = get_http_client()
        response = await client.get(url, headers=headers)
        if response.status_code == 200:
            user_data = response.json()
            email = (user_data.get("email") or "").lower().strip()
            if not email:
                raise HTTPException(status_code=401, detail="Sesión de usuario inválida.")

            db_user = await user_repo.get_user_by_email(email)
            if db_user and not db_user.get("activo", True):
                raise HTTPException(status_code=403, detail="Su cuenta ha sido deshabilitada temporalmente. Contacte a un administrador.")
            if not db_user and not (SUPERADMIN_EMAIL and email == SUPERADMIN_EMAIL):
                raise HTTPException(status_code=403, detail="Usuario no autorizado en la plataforma.")

            db_rol = db_user.get("rol") if db_user else None
            is_admin = (SUPERADMIN_EMAIL and email == SUPERADMIN_EMAIL) or (db_rol == "administrator")
            role = "administrator" if is_admin else "operador"
            return {"role": role, "email": email, "nombre": db_user.get("nombre", "") if db_user else ""}
        else:
            raise HTTPException(status_code=401, detail="Sesión de usuario inválida o expirada.")
    except HTTPException as he:
        raise he
    except Exception:
        raise HTTPException(status_code=401, detail="Sesión de usuario inválida o expirada.")

async def obtener_rol_usuario(user_info: Dict[str, str] = Depends(obtener_info_usuario)) -> str:
    return user_info["role"]
