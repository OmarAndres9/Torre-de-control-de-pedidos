# OrderFlow Control Tower

Plataforma de automatización, integración y monitoreo de pedidos diseñada para centralizar información procedente de diferentes fuentes de datos, facilitar su consulta en tiempo real y optimizar procesos operativos mediante procesamiento ETL, validación de datos y visualización ejecutiva.

---

## 1. Descripción del proyecto

**OrderFlow Control Tower** es una solución Full Stack que reemplaza la gestión manual distribuida en múltiples hojas de cálculo por una torre de control web centralizada. Combina un motor ETL asíncrono en memoria (Python + Polars), una API modular en FastAPI con streaming en tiempo real (SSE) y una interfaz moderna en React + Tailwind CSS + Leaflet.

El proyecto incluye un **modo demostración (`DEMO_MODE=true`)** completamente autónomo con datos ficticios y archivos Excel de ejemplo, lo que permite ejecutar, probar y auditar toda la plataforma localmente sin depender de bases de datos externas ni servicios privados.

---

## 2. Problema que busca resolver

En operaciones logísticas y de gestión de pedidos es habitual que la información esté fragmentada en:
- Hojas de cálculo independientes por zona geográfica o unidad operativa.
- Exportaciones periódicas desde sistemas de transporte (TMS) o archivos consolidados.
- Comunicaciones dispersas con transportistas y responsables de tráfico.

Esta fragmentación genera duplicidad de registros, falta de trazabilidad, retrasos en la detección de datos incompletos (por ejemplo, pedidos sin teléfono de conductor o sin matrícula asignada) y tiempos elevados de consulta durante la jornada operativa.

---

## 3. Objetivos

- **Centralizar** múltiples fuentes heterogéneas (archivos Excel/CSV por zona, exportaciones TMS y consolidados) en un modelo de datos unificado.
- **Automatizar** la extracción, normalización, validación y detección de inconsistencias mediante un motor ETL desacoplado.
- **Agilizar la consulta** multicriterio de pedidos con caché en memoria (Stale-While-Revalidate) e indexación por trigramas (`pg_trgm`) en PostgreSQL.
- **Monitorear** en tiempo real el estado operativo, ventanas horarias de descarga, alertas de datos faltantes, historial de auditoría y seguimiento geográfico.
- **Garantizar seguridad** mediante control de acceso basado en roles (RBAC), políticas RLS en PostgreSQL, autenticación segura con PBKDF2-SHA256 / tokens hasheados (SHA-256) y cero secretos en código fuente.

---

## 4. Funcionalidades implementadas

### Módulo de integración de datos (ETL)
- **Adaptadores configurables (`etl/adapters/`)**: interfaz `DataSourceAdapter` con soporte para modo `DEMO` (`demo_data/excel/`), carpeta local (`LOCAL`) e ingesta opcional por correo (`IMAP`).
- **Estrategias de extracción (`etl/strategies/`)**:
  - `TmsExcelStrategy`: ingesta de asignaciones maestras de transporte en `.xlsx` / `.csv`.
  - `ZoneExcelStrategy`: detección inteligente de columnas y hojas diarias por zona geográfica (`Centro`, `Norte`, `Sur`, `Levante`, `Cataluña`, `Oeste`, `Intercompany`).
  - `ConsolidadoExcelStrategy`: lectura de archivos consolidados históricos y reconstrucción de eventos.
- **Normalización y validación**: limpieza de identificadores de pedido, normalización de fechas/horas, deduplicación y reglas de gobernanza de datos (`gobernanza_pedidos.py`).
- **Procesamiento en memoria**: pipeline asíncrono productor-consumidor (`asyncio.Queue`) con Polars y Calamine.

### Módulo de consulta y gestión
- **Buscador multicriterio instantáneo**: búsqueda por número de pedido, referencia, matrícula/remolque, teléfono, destino, transportista o gestor.
- **Evaluación automática de completitud**: clasificación de registros (`full_data` vs. `partial_data`) indicando explícitamente qué campos críticos faltan.
- **Edición operativa y trazabilidad**: actualización de estados, comentarios, ventanas horarias y registro automático en el historial de auditoría (`pedidos_historial`).
- **Control de acceso por roles (RBAC)**: los campos económicos (`precio`, `ingreso`, `margen`) se ocultan automáticamente para usuarios con rol `operador` y solo son visibles para `administrator`.

