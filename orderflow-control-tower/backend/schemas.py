from pydantic import BaseModel, Field, field_validator
from typing import Optional, List, Dict, Any
from datetime import date, datetime
import re

class PedidoBase(BaseModel):
    id: str
    pedido: str
    cliente: str
    referencia: Optional[str] = None
    telefono: Optional[str] = None
    ajeno: Optional[str] = None
    remolque: Optional[str] = None
    alias: Optional[str] = None
    zona: Optional[str] = None
    
    # Fechas
    fecha_base: Optional[date] = None
    fecha_drive: Optional[date] = None
    hora_drive: Optional[str] = None
    fecha_entrega_drive: Optional[date] = None
    hora_entrega_drive: Optional[str] = None
    
    # TMS
    estado_event_management: Optional[str] = None
    comentario_transporte_interno: Optional[str] = None
    fecha_descarga_tms: Optional[date] = None
    periodo_descarga_tms: Optional[str] = None
    fecha_carga_tms: Optional[date] = None
    nombre_destino: Optional[str] = None
    lugar_destino: Optional[str] = None
    peso: Optional[float] = None
    cargador: Optional[str] = None
    matricula_tms: Optional[str] = None
    
    # Gestión
    estado: str = "Pendiente"
    gestor: Optional[str] = None
    hora_comentario: Optional[str] = None
    comentario: Optional[str] = None
    comentario_final: Optional[str] = None
    canal_gestion: Optional[str] = None
    conteo: int = 0
    observaciones: Optional[str] = None
    alerta: Optional[str] = None
    alerta2: bool = False
    formula_whatsapp: Optional[str] = None
    estado_pedido_gestion: Optional[str] = None
    fecha_gestion: Optional[date] = None
    
    # Separación de 3 Niveles de Estados
    estado_transporte: Optional[str] = "Disponible"
    estado_pedido: Optional[str] = "Pendiente"
    
    # Ventanas Horarias
    ventana_descarga_inicio: Optional[str] = None
    ventana_descarga_fin: Optional[str] = None
    ventana_descarga_texto: Optional[str] = None
    cumplimiento_horario: Optional[str] = "Dentro de horario"
    
    # Contraste de Carga/Descarga y Nivel de Intervención del Bot
    contraste_descarga: Optional[str] = "Pendiente"
    carga_confirmada_top: Optional[bool] = False
    modo_vigilancia_bot: Optional[str] = "NORMAL"
    
    # Distancia, Rutas y Tiempo Estimado (ETA)
    distancia_km: Optional[float] = 0
    tiempo_estimado_minutos: Optional[int] = 0
    eta_estimada: Optional[str] = None
    
    # Información y Control de Albaranes
    tiene_albaran: Optional[bool] = False
    numero_albaran: Optional[str] = None
    estado_albaran: Optional[str] = "Pendiente"
    albaran_documento_url: Optional[str] = None
    fecha_recepcion_albaran: Optional[datetime] = None
    
    # Responsables Operativos
    responsable: Optional[str] = None
    jefe_trafico: Optional[str] = None

    creado_en: datetime
    actualizado_en: datetime

    class Config:
        from_attributes = True

# Modelo para operadores (sin campos económicos)
class PedidoOperativo(PedidoBase):
    pass

# Modelo para administradores (con campos económicos)
class PedidoAdmin(PedidoBase):
    precio: Optional[float] = None
    ingreso: Optional[float] = None
    margen: Optional[float] = None

