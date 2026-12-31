# ==============================================================================
# REPOSITORIO DE PEDIDOS Y GESTIÓN LOGÍSTICA (SUPABASE POSTGREST)
# Consultas de alto rendimiento con GIN Trigram, alertas e historial
# ==============================================================================

import logging
import asyncio
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Optional, List, Dict, Any
from backend import config
from backend.http_client import get_http_client

_RAW_PEDIDOS_LOCK = asyncio.Lock()
_RAW_PEDIDOS_CACHE: Dict[str, Any] = {"ts": 0.0, "data": []}
_RAW_CACHE_TTL = 300.0
_RAW_PEDIDOS_REFRESHING = False

_MODIFICADOS_CACHE: Dict[str, Any] = {"ts": 0.0, "data": {}}
_MODIFICADOS_CACHE_TTL = 120.0


def invalidar_cache_modificados(force_clear: bool = False):
    """Marca la caché resumida de pedidos modificados para refresco (conservando último snapshot si existe)."""
    _MODIFICADOS_CACHE["ts"] = 0.0
    if force_clear:
        _MODIFICADOS_CACHE["data"] = {}


def limpiar_raw_pedidos_cache(force_clear: bool = False):
    """
    Invalida la vigencia de la caché de pedidos_consulta.
    Si ya hay datos cargados y force_clear=False, conserva el snapshot previo
    (Stale-While-Revalidate) y dispara refresco en segundo plano para que
    GET /api/pedidos/todos responda al instante sin bloquearse 15-20s tras una ingesta.
    """
    _RAW_PEDIDOS_CACHE["ts"] = 0.0
    if force_clear or not _RAW_PEDIDOS_CACHE["data"]:
        _RAW_PEDIDOS_CACHE["data"] = []
    else:
        try:
            loop = asyncio.get_running_loop()
            if not _RAW_PEDIDOS_REFRESHING:
                loop.create_task(PedidoRepository()._refresh_raw_cache_bg())
        except RuntimeError:
            pass
    invalidar_cache_modificados(force_clear=force_clear)


def actualizar_en_raw_pedidos_cache(record: Optional[Dict[str, Any]]):
    """Actualiza o inserta un pedido in-place en la caché cruda sin vaciar los demás registros."""
    if not record or not isinstance(record, dict):
        return
    ped = str(record.get("pedido") or "").strip()
    if not ped or not _RAW_PEDIDOS_CACHE["data"]:
        return
    data = _RAW_PEDIDOS_CACHE["data"]
    for idx, item in enumerate(data):
        if str(item.get("pedido") or "").strip() == ped:
            data[idx] = {**item, **record}
            return
    data.append(dict(record))


