-- ==============================================================================
-- TABLAS PARA BOT DE WHATSAPP: IDEMPOTENCIA, CONTEXTO Y ALBARANES
-- ==============================================================================

-- 1. Tabla para idempotencia de mensajes (prevención de duplicados por reintentos de WhatsApp/Baileys)
CREATE TABLE IF NOT EXISTS mensajes_procesados (
    message_id TEXT PRIMARY KEY,
    procesado_en TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mensajes_procesados_fecha ON mensajes_procesados (procesado_en);

-- 2. Tabla para contexto de conversación (selección de múltiples viajes y expiración en 10 min)
CREATE TABLE IF NOT EXISTS contexto_conversacion (
    phone TEXT PRIMARY KEY,
    estado TEXT NOT NULL,
    viajes_opciones JSONB DEFAULT '[]'::jsonb,
    creado_en TIMESTAMPTZ DEFAULT NOW(),
    expiracion_en TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_contexto_expiracion ON contexto_conversacion (expiracion_en);

-- 3. Habilitar RLS estricto (EXCLUSIVO TO service_role; nunca permitir anon)
ALTER TABLE mensajes_procesados ENABLE ROW LEVEL SECURITY;
ALTER TABLE contexto_conversacion ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON mensajes_procesados FROM anon, authenticated;
REVOKE ALL ON contexto_conversacion FROM anon, authenticated;

DROP POLICY IF EXISTS "Permitir todo a servicio" ON mensajes_procesados;
CREATE POLICY "Permitir todo a servicio" ON mensajes_procesados
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir todo a servicio" ON contexto_conversacion;
CREATE POLICY "Permitir todo a servicio" ON contexto_conversacion
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 4. Tabla para sincronización en la nube del Gateway (QR, Estado de Conexión y Teléfono Activo)
CREATE TABLE IF NOT EXISTS whatsapp_gateway_state (
    id TEXT PRIMARY KEY DEFAULT 'default',
    status TEXT NOT NULL DEFAULT 'disconnected',
    phone TEXT,
    qr TEXT,
    reconnect_attempts INT DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE whatsapp_gateway_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON whatsapp_gateway_state FROM anon, authenticated;

DROP POLICY IF EXISTS "Permitir todo a servicio" ON whatsapp_gateway_state;
CREATE POLICY "Permitir todo a servicio" ON whatsapp_gateway_state
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 5. Tabla Outbox para envío asíncrono de mensajes WhatsApp vía Supabase
CREATE TABLE IF NOT EXISTS whatsapp_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone TEXT NOT NULL,
    text TEXT NOT NULL,
    pedido_id TEXT,
    reply_jid TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_status ON whatsapp_outbox (status, created_at);

ALTER TABLE whatsapp_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON whatsapp_outbox FROM anon, authenticated;

DROP POLICY IF EXISTS "Permitir todo a servicio" ON whatsapp_outbox;
CREATE POLICY "Permitir todo a servicio" ON whatsapp_outbox
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 6. Columna opcional wa_message_id en mensajes_chat para deduplicación exacta de historial
ALTER TABLE IF EXISTS mensajes_chat ADD COLUMN IF NOT EXISTS wa_message_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mensajes_chat_wa_msg_id
    ON mensajes_chat (wa_message_id) WHERE wa_message_id IS NOT NULL;