# Modelo para actualizaciones desde la UI
class PedidoUpdate(BaseModel):
    estado: Optional[str] = None
    gestor: Optional[str] = None
    comentario: Optional[str] = None
    comentario_final: Optional[str] = None
    conteo: Optional[int] = None
    canal_gestion: Optional[str] = None
    fecha_gestion: Optional[date] = None
    hora_comentario: Optional[str] = None
    observaciones: Optional[str] = None
    comentario_transporte_interno: Optional[str] = None
    alerta: Optional[str] = None
    alerta2: Optional[bool] = None
    telefono: Optional[str] = None
    remolque: Optional[str] = None
    ajeno: Optional[str] = None
    estado_pedido_gestion: Optional[str] = None
    
    # Nuevos campos operativos
    estado_transporte: Optional[str] = None
    estado_event_management: Optional[str] = None
    estado_pedido: Optional[str] = None
    ventana_descarga_inicio: Optional[str] = None
    ventana_descarga_fin: Optional[str] = None
    ventana_descarga_texto: Optional[str] = None
    cumplimiento_horario: Optional[str] = None
    distancia_km: Optional[float] = None
    tiempo_estimado_minutos: Optional[int] = None
    eta_estimada: Optional[str] = None
    tiene_albaran: Optional[bool] = None
    numero_albaran: Optional[str] = None
    estado_albaran: Optional[str] = None
    albaran_documento_url: Optional[str] = None
    fecha_recepcion_albaran: Optional[datetime] = None
    responsable: Optional[str] = None
    jefe_trafico: Optional[str] = None
    contraste_descarga: Optional[str] = None
    carga_confirmada_top: Optional[bool] = None
    modo_vigilancia_bot: Optional[str] = None

    # Datos editables de ruta, carga y cliente
    cliente: Optional[str] = None
    zona: Optional[str] = None
    referencia: Optional[str] = None
    lugar_origen: Optional[str] = None
    nombre_destino: Optional[str] = None
    lugar_destino: Optional[str] = None
    cargador: Optional[str] = None
    matricula_tms: Optional[str] = None
    peso: Optional[float] = None
    periodo_descarga_tms: Optional[str] = None
    fecha_descarga_tms: Optional[date] = None
    fecha_carga_tms: Optional[date] = None
    fecha_drive: Optional[date] = None
    fecha_base: Optional[date] = None
    hora_drive: Optional[str] = None
    fecha_entrega_drive: Optional[date] = None
    hora_entrega_drive: Optional[str] = None
    alias: Optional[str] = None
    conductor: Optional[str] = None

    @field_validator("albaran_documento_url")
    @classmethod
    def validate_albaran_url(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return v
        clean = str(v).strip()
        if not (clean.startswith("https://") or clean.startswith("http://") or clean.startswith("/api/pedidos/albaranes/")):
            raise ValueError("URL de albarán inválida: solo se permiten URLs https:// o /api/pedidos/albaranes/.")
        return clean


class SearchResponse(BaseModel):
    status: str # 'full_data', 'partial_data', 'not_found'
    message: str
    role: str # 'administrator' o 'operador'
    data: Optional[PedidoBase] = None # Puede ser PedidoOperativo o PedidoAdmin en la práctica

class HistorialEventoCreate(BaseModel):
    tipo_evento: str = "SEGUIMIENTO" # 'CREACION', 'ACTUALIZACION_ESTADO', 'MODIFICACION_DATOS', 'WHATSAPP_ENVIADO', 'ALERTA', 'SEGUIMIENTO'
    detalle: Optional[str] = None
    identificado: Optional[str] = None
    accion_realizada: Optional[str] = None
    resultado: Optional[str] = None
    comentario_final: Optional[str] = None
    gestor: Optional[str] = None
    usuario_email: Optional[str] = None
    meta: Optional[Dict[str, Any]] = None


class SolicitudCorreccionCreate(BaseModel):
    campo: str = "general"
    valor_esperado: Optional[str] = None
    nota: Optional[str] = None
    zona_destino: Optional[str] = None

# Modelos para Gestión de Usuarios
ALLOWED_EMAIL_REGEX = re.compile(r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", re.IGNORECASE)

class UsuarioSistemaCreate(BaseModel):
    email: str
    nombre: str
    rol: str = "operador"

    @field_validator("email")
    @classmethod
    def validar_dominio_orderflow(cls, v: str) -> str:
        clean = (v or "").strip().lower()
        if not ALLOWED_EMAIL_REGEX.match(clean):
            raise ValueError("Solo se permiten correos corporativos con terminación @orderflow.demo")
        return clean

class UsuarioToggleActivo(BaseModel):
    activo: bool
    meta: Optional[dict] = None

class UsuarioEstablecerPassword(BaseModel):
    password: str


