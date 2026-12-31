# ==============================================================================
# SERVICIO PRINCIPAL BACKEND (FASTAPI)
# Arquitectura modular desacoplada: Routers, Eventos SSE y Servicios Especializados
# ==============================================================================

import logging
import os
import re
import asyncio
from pathlib import Path
from urllib.parse import urlparse
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from backend.http_client import close_http_client
from backend.routers import (
    ingest,
    auth,
    pedidos,
    alertas,
    admin,
    chat,
    whatsapp,
    consolidado,
)

# ─── 1. INICIALIZACIÓN DE LA APLICACIÓN FASTAPI ──────────────────────────────
app = FastAPI(
    title="OrderFlow Control Tower API",
    description="Plataforma de automatización, integración ETL y monitoreo operativo de pedidos.",
    version="2.0.0"
)

# ─── 2. MIDDLEWARES (BLINDAJE DE URLS, CORS, HOSTS Y SEGURIDAD HTTP) ─────────
# Orígenes base permitidos por defecto
BASE_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:3000",
    "http://localhost:8080",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:8080",
]

allowed_origins_env = os.getenv("ALLOWED_ORIGINS")
if allowed_origins_env:
    extra_origins = [o.strip().rstrip("/") for o in allowed_origins_env.split(",") if o.strip()]
    allowed_origins = list(dict.fromkeys([o.rstrip("/") for o in BASE_ALLOWED_ORIGINS] + extra_origins))
else:
    allowed_origins = [o.rstrip("/") for o in BASE_ALLOWED_ORIGINS]

allowed_origins_set = set(allowed_origins)

# Patrón regex para redes locales privadas LAN y localhost (producción va en BASE_ALLOWED_ORIGINS / ALLOWED_ORIGINS)
DEFAULT_ORIGIN_REGEX = (
    r"^https?://(localhost|127\.0\.0\.1"
    r"|192\.168\.\d{1,3}\.\d{1,3}"
    r"|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|172\.(1[6-9]|2[0-9]|3[0-1])\.\d{1,3}\.\d{1,3}"
    r")(:\d+)?$"
)
allowed_origin_regex_str = os.getenv("ALLOWED_ORIGIN_REGEX", DEFAULT_ORIGIN_REGEX)
try:
    allowed_origin_regex = re.compile(allowed_origin_regex_str)
except Exception:
    allowed_origin_regex = None

def is_origin_allowed(origin: str) -> bool:
    """Verifica si un origen o URL está estrictamente autorizado."""
    if not origin:
        return False
    clean = origin.rstrip("/")
    if clean in allowed_origins_set:
        return True
    if allowed_origin_regex and allowed_origin_regex.match(clean):
        return True
    return False

# Hosts autorizados para mitigar ataques de Host Header Injection
import socket

def _get_local_hosts():
    hosts = [
        "localhost",
        "127.0.0.1",
        "0.0.0.0",
        "testserver",
        "backend",
        "127.0.0.1",
        "*.trycloudflare.com"
    ]
    try:
        hostname = socket.gethostname()
        for ip in socket.gethostbyname_ex(hostname)[2]:
            if ip not in hosts:
                hosts.append(ip)
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/main.py:100] Error no bloqueante: %s", type(_exc).__name__)
    return hosts

BASE_ALLOWED_HOSTS = _get_local_hosts()
allowed_hosts_env = os.getenv("ALLOWED_HOSTS")
if allowed_hosts_env:
    extra_hosts = [h.strip() for h in allowed_hosts_env.split(",") if h.strip()]
    if "*" in extra_hosts:
        allowed_hosts = ["*"]
    else:
        allowed_hosts = list(dict.fromkeys(BASE_ALLOWED_HOSTS + extra_hosts))
else:
    allowed_hosts = BASE_ALLOWED_HOSTS

