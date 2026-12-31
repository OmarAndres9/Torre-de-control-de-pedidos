# ==============================================================================
# CONFIGURACIÓN DEL BACKEND (FASTAPI)
# Carga centralizada de variables de entorno y parámetros de conexión
# ==============================================================================

import os
from pathlib import Path
from dotenv import load_dotenv

# ─── 1. Carga de Variables de Entorno (.env en la raíz del proyecto) ───────────
ROOT_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT_DIR / ".env"
load_dotenv(dotenv_path=ENV_PATH)

def _clean_env(name: str, fallback: str) -> str:
    val = os.getenv(name)
    if not val or not str(val).strip():
        return fallback
    return str(val).strip()

# ─── 2. Credenciales y Conexión a Supabase / PostgreSQL ────────────────────────
SUPABASE_URL = _clean_env("SUPABASE_URL", "")
SUPABASE_KEY = _clean_env("SUPABASE_KEY", "")
DATABASE_URL = _clean_env("DATABASE_URL", "")

# ─── 2B. Modo Demostración (activo automáticamente si no se configura SUPABASE_URL)
_demo_env = os.getenv("DEMO_MODE", "").strip().lower()
DEMO_MODE = (_demo_env in ("true", "1", "yes", "on")) or (not SUPABASE_URL and _demo_env not in ("false", "0", "no", "off"))

# ─── 3. Parámetros de Rendimiento y Caché ─────────────────────────────────────
# Tiempo de expiración de caché en memoria (300s con Stale-While-Revalidate e invalidación in-place)
CACHE_EXPIRY_SECONDS = int(_clean_env("CACHE_EXPIRY_SECONDS", "300"))

# ─── 4. Configuración Piloto IA / Azure OpenAI (Obtenidas estrictamente de .env)
AZURE_OPENAI_ENDPOINT = _clean_env("AZURE_OPENAI_ENDPOINT", "")
AZURE_OPENAI_API_KEY = _clean_env("AZURE_OPENAI_API_KEY", "")
AZURE_OPENAI_DEPLOYMENT = _clean_env("AZURE_OPENAI_DEPLOYMENT", "")
AZURE_OPENAI_API_VERSION = _clean_env("AZURE_OPENAI_API_VERSION", "")

# ─── 5. Configuración Ollama Local (LLM on-premise en el servidor, sin secretos)
OLLAMA_BASE_URL = _clean_env("OLLAMA_BASE_URL", "")
OLLAMA_MODEL = _clean_env("OLLAMA_MODEL", "")
OLLAMA_TIMEOUT_SEC = float(_clean_env("OLLAMA_TIMEOUT_SEC", "8.0"))
OLLAMA_ONLY_MODE = _clean_env("OLLAMA_ONLY_MODE", "false").lower() in ("true", "1", "yes", "on")


