# Despliegue y Reversión — Migración de Seguridad (Fase 3)

Este documento describe el orden seguro para desplegar y revertir [migration_fase3_seguridad.sql](./migration_fase3_seguridad.sql).

## Qué cambia la migración
1. Añade `session_token_hash TEXT` y `session_expires_at TIMESTAMPTZ` en `public.usuarios_sistema`, con índices parciales.
2. Invalida los tokens antiguos en texto plano (`UPDATE public.usuarios_sistema SET session_token = NULL`). **Todas las sesiones activas se cerrarán** y los usuarios deberán volver a iniciar sesión.
3. Cambia el bucket `storage.buckets` (`id = 'albaranes'`) a `public = false` (privado).

---

## Pasos de despliegue (orden obligatorio)

1. **Preparar variables de entorno en el servidor (`.env`)**:
   - Confirmar que `ALLOWED_HOSTS` incluye la IP/dominio real del servidor (ej. `localhost,127.0.0.1,backend,<IP_SERVIDOR>`).
   - Opcionalmente configurar `SESSION_TTL_HOURS=12`, `LOGIN_MAX_ATTEMPTS_ACCOUNT=5`, `LOGIN_MAX_ATTEMPTS_IP=15`, `LOGIN_WINDOW_SECONDS=900` y `TRUSTED_PROXIES` (solo si hay reverse proxy delante).
2. **Avisar al equipo**: al aplicar la migración se cerrarán las sesiones activas y deberán iniciar sesión de nuevo.
3. **Ejecutar la migración SQL en Supabase SQL Editor**:
   - Copiar y ejecutar [migration_fase3_seguridad.sql](./migration_fase3_seguridad.sql).
4. **Verificar la migración en Supabase** (solo lectura):
   ```sql
   SELECT
     (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'usuarios_sistema'
        AND column_name IN ('session_token_hash', 'session_expires_at')) AS nuevas_columnas,
     (SELECT count(*) FROM public.usuarios_sistema WHERE session_token IS NOT NULL) AS tokens_planos_restantes,
     (SELECT public FROM storage.buckets WHERE id = 'albaranes') AS bucket_publico;
   ```
   Resultado esperado: `nuevas_columnas = 2`, `tokens_planos_restantes = 0`, `bucket_publico = false`.
5. **Desplegar código nuevo inmediatamente** (backend, frontend compilado y WhatsApp Gateway):
   ```bash
   git pull origin main
   docker compose up -d --build --force-recreate --remove-orphans
   ```
6. **Validación post-despliegue**:
   - Iniciar sesión con una cuenta `@orderflow.demo` (verificar que se genera `session_token_hash` y no `session_token`).
   - Abrir un albarán reciente y uno heredado en `ModalAprobarAlbaran` y en `ChatConductores` (verificar carga por Blob con HTTP `200`, sin `401`).
   - Enviar un adjunto desde `ChatConductores` y confirmar entrega por WhatsApp.

---

## Pasos de reversión (Rollback)

> **Importante**: nunca revertir solo la base de datos manteniendo el código de Fase 3 (el backend de Fase 3 exige `session_token_hash` y `session_expires_at`). Revertir **primero el código** y luego la base de datos.

1. **Revertir el código en el servidor** al commit estable anterior a Fase 3 (ej. `ad4ec01`):
   ```bash
   git checkout ad4ec01
   docker compose up -d --build --force-recreate
   ```
   *(O en `main`, usar `git revert` sobre los commits de Fase 3 y reconstruir los contenedores.)*
2. **Ejecutar [rollback_fase3_seguridad.sql](./rollback_fase3_seguridad.sql)** en Supabase SQL Editor:
   - Restaura `storage.buckets.public = true` para que la versión anterior pueda leer las URLs públicas de albaranes.
   - Limpia `session_token_hash` / `session_expires_at` y, opcionalmente, elimina los índices y columnas nuevas.
3. **Verificar tras reversión**:
   - Los usuarios deberán iniciar sesión de nuevo (la versión anterior volverá a poblar `session_token`).
   - Comprobar que cualquier albarán guardado durante Fase 3 como `/api/pedidos/albaranes/...` siga siendo accesible por el endpoint autenticado o restaurar su vista previa.
