import logging
import os
import re
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Any, Optional
from backend import config
from backend.http_client import get_http_client

ALLOWED_EMAIL_REGEX = re.compile(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", re.IGNORECASE)
GENERIC_LOGIN_ERROR_DETAIL = "Credenciales incorrectas. Verifique su correo y contraseña."


def get_session_ttl_hours() -> int:
    """Devuelve el TTL de sesión en horas (por defecto 12h, acotado entre 1h y 720h)."""
    raw = os.getenv("SESSION_TTL_HOURS", "12").strip()
    try:
        hours = int(raw)
    except ValueError:
        hours = 12
    return max(1, min(hours, 720))


def hash_session_token(token: str) -> str:
    """Devuelve el hash SHA-256 hexadecimal del token de sesión (nunca se persiste en texto plano)."""
    clean = str(token or "").strip()
    return hashlib.sha256(clean.encode("utf-8")).hexdigest()


def is_session_expired(expires_at_raw: Optional[Any], now_utc: Optional[datetime] = None) -> bool:
    """Retorna True si la fecha de expiración falta, es inválida o ya venció."""
    if not expires_at_raw:
        return True
    ref_now = now_utc or datetime.now(timezone.utc)
    if isinstance(expires_at_raw, datetime):
        dt = expires_at_raw
    else:
        raw_s = str(expires_at_raw).strip()
        if not raw_s:
            return True
        if raw_s.endswith("Z"):
            raw_s = raw_s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(raw_s)
        except ValueError:
            return True
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt <= ref_now


def es_email_corporativo_valido(email: str) -> bool:
    """Verifica formato de correo válido y, si ALLOWED_EMAIL_DOMAIN está configurado, valida el dominio."""
    clean = (email or "").strip().lower()
    if not ALLOWED_EMAIL_REGEX.match(clean):
        return False
    allowed_domain = os.getenv("ALLOWED_EMAIL_DOMAIN", "").strip().lower().lstrip("@")
    if allowed_domain:
        return clean.endswith(f"@{allowed_domain}")
    return True


def hash_password(password: str) -> str:
    """Genera un hash seguro PBKDF2-SHA256 con salt aleatorio de 128 bits."""
    salt = secrets.token_hex(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100000)
    return f"{salt}:{key.hex()}"


def verify_password(password: str, hashed: Optional[str]) -> bool:
    """Verifica si la contraseña coincide con el hash guardado en base de datos."""
    if not hashed or ":" not in hashed:
        return False
    try:
        salt, key = hashed.split(":", 1)
        new_key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100000)
        return secrets.compare_digest(key, new_key.hex())
    except Exception:
        return False