### Módulo de monitoreo y visualización
- **Dashboard operativo**: indicadores generales (KPIs), filtros por zona, cliente, fecha y estado.
- **Centro de alertas e inconsistencias**: detección automática de pedidos activos sin matrícula/teléfono, retrasos respecto a la ventana de descarga y alertas de cumplimiento horario.
- **Motor de contraste de turnos y entregas (`contraste/`)**: evaluación de ventanas horarias y cuentas prioritarias (`TOP`).
- **Mapa de tráfico interactivo**: geolocalización de rutas y destinos con Leaflet + OpenStreetMap.
- **Panel de consolidados y cortes programados**: generación de reportes consolidados descargables en Excel.
- **Actualizaciones en tiempo real**: transmisión de eventos mediante Server-Sent Events (SSE).
- **Gateway de mensajería opcional (`whatsapp-gw/`)**: microservicio desacoplado en Node.js con cola de reintentos persistente para integraciones de chat.

---

## 5. Arquitectura del sistema

### Diagrama de arquitectura

```mermaid
flowchart LR
    subgraph Fuentes["Fuentes de Datos (Configurables)"]
        EX["Archivos Excel / CSV\n(Zonas + TMS + Consolidado)"]
        DEMO["DemoDatasetAdapter\n(demo_data/excel)"]
        IMAP["Buzón IMAP\n(Opcional)"]
    end

    subgraph ETL["Motor ETL (Python + Polars)"]
        ADP["DataSourceAdapter"]
        STR["Strategies\n(TMS / Zona / Consolidado)"]
        NORM["Normalización,\nValidación y Gobernanza"]
    end

    subgraph Core["Backend API (FastAPI)"]
        RTR["Routers REST + SSE\n(auth, pedidos, alertas, ingest, admin)"]
        FAC["BuscadorFacade +\nCaché SWR + RBAC"]
        SVC["Servicios de Dominio\n(contraste, cambios, consolidado)"]
        REPO["Repositorios"]
    end

    subgraph Storage["Persistencia"]
        PG["PostgreSQL / Supabase\n(Producción + RLS + pg_trgm)"]
        MEM["DemoDataStore\n(Modo DEMO en memoria)"]
    end

    subgraph UI["Frontend SPA (React + Vite)"]
        DASH["Dashboard & KPIs"]
        SEARCH["Buscador & Ficha Pedido"]
        MAP["Mapa de Tráfico (Leaflet)"]
        ALERT["Panel de Alertas & Auditoría"]
    end

    EX --> ADP
    DEMO --> ADP
    IMAP --> STR
    ADP --> STR --> NORM --> REPO
    REPO --> PG
    REPO --> MEM
    RTR --> FAC --> REPO
    RTR --> SVC --> REPO
    UI <-->|"REST + SSE"| RTR
```

### Flujo de datos (Pipeline ETL y Consulta)

```mermaid
sequenceDiagram
    participant Src as Fuente Excel (DEMO / LOCAL)
    participant ETL as Motor ETL (Polars)
    participant Store as PostgreSQL / DemoDataStore
    participant API as FastAPI + BuscadorFacade
    participant UI as Frontend React

    Src->>ETL: Lectura de archivos TMS y Zonas en RAM
    ETL->>ETL: Normalización de pedidos, fechas y validación
    ETL->>Store: Upsert por lotes + invalidación de caché
    UI->>API: GET /api/pedidos/todos o /api/pedidos/search
    API->>Store: Consulta indexada (o lectura desde caché SWR)
    API->>API: Filtro RBAC (campos económicos) + evaluación de completitud
    API-->>UI: JSON consolidado + alertas de inconsistencias
    UI->>API: PATCH /api/pedidos/{pedido}
    API->>Store: Actualiza pedido + registra evento en historial
    API-->>UI: Evento SSE en tiempo real
```

---

## 6. Tecnologías utilizadas

