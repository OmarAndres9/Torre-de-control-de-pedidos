# ==============================================================================
# ADAPTADOR DE DATOS EN MEMORIA PARA MODO DEMOSTRACIÓN (ORDERFLOW CONTROL TOWER)
# Permite ejecutar la plataforma localmente con datos 100% ficticios sin Supabase.
# ==============================================================================

import json
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.repositories.user_repo import hash_password, verify_password, hash_session_token, get_session_ttl_hours

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
DEMO_SEED_PATH = ROOT_DIR / "demo_data" / "demo_seed.json"


class DemoDataStore:
    """Almacén en memoria inicializado desde demo_data/demo_seed.json para modo DEMO."""

    def __init__(self):
        self._loaded = False
        self.pedidos: Dict[str, Dict[str, Any]] = {}
        self.historial: List[Dict[str, Any]] = []
        self.users: Dict[str, Dict[str, Any]] = {}
        self.jefes: List[Dict[str, Any]] = []
        self.transportistas: List[Dict[str, Any]] = []
        self.mensajes: List[Dict[str, Any]] = []

    def ensure_loaded(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if DEMO_SEED_PATH.is_file():
            raw = json.loads(DEMO_SEED_PATH.read_text(encoding="utf-8"))
            for p in raw.get("pedidos", []):
                ped_id = str(p.get("pedido", "")).strip()
                if ped_id:
                    self.pedidos[ped_id] = dict(p)
            self.historial = list(raw.get("historial", []))
            self.jefes = list(raw.get("jefes_trafico", []))
            self.transportistas = list(raw.get("transportistas", []))
            self.mensajes = list(raw.get("mensajes", []))
        self._init_demo_users()

    def _init_demo_users(self) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        demo_accounts = [
            ("demo-admin-01", "admin@orderflow.demo", "Administrador Demo", "administrator", "DemoAdmin2026!"),
            ("demo-oper-01", "operador@orderflow.demo", "Operador Demo", "operador", "DemoOperador2026!"),
        ]
        for uid, email, nombre, rol, demo_pass in demo_accounts:
            self.users[email] = {
                "id": uid,
                "email": email,
                "nombre": nombre,
                "rol": rol,
                "activo": True,
                "password_hash": hash_password(demo_pass),
                "session_token": None,
                "session_expires_at": None,
                "ultimo_login": now_iso,
                "creado_en": now_iso,
                "actualizado_en": now_iso,
            }

    def list_pedidos(self) -> List[Dict[str, Any]]:
        self.ensure_loaded()
        return [dict(v) for v in self.pedidos.values()]

    def get_pedido(self, pedido: str) -> Optional[Dict[str, Any]]:
        self.ensure_loaded()
        rec = self.pedidos.get(str(pedido).strip())
        return dict(rec) if rec else None

    def search_pedidos(self, query_term: str, limit: int = 25) -> List[Dict[str, Any]]:
        self.ensure_loaded()
        term = str(query_term or "").strip().lower()
        if not term:
            return []
        fields = (
            "pedido", "referencia", "remolque", "matricula_tms", "telefono",
            "gestor", "ajeno", "alias", "nombre_destino", "lugar_destino", "zona", "cliente"
        )
        matches = []
        for rec in self.pedidos.values():
            if any(term in str(rec.get(f) or "").lower() for f in fields):
                matches.append(dict(rec))
                if len(matches) >= limit:
                    break
        return matches

    def upsert_pedidos(self, records: List[Dict[str, Any]]) -> Dict[str, int]:
        self.ensure_loaded()
        now_iso = datetime.now(timezone.utc).isoformat()
        insertados = 0
        actualizados = 0
        for rec in records:
            ped_id = str(rec.get("pedido") or "").strip()
            if not ped_id:
                continue
            if ped_id in self.pedidos:
                merged = {**self.pedidos[ped_id], **{k: v for k, v in rec.items() if v is not None}}
                merged["actualizado_en"] = now_iso
                self.pedidos[ped_id] = merged
                actualizados += 1
            else:
                new_rec = dict(rec)
                new_rec.setdefault("id", f"demo-{ped_id}")
                new_rec.setdefault("estado", "Pendiente")
                new_rec.setdefault("estado_transporte", "Asignado")
                new_rec.setdefault("estado_pedido", "En tránsito")
                new_rec.setdefault("creado_en", now_iso)
                new_rec["actualizado_en"] = now_iso
                self.pedidos[ped_id] = new_rec
                insertados += 1
        return {"insertados": insertados, "actualizados": actualizados}

    def update_pedido(self, pedido: str, update_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        self.ensure_loaded()
        ped_id = str(pedido).strip()
        if ped_id not in self.pedidos:
            return None
        updated = {**self.pedidos[ped_id], **update_data, "actualizado_en": datetime.now(timezone.utc).isoformat()}
        self.pedidos[ped_id] = updated
        return dict(updated)

    def add_historial(self, evento: Dict[str, Any]) -> Dict[str, Any]:
        self.ensure_loaded()
        entry = {
            "id": f"hist-{len(self.historial) + 1}",
            "creado_en": datetime.now(timezone.utc).isoformat(),
            **evento,
        }
        self.historial.insert(0, entry)
        return entry

    def get_historial(self, pedido: Optional[str] = None, limit: int = 100) -> List[Dict[str, Any]]:
        self.ensure_loaded()
        if pedido:
            ped_id = str(pedido).strip()
            return [h for h in self.historial if str(h.get("pedido")) == ped_id][:limit]
        return self.historial[:limit]

    def authenticate(self, email: str, password: str) -> Optional[Dict[str, Any]]:
        self.ensure_loaded()
        user = self.users.get((email or "").strip().lower())
        if not user or not user.get("activo", True):
            return None
        if not verify_password(password, user.get("password_hash")):
            return None
        token = secrets.token_urlsafe(32)
        expires = (datetime.now(timezone.utc) + timedelta(hours=get_session_ttl_hours())).isoformat()
        user["session_token"] = hash_session_token(token)
        user["session_expires_at"] = expires
        user["ultimo_login"] = datetime.now(timezone.utc).isoformat()
        return {
            "token": token,
            "user": {
                "id": user["id"],
                "email": user["email"],
                "nombre": user["nombre"],
                "rol": user["rol"],
                "activo": user["activo"],
            },
        }

    def get_user_by_token(self, raw_token: str) -> Optional[Dict[str, Any]]:
        self.ensure_loaded()
        hashed = hash_session_token(raw_token)
        for user in self.users.values():
            if user.get("session_token") == hashed:
                return dict(user)
        return None


demo_store = DemoDataStore()