class UserRepository:
    def __init__(self):
        self.base_url = config.SUPABASE_URL.rstrip('/')
        self.url = f"{self.base_url}/rest/v1/usuarios_sistema"
        self.headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json"
        }

    # ─── 1. GESTIÓN DE USUARIOS ───────────────────────────────────────────────
    async def get_users(self) -> List[Dict[str, Any]]:
        """Obtiene todos los usuarios del sistema sin exponer password_hash ni session_token."""
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            demo_store.ensure_loaded()
            return [
                {k: v for k, v in u.items() if k not in ("password_hash", "session_token")}
                for u in demo_store.users.values()
            ]
        params = {
            "select": "id,email,nombre,rol,activo,ultimo_login,creado_en,actualizado_en",
            "order": "creado_en.asc"
        }
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                return response.json()
            else:
                print(f"[UserRepo] Error listando usuarios ({response.status_code}): {response.text}")
                return []
        except Exception as e:
            print(f"[UserRepo] Error de red: {e}")
            return []

    async def get_user_by_email(self, email: str) -> Optional[Dict[str, Any]]:
        """Busca un usuario por su email para verificar estado y credenciales."""
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            demo_store.ensure_loaded()
            u = demo_store.users.get((email or "").lower().strip())
            return dict(u) if u else None
        params = {"email": f"eq.{email.lower().strip()}"}
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                users = response.json()
                return users[0] if users else None
            return None
        except Exception as e:
            print(f"[UserRepo] Error buscando usuario por email: {e}")
            return None

    async def get_user_by_id(self, user_id: str) -> Optional[Dict[str, Any]]:
        """Busca un usuario directamente por su ID único en la base de datos."""
        if not user_id or not str(user_id).strip():
            return None
        clean_id = str(user_id).strip()
        params = {"id": f"eq.{clean_id}", "limit": "1"}
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                users = response.json()
                return users[0] if users else None
            return None
        except Exception as e:
            print(f"[UserRepo] Error buscando usuario por ID: {e}")
            return None

    async def get_user_by_token(self, token: str) -> Optional[Dict[str, Any]]:
        """
        Busca un usuario activo por el hash SHA-256 de su token de sesión
        y verifica que la sesión no haya expirado.
        """
        if not token or not str(token).strip():
            return None
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            return demo_store.get_user_by_token(token)
        token_hash = hash_session_token(token)
        params = {"session_token_hash": f"eq.{token_hash}", "limit": "1"}
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                users = response.json()
                if not users:
                    return None
                user = users[0]
                if is_session_expired(user.get("session_expires_at")):
                    # Invalidar sesión vencida en BD para evitar reutilización
                    try:
                        await client.patch(
                            self.url,
                            headers=self.headers,
                            params={"id": f"eq.{user['id']}"},
                            json={"session_token_hash": None, "session_expires_at": None, "session_token": None},
                        )
                    except Exception as _exc:
                        logging.getLogger(__name__).warning("[backend/repositories/user_repo.py:163] Error no bloqueante: %s", type(_exc).__name__)
                    return None
                return user
            return None
        except Exception as e:
            print(f"[UserRepo] Error validando token en base de datos: {e}")
            return None

    # ─── 2. AUTENTICACIÓN DIRECTA Y TOKENS EN BASE DE DATOS ───────────────────
    async def login_user(self, email: str, password: str) -> Dict[str, Any]:
        """
        Valida las credenciales contra el hash en base de datos.
        Si son correctas, genera un token aleatorio, guarda únicamente su hash SHA-256
        junto con su fecha de vencimiento y devuelve el token en claro una sola vez al cliente.
        """
        clean_email = (email or "").lower().strip()
        if not es_email_corporativo_valido(clean_email):
            return {"success": False, "error": "invalid_credentials", "detail": GENERIC_LOGIN_ERROR_DETAIL}
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            auth_res = demo_store.authenticate(clean_email, password)
            if not auth_res:
                return {"success": False, "error": "invalid_credentials", "detail": GENERIC_LOGIN_ERROR_DETAIL}
            return {"success": True, **auth_res}
        user = await self.get_user_by_email(clean_email)
        if not user:
            return {"success": False, "error": "invalid_credentials", "detail": GENERIC_LOGIN_ERROR_DETAIL}

        if not user.get("activo", True):
            return {"success": False, "error": "inactive", "detail": "Su cuenta ha sido deshabilitada temporalmente por un administrador."}

        current_hash = user.get("password_hash")
        password_valid = False

        # Si el usuario aún no tiene contraseña asignada, permitimos la inicial configurada y la guardamos
        default_init_pwd = os.getenv("DEFAULT_INITIAL_PASSWORD", "").strip()
        if not current_hash:
            if default_init_pwd and password and secrets.compare_digest(password, default_init_pwd):
                password_valid = True
                await self.set_user_password(str(user["id"]), password)
            else:
                return {"success": False, "error": "invalid_credentials", "detail": GENERIC_LOGIN_ERROR_DETAIL}
        else:
            password_valid = verify_password(password, current_hash)

        if not password_valid:
            return {"success": False, "error": "invalid_credentials", "detail": GENERIC_LOGIN_ERROR_DETAIL}

        # Generar token de sesión único y almacenar únicamente su hash + fecha de expiración
        session_token = f"orderflow_{secrets.token_urlsafe(32)}"
        token_hash = hash_session_token(session_token)
        ttl_hours = get_session_ttl_hours()
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=ttl_hours)).isoformat()

        patch_headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            patch_res = await client.patch(
                self.url,
                headers=patch_headers,
                params={"id": f"eq.{user['id']}"},
                json={
                    "session_token": None,
                    "session_token_hash": token_hash,
                    "session_expires_at": expires_at,
                    "ultimo_login": "now()"
                }
            )
            if patch_res.status_code not in [200, 204]:
                print(f"[UserRepo] Error actualizando session_token_hash: {patch_res.text}")
                return {"success": False, "error": "session_error", "detail": "No se pudo iniciar la sesión en la base de datos. Inténtelo de nuevo."}
        except Exception as e:
            print(f"[UserRepo] Error de red guardando session_token_hash: {e}")
            return {"success": False, "error": "session_error", "detail": "Error de conexión al guardar la sesión."}

        # Retornar datos limpios para el frontend
        user_info = {
            "id": str(user["id"]),
            "email": user.get("email"),
            "nombre": user.get("nombre"),
            "rol": user.get("rol", "operador"),
            "activo": True
        }
        return {
            "success": True,
            "access_token": session_token,
            "expires_at": expires_at,
            "user": user_info
        }

    async def logout_user(self, token: str) -> bool:
        """Invalida el hash de sesión en la base de datos."""
        if not token:
            return True
        token_hash = hash_session_token(token)
        try:
            client = get_http_client()
            res = await client.patch(
                self.url,
                headers=self.headers,
                params={"session_token_hash": f"eq.{token_hash}"},
                json={"session_token_hash": None, "session_expires_at": None, "session_token": None}
            )
            return res.status_code in [200, 204]
        except Exception as e:
            print(f"[UserRepo] Error al cerrar sesión: {e}")
            return False

    async def set_user_password(self, user_id: str, new_password: str) -> bool:
        """Asigna o restablece la contraseña directamente en usuarios_sistema usando PBKDF2."""
        if not new_password or len(new_password.strip()) < 6:
            return False
        hashed = hash_password(new_password)
        patch_headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            res = await client.patch(
                self.url,
                headers=patch_headers,
                params={"id": f"eq.{user_id}"},
                json={
                    "password_hash": hashed,
                    "session_token": None,
                    "session_token_hash": None,
                    "session_expires_at": None,
                    "actualizado_en": "now()"
                }
            )
            if res.status_code not in [200, 204]:
                print(f"[UserRepo] Error guardando password_hash: {res.text}")
                return False

            # Intentar actualizar en paralelo Supabase Auth (como respaldo adicional)
            try:
                target = await self.get_user_by_id(str(user_id))
                if target:
                    email = target.get("email", "").lower().strip()
                    auth_users_url = f"{self.base_url}/auth/v1/admin/users"
                    r = await client.get(auth_users_url, headers=self.headers, params={"per_page": "500"})
                    if r.status_code == 200:
                        auth_users = r.json().get("users", [])
                        auth_target = next((u for u in auth_users if (u.get("email") or "").lower().strip() == email), None)
                        if auth_target:
                            up_url = f"{self.base_url}/auth/v1/admin/users/{auth_target['id']}"
                            await client.put(up_url, headers=self.headers, json={"password": new_password, "email_confirm": True})
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/repositories/user_repo.py:300] Error no bloqueante: %s", type(_exc).__name__)

            return True
        except Exception as e:
            print(f"[UserRepo] Error asignando contraseña: {e}")
            return False

    async def create_user(self, email: str, nombre: str, rol: str = "operador", initial_password: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """Registra un nuevo usuario con su contraseña inicial en usuarios_sistema (exclusivo @orderflow.demo)."""
        clean_email = (email or "").lower().strip()
        if not es_email_corporativo_valido(clean_email):
            raise ValueError("Solo se permite crear cuentas con correo corporativo terminado en @orderflow.demo.")
        clean_nombre = nombre.strip()
        clean_rol = rol.lower().strip()
        pwd = (initial_password or os.getenv("DEFAULT_INITIAL_PASSWORD", "")).strip()
        if not pwd or len(pwd) < 6:
            raise ValueError("Se requiere una contraseña inicial válida (mínimo 6 caracteres) o configurar DEFAULT_INITIAL_PASSWORD.")
        hashed = hash_password(pwd)

        payload = {
            "email": clean_email,
            "nombre": clean_nombre,
            "rol": clean_rol,
            "activo": True,
            "password_hash": hashed
        }
        headers = {**self.headers, "Prefer": "return=representation"}
        params = {"select": "id,email,nombre,rol,activo,creado_en"}
        try:
            client = get_http_client()
            response = await client.post(self.url, headers=headers, params=params, json=payload)
            if response.status_code in [200, 201]:
                data = response.json()
                if not data:
                    return None
                row = dict(data[0])
                row.pop("password_hash", None)
                row.pop("session_token", None)
                row.pop("session_token_hash", None)
                return row
            else:
                print(f"[UserRepo] Error creando usuario ({response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[UserRepo] Error de red creando usuario: {e}")
            return None

    async def toggle_user_active(self, user_id: str, activo: bool) -> Optional[Dict[str, Any]]:
        """Habilita o deshabilita temporalmente el acceso de un usuario. Si se desactiva, invalida su token."""
        params = {"id": f"eq.{user_id}", "select": "id,email,nombre,rol,activo,creado_en"}
        payload = {
            "activo": activo,
            "actualizado_en": "now()"
        }
        if not activo:
            payload["session_token"] = None
            payload["session_token_hash"] = None
            payload["session_expires_at"] = None

        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.patch(self.url, headers=headers, params=params, json=payload)
            if response.status_code == 200:
                data = response.json()
                if not data:
                    return None
                row = dict(data[0])
                row.pop("password_hash", None)
                row.pop("session_token", None)
                row.pop("session_token_hash", None)
                return row
            else:
                print(f"[UserRepo] Error modificando estado de usuario ({response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[UserRepo] Error de red toggle_user_active: {e}")
            return None

    async def delete_user(self, user_id: str) -> bool:
        """Elimina permanentemente a un usuario del sistema."""
        params = {"id": f"eq.{user_id}"}
        try:
            client = get_http_client()
            response = await client.delete(self.url, headers=self.headers, params=params)
            return response.status_code in [200, 204]
        except Exception as e:
            print(f"[UserRepo] Error de red eliminando usuario: {e}")
            return False

    async def send_invitation_email(self, email: str, nombre: str, rol: str = "operador") -> bool:
        """Envía correo de invitación oficial de Supabase Auth (opcional, exclusivo @orderflow.demo)."""
        clean_email = (email or "").lower().strip()
        if not es_email_corporativo_valido(clean_email):
            return False
        invite_url = f"{self.base_url}/auth/v1/invite"
        payload = {"email": clean_email, "data": {"nombre": nombre, "rol": rol}}
        try:
            client = get_http_client()
            res = await client.post(invite_url, headers=self.headers, json=payload)
            return res.status_code in [200, 201]
        except Exception:
            return False

    async def generate_recovery_link(self, email: str) -> Optional[str]:
        """Genera enlace de recuperación usando Supabase Admin API si se solicita (exclusivo @orderflow.demo)."""
        clean_email = (email or "").lower().strip()
        if not es_email_corporativo_valido(clean_email):
            return None
        url = f"{self.base_url}/auth/v1/admin/generate_link"
        payload = {
            "type": "recovery",
            "email": clean_email,
        }
        public_url = os.getenv("APP_PUBLIC_URL", "").strip().rstrip("/")
        if public_url:
            payload["options"] = {"redirect_to": public_url}
        try:
            client = get_http_client()
            res = await client.post(url, headers=self.headers, json=payload)
            if res.status_code == 200:
                return res.json().get("action_link")
            return None
        except Exception:
            return None