| Capa | Tecnologías principales |
|---|---|
| **Backend API** | Python 3.11+, FastAPI, Uvicorn, Pydantic v2, httpx, PyJWT |
| **Motor ETL** | Polars, OpenPyXL, python-calamine, fastexcel, Pandas |
| **Frontend SPA** | React 18, Vite 5, Tailwind CSS 3, Leaflet / React-Leaflet, Lucide Icons |
| **Base de Datos** | PostgreSQL 15+ / Supabase (extensiones `uuid-ossp`, `pg_trgm`, RLS) |
| **Gateway Opcional** | Node.js 18+, Express, cola de reintentos (`IncomingRetryQueue`) |
| **Infraestructura y CI** | Docker, Docker Compose, GitHub Actions (`pytest`, `eslint`, `node --test`) |

---

## 7. Estructura de carpetas

```text
orderflow-control-tower/
├── backend/
│   ├── adapters/            # DemoDataStore para ejecución local sin dependencias externas
│   ├── dependencies/        # Autenticación (PBKDF2, SHA-256 session tokens, JWT) y RBAC
│   ├── facades/             # BuscadorPedidosFacade (caché SWR, completitud, RBAC)
│   ├── repositories/        # Acceso a datos (pedidos, usuarios, historial, gobernanza)
│   ├── routers/             # Endpoints REST y SSE (pedidos, alertas, auth, ingest, admin, consolidado)
│   ├── services/            # Lógica de negocio (contraste de turnos, cambios, consolidados, reportes)
│   ├── tests/               # Suite de pruebas unitarias e integración (pytest)
│   ├── config.py            # Configuración centralizada desde variables de entorno
│   └── main.py              # Punto de entrada FastAPI, middlewares de seguridad y SPA serving
├── database/
│   ├── schema.sql           # Tablas principales, triggers e índices GIN Trigram
│   ├── views_rls.sql        # Vistas operativas y políticas Row Level Security (RLS)
│   └── run_migrations.py    # Utilidad de ejecución de migraciones SQL
├── demo_data/
│   ├── excel/               # Archivos Excel ficticios (TMS y Zonas) para probar el ETL
│   └── demo_seed.json       # Semilla JSON ficticia para DemoDataStore
├── etl/
│   ├── adapters/            # Interfaz DataSourceAdapter (DEMO / LOCAL)
│   ├── strategies/          # Estrategias de lectura (tms_excel, zone_excel, consolidado_excel)
│   ├── config.py            # Configuración del motor ETL
│   ├── main.py              # Orquestador asíncrono productor-consumidor
│   └── pedido_utils.py      # Utilidades de normalización de pedidos y horarios
├── frontend/
│   ├── src/
│   │   ├── components/      # Vistas operativas, modales, mapa, alertas y paneles
│   │   ├── utils/           # Helpers puros, motor de contraste y pruebas unitarias
│   │   └── App.jsx          # Aplicación principal React
│   └── package.json
├── scripts/
│   └── generate_demo_data.py # Generador determinista de datos ficticios (Excel + JSON)
├── whatsapp-gw/             # Microservicio opcional de mensajería con cola de reintentos
├── .env.example             # Plantilla de variables de entorno (sin secretos)
├── .gitignore
├── docker-compose.yml
├── Dockerfile
└── requirements.txt
```

---

## 8. Requisitos de instalación

- **Python**: 3.11 o superior
- **Node.js**: 18 o superior (recomendado Node 20/22)
- **Opcional**: Docker y Docker Compose para despliegue en contenedores
- **Opcional (producción)**: Base de datos PostgreSQL / proyecto Supabase

---

## 9. Instrucciones de configuración

1. Clona o ubica el repositorio localmente y crea tu archivo `.env` a partir de la plantilla:

```bash
cp .env.example .env
```

2. Para **ejecución rápida en modo demostración**, deja los valores por defecto en `.env`:

```env
DEMO_MODE=true
SYNC_SOURCE=DEMO
LOCAL_INPUT_PATH=./demo_data/excel
```

3. Para **entorno con PostgreSQL / Supabase**, desactiva `DEMO_MODE=false` y completa tus credenciales en `.env` (`SUPABASE_URL`, `SUPABASE_KEY`, `DATABASE_URL`, `INTERNAL_API_KEY`, etc.). Nunca versiones el archivo `.env`.

---

## 10. Cómo ejecutar el proyecto

### 1) Instalar dependencias de Python y levantar el Backend (Modo Demo)