# 1. Compresión GZip selectiva (~80-85% menos peso en JSON de pedidos, excluyendo streams SSE)
class SelectiveGZipMiddleware:
    def __init__(self, app, minimum_size: int = 1000):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            path = scope.get("path", "")
            if path.endswith("/events"):
                return await self.app(scope, receive, send)
        return await self.gzip(scope, receive, send)


app.add_middleware(SelectiveGZipMiddleware, minimum_size=1000)

# 1b. Blindaje de Hosts (TrustedHostMiddleware)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=allowed_hosts
)

# 2. Configuración estricta de CORS (Restricción de métodos y cabeceras)
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=allowed_origin_regex_str if allowed_origin_regex else None,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "X-Internal-API-Key",
        "X-Requested-With",
        "Acliente_at",
        "Origin",
        "Prefer"
    ],
    max_age=600,
)

# 3. Escudo de Origen y Cabeceras Defensivas HTTP
@app.middleware("http")
async def security_and_origin_shield_middleware(request: Request, call_next):
    # A) Validar Origen (si la petición proviene de un navegador web con cabecera Origin)
    origin = request.headers.get("origin")
    if origin:
        if not is_origin_allowed(origin):
            return JSONResponse(
                status_code=403,
                content={"detail": "Acceso denegado: Origen no autorizado."}
            )

    # B) Validar Referer si no hay Origin y viene referenciado de un navegador
    referer = request.headers.get("referer")
    if referer and not origin:
        try:
            parsed = urlparse(referer)
            referer_origin = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
            if referer_origin and not is_origin_allowed(referer_origin):
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Acceso denegado: Referer no autorizado."}
                )
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/main.py:179] Error no bloqueante: %s", type(_exc).__name__)

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "img-src 'self' data: blob: https:; "
        "media-src 'self' blob: https:; "
        "frame-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "script-src 'self' 'unsafe-inline'; "
        "connect-src 'self' https: wss:; "
        "frame-ancestors 'none'"
    )
    if request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").lower() == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response

# ─── 3. MONTAJE DE ROUTERS MODULARES ──────────────────────────────────────────
app.include_router(ingest.router)
app.include_router(auth.router)
app.include_router(pedidos.router)
app.include_router(alertas.router)
app.include_router(admin.router)
app.include_router(chat.router)
app.include_router(whatsapp.router)
app.include_router(consolidado.router)

# ─── 4. RUTAS RAÍZ Y HEALTH CHECK ─────────────────────────────────────────────
def _build_public_client_env() -> dict:
    """
    Construye únicamente las variables públicas seguras para el cliente navegador.
    NUNCA expone INTERNAL_API_KEY, SUPABASE_KEY (service_role) ni contraseñas.
    """
    return {
        "VITE_SUPABASE_URL": os.getenv("VITE_SUPABASE_URL") or os.getenv("SUPABASE_URL") or "",
        "VITE_SUPABASE_ANON_KEY": os.getenv("VITE_SUPABASE_ANON_KEY") or "",
        "VITE_BACKEND_URL": os.getenv("VITE_BACKEND_URL") or os.getenv("BACKEND_URL") or "",
    }


@app.get("/api/config")
async def get_public_client_config():
    """Retorna únicamente variables públicas necesarias para el cliente web."""
    return _build_public_client_env()

@app.get("/api/health")
def health_check():
    """Verificación de salud del microservicio."""
    return {
        "status": "ok",
        "service": "orderflow-control-tower-api",
        "demo_mode": bool(getattr(__import__("backend.config", fromlist=["DEMO_MODE"]), "DEMO_MODE", False)),
    }

def _render_spa_index(index_file: Path):
    """Inyecta variables públicas en tiempo de ejecución (window.__ENV__) de forma segura."""
    import json as _json
    if not index_file.is_file():
        raise HTTPException(status_code=404, detail="Frontend build not found")
    content = index_file.read_text(encoding="utf-8")
    safe_json = _json.dumps(_build_public_client_env()).replace("</", "<\\/")
    env_script = f"<script>window.__ENV__ = {safe_json};</script>"
    injected = content.replace("</head>", f"{env_script}\n  </head>", 1)
    return HTMLResponse(content=injected, status_code=200)

