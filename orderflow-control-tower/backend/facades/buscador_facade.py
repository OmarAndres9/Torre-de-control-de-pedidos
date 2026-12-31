import time
from typing import Optional, List, Dict, Any
from backend.repositories.pedido_repo import PedidoRepository
from backend import config

# Caché en memoria simple: key: (query, role) -> value: (timestamp, results)
SEARCH_CACHE: Dict[tuple, tuple] = {}

class BuscadorPedidosFacade:
    def __init__(self):
        self.repo = PedidoRepository()

    def _limpiar_cache_expirado(self):
        now = time.time()
        expired_keys = [
            k for k, (ts, _) in SEARCH_CACHE.items() 
            if now - ts > config.CACHE_EXPIRY_SECONDS
        ]
        for k in expired_keys:
            SEARCH_CACHE.pop(k, None)

    def _filtrar_campos_economicos(self, record: Dict[str, Any], role: str) -> Dict[str, Any]:
        """
        Remueve los campos económicos si el rol no es administrador.
        """
        record_copy = dict(record)
        if role != "administrator":
            # Quitar precio, ingreso, margen
            record_copy.pop("precio", None)
            record_copy.pop("ingreso", None)
            record_copy.pop("margen", None)
        return record_copy

    def _evaluar_estado_pedido(self, record: Dict[str, Any]) -> tuple:
        """
        Analiza si el pedido tiene información operativa incompleta (ej. falta remolque o teléfono).
        """
        pedido_id = record.get("pedido")
        telefono = record.get("telefono")
        remolque = record.get("remolque")
        matricula_tms = record.get("matricula_tms")
        
        # Validar si tiene teléfono y remolque asignado
        tiene_telefono = bool(telefono and str(telefono).strip() != "")
        tiene_remolque = bool((remolque and str(remolque).strip() != "") or 
                             (matricula_tms and str(matricula_tms).strip() != ""))
        
        if not tiene_telefono or not tiene_remolque:
            missing = []
            if not tiene_telefono:
                missing.append("teléfono de conductor")
            if not tiene_remolque:
                missing.append("matrícula/remolque")
            
            return (
                "partial_data",
                f"Pedido {pedido_id} encontrado, pero falta asignar: {', '.join(missing)}."
            )
        
        return "full_data", f"Pedido {pedido_id} consolidado y listo."

    async def buscar_pedidos(self, query_term: str, role: str) -> List[Dict[str, Any]]:
        """
        Busca pedidos aplicando caché, filtro de RLS por rol y evaluación de datos parciales.
        """
        self._limpiar_cache_expirado()
        cache_key = (query_term, role)
        
        # Consultar caché
        if cache_key in SEARCH_CACHE:
            ts, cached_data = SEARCH_CACHE[cache_key]
            if time.time() - ts <= config.CACHE_EXPIRY_SECONDS:
                print(f"[Facade] Devolviendo resultados desde caché para: '{query_term}' ({role})")
                return cached_data

        # Si no está en caché, consultar al repositorio
        raw_results = await self.repo.search_pedidos(query_term)
        
        processed_results = []
        for rec in raw_results:
            # 1. Aplicar reglas de visibilidad de datos económicos
            clean_rec = self._filtrar_campos_economicos(rec, role)
            
            # 2. Evaluar calidad de datos (completitud)
            status, message = self._evaluar_estado_pedido(clean_rec)
            
            # Insertar metadatos de estado en el registro devuelto
            clean_rec["__status"] = status
            clean_rec["__status_message"] = message
            
            processed_results.append(clean_rec)

        # Guardar en caché
        SEARCH_CACHE[cache_key] = (time.time(), processed_results)
        return processed_results

    async def actualizar_pedido(self, pedido: str, update_data: Dict[str, Any], role: str, usuario_email: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """
        Actualiza el estado o comentario de un pedido. Invalida la caché de búsqueda
        y registra el evento en el historial de auditoría.
        """
        # Limpiar la caché al modificar datos
        SEARCH_CACHE.clear()
        
        # Validar si contiene campos económicos y el rol es operador
        if role != "administrator":
            # Asegurar que un operador no modifique precio, ingreso o margen
            for ec in ["precio", "ingreso", "margen"]:
                update_data.pop(ec, None)

        existing_rec = await self.repo.get_by_pedido(pedido)
        updated_rec = await self.repo.update_pedido(pedido, update_data)
        if updated_rec:
            # Registrar evento de auditoría
            tipo_ev = "ACTUALIZACION"
            detalle = update_data.get("comentario")
            
            # Detectar si se está liberando el pedido o tomándolo
            identificado_ev = None
            gestor_ev = None
            campos_meta = dict(update_data)

            if update_data.get("responsable") == "" and update_data.get("gestor") == "":
                tipo_ev = "SEGUIMIENTO_LIBERADO"
                if existing_rec:
                    from backend.services.seguimiento_service import resolver_quien_hizo_seguimiento

                    quien_prev = resolver_quien_hizo_seguimiento(existing_rec)
                    identificado_ev = f"Seguimiento previo: {quien_prev}"
                    gestor_ev = quien_prev
                    campos_meta["seguimiento_realizado_por"] = quien_prev
                    campos_meta["liberado_por"] = usuario_email or f"Rol: {role}"
                    if not detalle:
                        detalle = (
                            f"Seguimiento liberado por {usuario_email or 'Gestor'}. "
                            f"Seguimiento realizado por: {quien_prev}."
                        )
                elif not detalle:
                    detalle = f"Seguimiento liberado por {usuario_email or 'Gestor'}. Se conserva registro histórico de su gestión."
            elif update_data.get("responsable") or update_data.get("gestor"):
                tipo_ev = "SEGUIMIENTO_TOMADO"
                if not detalle:
                    detalle = f"Seguimiento tomado por {usuario_email or update_data.get('responsable')}."
            elif not detalle:
                if "estado" in update_data:
                    detalle = f"Cambio de estado a '{update_data['estado']}'"
                else:
                    detalle = f"Modificados campos: {', '.join(update_data.keys())}"

            await self.repo.add_historial_evento(
                pedido=pedido,
                tipo_evento=tipo_ev,
                detalle=detalle,
                usuario_email=usuario_email or (f"Rol: {role}"),
                campos_modificados=campos_meta,
                identificado=identificado_ev,
                gestor=gestor_ev,
            )

            if existing_rec:
                from backend.services.cambios_service import (
                    detectar_cambios_pedido,
                    construir_resumen_cambios,
                    registrar_cambios_lote,
                )
                cambios_ped = detectar_cambios_pedido(existing_rec, updated_rec)
                if cambios_ped:
                    await registrar_cambios_lote(
                        [{
                            "pedido": str(pedido),
                            "zona": updated_rec.get("zona") or existing_rec.get("zona") or "",
                            "hoja": "App Web",
                            "cambios": cambios_ped,
                            "resumen": construir_resumen_cambios(cambios_ped),
                        }],
                        origen_info={
                            "origen": "app_web",
                            "autor": usuario_email or f"Rol: {role}",
                            "zona": updated_rec.get("zona") or "",
                        },
                        emitir_sse=True,
                    )

            return self._filtrar_campos_economicos(updated_rec, role)
        return None

    async def obtener_historial(self, pedido: str) -> List[Dict[str, Any]]:
        """
        Obtiene el timeline de eventos registrados para un pedido.
        """
        return await self.repo.get_historial(pedido)

    async def obtener_alertas(self, role: str, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Obtiene todos los pedidos con alertas activas o incidencias, filtrados por rol.
        """
        self._limpiar_cache_expirado()
        cache_key = ("__alertas__", role, limit)
        now = time.time()
        if cache_key in SEARCH_CACHE:
            ts, cached_data = SEARCH_CACHE[cache_key]
            if now - ts <= config.CACHE_EXPIRY_SECONDS:
                return cached_data

        raw = await self.repo.get_alertas(limit=limit)
        results = []
        for rec in raw:
            clean = self._filtrar_campos_economicos(rec, role)
            status, message = self._evaluar_estado_pedido(clean)
            clean["__status"] = status
            clean["__status_message"] = message
            results.append(clean)
        SEARCH_CACHE[cache_key] = (time.time(), results)
        return results

    def invalidar_cache(self):
        """Limpia la caché de búsqueda y consultas agregadas."""
        SEARCH_CACHE.clear()

    async def obtener_todos(self, role: str, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Obtiene el universo completo de pedidos para el Mapa, Kanban y Dashboard.
        """
        self._limpiar_cache_expirado()
        cache_key = ("__todos__", role, limit)
        now = time.time()
        if cache_key in SEARCH_CACHE:
            ts, cached_data = SEARCH_CACHE[cache_key]
            if now - ts <= config.CACHE_EXPIRY_SECONDS:
                return cached_data

        raw = await self.repo.get_recent_pedidos(limit=limit)
        results = []
        for rec in raw:
            clean = self._filtrar_campos_economicos(rec, role)
            status, message = self._evaluar_estado_pedido(clean)
            clean["__status"] = status
            clean["__status_message"] = message
            results.append(clean)
        SEARCH_CACHE[cache_key] = (time.time(), results)
        return results

    async def obtener_todos_paginado(self, role: str, offset: int = 0, limit: int = 2500) -> Dict[str, Any]:
        """
        Devuelve un bloque paginado del universo completo ordenado de más reciente a más antiguo,
        permitiendo carga progresiva rápida sin transferir 15.000 filas de golpe.
        """
        self._limpiar_cache_expirado()
        sorted_key = ("__todos_sorted__", role)
        now = time.time()
        sorted_all = None
        if sorted_key in SEARCH_CACHE:
            ts, cached_sorted = SEARCH_CACHE[sorted_key]
            if now - ts <= config.CACHE_EXPIRY_SECONDS:
                sorted_all = cached_sorted

        if sorted_all is None:
            all_rows = await self.obtener_todos(role)
            sorted_all = sorted(
                all_rows,
                key=lambda p: (
                    str(p.get("fecha_base") or p.get("fecha_descarga_tms") or p.get("fecha_entrega_drive") or "")[:10],
                    str(p.get("actualizado_en") or ""),
                    str(p.get("pedido") or ""),
                ),
                reverse=True,
            )
            SEARCH_CACHE[sorted_key] = (time.time(), sorted_all)

        total = len(sorted_all)
        slice_rows = sorted_all[offset : offset + limit]
        return {
            "count": len(slice_rows),
            "total": total,
            "offset": offset,
            "limit": limit,
            "has_more": (offset + len(slice_rows)) < total,
            "results": slice_rows,
        }

    async def obtener_pedidos_hoy(self, role: str, today_str: str, tomorrow_str: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Obtiene los pedidos de la jornada operativa activa (Hoy + Mañana + En seguimiento).
        """
        raw = await self.repo.get_pedidos_hoy(today_str, tomorrow_str=tomorrow_str)
        results = []
        for rec in raw:
            clean = self._filtrar_campos_economicos(rec, role)
            status, message = self._evaluar_estado_pedido(clean)
            clean["__status"] = status
            clean["__status_message"] = message
            results.append(clean)
        return results

    async def registrar_evento(
        self, 
        pedido: str, 
        tipo_evento: str, 
        detalle: Optional[str] = None, 
        usuario_email: Optional[str] = None, 
        meta: Optional[Dict[str, Any]] = None,
        identificado: Optional[str] = None,
        accion_realizada: Optional[str] = None,
        resultado: Optional[str] = None,
        comentario_final: Optional[str] = None,
        gestor: Optional[str] = None
    ):
        """
        Registra un evento estructurado de seguimiento o auditoría para el pedido.
        """
        return await self.repo.add_historial_evento(
            pedido=pedido,
            tipo_evento=tipo_evento,
            detalle=detalle,
            usuario_email=usuario_email,
            campos_modificados=meta,
            identificado=identificado,
            accion_realizada=accion_realizada,
            resultado=resultado,
            comentario_final=comentario_final,
            gestor=gestor
        )

