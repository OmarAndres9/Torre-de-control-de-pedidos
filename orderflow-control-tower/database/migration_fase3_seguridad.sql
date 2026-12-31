-- ==============================================================================
-- MIGRACIÓN FASE 3: SEGURIDAD DE SESIONES Y BUCKET PRIVADO DE ALBARANES
-- NO APLICAR AUTOMÁTICAMENTE — Ejecutar manualmente en Supabase SQL Editor
--
-- IMPORTANTE:
-- Al ejecutar esta migración, TODAS las sesiones activas actuales en texto plano
-- (usuarios_sistema.session_token) se invalidarán y los usuarios deberán volver
-- a iniciar sesión para obtener un token con hash SHA-256 y vencimiento.
-- ==============================================================================

BEGIN;

-- 1. Columnas para almacenar únicamente el hash SHA-256 del token y su fecha de expiración
ALTER TABLE public.usuarios_sistema
    ADD COLUMN IF NOT EXISTS session_token_hash TEXT,
    ADD COLUMN IF NOT EXISTS session_expires_at TIMESTAMPTZ;

-- 2. Índice parcial para búsquedas rápidas por hash de sesión activa
CREATE INDEX IF NOT EXISTS idx_usuarios_sistema_session_token_hash
    ON public.usuarios_sistema (session_token_hash)
    WHERE session_token_hash IS NOT NULL;

-- 3. Índice auxiliar para auditoría/limpieza de sesiones vencidas
CREATE INDEX IF NOT EXISTS idx_usuarios_sistema_session_expires_at
    ON public.usuarios_sistema (session_expires_at)
    WHERE session_expires_at IS NOT NULL;

-- 4. Invalidar sesiones antiguas en texto plano (las sesiones actuales se cerrarán)
UPDATE public.usuarios_sistema
SET session_token = NULL
WHERE session_token IS NOT NULL;

-- 5. Convertir el bucket 'albaranes' en privado (requiere acceso autenticado desde el backend)
UPDATE storage.buckets
SET public = false
WHERE id = 'albaranes';

COMMIT;