```bash
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# Linux / macOS:
# source .venv/bin/activate

pip install -r requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```

La API quedará disponible en `http://127.0.0.1:8000` y la documentación interactiva OpenAPI en `http://127.0.0.1:8000/docs`.

### 2) Levantar el Frontend SPA

En otra terminal:

```bash
cd frontend
npm install
npm run dev
```

La interfaz web quedará disponible en `http://localhost:5173`.

### 3) Ejecutar el motor ETL sobre los archivos Excel de demostración (opcional)

```bash
python scripts/generate_demo_data.py
python -m etl.main
```

### 4) Ejecutar con Docker Compose

```bash
docker compose up --build
```

---

## 11. Ejemplos de uso

### Verificar estado del servicio
```bash
curl http://127.0.0.1:8000/api/health
```

### Iniciar sesión en Modo Demo y consultar pedidos
```bash
# 1. Obtener token de sesión (cuenta demo de administrador)
curl -X POST http://127.0.0.1:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@orderflow.demo","password":"DemoAdmin2026!"}'

# 2. Buscar pedidos por destino o matrícula (reemplaza <TOKEN>)
curl "http://127.0.0.1:8000/api/pedidos/search?q=HiperMercado" \
  -H "Authorization: Bearer <TOKEN>"

# 3. Consultar alertas de inconsistencias y datos faltantes
curl "http://127.0.0.1:8000/api/pedidos/alertas" \
  -H "Authorization: Bearer <TOKEN>"
```

---

## 12. Datos de demostración

El script [scripts/generate_demo_data.py](scripts/generate_demo_data.py) genera un conjunto de datos **100% ficticios** en `demo_data/`:
- `demo_data/excel/TMS_ASIGNACIONES_DEMO.xlsx`: exportaciones simuladas de TMS con 8 pedidos (`20001001` a `30001006`).
- `demo_data/excel/ZONA_*_DEMO.xlsx`: archivos por zona (`Centro`, `Levante`, `Norte`, `Sur`, `Cataluña`).
- `demo_data/demo_seed.json`: registros iniciales de pedidos, historial de auditoría, responsables de tráfico y directorio de transportistas ficticios (`Transportes Aurora`, `Logística Horizonte`, `Rutas Ibéricas Express`, `CargoVía Central`, etc.).

Se incluyen deliberadamente pedidos con datos faltantes (sin teléfono o sin matrícula) y un pedido con retraso en ventana horaria para validar el motor de alertas y detección de inconsistencias.

**Cuentas de demostración (activas únicamente cuando `DEMO_MODE=true`):**

| Rol | Correo | Contraseña | Acceso económico |
|---|---|---|---|
| Administrador | `admin@orderflow.demo` | `DemoAdmin2026!` | Sí (`precio`, `ingreso`, `margen`) |
| Operador | `operador@orderflow.demo` | `DemoOperador2026!` | No (filtrado por RBAC) |

---

## 13. Capturas de pantalla

> No se incluyen capturas del entorno original para evitar cualquier exposición de información operativa privada. Tras iniciar la aplicación en `DEMO_MODE=true`, puedes añadir capturas limpias en `docs/screenshots/` mostrando el Dashboard, el Buscador de Pedidos, el Centro de Alertas y el Mapa de Tráfico.

---

## 14. Posibles mejoras futuras

- **Conector S3 / Azure Blob / Google Drive** implementando la interfaz `DataSourceAdapter` para ingesta cloud desacoplada.
- **Autenticación OIDC / SSO** corporativa adicional al esquema actual de sesiones y JWT.
- **Notificaciones push / webhooks** configurables para alertas críticas de retraso.
- **Métricas de observabilidad** con Prometheus + OpenTelemetry para tiempos de ingesta ETL y latencia de endpoints.
- **Pruebas End-to-End (Playwright)** automatizadas sobre el entorno `DEMO_MODE=true`.

---

## Pruebas automatizadas

```bash
# Backend (pytest aislado)
pytest backend/tests -q

# Frontend (pruebas unitarias y compilación)
node --test frontend/src/utils/__tests__/*.test.js
cd frontend && npm run lint && npm run build

# Gateway opcional
node --check whatsapp-gw/server.js
node --test whatsapp-gw/__tests__/*.test.js
```
