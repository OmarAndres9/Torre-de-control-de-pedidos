-- Habilitar extensiones necesarias en Supabase
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- Tabla principal de pedidos unificada (CLIENTE_A y CLIENTE_B)
CREATE TABLE IF NOT EXISTS public.pedidos_consulta (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    pedido VARCHAR(100) UNIQUE NOT NULL, -- Número de pedido (PEDIDO / TTE / Transporte)
    cliente VARCHAR(50) DEFAULT 'CLIENTE_A', -- 'CLIENTE_A' o 'CLIENTE_B'
    referencia VARCHAR(150), -- REFERENCIA / Número de entrega
    telefono VARCHAR(100), -- TELEFONO
    ajeno VARCHAR(200), -- AJENO / Colaborador (Transportista)
    remolque VARCHAR(100), -- Remolque / Semirremolque
    alias VARCHAR(150), -- Alias asignado
    zona VARCHAR(100), -- Zona de tráfico (Centro, Sur, Norte, Oeste, Intercompany)
    archivo_origen VARCHAR(200), -- Nombre del archivo Excel de origen
    origen_hoja VARCHAR(100), -- Hoja diaria de origen (ej. BASE_01_08)
    
    -- Fechas y Horas del Drive/Zonas
    fecha_base DATE,
    fecha_drive DATE,
    hora_drive VARCHAR(100),
    fecha_entrega_drive DATE,
    hora_entrega_drive VARCHAR(100),
    
    -- Información de TMS (Transportes-asignados)
    estado_event_management VARCHAR(150), -- Estado (Nivel de entrega) - Event Management
    comentario_transporte_interno TEXT, -- Comentario de transporte interno
    fecha_descarga_tms DATE, -- Fecha de descarga real/planificada en tms
    periodo_descarga_tms VARCHAR(100), -- Periodo de descarga
    fecha_carga_tms DATE, -- Fecha de carga en tms
    nombre_destino VARCHAR(300), -- Nombre de la empresa - Destino
    lugar_destino VARCHAR(200), -- Lugar - Destino
    peso NUMERIC(12, 3), -- Peso en kg
    cargador VARCHAR(200), -- Cargador
    matricula_tms VARCHAR(100), -- Matrícula del camión
    
    -- Seguimiento Operativo (Manual en Web UI o diario)
    estado VARCHAR(100) DEFAULT 'Pendiente', -- Estado de gestión (ej. Seguimiento 1, Finalizado, etc.)
    gestor VARCHAR(150), -- Gestor asignado / Usuario
    hora_comentario VARCHAR(50), -- Hora del comentario
    comentario TEXT, -- Comentario actual
    comentario_final TEXT, -- Historial / Comentario Final consolidado
    canal_gestion VARCHAR(100), -- Canal (WhatsApp, Contrata, etc.)
    conteo INTEGER DEFAULT 0,
    observaciones TEXT,
    alerta VARCHAR(100),
    alerta2 BOOLEAN DEFAULT FALSE,
    formula_whatsapp TEXT,
    estado_pedido_gestion VARCHAR(100), -- ESTADO PEDIDO (CERRADO, etc.)
    fecha_gestion DATE,
    
    -- Separación de 3 Niveles de Estados
    estado_transporte VARCHAR(50) DEFAULT 'Disponible', -- 'Disponible', 'Asignado', 'En ruta', 'Detenido', 'Llegando', 'Finalizado'
    estado_pedido VARCHAR(50) DEFAULT 'Pendiente', -- 'Pendiente', 'Asignado', 'Recogido', 'En tránsito', 'En destino', 'Descargando', 'Descargado', 'Finalizado'
    
    -- Ventanas Horarias de Descarga
    ventana_descarga_inicio VARCHAR(50),
    ventana_descarga_fin VARCHAR(50),
    ventana_descarga_texto VARCHAR(100),
    cumplimiento_horario VARCHAR(50) DEFAULT 'Dentro de horario', -- 'Dentro de horario', 'Próximo a vencer', 'Fuera de horario', 'Retrasado'
    
    -- Rutas y Tiempo Estimado (ETA)
    distancia_km NUMERIC(8, 2) DEFAULT 0,
    tiempo_estimado_minutos INTEGER DEFAULT 0,
    eta_estimada VARCHAR(50),
    
    -- Información y Control de Albaranes
    tiene_albaran BOOLEAN DEFAULT FALSE,
    numero_albaran VARCHAR(100),
    estado_albaran VARCHAR(50) DEFAULT 'Pendiente', -- 'Pendiente', 'Recibido', 'Incidencia', 'Solicitado'
    albaran_documento_url TEXT,
    fecha_recepcion_albaran TIMESTAMPTZ,
    
    -- Responsables Operativos
    responsable VARCHAR(100),
    jefe_trafico VARCHAR(100),

    -- Datos Económicos (Columnas restringidas para seguridad RLS)
    precio NUMERIC(12, 2),
    ingreso NUMERIC(12, 2),
    margen NUMERIC(12, 2),
    
    -- Auditoría de registros
    creado_en TIMESTAMPTZ DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ DEFAULT NOW()
);