@app.get("/")
def root_check():
    """Ruta raíz: sirve el SPA compilado o el estado de la API."""
    dist_index = Path(__file__).resolve().parent.parent / "frontend" / "dist" / "index.html"
    if dist_index.exists():
        return _render_spa_index(dist_index)
    return {"status": "ok", "service": "pedidos-api", "version": "1.3.0"}

# ─── 5. CICLO DE VIDA (STARTUP Y SHUTDOWN) ────────────────────────────────────
def _install_sse_shutdown_signal_hooks():
    """
    Encadena los manejadores de señal SIGINT/SIGTERM de Uvicorn para cerrar
    inmediatamente los streams SSE antes de que Uvicorn espere el cierre de conexiones.
    Esto evita que 'uvicorn --reload' quede bloqueado indefinidamente al editar archivos Python.
    """
    import signal
    from backend.events import notify_sse_shutdown, reset_sse_shutdown

    reset_sse_shutdown()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is None:
            continue
        try:
            prev_handler = signal.getsignal(sig)
            if getattr(prev_handler, "_orderflow_sse_hooked", False):
                continue

            def _make_chained(orig):
                def _chained(signum, frame):
                    try:
                        notify_sse_shutdown()
                    except Exception as _exc:
                        logging.getLogger(__name__).warning("[backend/main.py:278] Error no bloqueante: %s", type(_exc).__name__)
                    if callable(orig):
                        orig(signum, frame)
                _chained._orderflow_sse_hooked = True
                return _chained

            signal.signal(sig, _make_chained(prev_handler))
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/main.py:286] Error no bloqueante: %s", type(_exc).__name__)


_background_tasks = []


@app.on_event("startup")
async def startup_event():
    """Inicia el motor ETL continuo en segundo plano, precalienta caché y vigila cortes del Consolidado."""
    _install_sse_shutdown_signal_hooks()

    async def _hydrate_cloud_states():
        try:
            from backend.repositories.chat_repo import (
                hydrate_tracking_state_from_supabase,
                hydrate_processed_messages_from_supabase,
            )
            from backend.services.bot_service import hydrate_bot_paused_from_supabase, get_global_bot_state, obtener_ejemplos_aprendizaje_gestores
            from backend.services.consolidado_service import _hydrate_state_from_supabase
            from backend.services.grupo_ia_service import hydrate_group_suggestions_from_supabase
            from backend.services.gobernanza_datos_service import hydrate_gobernanza_from_supabase
            from backend.services.auto_carga_service import hydrate_auto_carga_from_supabase
            from backend.services.telefonos_excluidos_service import hydrate_excluded_phones_from_supabase
            await asyncio.gather(
                hydrate_tracking_state_from_supabase(),
                hydrate_processed_messages_from_supabase(),
                hydrate_bot_paused_from_supabase(),
                _hydrate_state_from_supabase(),
                get_global_bot_state(force_refresh=True),
                obtener_ejemplos_aprendizaje_gestores(force_refresh=True),
                hydrate_group_suggestions_from_supabase(),
                hydrate_gobernanza_from_supabase(),
                hydrate_auto_carga_from_supabase(),
                hydrate_excluded_phones_from_supabase(),
                return_exceptions=True,
            )
            print("[Startup] Estados operativos (tracking chats, pausas bot, consolidado, bot global, IA grupos) hidratados desde Supabase.")
        except Exception as e:
            print(f"[Startup] Advertencia hidratando estados desde Supabase: {e}")

    _background_tasks.append(asyncio.create_task(_hydrate_cloud_states()))

    async def _prewarm_pedidos_cache():
        try:
            from backend.routers.chat import facade
            await facade.obtener_todos("operador")
        except Exception as e:
            print(f"[Startup] Advertencia precalentando caché de pedidos: {e}")

    _background_tasks.append(asyncio.create_task(_prewarm_pedidos_cache()))

    run_etl = os.getenv("RUN_ETL_IN_BACKGROUND", "true").lower() == "true"
    if run_etl:
        try:
            from etl.main import main as etl_main
            print("[Startup] Iniciando motor ETL continuo en segundo plano...")
            _background_tasks.append(asyncio.create_task(etl_main()))
        except Exception as e:
            print(f"[Startup] Advertencia al iniciar motor ETL en segundo plano: {e}")

    # El programador automático de cortes del Consolidado siempre debe correr, independiente del ETL
    async def _consolidado_scheduler_loop():
        from backend.services.consolidado_service import verificar_y_ejecutar_corte_programado
        from backend.routers.chat import facade
        while True:
            try:
                await asyncio.sleep(60)
                await verificar_y_ejecutar_corte_programado(lambda: facade.obtener_todos("administrator"))
            except asyncio.CancelledError:
                break
            except Exception as ex_sch:
                print(f"[ConsolidadoScheduler] Advertencia en ciclo de verificación: {ex_sch}")

    _background_tasks.append(asyncio.create_task(_consolidado_scheduler_loop()))

    # Programador discreto anti-spam de mensajes automáticos de carga (90 min antes con goteo irregular)
    async def _auto_carga_loop():
        from backend.services.auto_carga_service import auto_carga_scheduler_loop
        from backend.routers.chat import facade
        await auto_carga_scheduler_loop(lambda: facade.obtener_todos("administrator"))

    _background_tasks.append(asyncio.create_task(_auto_carga_loop()))

