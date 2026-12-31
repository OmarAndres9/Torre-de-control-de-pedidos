# ==============================================================================
# ROUTER: /api/admin — Panel de Control y Directorios Operativos
# Gestión de usuarios, Jefes de Tráfico y Transportistas Ajenos
# ==============================================================================

import os
import json
from typing import Dict, Any, Optional, List
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Depends, Header

from backend import config
from backend.repositories.user_repo import UserRepository
from backend.repositories.jefe_repo import JefeTraficoRepository
from backend.repositories.transportista_repo import TransportistaAjenoRepository
from backend.schemas import UsuarioSistemaCreate, UsuarioToggleActivo, UsuarioEstablecerPassword
from backend.dependencies.auth import obtener_info_usuario
from backend.services.seguimiento_service import LiberacionEnCursoError, liberar_todos_seguimientos_activos

router = APIRouter(tags=["admin"])

user_repo = UserRepository()
jefe_repo = JefeTraficoRepository()
transportista_repo = TransportistaAjenoRepository()

class JefeTraficoCreate(BaseModel):
    zona: str
    nombre: str
    telefono: str
    email: Optional[str] = None
    cargo: Optional[str] = "Jefe de Tráfico"
    horario_guardia: Optional[str] = None

class JefeTraficoUpdate(BaseModel):
    zona: Optional[str] = None
    nombre: Optional[str] = None
    telefono: Optional[str] = None
    email: Optional[str] = None
    cargo: Optional[str] = None
    horario_guardia: Optional[str] = None
    activo: Optional[bool] = None

class TransportistaAjenoCreate(BaseModel):
    nombre_empresa: str
    telefono_central: str
    alias_coincidencia: Optional[List[str]] = None
    telefono_flota: Optional[str] = None
    contacto_responsable: Optional[str] = None
    email: Optional[str] = None
    horario: Optional[str] = None
    observaciones: Optional[str] = None

class TransportistaAjenoUpdate(BaseModel):
    nombre_empresa: Optional[str] = None
    telefono_central: Optional[str] = None
    alias_coincidencia: Optional[List[str]] = None
    telefono_flota: Optional[str] = None
    contacto_responsable: Optional[str] = None
    email: Optional[str] = None
    horario: Optional[str] = None
    observaciones: Optional[str] = None
    activo: Optional[bool] = None

# ─── Administración de Usuarios del Sistema (Admin Only) ──────────────────────

@router.get("/api/admin/usuarios")
async def listar_usuarios_sistema(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    users = await user_repo.get_users()
    return {"count": len(users), "usuarios": users}

@router.post("/api/admin/usuarios")
async def crear_usuario_sistema(
    user_data: UsuarioSistemaCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    clean_email = (user_data.email or "").strip().lower()
    if not clean_email.endswith("@orderflow.demo") or clean_email == "@orderflow.demo":
        raise HTTPException(status_code=400, detail="Solo se permite registrar cuentas con correo corporativo terminado en @orderflow.demo.")
    try:
        nuevo = await user_repo.create_user(clean_email, user_data.nombre, user_data.rol)
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))
    if not nuevo:
        raise HTTPException(status_code=400, detail="No se pudo registrar el usuario. Verifique si ya existe.")
    return {"status": "ok", "usuario": nuevo}

