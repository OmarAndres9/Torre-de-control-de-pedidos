# ==============================================================================
# DOCKERFILE UNIFICADO MULTI-STAGE (MONOREPO GESTIÓN DE PEDIDOS)
# Soporta targets para desarrollo local (Docker Compose) y producción unificada
# ==============================================================================

# ─── ETAPA BASE 1: NODE.JS ───────────────────────────────────────────────────
FROM node:22-alpine AS node-base
WORKDIR /app

# ─── TARGET: FRONTEND DESARROLLO (VITE HMR - PUERTO 3000) ───────────────────
FROM node-base AS frontend-dev
WORKDIR /app
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ .
EXPOSE 3000
CMD ["sh", "-c", "npm install && npm run dev -- --host 0.0.0.0"]

# ─── ETAPA INTERMEDIA: COMPILADOR FRONTEND (PRODUCCIÓN) ─────────────────────
FROM node-base AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm install
COPY frontend/ .
RUN npm run build

# ─── TARGET: WHATSAPP GATEWAY (BAILEYS MULTI-DEVICE - PUERTO 8080) ───────────
FROM node-base AS whatsapp-gw
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY whatsapp-gw/package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY whatsapp-gw/ .
EXPOSE 8080
ENV NODE_ENV=production
ENV WHATSAPP_GW_PORT=8080
CMD ["node", "server.js"]

# ─── ETAPA BASE 2: PYTHON ────────────────────────────────────────────────────
FROM python:3.11-slim AS python-base
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libpq-dev \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# ─── TARGET: BACKEND DESARROLLO (FASTAPI RELOAD - PUERTO 8000) ───────────────
FROM python-base AS backend-dev
WORKDIR /app
COPY . .
EXPOSE 8000
CMD ["sh", "-c", "pip install --no-cache-dir -r requirements.txt && uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload --reload-dir /app/backend --reload-dir /app/etl --timeout-graceful-shutdown 2"]

# ─── TARGET: MOTOR ETL WORKER (SHAREPOINT / ONEDRIVE DAEMON) ─────────────────
FROM python-base AS etl-worker
WORKDIR /app
COPY . .
CMD ["sh", "-c", "pip install --no-cache-dir -r requirements.txt && python -u -m etl.main"]

# ─── TARGET FINAL / POR DEFECTO: PRODUCCIÓN UNIFICADA ────────────────────────
FROM python-base AS production
WORKDIR /app

RUN useradd -m -u 10001 appuser

# Copiar el código del backend, ETL y base de datos
COPY backend/ /app/backend/
COPY etl/ /app/etl/
COPY database/ /app/database/
RUN mkdir -p /app/downloads_onedrive /app/downloads_transporeon /app/backend/uploads/albaranes /app/backend/data \
    && chown -R appuser:appuser /app

# Copiar el build compilado de React desde frontend-builder
COPY --from=frontend-builder --chown=appuser:appuser /app/frontend/dist /app/frontend/dist

USER appuser

ENV PORT=8000
EXPOSE 8000

# Arranca FastAPI en el puerto configurado por entorno (fallback 8000)
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --timeout-graceful-shutdown 5"]