@app.on_event("shutdown")
async def shutdown_event():
    """Cierra tareas en segundo plano, streams SSE activos y las conexiones del cliente HTTP compartido."""
    for task in list(_background_tasks):
        if not task.done():
            task.cancel()
    _background_tasks.clear()
    try:
        from backend.events import notify_sse_shutdown
        notify_sse_shutdown()
    except Exception as _exc:
        logging.getLogger(__name__).warning("[backend/main.py:380] Error no bloqueante: %s", type(_exc).__name__)
    await close_http_client()

# ─── 6. SERVIR FRONTEND SPA EN PRODUCCIÓN (SI EXISTE BUILD EN DIST) ───────────
_dist_path = (Path(__file__).resolve().parent.parent / "frontend" / "dist").resolve()
if _dist_path.exists():
    _assets_path = _dist_path / "assets"
    if _assets_path.exists():
        app.mount("/assets", StaticFiles(directory=str(_assets_path)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa_frontend(full_path: str):
        # Evitar capturar rutas de API
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        try:
            file_candidate = (_dist_path / full_path).resolve()
            if file_candidate.is_relative_to(_dist_path) and file_candidate.is_file():
                return FileResponse(str(file_candidate))
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/main.py:400] Error no bloqueante: %s", type(_exc).__name__)
        return _render_spa_index(_dist_path / "index.html")

# ─── 7. RE-EXPORTACIONES PARA RETROCOMPATIBILIDAD CON TESTS Y MÓDULOS EXTERNOS ─
from backend.dependencies.auth import (
    obtener_info_usuario,
    obtener_rol_usuario,
    INTERNAL_API_KEY
)
from backend.services.bot_service import (
    parsear_minutos_retraso,
    pause_bot,
    resume_bot,
    is_bot_paused,
    get_bot_pause_remaining_seconds,
    BOT_PAUSED,
    subir_albaran_supabase_storage
)
from backend.events import broadcast_chat_event, SSE_SUBSCRIBERS
from backend.routers.chat import facade, chat_repo, pedido_repo
from backend.routers.admin import user_repo, jefe_repo, transportista_repo
from backend.routers.whatsapp import proxy_whatsapp_send_direct