@router.put("/api/admin/usuarios/{user_id}/toggle-activo")
async def toggle_usuario_activo(
    user_id: str,
    toggle: UsuarioToggleActivo,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    target = await user_repo.get_user_by_id(user_id)
    superadmin_email = os.getenv("SUPERADMIN_EMAIL", "").lower().strip()
    if not toggle.activo and superadmin_email and target and target.get("email", "").lower() == superadmin_email:
        raise HTTPException(status_code=400, detail="No es posible deshabilitar la cuenta del administrador principal.")
    updated = await user_repo.toggle_user_active(user_id, toggle.activo)
    if not updated:
        raise HTTPException(status_code=404, detail="Usuario no encontrado.")
    return {"status": "ok", "usuario": updated}

@router.delete("/api/admin/usuarios/{user_id}")
async def eliminar_usuario_sistema(
    user_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    
    target = await user_repo.get_user_by_id(user_id)
    superadmin_email = os.getenv("SUPERADMIN_EMAIL", "").lower().strip()
    if superadmin_email and target and target.get("email", "").lower() == superadmin_email:
        raise HTTPException(status_code=400, detail="No es posible eliminar la cuenta del administrador principal.")

    ok = await user_repo.delete_user(user_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Usuario no encontrado o no se pudo eliminar.")
    return {"status": "ok", "message": "Usuario eliminado correctamente."}

@router.post("/api/admin/usuarios/{user_id}/reenviar-invitacion")
async def reenviar_invitacion_usuario(
    user_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")

    target = await user_repo.get_user_by_id(user_id)
    if not target:
        raise HTTPException(status_code=404, detail="Usuario no encontrado.")

    email = target.get("email")
    nombre = target.get("nombre", "")
    rol = target.get("rol", "operador")

    ok = await user_repo.send_invitation_email(email, nombre, rol)
    if not ok:
        raise HTTPException(status_code=500, detail="No se pudo enviar el correo de invitación.")
    return {"status": "ok", "message": f"Correo de invitación / activación enviado exitosamente a {email}."}

@router.post("/api/admin/usuarios/{user_id}/generar-enlace")
async def generar_enlace_usuario(
    user_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")

    target = await user_repo.get_user_by_id(user_id)
    if not target:
        raise HTTPException(status_code=404, detail="Usuario no encontrado.")

    email = target.get("email")
    link = await user_repo.generate_recovery_link(email)
    if not link:
        raise HTTPException(status_code=500, detail="No se pudo generar el enlace.")
    return {"status": "ok", "action_link": link, "email": email}

@router.post("/api/admin/usuarios/{user_id}/establecer-password")
async def establecer_password_usuario(
    user_id: str,
    body: UsuarioEstablecerPassword,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    
    pwd = body.password.strip()
    if len(pwd) < 6:
        raise HTTPException(status_code=400, detail="La contraseña debe tener al menos 6 caracteres.")
    
    ok = await user_repo.set_user_password(user_id, pwd)
    if not ok:
        raise HTTPException(status_code=500, detail="No se pudo actualizar la contraseña en Supabase Auth.")
    return {"status": "ok", "message": "Contraseña establecida y usuario confirmado exitosamente."}

# ─── Directorio de Jefes de Tráfico / Responsables de Zona ───────────────────

@router.get("/api/jefes-trafico")
async def listar_jefes_trafico(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Directorio de Jefes de Tráfico y Responsables por Zona para el equipo autenticado."""
    jefes = await jefe_repo.get_jefes()
    return {"count": len(jefes), "jefes": jefes}

@router.post("/api/admin/jefes-trafico")
async def crear_jefe_trafico(
    jefe_data: JefeTraficoCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    nuevo = await jefe_repo.create_jefe(
        zona=jefe_data.zona,
        nombre=jefe_data.nombre,
        telefono=jefe_data.telefono,
        email=jefe_data.email,
        cargo=jefe_data.cargo,
        horario_guardia=jefe_data.horario_guardia
    )
    if not nuevo:
        raise HTTPException(status_code=400, detail="No se pudo registrar el contacto.")
    return {"status": "ok", "jefe": nuevo}

@router.put("/api/admin/jefes-trafico/{jefe_id}")
async def actualizar_jefe_trafico(
    jefe_id: str,
    update_data: JefeTraficoUpdate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    data = update_data.model_dump(mode="json", exclude_unset=True)
    updated = await jefe_repo.update_jefe(jefe_id, data)
    if not updated:
        raise HTTPException(status_code=404, detail="Contacto no encontrado.")
    return {"status": "ok", "jefe": updated}

@router.delete("/api/admin/jefes-trafico/{jefe_id}")
async def eliminar_jefe_trafico(
    jefe_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    success = await jefe_repo.delete_jefe(jefe_id)
    if not success:
        raise HTTPException(status_code=404, detail="No se pudo eliminar el contacto.")
    return {"status": "ok", "message": "Contacto eliminado correctamente."}

# ─── Directorio de Transportistas Ajenos / Colaboradores ──────────────────────

@router.get("/api/transportistas-ajenos")
async def listar_transportistas_ajenos(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """Directorio de transportistas ajenos/colaboradores para consulta operativa autenticada."""
    transportistas = await transportista_repo.get_transportistas()
    return {"count": len(transportistas), "transportistas": transportistas}

@router.post("/api/admin/transportistas-ajenos")
async def crear_transportista_ajeno(
    trans_data: TransportistaAjenoCreate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    nuevo = await transportista_repo.create_transportista(
        nombre_empresa=trans_data.nombre_empresa,
        telefono_central=trans_data.telefono_central,
        alias_coincidencia=trans_data.alias_coincidencia,
        telefono_flota=trans_data.telefono_flota,
        contacto_responsable=trans_data.contacto_responsable,
        email=trans_data.email,
        horario=trans_data.horario,
        observaciones=trans_data.observaciones
    )
    if not nuevo:
        raise HTTPException(status_code=400, detail="No se pudo registrar el transportista ajeno.")
    return {"status": "ok", "transportista": nuevo}

@router.put("/api/admin/transportistas-ajenos/{trans_id}")
async def actualizar_transportista_ajeno(
    trans_id: str,
    update_data: TransportistaAjenoUpdate,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    data = update_data.model_dump(mode="json", exclude_unset=True)
    updated = await transportista_repo.update_transportista(trans_id, data)
    if not updated:
        raise HTTPException(status_code=404, detail="Transportista no encontrado.")
    return {"status": "ok", "transportista": updated}

@router.delete("/api/admin/transportistas-ajenos/{trans_id}")
async def eliminar_transportista_ajeno(
    trans_id: str,
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")
    success = await transportista_repo.delete_transportista(trans_id)
    if not success:
        raise HTTPException(status_code=404, detail="No se pudo eliminar el transportista.")
    return {"status": "ok", "message": "Transportista eliminado correctamente."}


# ─── Gestión Masiva de Seguimientos (Admin Only) ─────────────────────────────

@router.post("/api/admin/pedidos/liberar-seguimientos")
async def liberar_todos_seguimientos(user_info: Dict[str, str] = Depends(obtener_info_usuario)):
    """
    Exclusivo administradores: registra en pedidos_historial quién realizó el seguimiento
    previo de cada pedido activo en seguimiento y luego los libera a Pedidos del Día.
    """
    if user_info["role"] != "administrator":
        raise HTTPException(status_code=403, detail="Acceso denegado: solo administradores.")

    from backend.routers.chat import pedido_repo

    admin_email = user_info.get("email") or "admin@orderflow.demo"
    try:
        resumen = await liberar_todos_seguimientos_activos(pedido_repo, admin_email)
    except LiberacionEnCursoError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"No se pudo completar la lectura segura de pedidos: {exc}",
        )
    if resumen.get("errores", 0) > 0 and resumen.get("liberados", 0) == 0:
        raise HTTPException(
            status_code=500,
            detail="No se pudieron liberar los seguimientos; el historial y los pedidos permanecen intactos.",
        )
    return resumen
