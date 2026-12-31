# ==============================================================================
# ROUTER: /api/alertas y /api/pedidos/alertas — Gestión de Alertas y Plantillas Excel
# Exportación e importación masiva de datos faltantes para el equipo de tráfico
# ==============================================================================

import logging
from io import BytesIO
from datetime import datetime
from typing import Optional, Dict
from fastapi import APIRouter, Query, Header, UploadFile, File, HTTPException, Depends
from fastapi.responses import StreamingResponse
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

from backend.events import broadcast_chat_event
from backend.dependencies.auth import obtener_info_usuario
from backend.routers.chat import facade

router = APIRouter(tags=["alertas"])

@router.get("/api/pedidos/alertas")
async def obtener_alertas(
    role: Optional[str] = Query(None),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Retorna los pedidos con alertas activas o datos operativos faltantes.
    Requiere autenticación; solo un administrador puede usar vista administrativa.
    """
    user_role = role if (role and user_info["role"] == "administrator") else user_info["role"]
    results = await facade.obtener_alertas(user_role)
    return {"count": len(results), "role_applied": user_role, "results": results}

@router.get("/api/alertas/exportar-plantilla")
async def exportar_plantilla_faltantes(
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Genera y descarga un archivo Excel (.xlsx) siguiendo la estructura de TMS,
    conteniendo únicamente los pedidos activos con datos faltantes (matrícula/teléfono),
    con las columnas a rellenar por tráfico destacadas visualmente en color ámbar y celdas editables.
    """
    user_role = user_info["role"]
    alertas = await facade.obtener_alertas(user_role)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Faltantes_TMS"

    # Encabezados siguiendo el formato y orden oficial de TMS / OrderFlow
    headers = [
        "Números adicionales del cargador",
        "Números de entregas",
        "Fecha de descarga",
        "Periodo de descarga",
        "Nombre de la empresa - Destino",
        "Lugar - Destino",
        "Transportista",
        "Matrícula (RELLENAR POR TRÁFICO)",
        "Teléfono Chofer (RELLENAR POR TRÁFICO)",
        "Nombre Chofer (RELLENAR POR TRÁFICO)",
        "Faltantes Detectados",
        "Comentario de transporte interno"
    ]
    ws.append(headers)

    # Estilos
    font_header_standard = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    fill_header_standard = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    
    font_header_editable = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    fill_header_editable = PatternFill(start_color="D97706", end_color="D97706", fill_type="solid") # Ámbar destacado

    fill_editable_cell = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid") # Amarillo suave
    border_thin = Border(
        left=Side(style='thin', color='CBD5E1'),
        right=Side(style='thin', color='CBD5E1'),
        top=Side(style='thin', color='CBD5E1'),
        bottom=Side(style='thin', color='CBD5E1')
    )

    # Aplicar estilos a la fila de cabecera
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        if col_idx in [8, 9, 10]:
            cell.font = font_header_editable
            cell.fill = fill_header_editable
        else:
            cell.font = font_header_standard
            cell.fill = fill_header_standard

    ws.row_dimensions[1].height = 32

    # Llenar datos
    for row_idx, p in enumerate(alertas, start=2):
        pedido_val = str(p.get("pedido") or "").strip()
        ref_val = str(p.get("referencia") or p.get("numero_albaran") or "").strip()
        f_descarga = str(p.get("fecha_descarga_tms") or p.get("fecha_base") or "").strip()
        p_descarga = str(p.get("periodo_descarga_tms") or p.get("ventana_descarga_texto") or "").strip()
        dest_empresa = str(p.get("nombre_destino") or p.get("cliente") or "").strip()
        dest_lugar = str(p.get("lugar_destino") or p.get("poblacion") or "").strip()
        transportista = str(p.get("ajeno") or p.get("cargador") or "").strip()
        matricula = str(p.get("remolque") or p.get("matricula_tms") or "").strip()
        telefono = str(p.get("telefono") or "").strip()
        if telefono.lower() in ["sin teléfono", "sin telefono"]:
            telefono = ""
        chofer = str(p.get("conductor") or "").strip()
        faltantes_str = ", ".join(p.get("datos_faltantes", []))
        comentario = str(p.get("comentario_transporte_interno") or p.get("comentario") or "").strip()

        row_vals = [
            pedido_val, ref_val, f_descarga, p_descarga, dest_empresa, dest_lugar,
            transportista, matricula, telefono, chofer, faltantes_str, comentario
        ]
        ws.append(row_vals)

        # Destacar celdas que tráfico debe rellenar
        for col_idx in range(1, len(headers) + 1):
            c = ws.cell(row=row_idx, column=col_idx)
            c.border = border_thin
            c.number_format = '@' # Formato texto obligatorio para preservar ceros
            if col_idx in [8, 9, 10]:
                c.fill = fill_editable_cell
                c.font = Font(name="Calibri", size=11, bold=True)

    # Autoajustar anchos de columnas
    for col in ws.columns:
        max_len = max(len(str(cell.value or '')) for cell in col)
        col_letter = col[0].column_letter
        ws.column_dimensions[col_letter].width = max(max_len + 3, 15)

    output = BytesIO()
    wb.save(output)
    output.seek(0)
    
    fecha_hoy = datetime.now().strftime("%Y%m%d_%H%M")
    filename = f"Plantilla_Faltantes_TMS_{fecha_hoy}.xlsx"

    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename={filename}",
            "Access-Control-Expose-Headers": "Content-Disposition"
        }
    )

