-- ============================================================
-- ESQUEMA DE SEGURIDAD Y VISTAS DE CONTROL DE ACCESO (RLS)
-- OrderFlow Control Tower - Sistema de Automatizacion de Pedidos
-- Ultima actualizacion: 2026-08-31 (politicas optimizadas)
-- ============================================================

-- 1. Habilitar RLS en todas las tablas sensibles
ALTER TABLE public.pedidos_consulta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mensajes_chat ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pedidos_historial ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usuarios_sistema ENABLE ROW LEVEL SECURITY;

-- 2. Vista Operativa (sin columnas económicas)
CREATE OR REPLACE VIEW public.pedidos_operativa
WITH (security_invoker = true) AS
SELECT id, pedido, cliente, referencia, telefono, ajeno, remolque, alias, zona,
    archivo_origen, origen_hoja, fecha_base, estado_event_management,
    comentario_transporte_interno, fecha_descarga_tms,
    periodo_descarga_tms, fecha_carga_tms,
    nombre_destino, lugar_destino, matricula_tms,
    estado, gestor, hora_comentario, comentario, comentario_final,
    canal_gestion, conteo, observaciones, alerta, alerta2,
    formula_whatsapp, estado_pedido_gestion, fecha_gestion,
    creado_en, actualizado_en
FROM public.pedidos_consulta;

REVOKE ALL ON public.pedidos_operativa FROM anon;
GRANT SELECT ON public.pedidos_operativa TO authenticated, service_role;

-- 3. Vista de Chats
CREATE OR REPLACE VIEW public.vista_chats
WITH (security_invoker = true) AS
SELECT DISTINCT ON (telefono)
    id, pedido_id, telefono, direccion, texto, creado_en
FROM public.mensajes_chat
ORDER BY telefono, creado_en DESC;

REVOKE ALL ON public.vista_chats FROM anon;
GRANT SELECT ON public.vista_chats TO service_role;

-- 4. Políticas RLS estrictas (acceso exclusivo vía service_role desde el Backend FastAPI)
DROP POLICY IF EXISTS pedidos_consulta_select_policy ON public.pedidos_consulta;
DROP POLICY IF EXISTS pedidos_consulta_modify_policy ON public.pedidos_consulta;
CREATE POLICY pedidos_consulta_service_only ON public.pedidos_consulta
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS mensajes_chat_all_access ON public.mensajes_chat;
CREATE POLICY mensajes_chat_service_only ON public.mensajes_chat
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS pedidos_historial_service_only ON public.pedidos_historial;
CREATE POLICY pedidos_historial_service_only ON public.pedidos_historial
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS usuarios_sistema_service_only ON public.usuarios_sistema;
CREATE POLICY usuarios_sistema_service_only ON public.usuarios_sistema
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 5. Revocar acceso anónimo directo sobre historial y tablas sensibles
REVOKE ALL ON public.pedidos_consulta FROM anon;
REVOKE ALL ON public.mensajes_chat FROM anon;
REVOKE ALL ON public.pedidos_historial FROM anon;
REVOKE ALL ON public.usuarios_sistema FROM anon;

-- 6. Función trigger timestamps (sintaxis PL/pgSQL corregida)
CREATE OR REPLACE FUNCTION public.update_actualizado_en_column()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
    NEW.actualizado_en = NOW();
    RETURN NEW;
END;
$$;
