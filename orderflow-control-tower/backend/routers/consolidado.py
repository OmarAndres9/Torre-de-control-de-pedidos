# ==============================================================================
# ROUTER: /api/consolidado — Consolidado Actual, Histórico Programado y Excel .xlsx
# ==============================================================================

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend.dependencies.auth import obtener_info_usuario
from backend.repositories.chat_repo import ahora_operativa_madrid
from backend.routers.chat import facade
from backend.services.consolidado_service import (
    actualizar_programacion_consolidado,
    enviar_actual_a_historico,
    generar_excel_consolidado,
    inicializar_historico_hasta_fecha,
    obtener_estado_consolidado,
    verificar_y_ejecutar_corte_programado,
)
from backend.services.reportes_gestion_service import (
    generar_excel_pendientes_albaran,
    generar_excel_reporte_escalados,
)

router = APIRouter(prefix="/api/consolidado", tags=["consolidado"])


class ProgramacionConsolidadoRequest(BaseModel):
    modo_programacion: str = "manual"
    fecha_corte_programada: Optional[str] = None
    hora_corte: str = "23:59"
    dia_semana: int = 6
    dia_mes: Any = "ultimo"
    solo_finalizados: bool = False
    ciclo_actual_nombre: Optional[str] = None


class EnviarHistoricoRequest(BaseModel):
    nombre_ciclo: Optional[str] = None
    solo_finalizados: Optional[bool] = None


class InicializarHistoricoRequest(BaseModel):
    fecha_limite: str


