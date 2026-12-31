-- ==============================================================================
-- MIGRACIÓN: Reglas de Contraste, Turnos Operativos y Vigilancia de Chatbot
-- ==============================================================================

ALTER TABLE public.pedidos_consulta 
ADD COLUMN IF NOT EXISTS contraste_descarga VARCHAR(50) DEFAULT 'Pendiente',
ADD COLUMN IF NOT EXISTS carga_confirmada_top BOOLEAN DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS modo_vigilancia_bot VARCHAR(50) DEFAULT 'NORMAL',
ADD COLUMN IF NOT EXISTS fecha_contraste_descarga TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS usuario_contraste_descarga VARCHAR(150),
ADD COLUMN IF NOT EXISTS conductor VARCHAR(200);

-- Recargar caché de esquema en PostgREST
NOTIFY pgrst, 'reload schema';