-- Habilitar el trigger para actualizar 'actualizado_en' automáticamente
CREATE OR REPLACE FUNCTION update_actualizado_en_column()
RETURNS TRIGGER 
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.actualizado_en = NOW();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER update_pedidos_consulta_actualizado_en
    BEFORE UPDATE ON public.pedidos_consulta
    FOR EACH ROW
    EXECUTE FUNCTION update_actualizado_en_column();

-- Índices B-Tree para búsquedas exactas y filtrado rápido
CREATE INDEX IF NOT EXISTS idx_pedidos_cliente ON public.pedidos_consulta(cliente);
CREATE INDEX IF NOT EXISTS idx_pedidos_zona ON public.pedidos_consulta(zona);
CREATE INDEX IF NOT EXISTS idx_pedidos_estado ON public.pedidos_consulta(estado);
CREATE INDEX IF NOT EXISTS idx_pedidos_estado_transporte ON public.pedidos_consulta(estado_transporte);
CREATE INDEX IF NOT EXISTS idx_pedidos_estado_pedido ON public.pedidos_consulta(estado_pedido);
CREATE INDEX IF NOT EXISTS idx_pedidos_gestor ON public.pedidos_consulta(gestor);
CREATE INDEX IF NOT EXISTS idx_pedidos_responsable ON public.pedidos_consulta(responsable);

-- Índices GIN Trigram para búsquedas de texto parcial (insensibles a mayúsculas/minúsculas)
CREATE INDEX IF NOT EXISTS idx_pedidos_pedido_trgm ON public.pedidos_consulta USING gin (pedido gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_referencia_trgm ON public.pedidos_consulta USING gin (referencia gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_remolque_trgm ON public.pedidos_consulta USING gin (remolque gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_telefono_trgm ON public.pedidos_consulta USING gin (telefono gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_gestor_trgm ON public.pedidos_consulta USING gin (gestor gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_ajeno_trgm ON public.pedidos_consulta USING gin (ajeno gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pedidos_alias_trgm ON public.pedidos_consulta USING gin (alias gin_trgm_ops);

-- Tabla de Historial y Auditoría de Gestiones
CREATE TABLE IF NOT EXISTS public.pedidos_historial (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    pedido VARCHAR(100) NOT NULL,
    usuario_email VARCHAR(200),
    tipo_evento VARCHAR(100) NOT NULL, -- 'CREACION', 'ACTUALIZACION_ESTADO', 'MODIFICACION_DATOS', 'WHATSAPP_ENVIADO', 'ALERTA', 'SEGUIMIENTO'
    detalle TEXT,
    identificado TEXT,
    accion_realizada TEXT,
    resultado TEXT,
    comentario_final TEXT,
    gestor VARCHAR(100),
    campos_modificados JSONB,
    creado_en TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_historial_pedido ON public.pedidos_historial(pedido);
CREATE INDEX IF NOT EXISTS idx_historial_creado_en ON public.pedidos_historial(creado_en DESC);

-- Tabla de Usuarios del Sistema y Control de Acceso
CREATE TABLE IF NOT EXISTS public.usuarios_sistema (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    nombre VARCHAR(255) NOT NULL,
    rol VARCHAR(50) DEFAULT 'operador',
    activo BOOLEAN DEFAULT TRUE,
    ultimo_acceso TIMESTAMPTZ,
    creado_en TIMESTAMPTZ DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT chk_usuarios_email_valido CHECK (LOWER(TRIM(email)) ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$')
);

CREATE INDEX IF NOT EXISTS idx_usuarios_email ON public.usuarios_sistema(email);
CREATE INDEX IF NOT EXISTS idx_usuarios_activo ON public.usuarios_sistema(activo);

