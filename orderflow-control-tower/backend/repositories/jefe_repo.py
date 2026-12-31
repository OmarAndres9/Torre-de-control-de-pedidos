from typing import List, Dict, Any, Optional
from backend import config
from backend.http_client import get_http_client

class JefeTraficoRepository:
    def __init__(self):
        self.base_url = config.SUPABASE_URL.rstrip('/')
        self.url = f"{self.base_url}/rest/v1/jefes_trafico"
        self.headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json"
        }

    async def get_jefes(self) -> List[Dict[str, Any]]:
        """Obtiene todos los jefes de tráfico y responsables por zona."""
        params = {"order": "zona.asc,nombre.asc"}
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                return response.json()
            else:
                print(f"[JefeRepo] Error listando jefes de tráfico ({response.status_code}): {response.text}")
                return []
        except Exception as e:
            print(f"[JefeRepo] Error de red: {e}")
            return []

    async def create_jefe(
        self,
        zona: str,
        nombre: str,
        telefono: str,
        email: Optional[str] = None,
        cargo: Optional[str] = "Jefe de Tráfico",
        horario_guardia: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """Registra un nuevo jefe de tráfico / responsable de zona."""
        payload = {
            "zona": zona.strip(),
            "nombre": nombre.strip(),
            "telefono": telefono.strip(),
            "email": email.strip() if email else None,
            "cargo": cargo.strip() if cargo else "Jefe de Tráfico",
            "horario_guardia": horario_guardia.strip() if horario_guardia else None,
            "activo": True
        }
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.post(self.url, headers=headers, json=payload)
            if response.status_code in [200, 201]:
                data = response.json()
                return data[0] if data else None
            else:
                print(f"[JefeRepo] Error creando jefe de tráfico ({response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[JefeRepo] Error de red creando jefe de tráfico: {e}")
            return None

    async def update_jefe(self, jefe_id: str, data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Actualiza la información de un jefe de tráfico."""
        params = {"id": f"eq.{jefe_id}"}
        headers = {**self.headers, "Prefer": "return=representation"}
        payload = {**data, "actualizado_en": "now()"}
        try:
            client = get_http_client()
            response = await client.patch(self.url, headers=headers, params=params, json=payload)
            if response.status_code == 200:
                rows = response.json()
                return rows[0] if rows else None
            return None
        except Exception as e:
            print(f"[JefeRepo] Error actualizando jefe de tráfico: {e}")
            return None

    async def delete_jefe(self, jefe_id: str) -> bool:
        """Elimina un jefe de tráfico."""
        params = {"id": f"eq.{jefe_id}"}
        try:
            client = get_http_client()
            response = await client.delete(self.url, headers=self.headers, params=params)
            return response.status_code in [200, 204]
        except Exception as e:
            print(f"[JefeRepo] Error eliminando jefe de tráfico: {e}")
            return False