@router.post("/api/alertas/importar-rellenados")
async def importar_plantilla_rellenada(
    file: UploadFile = File(...),
    user_info: Dict[str, str] = Depends(obtener_info_usuario)
):
    """
    Recibe el archivo Excel (.xlsx) completado por Tráfico,
    extrae matrículas, teléfonos y conductores y actualiza los pedidos en Supabase.
    """
    filename = (file.filename or "").lower()
    if not filename.endswith((".xlsx", ".xls", ".xlsm")):
        raise HTTPException(status_code=400, detail="Formato no soportado. Sube un archivo Excel (.xlsx, .xlsm o .xls).")

    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=400, detail="El archivo subido está vacío.")
    max_alertas_bytes = 15 * 1024 * 1024
    if len(contents) > max_alertas_bytes:
        raise HTTPException(status_code=413, detail="El archivo excede el tamaño máximo permitido (15 MB).")

    try:
        wb = openpyxl.load_workbook(BytesIO(contents), data_only=True)
        sheet = wb.active
        rows = list(sheet.iter_rows(values_only=True))
    except Exception as e:
        print(f"[Alertas] Error leyendo Excel subido '{filename}': {e}")
        raise HTTPException(status_code=400, detail="No se pudo leer el archivo Excel. Verifica que el formato sea válido.")

    if not rows or len(rows) < 2:
        raise HTTPException(status_code=400, detail="El archivo no contiene filas de datos.")

    # Mapeo de cabeceras
    header_row = [str(x or "").strip().lower() for x in rows[0]]
    
    def find_col(keywords, exclude=None):
        for idx, col in enumerate(header_row):
            if any(k in col for k in keywords):
                if exclude and any(ex in col for ex in exclude):
                    continue
                return idx
        return -1

    idx_ped = find_col(["cargador", "pedido", "tte", "número", "numero"])
    idx_mat = find_col(["matr", "remolque", "placa"])
    idx_tel = find_col(["tel", "móvil", "movil", "celular"])
    # Priorizar columnas explícitas de transportista y excluir siempre 'destino' / 'origen' / 'entrega'
    idx_empresa = find_col(["transportista", "ajeno", "colaborador", "flota"], exclude=["conductor", "chofer", "destino", "origen", "entrega"])
    if idx_empresa == -1:
        idx_empresa = find_col(["empresa"], exclude=["conductor", "chofer", "destino", "origen", "entrega"])
    idx_chof = find_col(["chofer", "conductor", "nombre"], exclude=["destino", "origen", "empresa", "tel"])

    if idx_ped == -1:
        raise HTTPException(status_code=400, detail="No se encontró la columna de Pedido / Cargador en el archivo.")

    actualizados = 0
    email = user_info.get("email", "Trafico_Excel")

    for r in rows[1:]:
        ped_raw = str(r[idx_ped] or "").strip()
        if not ped_raw or ped_raw.lower() in ["none", "null", "pedido"]:
            continue

        ped_clean = ped_raw.lstrip("0") or ped_raw

        mat_val = str(r[idx_mat] or "").strip() if idx_mat != -1 and r[idx_mat] else ""
        tel_val = str(r[idx_tel] or "").strip() if idx_tel != -1 and r[idx_tel] else ""
        empresa_val = str(r[idx_empresa] or "").strip() if idx_empresa != -1 and r[idx_empresa] else ""
        chof_val = str(r[idx_chof] or "").strip() if idx_chof != -1 and r[idx_chof] else ""

        # Limpieza de placeholders
        if mat_val.lower() in ["none", "null", "sin matrícula", "sin matricula", "-", ""]:
            mat_val = ""
        if tel_val.lower() in ["none", "null", "sin teléfono", "sin telefono", "-", ""]:
            tel_val = ""
        if empresa_val.lower() in ["none", "null", "sin empresa", "sin ajeno", "-", ""]:
            empresa_val = ""
        if chof_val.lower() in ["none", "null", "sin conductor", "sin chofer", "-", ""]:
            chof_val = ""

        if not mat_val and not tel_val and not empresa_val and not chof_val:
            continue

        update_payload = {}
        cambios = []
        if mat_val:
            update_payload["remolque"] = mat_val
            update_payload["matricula_tms"] = mat_val
            cambios.append(f"Matrícula: {mat_val}")
        if tel_val:
            update_payload["telefono"] = tel_val
            cambios.append(f"Tel: {tel_val}")
        if empresa_val:
            update_payload["ajeno"] = empresa_val
            cambios.append(f"Empresa: {empresa_val}")
        if chof_val:
            update_payload["conductor"] = chof_val
            cambios.append(f"Conductor: {chof_val}")

        update_payload["comentario"] = f"Datos completados desde Excel de Tráfico ({', '.join(cambios)})"

        try:
            applied_role = user_info.get("role", "operador")
            res = await facade.actualizar_pedido(ped_clean, update_payload, role=applied_role, usuario_email=email)
            if not res and ped_clean != ped_raw:
                res = await facade.actualizar_pedido(ped_raw, update_payload, role=applied_role, usuario_email=email)
            if res:
                actualizados += 1
        except Exception as _exc:
            logging.getLogger(__name__).warning("[backend/routers/alertas.py:255] Error no bloqueante: %s", type(_exc).__name__)

    await broadcast_chat_event("pedidos_bulk_updated", {"actualizados": actualizados})

    return {
        "ok": True,
        "actualizados": actualizados,
        "total_filas": len(rows) - 1,
        "mensaje": f"Se han completado y actualizado {actualizados} pedidos exitosamente desde el Excel."
    }
