# ==============================================================================
# CONFIGURACIÓN DEL MOTOR DE INGESTA (ETL - EXTRACT, TRANSFORM, LOAD)
# Definición de rutas, credenciales de SharePoint Cloud y mapeo de zonas
# ==============================================================================

import os
from pathlib import Path
from dotenv import load_dotenv

# ─── 1. CARGA DE VARIABLES DE ENTORNO (.env en raíz) ──────────────────────────
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(PROJECT_ROOT, ".env")
load_dotenv(dotenv_path=ENV_PATH)

def _clean_env(name: str, fallback: str) -> str:
    val = os.getenv(name)
    if not val or not str(val).strip():
        return fallback
    return str(val).strip()

# ─── 2. CONFIGURACIÓN DE BASE DE DATOS SUPABASE ────────────────────────────────
SUPABASE_URL = _clean_env("SUPABASE_URL", "")
SUPABASE_KEY = _clean_env("SUPABASE_KEY", "")
DATABASE_URL = _clean_env("DATABASE_URL", "")


# ─── 3. CONFIGURACIÓN DE FUENTE DE INGESTA (DEMO / LOCAL / IMAP / CLOUD) ────
# Modo: "DEMO" (archivos Excel ficticios), "LOCAL" (carpeta local) o "IMAP"
SYNC_SOURCE = os.getenv("SYNC_SOURCE", "DEMO").upper()

# Enlace compartido opcional (solo para despliegues con almacenamiento en la nube)
SHAREPOINT_LINK_URL = os.getenv("SHAREPOINT_LINK_URL", "")
SHAREPOINT_ZONAS_URL = os.getenv("SHAREPOINT_ZONAS_URL", "")
SHAREPOINT_TRANSPORTE_URL = os.getenv("SHAREPOINT_TRANSPORTE_URL", "")
SHAREPOINT_LINK_PASSWORD = os.getenv("SHAREPOINT_LINK_PASSWORD", "")
_dl_dir = os.getenv("SHAREPOINT_DOWNLOAD_DIR", "downloads_input")
SHAREPOINT_DOWNLOAD_DIR = _dl_dir if os.path.isabs(_dl_dir) else os.path.join(PROJECT_ROOT, _dl_dir)

def _clean_path(val: str, fallback: str) -> str:
    if not val or not str(val).strip():
        return fallback
    clean = str(val).strip().strip('"').strip("'")
    return clean.rstrip("/\\") if clean else fallback


def _resolve_existing_path(val: str, fallback: str) -> str:
    """Usa val solo si existe en el equipo/servidor actual y no apunta a la raíz del repo."""
    clean = _clean_path(val, "")
    if clean and os.path.exists(clean) and os.path.abspath(clean) != os.path.abspath(PROJECT_ROOT):
        return clean
    return fallback


# Rutas configurables de entrada (prioriza demo_data/excel en modo DEMO)
DEMO_EXCEL_DIR = os.path.join(PROJECT_ROOT, "demo_data", "excel")
_CANDIDATE_SOURCE_DIRS = [
    DEMO_EXCEL_DIR,
    os.path.join(PROJECT_ROOT, "data", "input"),
]
KNOWN_SOURCE_DIRS = []
for _cand_dir in _CANDIDATE_SOURCE_DIRS:
    if _cand_dir and os.path.exists(_cand_dir) and _cand_dir not in KNOWN_SOURCE_DIRS:
        KNOWN_SOURCE_DIRS.append(_cand_dir)

DEFAULT_LOCAL_PATH = KNOWN_SOURCE_DIRS[0] if KNOWN_SOURCE_DIRS else DEMO_EXCEL_DIR
ONEDRIVE_LOCAL_PATH = _resolve_existing_path(
    os.getenv("LOCAL_INPUT_PATH", "") or os.getenv("ONEDRIVE_LOCAL_PATH", ""),
    DEFAULT_LOCAL_PATH,
)

# Directorio dedicado en el servidor para almacenar y archivar TMS
_dl_tr_dir = os.getenv("TMS_SAVE_DIR", "downloads_tms")
TMS_SAVE_DIR = _dl_tr_dir if os.path.isabs(_dl_tr_dir) else os.path.join(PROJECT_ROOT, _dl_tr_dir)

# Ruta local prioritaria para TMS (busca en carpetas sincronizadas reales antes del respaldo local)
_tr_candidates = [
    os.path.join(ONEDRIVE_LOCAL_PATH, "TMS"),
    "./data/input/TMS",
    os.path.join(os.path.dirname(PROJECT_ROOT), "rutas de trafico", "TMS"),
]
_default_tr_local = next((d for d in _tr_candidates if d and os.path.exists(d)), ONEDRIVE_LOCAL_PATH)
TMS_LOCAL_PATH = _resolve_existing_path(os.getenv("TMS_LOCAL_PATH", ""), _default_tr_local)