@router.get("/estado")
async def get_consolidado_estado(
    cliente: str = Query("TODOS"),
    q: str = Query(""),
    limit: int = Query(300, ge=0, le=5000),
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Devuelve el estado actual del Consolidado (Actual + Histórico), la programación
    configurada por el líder y verifica si algún corte programado ya venció.
    """
    role = user_info.get("role", "operador")
    await verificar_y_ejecutar_corte_programado(lambda: facade.obtener_todos("administrator"))
    pedidos = await facade.obtener_todos(role)
    return await obtener_estado_consolidado(
        pedidos=pedidos,
        role=role,
        cliente=cliente,
        q=q,
        limit=limit,
    )


@router.put("/programacion")
async def put_programacion_consolidado(
    req: ProgramacionConsolidadoRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """Permite al líder/administrador programar cuándo se envía Actual a Histórico."""
    if user_info.get("role") != "administrator":
        raise HTTPException(
            status_code=403,
            detail="Solo el líder / administrador puede programar la fecha de corte del Consolidado.",
        )

    actor = user_info.get("email") or "lider@orderflow.demo"
    cfg = await actualizar_programacion_consolidado(
        modo_programacion=req.modo_programacion,
        fecha_corte_programada=req.fecha_corte_programada,
        hora_corte=req.hora_corte,
        dia_semana=req.dia_semana,
        dia_mes=req.dia_mes,
        solo_finalizados=req.solo_finalizados,
        ciclo_actual_nombre=req.ciclo_actual_nombre,
        actor=actor,
    )
    return {"status": "ok", "config": cfg}


@router.post("/enviar-historico")
async def post_enviar_actual_a_historico(
    req: Optional[EnviarHistoricoRequest] = None,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Cierra el ciclo actual: envía los pedidos de Actual a Consolidado Histórico
    y deja Consolidado Actual vacío para comenzar el nuevo ciclo.
    """
    if user_info.get("role") != "administrator":
        raise HTTPException(
            status_code=403,
            detail="Solo el líder / administrador puede enviar el Consolidado Actual al Histórico.",
        )

    actor = user_info.get("email") or "lider@orderflow.demo"
    pedidos = await facade.obtener_todos("administrator")
    res = await enviar_actual_a_historico(
        pedidos=pedidos,
        ejecutado_por=actor,
        tipo="MANUAL",
        nombre_ciclo=req.nombre_ciclo if req else None,
        solo_finalizados=req.solo_finalizados if req else None,
    )
    return {"status": "ok", **res}


@router.post("/inicializar-historico")
async def post_inicializar_historico(
    req: InicializarHistoricoRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Archiva en Consolidado Histórico los pedidos anteriores a `fecha_limite`,
    dejando en Actual únicamente los pedidos vigentes desde esa fecha.
    """
    if user_info.get("role") != "administrator":
        raise HTTPException(
            status_code=403,
            detail="Solo el líder / administrador puede inicializar el Histórico por fecha.",
        )

    actor = user_info.get("email") or "lider@orderflow.demo"
    pedidos = await facade.obtener_todos("administrator")
    try:
        res = await inicializar_historico_hasta_fecha(
            pedidos=pedidos,
            fecha_limite=req.fecha_limite,
            ejecutado_por=actor,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"status": "ok", **res}


@router.get("/descargar")
async def descargar_consolidado_excel(
    alcance: str = Query("completo"),
    cliente: str = Query("TODOS"),
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Descarga el libro Excel (.xlsx) real con las hojas Consolidado_Actual,
    Consolidado_Historico y Resumen_Ciclos listo para análisis.
    """
    role = user_info.get("role", "operador")
    await verificar_y_ejecutar_corte_programado(lambda: facade.obtener_todos("administrator"))
    pedidos = await facade.obtener_todos(role)
    import asyncio
    import re as _re
    loop = asyncio.get_running_loop()
    excel_stream = await loop.run_in_executor(
        None,
        lambda: generar_excel_consolidado(
            pedidos=pedidos,
            role=role,
            alcance=alcance,
            cliente=cliente,
        )
    )
    fecha_hoy = ahora_operativa_madrid().strftime("%Y-%m-%d")
    alcance_slug = "Completo" if alcance == "completo" else ("Actual" if alcance == "actual" else "Historico")
    safe_cliente = _re.sub(r"[^A-Za-z0-9_-]", "", str(cliente or ""))[:40]
    cli_slug = f"_{safe_cliente}" if safe_cliente and safe_cliente.upper() != "TODOS" else ""
    filename = f"Consolidado_OrderFlow_{alcance_slug}{cli_slug}_{fecha_hoy}.xlsx"
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-Filename": filename,
    }
    return StreamingResponse(
        excel_stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )


def _build_rango_slug(
    fecha_desde: Optional[str],
    fecha_hasta: Optional[str],
    default_date: str,
) -> str:
    import re as _re
    d_clean = _re.sub(r"[^0-9-]", "", str(fecha_desde or ""))[:10]
    h_clean = _re.sub(r"[^0-9-]", "", str(fecha_hasta or ""))[:10]
    if d_clean and h_clean:
        return d_clean if d_clean == h_clean else f"{d_clean}_a_{h_clean}"
    if d_clean:
        return f"desde_{d_clean}"
    if h_clean:
        return f"hasta_{h_clean}"
    return default_date


class ReporteEscaladosRequest(BaseModel):
    titulo: str = "Informe de Gestión — Pedidos Escalados a Jefatura de Tráfico sin Respuesta"
    elaborado_por: Optional[str] = None
    fecha_reporte: Optional[str] = None
    fecha_desde: Optional[str] = None
    fecha_hasta: Optional[str] = None
    rango_fechas: Optional[str] = ""
    introduccion: str = ""
    conclusiones: str = ""
    casos: List[Dict[str, Any]] = []


@router.post("/reporte-escalados-excel")
async def descargar_reporte_escalados_excel(
    req: ReporteEscaladosRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Genera y descarga el libro Excel (.xlsx) oficial del Informe de Gestión
    de pedidos escalados a Jefatura de Tráfico que no recibieron respuesta.
    """
    if not req.casos:
        raise HTTPException(
            status_code=400,
            detail="Debes incluir al menos un pedido en el informe antes de exportarlo a Excel.",
        )

    import asyncio
    loop = asyncio.get_running_loop()
    autor_eff = (req.elaborado_por or user_info.get("email") or "Equipo de Seguimiento").strip()
    fecha_hoy = ahora_operativa_madrid().strftime("%Y-%m-%d")
    rango_slug = _build_rango_slug(req.fecha_desde, req.fecha_hasta, fecha_hoy)

    excel_stream = await loop.run_in_executor(
        None,
        lambda: generar_excel_reporte_escalados(
            titulo=req.titulo,
            elaborado_por=autor_eff,
            fecha_reporte=req.fecha_reporte or ahora_operativa_madrid().strftime("%d/%m/%Y %H:%M"),
            introduccion=req.introduccion,
            conclusiones=req.conclusiones,
            casos=req.casos,
            rango_fechas=req.rango_fechas or "",
        ),
    )
    filename = f"Reporte_Gestion_Escalados_Jefe_Trafico_{rango_slug}.xlsx"
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-Filename": filename,
    }
    return StreamingResponse(
        excel_stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )


class ReportePendientesAlbaranRequest(BaseModel):
    subtitulo: Optional[str] = ""
    fecha_desde: Optional[str] = None
    fecha_hasta: Optional[str] = None
    incluir_columna_top: bool = False
    resaltar_top: bool = True
    filas: List[Dict[str, Any]] = []


@router.post("/reporte-pendientes-albaran-excel")
async def descargar_reporte_pendientes_albaran_excel(
    req: ReportePendientesAlbaranRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Genera y descarga el libro Excel (.xlsx) oficial de Pedidos Pendientes por Albarán
    con las 6 columnas corporativas exactas y soporte de rango de fechas + identificación TOP.
    """
    if not req.filas:
        raise HTTPException(
            status_code=400,
            detail="Debes incluir al menos un pedido pendiente por albarán antes de exportar.",
        )

    import asyncio
    loop = asyncio.get_running_loop()
    fecha_hoy = ahora_operativa_madrid().strftime("%Y-%m-%d")
    rango_slug = _build_rango_slug(req.fecha_desde, req.fecha_hasta, fecha_hoy)

    excel_stream = await loop.run_in_executor(
        None,
        lambda: generar_excel_pendientes_albaran(
            filas=req.filas,
            subtitulo=req.subtitulo or "",
            incluir_columna_top=bool(req.incluir_columna_top),
            resaltar_top=bool(req.resaltar_top),
        ),
    )
    filename = f"Pendientes_Albaran_{rango_slug}.xlsx"
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-Filename": filename,
    }
    return StreamingResponse(
        excel_stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )


class ReverseSyncExcelRequest(BaseModel):
    pedidos: List[str] = []
    forzar: bool = True


@router.post("/sync-excel-sharepoint")
async def post_sync_excel_sharepoint(
    req: ReverseSyncExcelRequest,
    user_info: Dict[str, str] = Depends(obtener_info_usuario),
):
    """
    Envía bajo demanda el último estado de uno o varios pedidos vía SMTP hacia
    Power Automate Estándar para actualizar/insertar su fila única en SharePoint Excel.
    """
    if user_info.get("role") != "administrator":
        raise HTTPException(
            status_code=403,
            detail="Acceso denegado: solo los administradores pueden disparar sincronizaciones manuales a SharePoint.",
        )

    from backend.services.excel_reverse_sync_service import enviar_ultimo_estado_a_excel

    target_ids = [str(p).strip() for p in (req.pedidos or []) if str(p).strip()]
    if not target_ids:
        raise HTTPException(status_code=400, detail="Debes indicar al menos un número de pedido.")
    if len(target_ids) > 100:
        raise HTTPException(status_code=400, detail="Máximo 100 pedidos por lote de sincronización manual.")

    role = user_info.get("role", "operador")
    all_pedidos = await facade.obtener_todos(role)
    by_id = {str(p.get("pedido") or "").strip(): p for p in all_pedidos if isinstance(p, dict) and p.get("pedido")}

    enviados = 0
    errores: List[Dict[str, str]] = []
    for pid in target_ids:
        ped_obj = by_id.get(pid)
        if not ped_obj:
            errores.append({"pedido": pid, "error": "Pedido no encontrado"})
            continue
        ok, detail = await enviar_ultimo_estado_a_excel(ped_obj, forzar=bool(req.forzar))
        if ok:
            enviados += 1
        else:
            errores.append({"pedido": pid, "error": detail})

    return {
        "status": "ok" if enviados > 0 or not errores else "warning",
        "enviados": enviados,
        "errores": errores,
    }
