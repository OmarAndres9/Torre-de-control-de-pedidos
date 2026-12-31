from typing import List, Dict, Any, Optional
from backend import config
from backend.http_client import get_http_client

class TransportistaAjenoRepository:
    def __init__(self):
        self.base_url = config.SUPABASE_URL.rstrip('/')
        self.url = f"{self.base_url}/rest/v1/transportistas_ajenos"
        self.headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json"
        }

    async def get_transportistas(self) -> List[Dict[str, Any]]:
        """Obtiene la lista completa de transportistas ajenos activos."""
        params = {"order": "nombre_empresa.asc", "activo": "eq.true"}
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                return response.json()
            else:
                print(f"[TransportistaRepo] Error listando transportistas ({response.status_code}): {response.text}")
                return []
        except Exception as e:
            print(f"[TransportistaRepo] Error de red listando transportistas: {e}")
            return []

    async def create_transportista(
        self,
        nombre_empresa: str,
        telefono_central: str,
        alias_coincidencia: Optional[List[str]] = None,
        telefono_flota: Optional[str] = None,
        contacto_responsable: Optional[str] = None,
        email: Optional[str] = None,
        horario: Optional[str] = None,
        observaciones: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """Registra un nuevo transportista ajeno."""
        aliases = alias_coincidencia or [nombre_empresa.strip().upper()]
        payload = {
            "nombre_empresa": nombre_empresa.strip(),
            "alias_coincidencia": aliases,
            "telefono_central": telefono_central.strip(),
            "telefono_flota": telefono_flota.strip() if telefono_flota else None,
            "contacto_responsable": contacto_responsable.strip() if contacto_responsable else None,
            "email": email.strip() if email else None,
            "horario": horario.strip() if horario else None,
            "observaciones": observaciones.strip() if observaciones else None,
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
                print(f"[TransportistaRepo] Error creando ({response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[TransportistaRepo] Error de red creando transportista: {e}")
            return None

    async def update_transportista(self, trans_id: str, data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Actualiza la información de un transportista ajeno."""
        params = {"id": f"eq.{trans_id}"}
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
            print(f"[TransportistaRepo] Error actualizando transportista: {e}")
            return None

    async def delete_transportista(self, trans_id: str) -> bool:
        """Elimina un transportista ajeno."""
        params = {"id": f"eq.{trans_id}"}
        try:
            client = get_http_client()
            response = await client.delete(self.url, headers=self.headers, params=params)
            return response.status_code in [200, 204]
        except Exception as e:
            print(f"[TransportistaRepo] Error eliminando transportista: {e}")
            return False