def get_tms_local_path() -> str:
    """Resuelve dinámicamente la carpeta de TMS activa (detecta subcarpetas creadas tras el arranque)."""
    env_tr = _resolve_existing_path(os.getenv("TMS_LOCAL_PATH", ""), "")
    if env_tr:
        return env_tr
    dynamic_candidates = [
        os.path.join(ONEDRIVE_LOCAL_PATH, "TMS"),
        "./data/input/TMS",
        os.path.join(os.path.dirname(PROJECT_ROOT), "rutas de trafico", "TMS"),
        ONEDRIVE_LOCAL_PATH,
    ]
    for cand in dynamic_candidates:
        if cand and os.path.exists(cand):
            return cand
    return TMS_LOCAL_PATH

# ─── Azure AD / Graph API (opcional para integraciones corporativas) ─────────
MS_GRAPH_CLIENT_ID = os.getenv("MS_GRAPH_CLIENT_ID", "")
MS_GRAPH_CLIENT_SECRET = os.getenv("MS_GRAPH_CLIENT_SECRET", "")
MS_GRAPH_TENANT_ID = os.getenv("MS_GRAPH_TENANT_ID", "")
MS_GRAPH_SHAREPOINT_SITE = os.getenv("MS_GRAPH_SHAREPOINT_SITE", "ORDERFLOW-OPS")

# ─── Zonas y Archivos Esperados ──────────────────────────────────────────────
ZONES_CONFIG = {
    "Norte": {
        "pattern": "*NORTE*",
        "file_default": "Z. NORTE AGOSTO 2026.xlsx"
    },
    "Sur": {
        "pattern": "*SUR*",
        "file_default": "ZONA SUR AGOSTO 2026.xlsx"
    },
    "Centro": {
        "pattern": "*CENTRO*",
        "file_default": "Z. CENTRO AGOSTO 2026.xlsx"
    },
    "Levante": {
        "pattern": "*LEVANTE*",
        "file_default": "ZONA LEVANTE.xlsx"
    },
    "Cataluña": {
        "pattern": "*CATALU*",
        "file_default": "ZONA CATALUÑA.xlsx"
    },
    "Oeste": {
        "pattern": "*OESTE*",
        "file_default": "ZONA_OESTE.xlsx"
    },
    "Intercompany": {
        "pattern": "*INTERCOMPANY*",
        "file_default": "INTERCOMPANY.xlsx"
    }
}

TMS_FILE_CONFIG = {
    "pattern": "*Transpor*|*asignado*",
    "file_default": "Transportes-asignados.xlsx"
}

CONSOLIDADO_FILE_CONFIG = {
    "pattern": "*Consolidado*|*contrastac*",
    "file_default": "CONSOLIDADO_OPERATIVO.xlsx"
}
CONSOLIDADO_LOCAL_PATH = _resolve_existing_path(os.getenv("CONSOLIDADO_LOCAL_PATH", ""), ONEDRIVE_LOCAL_PATH)
# Modo de sincronización automática del Consolidado: "solo_huecos" (seguro) o "completo"
CONSOLIDADO_SYNC_MODE = os.getenv("CONSOLIDADO_SYNC_MODE", "solo_huecos").strip().lower()

# ─── Parámetros del Motor de Ingesta (ETL) ──────────────────────────────────
BATCH_SIZE = int(os.getenv("BATCH_SIZE", "1000"))
WATCH_INTERVAL_SECONDS = int(os.getenv("WATCH_INTERVAL_SECONDS", "60"))

# ─── Ingesta por Correo IMAP (Power Automate Estándar -> Correo -> Servidor) ─
IMAP_INGEST_ENABLED = os.getenv("IMAP_INGEST_ENABLED", "false").strip().lower() in ("1", "true", "yes", "si", "on")
IMAP_HOST = _clean_env("IMAP_HOST", "")
IMAP_PORT = int(_clean_env("IMAP_PORT", "993") or "993")
IMAP_USER = _clean_env("IMAP_USER", "")
IMAP_PASSWORD = _clean_env("IMAP_PASSWORD", "")
IMAP_FOLDER = _clean_env("IMAP_FOLDER", "INBOX")
IMAP_ALLOWED_SENDERS = [
    s.strip().lower()
    for s in os.getenv("IMAP_ALLOWED_SENDERS", "").split(",")
    if s.strip()
]
IMAP_SUBJECT_FILTER = _clean_env("IMAP_SUBJECT_FILTER", "")
_raw_imap_action = _clean_env("IMAP_POST_ACTION", "delete").lower()
IMAP_POST_ACTION = _raw_imap_action if _raw_imap_action in ("delete", "read") else "delete"
IMAP_MAX_ATTACHMENT_MB = int(_clean_env("IMAP_MAX_ATTACHMENT_MB", "25") or "25")