class PedidoRepository:
    """
    Repositorio asíncrono para interactuar con la tabla 'pedidos_consulta' en Supabase.
    Mantiene pool HTTP persistente para consultas optimizadas de baja latencia.
    """

    def __init__(self):
        self.base_url = config.SUPABASE_URL.rstrip('/')
        self.url = f"{self.base_url}/rest/v1/pedidos_consulta"
        self.headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json"
        }

    # ─── 1. BÚSQUEDA EXACTA POR NÚMERO DE PEDIDO ───────────────────────────────
    async def get_by_pedido(self, pedido: str) -> Optional[Dict[str, Any]]:
        """
        Busca un pedido exacto por su identificador único (pedido / TTE).
        Sanitiza caracteres de control de PostgREST (,()[]{}"*).
        """
        clean_pedido = re.sub(r"[,()\[\]{}\"*]", "", str(pedido)).strip()
        if not clean_pedido:
            return None
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            return demo_store.get_pedido(clean_pedido)
        params = {
            "pedido": f"eq.{clean_pedido}",
            "limit": "1"
        }
        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                data = response.json()
                if data and self._es_pedido_valido_gobernanza(data[0]):
                    return data[0]
                return None
            else:
                print(f"[Repo] Error buscando pedido (HTTP {response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[Repo] Error de red en get_by_pedido: {e}")
            return None

    # ─── 2. BÚSQUEDA MULTICRITERIO RAPIDA (GIN TRIGRAM) ────────────────────────
    async def search_pedidos(self, query_term: str, limit: int = 25) -> List[Dict[str, Any]]:
        """
        Busca pedidos usando el buscador rápido (ilike OR) sobre campos indexados con GIN Trigram:
        pedido, referencia, remolque, teléfono, gestor, ajeno, alias.
        Sanitiza caracteres de control de sintaxis de PostgREST (,()[]{}"*).
        """
        term = re.sub(r"[,()\[\]{}\"*]", " ", str(query_term)).strip()
        if not term:
            return []
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            return demo_store.search_pedidos(term, limit=limit)

        # Extraer dígitos para búsqueda telefónica inteligente (móvil / celular)
        digits = re.sub(r"\D", "", term)

        filtros = [
            f"pedido.ilike.*{term}*",
            f"referencia.ilike.*{term}*",
            f"remolque.ilike.*{term}*",
            f"matricula_tms.ilike.*{term}*",
            f"telefono.ilike.*{term}*",
            f"conductor.ilike.*{term}*",
            f"nombre_destino.ilike.*{term}*",
            f"lugar_destino.ilike.*{term}*",
            f"gestor.ilike.*{term}*",
            f"ajeno.ilike.*{term}*",
            f"alias.ilike.*{term}*",
            f"observaciones.ilike.*{term}*"
        ]

        if len(digits) >= 5:
            filtros.append(f"telefono.ilike.*{digits}*")
            filtros.append(f"observaciones.ilike.*{digits}*")
            if digits.startswith("34") and len(digits) >= 7:
                local_num = digits[2:]
                filtros.append(f"telefono.ilike.*{local_num}*")
                filtros.append(f"observaciones.ilike.*{local_num}*")
            elif len(digits) == 9:
                filtros.append(f"telefono.ilike.*34{digits}*")

        or_filter = f"({','.join(filtros)})"

        params = {
            "or": or_filter,
            "order": "actualizado_en.desc",
            "limit": str(limit)
        }

        try:
            client = get_http_client()
            response = await client.get(self.url, headers=self.headers, params=params)
            if response.status_code == 200:
                raw_results = response.json()
                return [p for p in raw_results if self._es_pedido_valido_gobernanza(p)]
            else:
                print(f"[Repo] Error buscando pedidos (HTTP {response.status_code}): {response.text}")
                return []
        except Exception as e:
            print(f"[Repo] Error de red en search_pedidos: {e}")
            return []

    # ─── 3. ACTUALIZACIÓN DE PEDIDO Y COMENTARIOS ──────────────────────────────
    async def update_pedido(self, pedido: str, update_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Actualiza los campos de un pedido (estado, comentario, comentario_final, etc.).
        """
        # Mapeos de compatibilidad
        data_clean = dict(update_data)
        if "lugar_origen" in data_clean and not data_clean.get("cargador"):
            data_clean["cargador"] = data_clean["lugar_origen"]
        if "matricula" in data_clean and not data_clean.get("matricula_tms"):
            data_clean["matricula_tms"] = data_clean["matricula"]
        if "tractora" in data_clean and not data_clean.get("matricula_tms"):
            data_clean["matricula_tms"] = data_clean["tractora"]

        VALID_COLUMNS = {
            'actualizado_en', 'ajeno', 'albaran_documento_url', 'alerta', 'alerta2', 'alias', 
            'archivo_origen', 'canal_gestion', 'cargador', 'carga_confirmada_top', 'cliente', 
            'comentario', 'comentario_final', 'comentario_transporte_interno', 'conductor', 'conteo', 
            'contraste_descarga', 'creado_en', 'cumplimiento_horario', 'distancia_km', 
            'estado', 'estado_albaran', 'estado_event_management', 'estado_pedido', 'estado_pedido_gestion', 
            'estado_transporte', 'eta_estimada', 'fecha_base', 'fecha_carga_tms', 
            'fecha_confirmacion_chofer', 'fecha_cargue', 'fecha_contraste_descarga', 'fecha_descarga_real', 
            'fecha_descarga_tms', 'fecha_drive', 'fecha_entrega_drive', 'fecha_gestion', 
            'fecha_recepcion_albaran', 'fecha_salida_ruta', 'formula_whatsapp', 'gestor', 'hora_cargue', 
            'hora_comentario', 'hora_drive', 'hora_entrega_drive', 'hora_llegada_muelle', 'hora_salida_ruta', 
            'ingreso', 'jefe_trafico', 'lugar_destino', 'margen', 'matricula', 'matricula_tms', 
            'modo_vigilancia_bot', 'nombre_destino', 'numero_albaran', 'observaciones', 'origen_hoja', 
            'pedido', 'periodo_descarga_tms', 'peso', 'precio', 'referencia', 'remolque', 
            'responsable', 'telefono', 'tiempo_estimado_minutos', 'tiene_albaran', 'tractora', 
            'usuario_contraste_descarga', 'ventana_descarga_fin', 'ventana_descarga_inicio', 
            'ventana_descarga_texto', 'zona'
        }

        payload = {}
        for k, v in data_clean.items():
            if k in VALID_COLUMNS:
                if v is None:
                    # Permitir limpiar explícitamente campos anulables enviados en PATCH
                    payload[k] = None
                else:
                    payload[k] = v.isoformat() if hasattr(v, "isoformat") else v
        payload["actualizado_en"] = "now()"

        clean_pedido = re.sub(r"[,()\[\]{}\"*]", "", str(pedido)).strip()
        if not clean_pedido:
            return None
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            updated = demo_store.update_pedido(clean_pedido, payload)
            if updated:
                actualizar_en_raw_pedidos_cache(updated)
            return updated

        params = {
            "pedido": f"eq.{clean_pedido}"
        }
        headers = {**self.headers, "Prefer": "return=representation"}

        try:
            client = get_http_client()
            response = await client.patch(self.url, headers=headers, params=params, json=payload)

            # Resiliencia en bucle: PostgREST reporta 1 columna faltante por error HTTP 400 (PGRST204)
            retries = 0
            while response.status_code == 400 and "Could not find the" in response.text and retries < 8:
                missing_cols = re.findall(r"Could not find the '([^']+)' column", response.text)
                if not missing_cols:
                    break
                print(f"[Repo] Columnas pendientes de migración en DB: {missing_cols}. Reintentando patch sin ellas...")
                removed_any = False
                for mc in missing_cols:
                    if mc in payload:
                        payload.pop(mc, None)
                        removed_any = True
                if not removed_any or len(payload) <= 1:
                    break
                retries += 1
                response = await client.patch(self.url, headers=headers, params=params, json=payload)

            if response.status_code == 200:
                data = response.json()
                try:
                    from backend.facades.buscador_facade import SEARCH_CACHE
                    SEARCH_CACHE.clear()
                except Exception as _exc:
                    logging.getLogger(__name__).warning("[backend/repositories/pedido_repo.py:246] Error no bloqueante: %s", type(_exc).__name__)
                if data:
                    actualizar_en_raw_pedidos_cache(data[0])
                return data[0] if data else None
            else:
                print(f"[Repo] Error actualizando pedido (HTTP {response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[Repo] Error de red en update_pedido: {e}")
            return None

    async def create_pedido(self, pedido_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Crea un nuevo pedido manual en Supabase (ej: CLIENTE_B o carga rápida).
        """
        from backend.services.cambios_service import (
            post_upsert_pedidos_resiliente,
            sanitizar_registro_pedidos_consulta,
        )

        headers = {**self.headers, "Prefer": "resolution=merge-duplicates,return=representation"}
        payload = {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in pedido_data.items() if v is not None}
        if "actualizado_en" not in payload:
            payload["actualizado_en"] = "now()"
        if "creado_en" not in payload:
            payload["creado_en"] = "now()"
        payload = sanitizar_registro_pedidos_consulta(payload)

        try:
            client = get_http_client()
            response = await post_upsert_pedidos_resiliente(
                client,
                f"{self.url}?on_conflict=pedido",
                headers,
                [payload],
            )
            if response.status_code in [200, 201]:
                data = response.json()
                try:
                    from backend.facades.buscador_facade import SEARCH_CACHE
                    SEARCH_CACHE.clear()
                except Exception as _exc:
                    logging.getLogger(__name__).warning("[backend/repositories/pedido_repo.py:288] Error no bloqueante: %s", type(_exc).__name__)
                if data:
                    actualizar_en_raw_pedidos_cache(data[0])
                return data[0] if data else None
            else:
                print(f"[Repo] Error creando pedido manual (HTTP {response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[Repo] Error de red en create_pedido: {e}")
            return None

    # ─── 4. OBTENCIÓN DE ALERTAS Y PEDIDOS CON DATOS FALTANTES ────────────────
    async def get_alertas(self, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Obtiene todos los pedidos activos con datos críticos faltantes (Matrícula o Teléfono)
        o con incidencias operativas activas.
        """
        try:
            # Reutilizar la caché compartida y lock del universo completo de pedidos
            all_pedidos = await self.get_recent_pedidos(limit=limit)
            alertas = []
            for p in all_pedidos:
                st = (p.get("estado") or "").lower()
                st_ped = (p.get("estado_pedido") or "").lower()
                st_tr = (p.get("estado_transporte") or "").lower()

                st_em = (p.get("estado_event_management") or "").lower()
                alb_st = (p.get("estado_albaran") or "").lower()
                is_closed = (
                    "finaliz" in st or "cerrad" in st or 
                    "finaliz" in st_ped or "cerrad" in st_ped or "descargad" in st_ped or
                    "finaliz" in st_tr or "cerrad" in st_tr or "completad" in st_tr or
                    "salida del lugar de descarga" in st_em or "salida de descarga" in st_em or "fin de descarga" in st_em or "descargad" in st_em or
                    alb_st in ["validado", "aprobado"] or
                    (p.get("tiene_albaran") is True and "finaliz" in st)
                )
                if is_closed:
                    continue

                mat = (p.get("remolque") or p.get("matricula_tms") or "").strip()
                tel = (p.get("telefono") or "").strip()
                has_tel = bool(tel and tel.lower() not in ["sin teléfono", "sin telefono", "none", "null", ""])
                has_mat = bool(mat and mat.lower() not in ["sin matrícula", "sin matricula", "none", "null", ""])

                faltantes = []
                if not has_mat:
                    faltantes.append("Matrícula")
                if not has_tel:
                    faltantes.append("Teléfono")

                if faltantes:
                    item = dict(p)
                    item["datos_faltantes"] = faltantes
                    item["tipo_alerta"] = "Faltan: " + ", ".join(faltantes)
                    alertas.append(item)
                elif p.get("alerta") not in ["CERRADO", None, ""] or p.get("alerta2") is True:
                    item = dict(p)
                    item["datos_faltantes"] = []
                    item["tipo_alerta"] = p.get("alerta") or "Incidencia Reportada"
                    alertas.append(item)

            return alertas
        except Exception as e:
            print(f"[Repo] Error de red en get_alertas: {e}")
            return []

    # ─── 4.1 PEDIDOS DE LA JORNADA OPERATIVA ACTUAL (POSTGREST INDEXADO / RAM) ─
    async def get_pedidos_hoy(self, today_str: str, tomorrow_str: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Obtiene los pedidos de la jornada operativa activa (Hoy + Mañana + Seguimiento activo / En ruta).
        - Si la caché completa en RAM ya está caliente, filtra en <5ms sin tocar Supabase.
        - Si está fría, hace una consulta ligera indexada (<400ms) y dispara precalentamiento en segundo plano.
        """
        fechas_objetivo = {today_str}
        if tomorrow_str:
            fechas_objetivo.add(tomorrow_str)

        estados_activos_set = {
            "en seguimiento", "seguimiento 1", "seguimiento 2",
            "pedido cargado", "confirmado", "incidencia en carga",
            "en ruta", "en tránsito", "en transito", "descargando", "en destino",
        }

        def _es_pedido_jornada_activa(p: Dict[str, Any]) -> bool:
            for fk in ("fecha_carga_tms", "fecha_descarga_tms", "fecha_entrega_drive", "fecha_drive", "fecha_base"):
                fv = str(p.get(fk) or "")[:10]
                if fv in fechas_objetivo:
                    return True
            est = str(p.get("estado") or "").strip().lower()
            est_p = str(p.get("estado_pedido") or "").strip().lower()
            est_t = str(p.get("estado_transporte") or "").strip().lower()
            if est in estados_activos_set or est_p in estados_activos_set or est_t in estados_activos_set:
                return True
            resp = str(p.get("responsable") or "").strip().lower()
            if resp and resp not in ("sin asignar", "none", "null"):
                if "finaliz" not in est and "cerrad" not in est and "descargad" not in est_p and not p.get("tiene_albaran"):
                    return True
            return False

        # Fast-path desde RAM (<5ms) si la caché completa ya existe
        if _RAW_PEDIDOS_CACHE["data"]:
            return [p for p in _RAW_PEDIDOS_CACHE["data"] if _es_pedido_jornada_activa(p)]

        # Cold-path: consulta indexada ligera en Supabase (<400ms) + precalentamiento de histórico en background
        conds = [
            f"fecha_carga_tms.eq.{today_str}",
            f"fecha_descarga_tms.eq.{today_str}",
            f"fecha_entrega_drive.eq.{today_str}",
            f"fecha_drive.eq.{today_str}",
            f"fecha_base.eq.{today_str}",
            'estado_transporte.eq."En ruta"',
            'estado_pedido.in.("En tránsito","Descargando","En destino")',
            'estado.in.("En seguimiento","Seguimiento 1","Seguimiento 2","Pedido cargado","Confirmado","Incidencia en carga")',
        ]
        if tomorrow_str:
            conds.extend([
                f"fecha_descarga_tms.eq.{tomorrow_str}",
                f"fecha_entrega_drive.eq.{tomorrow_str}",
                f"fecha_base.eq.{tomorrow_str}",
            ])

        params = {
            "or": f"({','.join(conds)})",
            "order": "actualizado_en.desc",
            "limit": "2000",
        }
        try:
            client = get_http_client()
            res = await client.get(self.url, headers=self.headers, params=params, timeout=10.0)
            if not _RAW_PEDIDOS_REFRESHING:
                asyncio.create_task(self._refresh_raw_cache_bg())
            if res.status_code == 200:
                rows = res.json()
                return self._deduplicar_validos(rows)
            print(f"[Repo] Advertencia en get_pedidos_hoy (HTTP {res.status_code}): {res.text[:200]}")
            return []
        except Exception as e:
            print(f"[Repo] Error de red en get_pedidos_hoy: {e}")
            return []

    # ─── 5. OBTENCIÓN DE TODOS LOS PEDIDOS (DASHBOARD, MAPA Y KANBAN) ──────────
    async def _refresh_raw_cache_bg(self):
        global _RAW_PEDIDOS_REFRESHING
        if _RAW_PEDIDOS_REFRESHING:
            return
        _RAW_PEDIDOS_REFRESHING = True
        try:
            async with _RAW_PEDIDOS_LOCK:
                await self._fetch_recent_pedidos_uncached(limit=None)
                try:
                    from backend.facades.buscador_facade import SEARCH_CACHE
                    SEARCH_CACHE.clear()
                except Exception as _exc:
                    logging.getLogger(__name__).warning("[backend/repositories/pedido_repo.py:441] Error no bloqueante: %s", type(_exc).__name__)
        except Exception as e:
            print(f"[Repo] Advertencia refrescando caché en segundo plano: {e}")
        finally:
            _RAW_PEDIDOS_REFRESHING = False

    async def get_recent_pedidos(self, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Obtiene el universo completo de pedidos para el Dashboard, Tablero Kanban y Mapa en vivo.
        Usa paginación paralela en lotes de 1,000 con caché compartida, lock anti-estampida y Stale-While-Revalidate.
        """
        use_cache = limit is None or limit > 1000
        if use_cache:
            now = time.time()
            if _RAW_PEDIDOS_CACHE["data"]:
                if now - _RAW_PEDIDOS_CACHE["ts"] > _RAW_CACHE_TTL and not _RAW_PEDIDOS_REFRESHING:
                    asyncio.create_task(self._refresh_raw_cache_bg())
                cached = _RAW_PEDIDOS_CACHE["data"]
                return cached[:limit] if limit else list(cached)

            async with _RAW_PEDIDOS_LOCK:
                if _RAW_PEDIDOS_CACHE["data"]:
                    cached = _RAW_PEDIDOS_CACHE["data"]
                    return cached[:limit] if limit else list(cached)
                return await self._fetch_recent_pedidos_uncached(limit=limit)

        return await self._fetch_recent_pedidos_uncached(limit=limit)

    async def _fetch_recent_pedidos_uncached(self, limit: Optional[int] = None, raise_on_error: bool = False) -> List[Dict[str, Any]]:
        """Descarga paginada desde Supabase sin caché; actualiza _RAW_PEDIDOS_CACHE si la carga es completa."""
        if config.DEMO_MODE:
            from backend.adapters.demo_store import demo_store
            rows = demo_store.list_pedidos()
            _RAW_PEDIDOS_CACHE["ts"] = time.time()
            _RAW_PEDIDOS_CACHE["data"] = rows
            return rows[:limit] if limit else rows
        params = {
            "order": "pedido.asc"
        }
        if limit and limit <= 1000:
            params["limit"] = str(limit)

        try:
            client = get_http_client()
            headers = {**self.headers, "Prefer": "count=exact"}
            r0 = await client.get(self.url, headers={**headers, "Range": "0-0"}, params=params)
            if r0.status_code not in [200, 206]:
                if raise_on_error:
                    raise RuntimeError(f"Error consultando conteo de pedidos (HTTP {r0.status_code})")
                return []

            content_range = r0.headers.get("content-range", "")
            raw_total = content_range.split("/")[-1] if "/" in content_range else ""
            total_count = int(raw_total) if raw_total.isdigit() else 1000
            max_to_fetch = min(total_count, limit) if limit else total_count

            if max_to_fetch <= 1000:
                res = await client.get(self.url, headers=self.headers, params=params)
                if res.status_code != 200:
                    if raise_on_error:
                        raise RuntimeError(f"Error descargando pedidos (HTTP {res.status_code})")
                    return []
                rows = res.json()
                deduped = self._deduplicar_validos(rows)
                if deduped and (not limit or limit >= total_count):
                    _RAW_PEDIDOS_CACHE["ts"] = time.time()
                    _RAW_PEDIDOS_CACHE["data"] = deduped
                return deduped[:limit] if limit else deduped

            page_size = 1000
            sem = asyncio.Semaphore(6)

            async def _fetch_page(offset: int):
                end = min(offset + page_size - 1, max_to_fetch - 1)
                h = {**self.headers, "Range": f"{offset}-{end}"}
                async with sem:
                    return await client.get(self.url, headers=h, params=params)

            tasks = [_fetch_page(offset) for offset in range(0, max_to_fetch, page_size)]
            responses = await asyncio.gather(*tasks, return_exceptions=True)
            all_rows = []
            had_error = False
            for r in responses:
                if isinstance(r, Exception):
                    print(f"[Repo] Advertencia en página de get_recent_pedidos: {r}")
                    had_error = True
                    continue
                if r.status_code in [200, 206]:
                    all_rows.extend(r.json())
                else:
                    had_error = True

            if raise_on_error and had_error:
                raise RuntimeError("Descarga incompleta de pedidos desde Supabase; operación cancelada.")

            deduped = self._deduplicar_validos(all_rows)
            if not had_error and deduped and (not limit or limit >= total_count):
                _RAW_PEDIDOS_CACHE["ts"] = time.time()
                _RAW_PEDIDOS_CACHE["data"] = deduped
            return deduped[:limit] if limit else deduped
        except Exception as e:
            print(f"[Repo] Error de red en get_recent_pedidos: {e}")
            if raise_on_error:
                raise
            return []

    def _deduplicar_validos(self, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Aplica gobernanza y elimina duplicados por número de pedido."""
        vistos = set()
        resultado = []
        for p in rows:
            clave = p.get("pedido") if isinstance(p, dict) else None
            if clave in vistos or not self._es_pedido_valido_gobernanza(p):
                continue
            vistos.add(clave)
            resultado.append(p)
        return resultado

    @staticmethod
    def _es_pedido_valido_gobernanza(p: Dict[str, Any]) -> bool:
        """
        Regla Maestra de Gobernanza CLIENTE_A:
        1. TMS es la Fuente Maestra de Verdad (A).
        2. Consolidado (CONSOLIDADO_OPERATIVO / CONSOLIDADO_CLIENTE_B) contiene datos preaprobados.
        3. CLIENTE_B y altas manuales son excepciones permitidas.
        4. Los Excels de Zonas solo enriquecen pedidos existentes y se descartan si son huérfanos.
        """
        if not p or not isinstance(p, dict):
            return False
        cli = (p.get("cliente") or "").upper()
        if "CLIENTE_B" in cli or "CLIENTE_B" in cli:
            return True
        if p.get("origen_hoja") in ["Manual", "MANUAL", "Operador"]:
            return True
        archivo_up = str(p.get("archivo_origen") or "").upper()
        hoja_up = str(p.get("origen_hoja") or "").upper()
        if "CONSOLIDADO" in archivo_up or "CONSOLIDADO" in hoja_up:
            return True
        # REGLA MAESTRA CLIENTE_A: Para CLIENTE_A es OBLIGATORIO tener confirmación de transporte en TMS FTL
        return bool(
            p.get("fecha_descarga_tms") or
            p.get("fecha_carga_tms") or
            p.get("cargador") or
            p.get("estado_event_management") or
            p.get("matricula_tms")
        )

    # ─── 6. AUDITORÍA Y TRAZABILIDAD ──────────────────────────────────────────
    async def get_historial(self, pedido: str) -> List[Dict[str, Any]]:
        """
        Obtiene el historial de auditoría y seguimiento de un pedido desde Supabase.
        """
        clean_ped = re.sub(r'[,\(\)\[\]\{\}"\*]', '', str(pedido).strip())
        historial_url = f"{self.base_url}/rest/v1/pedidos_historial"
        params = {
            "pedido": f"eq.{clean_ped}",
            "order": "creado_en.desc"
        }
        try:
            client = get_http_client()
            response = await client.get(historial_url, headers=self.headers, params=params)
            if response.status_code == 200:
                return response.json()
            return []
        except Exception as e:
            print(f"[Repo] Error obteniendo historial: {e}")
            return []

    async def get_cambios_recientes(self, limit: int = 1000, since_hours: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Obtiene los últimos cambios de datos y solicitudes de corrección globales desde Supabase
        paginando por lotes de 1000 cuando `limit` supera 1000.
        Si `since_hours` se especifica, filtra únicamente los eventos recientes dentro de esa ventana.
        """
        historial_url = f"{self.base_url}/rest/v1/pedidos_historial"
        max_rows = max(1, min(int(limit or 1000), 2000))
        page_size = 1000
        resultados: List[Dict[str, Any]] = []
        cutoff_iso = None
        if since_hours is not None and int(since_hours) > 0:
            cutoff_iso = (datetime.now(timezone.utc) - timedelta(hours=int(since_hours))).isoformat()

        try:
            client = get_http_client()
            offset = 0
            while offset < max_rows:
                batch_target = min(page_size, max_rows - offset)
                end = offset + batch_target - 1
                params = {
                    "select": "id,pedido,tipo_evento,identificado,accion_realizada,resultado,comentario_final,gestor,creado_en",
                    "tipo_evento": "in.(CAMBIO_DATO,SOLICITUD_CORRECCION)",
                    "order": "creado_en.desc",
                }
                if cutoff_iso:
                    params["creado_en"] = f"gte.{cutoff_iso}"
                headers = {**self.headers, "Range": f"{offset}-{end}"}
                response = await client.get(historial_url, headers=headers, params=params)
                if response.status_code not in [200, 206]:
                    break
                rows = response.json()
                if not isinstance(rows, list) or not rows:
                    break
                resultados.extend(rows)
                if len(rows) < batch_target or len(rows) < page_size:
                    break
                offset += len(rows)
            return resultados[:max_rows]
        except Exception as e:
            print(f"[Repo] Error obteniendo cambios recientes: {e}")
            return resultados

    async def get_resumen_pedidos_modificados(
        self,
        days: int = 30,
        max_rows: int = 3000,
        force_refresh: bool = False,
    ) -> Dict[str, Dict[str, Any]]:
        """
        Devuelve un resumen por pedido de todos los cambios registrados en los últimos `days` días
        para mantener la insignia permanente de 'Modificado' incluso tras rotar de la bandeja viva.
        """
        now = time.time()
        if not force_refresh and _MODIFICADOS_CACHE["data"] and (now - _MODIFICADOS_CACHE["ts"]) <= _MODIFICADOS_CACHE_TTL:
            return _MODIFICADOS_CACHE["data"]

        historial_url = f"{self.base_url}/rest/v1/pedidos_historial"
        cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=max(1, int(days or 30)))).isoformat()
        page_size = 1000
        resumen: Dict[str, Dict[str, Any]] = {}

        try:
            client = get_http_client()
            params = {
                "select": "pedido,creado_en,accion_realizada,tipo_evento",
                "tipo_evento": "in.(CAMBIO_DATO,SOLICITUD_CORRECCION)",
                "creado_en": f"gte.{cutoff_iso}",
                "order": "creado_en.desc",
            }
            num_pages = max(1, (min(int(max_rows or 3000), 5000) + page_size - 1) // page_size)

            async def _fetch_hist_page(page_idx: int) -> List[Dict[str, Any]]:
                start = page_idx * page_size
                end = start + page_size - 1
                resp = await client.get(historial_url, headers={**self.headers, "Range": f"{start}-{end}"}, params=params)
                if resp.status_code in [200, 206]:
                    data = resp.json()
                    return data if isinstance(data, list) else []
                return []

            first_page = await _fetch_hist_page(0)
            all_rows = list(first_page)
            if len(first_page) == page_size and num_pages > 1:
                rest_pages = await asyncio.gather(*[_fetch_hist_page(i) for i in range(1, num_pages)], return_exceptions=True)
                for rp in rest_pages:
                    if isinstance(rp, list) and rp:
                        all_rows.extend(rp)

            for row in all_rows:
                ped_id = str(row.get("pedido") or "").strip()
                if not ped_id:
                    continue
                is_sol = row.get("tipo_evento") == "SOLICITUD_CORRECCION"
                if ped_id not in resumen:
                    resumen[ped_id] = {
                        "total_cambios": 1,
                        "ultimo_cambio_en": row.get("creado_en"),
                        "ultimo_resumen": str(row.get("accion_realizada") or "").strip(),
                        "tiene_solicitud_correccion": is_sol,
                    }
                else:
                    resumen[ped_id]["total_cambios"] += 1
                    if is_sol:
                        resumen[ped_id]["tiene_solicitud_correccion"] = True

            _MODIFICADOS_CACHE["ts"] = time.time()
            _MODIFICADOS_CACHE["data"] = resumen
            return resumen
        except Exception as e:
            print(f"[Repo] Error obteniendo resumen de pedidos modificados: {e}")
            return _MODIFICADOS_CACHE["data"] or resumen

    async def add_historial_evento(
        self, 
        pedido: str, 
        tipo_evento: str, 
        detalle: Optional[str] = None, 
        usuario_email: Optional[str] = None, 
        campos_modificados: Optional[Dict[str, Any]] = None,
        identificado: Optional[str] = None,
        accion_realizada: Optional[str] = None,
        resultado: Optional[str] = None,
        comentario_final: Optional[str] = None,
        gestor: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """
        Registra un evento de gestión o auditoría para el pedido en Supabase.
        """
        historial_url = f"{self.base_url}/rest/v1/pedidos_historial"
        def _clean_val(v):
            if hasattr(v, "isoformat"):
                return v.isoformat()
            if isinstance(v, dict):
                return {k: _clean_val(val) for k, val in v.items()}
            if isinstance(v, list):
                return [_clean_val(val) for val in v]
            return v

        clean_campos = _clean_val(campos_modificados) if campos_modificados else {}

        # En Supabase la tabla pedidos_historial contiene:
        # id, pedido, tipo_evento, identificado, accion_realizada, resultado, comentario_final, gestor, creado_en
        # Mapeamos detalle a accion_realizada y resultado para evitar HTTP 400
        accion_final = accion_realizada or detalle or "Seguimiento operativo registrado"
        resultado_final = resultado or (detalle if detalle != accion_final else None)
        if clean_campos and not resultado_final:
            import json
            resultado_final = json.dumps(clean_campos, ensure_ascii=False)

        payload = {
            "pedido": pedido,
            "tipo_evento": tipo_evento,
            "identificado": identificado,
            "accion_realizada": accion_final,
            "resultado": resultado_final,
            "comentario_final": comentario_final,
            "gestor": gestor or usuario_email or "operador@orderflow.demo"
        }
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.post(historial_url, headers=headers, json=payload)
            if response.status_code == 400 and "Could not find the" in response.text:
                missing_cols = re.findall(r"Could not find the '([^']+)' column", response.text)
                if missing_cols:
                    for mc in missing_cols:
                        payload.pop(mc, None)
                    response = await client.post(historial_url, headers=headers, json=payload)
            if response.status_code in [200, 201]:
                data = response.json()
                return data[0] if data else None
            else:
                print(f"[Repo] Error insertando historial (HTTP {response.status_code}): {response.text}")
            return payload
        except Exception as e:
            print(f"[Repo] Error insertando historial: {e}")
            return payload
