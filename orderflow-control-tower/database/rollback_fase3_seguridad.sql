-- ==============================================================================
-- REVERSIÓN (ROLLBACK) DE MIGRACIÓN FASE 3
-- NO APLICAR AUTOMÁTICAMENTE — Ejecutar solo si se revierte también el código
-- a un commit anterior a Fase 3 (antes de ca7824a).
-- ==============================================================================

BEGIN;

-- 1. Volver a habilitar acceso público en el bucket 'albaranes' solo si se revierte el backend/frontend
UPDATE storage.buckets
SET public = true
WHERE id = 'albaranes';

-- 2. Limpiar hashes y expiraciones de sesión (los usuarios volverán a iniciar sesión en la versión anterior)
UPDATE public.usuarios_sistema
SET session_token_hash = NULL,
    session_expires_at = NULL
WHERE session_token_hash IS NOT NULL OR session_expires_at IS NOT NULL;

-- 3. (Opcional) Eliminar índices y columnas nuevas solo si se desea dejar el esquema exactamente igual al previo
DROP INDEX IF EXISTS public.idx_usuarios_sistema_session_token_hash;
DROP INDEX IF EXISTS public.idx_usuarios_sistema_session_expires_at;

ALTER TABLE public.usuarios_sistema
    DROP COLUMN IF EXISTS session_token_hash,
    DROP COLUMN IF EXISTS session_expires_at;

COMMIT;
