# ==============================================================================
# SERVICIO: REPORTES DE GESTIÓN — Generador de Informes Excel (.xlsx)
# Informe ejecutivo de pedidos escalados a Jefatura de Tráfico sin respuesta
# ==============================================================================

import io
import re
import unicodedata
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from backend.repositories.chat_repo import ahora_operativa_madrid

_TOP_6_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("SUPERCADENA CENTRAL", re.compile(r"\bSUPERCADENA CENTRAL\b", re.IGNORECASE)),
    ("HIPERMERCADO NORTE", re.compile(r"\bHIPERMERCADO NORTE\b", re.IGNORECASE)),
    ("MERCADOS IBERICOS", re.compile(r"\bMERCADOS IBERICOS\b", re.IGNORECASE)),
    ("DISTRIBUIDORA SUR", re.compile(r"\bDISTRIBUIDORA SUR\b", re.IGNORECASE)),
    ("GRUPO COMERCIAL ESTE", re.compile(r"\b(GRUPO COMERCIAL ESTE|ECI)\b", re.IGNORECASE)),
    ("DIA", re.compile(r"\bDIA\b", re.IGNORECASE)),
]


def _safe_str(val: Any, fallback: str = "") -> str:
    if val is None:
        return fallback
    txt = str(val).strip()
    return txt if txt else fallback


def _normalizar_ascii(texto: str) -> str:
    norm = unicodedata.normalize("NFD", str(texto or ""))
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn").upper()


def _detectar_cliente_top(item: Dict[str, Any]) -> Tuple[bool, str]:
    """
    Identifica si una fila/caso pertenece a las 6 empresas TOP (SuperCadena Central,
    HiperMercado Norte, Mercados Ibéricos, Distribuidora Sur, Grupo Comercial Este, DIA) y devuelve (es_top, etiqueta).
    """
    etiqueta_in = _safe_str(item.get("etiqueta_top"), "")
    empresa_in = _safe_str(item.get("empresa_top"), "")
    if etiqueta_in.upper().startswith("TOP"):
        return True, etiqueta_in
    if empresa_in:
        lbl = "GRUPO COMERCIAL ESTE" if empresa_in.upper() == "ECI" else empresa_in.upper()
        return True, f"TOP ({lbl})"

    texto_busqueda = _normalizar_ascii(
        " ".join([
            _safe_str(item.get("nombre_empresa_destino"), ""),
            _safe_str(item.get("lugar_destino"), ""),
            _safe_str(item.get("destino"), ""),
        ])
    )
    for label, pattern in _TOP_6_PATTERNS:
        if pattern.search(texto_busqueda):
            lbl_pretty = "GRUPO COMERCIAL ESTE" if label == "GRUPO COMERCIAL ESTE" else label
            return True, f"TOP ({lbl_pretty})"

    if bool(item.get("es_top")):
        return True, "TOP"
    return False, "Estándar"


def generar_excel_reporte_escalados(
    titulo: str,
    elaborado_por: str,
    fecha_reporte: str,
    introduccion: str,
    conclusiones: str,
    casos: List[Dict[str, Any]],
    rango_fechas: str = "",
) -> io.BytesIO:
    """
    Genera un libro Excel (.xlsx) corporativo en memoria con 2 hojas:
      1. Resumen_Ejecutivo: portada ejecutiva, KPIs, desglose por Jefe de Tráfico / Zona y conclusiones.
      2. Detalle_Escalados: ficha operativa completa de cada pedido escalado sin respuesta.
    """
    wb = Workbook()

    # Paleta corporativa OrderFlow (Azul Rey + acentos sobrios)
    fill_royal = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    fill_indigo = PatternFill(start_color="EEF2FF", end_color="EEF2FF", fill_type="solid")
    fill_header = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    fill_zebra = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    fill_critico = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")
    fill_alto = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
    fill_medio = PatternFill(start_color="E0F2FE", end_color="E0F2FE", fill_type="solid")

    font_title = Font(name="Calibri", size=15, bold=True, color="FFFFFF")
    font_subtitle = Font(name="Calibri", size=10, italic=True, color="DBEAFE")
    font_section = Font(name="Calibri", size=11, bold=True, color="1E3A8A")
    font_th = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    font_bold = Font(name="Calibri", size=10, bold=True, color="0F172A")
    font_body = Font(name="Calibri", size=10, color="1E293B")
    font_critico = Font(name="Calibri", size=10, bold=True, color="991B1B")
    font_alto = Font(name="Calibri", size=10, bold=True, color="92400E")
    font_medio = Font(name="Calibri", size=10, bold=True, color="075985")

    thin_side = Side(style="thin", color="CBD5E1")
    border_cell = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    now_str = ahora_operativa_madrid().strftime("%d/%m/%Y %H:%M")
    fecha_eff = _safe_str(fecha_reporte, now_str)
    titulo_eff = _safe_str(titulo, "Informe de Gestión — Pedidos Escalados a Jefatura de Tráfico sin Respuesta")
    autor_eff = _safe_str(elaborado_por, "Equipo de Seguimiento Operativo")

    # ── HOJA 1: RESUMEN EJECUTIVO ─────────────────────────────────────────────
    ws_res = wb.active
    ws_res.title = "Resumen_Ejecutivo"
    ws_res.views.sheetView[0].showGridLines = True

    ws_res.merge_cells("A1:F1")
    ws_res["A1"] = titulo_eff
    ws_res["A1"].font = font_title
    ws_res["A1"].fill = fill_royal
    ws_res["A1"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_res.row_dimensions[1].height = 30

    ws_res.merge_cells("A2:F2")
    ws_res["A2"] = f"OrderFlow Control Tower · Reportes de Gestión Operativa · Generado el {now_str}"
    ws_res["A2"].font = font_subtitle
    ws_res["A2"].fill = fill_royal
    ws_res["A2"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_res.row_dimensions[2].height = 20

    # Metadatos y KPIs
    total_casos = len(casos)
    impacto_counts = Counter(_safe_str(c.get("impacto"), "Alto") for c in casos)
    jefe_counts = Counter(
        f"{_safe_str(c.get('jefe_trafico'), 'Sin asignar')} ({_safe_str(c.get('zona'), 'Sin zona')})"
        for c in casos
    )
    cliente_counts = Counter(_safe_str(c.get("cliente"), "CLIENTE_A") for c in casos)
    top_info_list = [_detectar_cliente_top(c) for c in casos]
    total_top_casos = sum(1 for es_t, _ in top_info_list if es_t)
    rango_eff = _safe_str(rango_fechas, "Todas las fechas")

    meta_rows = [
        ("Fecha del informe:", fecha_eff, "Total pedidos escalados:", total_casos),
        ("Periodo analizado:", rango_eff, "Pedidos Clientes TOP:", total_top_casos),
        ("Elaborado por:", autor_eff, "Impacto Crítico / Alto:", impacto_counts.get("Crítico", 0) + impacto_counts.get("Alto", 0)),
        ("Jefes / Zonas con casos:", len(jefe_counts), "Clientes afectados:", ", ".join(f"{k} ({v})" for k, v in cliente_counts.items()) or "N/D"),
    ]

    row_idx = 4
    for lbl1, val1, lbl2, val2 in meta_rows:
        ws_res.cell(row=row_idx, column=1, value=lbl1).font = font_bold
        ws_res.cell(row=row_idx, column=1).fill = fill_indigo
        ws_res.cell(row=row_idx, column=2, value=val1).font = font_body
        ws_res.merge_cells(start_row=row_idx, start_column=2, end_row=row_idx, end_column=3)
        ws_res.cell(row=row_idx, column=4, value=lbl2).font = font_bold
        ws_res.cell(row=row_idx, column=4).fill = fill_indigo
        ws_res.cell(row=row_idx, column=5, value=val2).font = font_body
        ws_res.merge_cells(start_row=row_idx, start_column=5, end_row=row_idx, end_column=6)
        for col_i in range(1, 7):
            c_cell = ws_res.cell(row=row_idx, column=col_i)
            c_cell.border = border_cell
            c_cell.alignment = Alignment(vertical="center", wrap_text=True)
        ws_res.row_dimensions[row_idx].height = 22
        row_idx += 1

    # Contexto / Introducción ejecutiva
    row_idx += 1
    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    ws_res.cell(row=row_idx, column=1, value="1. CONTEXTO Y RESUMEN EJECUTIVO").font = font_section
    ws_res.row_dimensions[row_idx].height = 22
    row_idx += 1

    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    intro_cell = ws_res.cell(row=row_idx, column=1, value=_safe_str(introduccion, "Sin descripción adicional."))
    intro_cell.font = font_body
    intro_cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    intro_cell.fill = fill_zebra
    for col_i in range(1, 7):
        ws_res.cell(row=row_idx, column=col_i).border = border_cell
    intro_lines = max(3, (len(intro_cell.value) // 95) + 2)
    ws_res.row_dimensions[row_idx].height = min(140, intro_lines * 16)
    row_idx += 2

    # Desglose por Jefe de Tráfico / Zona
    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    ws_res.cell(row=row_idx, column=1, value="2. DESGLOSE DE ESCALADOS SIN RESPUESTA POR JEFATURA DE TRÁFICO").font = font_section
    ws_res.row_dimensions[row_idx].height = 22
    row_idx += 1

    th_res = ["Jefe de Tráfico / Zona", "Pedidos Escalados", "% del Total"]
    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=4)
    ws_res.cell(row=row_idx, column=1, value=th_res[0]).font = font_th
    ws_res.cell(row=row_idx, column=5, value=th_res[1]).font = font_th
    ws_res.cell(row=row_idx, column=6, value=th_res[2]).font = font_th
    for col_i in range(1, 7):
        cell = ws_res.cell(row=row_idx, column=col_i)
        cell.fill = fill_header
        cell.border = border_cell
        cell.alignment = Alignment(horizontal="center" if col_i >= 5 else "left", vertical="center")
    ws_res.row_dimensions[row_idx].height = 22
    row_idx += 1

    if jefe_counts:
        for jefe_lbl, cnt in jefe_counts.most_common():
            pct_str = f"{round((cnt / total_casos) * 100, 1)}%" if total_casos > 0 else "0%"
            ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=4)
            ws_res.cell(row=row_idx, column=1, value=jefe_lbl).font = font_body
            ws_res.cell(row=row_idx, column=5, value=cnt).font = font_bold
            ws_res.cell(row=row_idx, column=6, value=pct_str).font = font_body
            for col_i in range(1, 7):
                cell = ws_res.cell(row=row_idx, column=col_i)
                cell.border = border_cell
                cell.alignment = Alignment(horizontal="center" if col_i >= 5 else "left", vertical="center")
            ws_res.row_dimensions[row_idx].height = 20
            row_idx += 1
    else:
        ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        ws_res.cell(row=row_idx, column=1, value="No se registraron pedidos escalados en este informe.").font = font_body
        row_idx += 1

    # Conclusiones / Acciones Solicitadas
    row_idx += 1
    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    ws_res.cell(row=row_idx, column=1, value="3. CONCLUSIONES Y SOLICITUD DE ACCIÓN CORRECTIVA").font = font_section
    ws_res.row_dimensions[row_idx].height = 22
    row_idx += 1

    ws_res.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    conc_cell = ws_res.cell(row=row_idx, column=1, value=_safe_str(conclusiones, "Sin conclusiones adicionales."))
    conc_cell.font = font_body
    conc_cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    conc_cell.fill = fill_zebra
    for col_i in range(1, 7):
        ws_res.cell(row=row_idx, column=col_i).border = border_cell
    conc_lines = max(3, (len(conc_cell.value) // 95) + 2)
    ws_res.row_dimensions[row_idx].height = min(140, conc_lines * 16)

    for col_i, width in enumerate([24, 22, 18, 24, 18, 16], start=1):
        ws_res.column_dimensions[get_column_letter(col_i)].width = width

    # ── HOJA 2: DETALLE DE PEDIDOS ESCALADOS ──────────────────────────────────
    ws_det = wb.create_sheet(title="Detalle_Escalados")
    ws_det.freeze_panes = "A2"

    headers_det = [
        ("Pedido", 14),
        ("Referencia", 16),
        ("Cliente", 12),
        ("Cliente TOP", 20),
        ("Zona", 14),
        ("Jefe de Tráfico", 22),
        ("Teléfono Jefe", 16),
        ("Origen", 22),
        ("Destino", 26),
        ("Fecha / Ventana Cita", 22),
        ("Transporte / Ajeno", 22),
        ("Remolque", 14),
        ("Teléfono Conductor", 17),
        ("Estado Actual", 18),
        ("Gestor Seguimiento", 18),
        ("Canal Escalado", 18),
        ("Hora Contacto", 14),
        ("Motivo del Escalado", 28),
        ("Impacto", 13),
        ("Explicación / Detalle de No Respuesta", 52),
        ("Observaciones del Pedido", 42),
    ]

    align_header_det = Alignment(horizontal="center", vertical="center", wrap_text=True)
    align_center_top = Alignment(horizontal="center", vertical="top", wrap_text=True)
    align_left_top = Alignment(horizontal="left", vertical="top", wrap_text=True)

    for col_i, (title_h, width_h) in enumerate(headers_det, start=1):
        cell = ws_det.cell(row=1, column=col_i, value=title_h)
        cell.font = font_th
        cell.fill = fill_royal
        cell.alignment = align_header_det
        cell.border = border_cell
        ws_det.column_dimensions[get_column_letter(col_i)].width = width_h
    ws_det.row_dimensions[1].height = 28

    center_cols_det = {1, 3, 4, 5, 12, 17, 19}
    for idx_c, caso in enumerate(casos, start=2):
        impacto_val = _safe_str(caso.get("impacto"), "Alto")
        es_top_caso, etiqueta_top_caso = top_info_list[idx_c - 2]
        row_vals = [
            _safe_str(caso.get("pedido"), "S/N"),
            _safe_str(caso.get("referencia"), "—"),
            _safe_str(caso.get("cliente"), "CLIENTE_A"),
            etiqueta_top_caso,
            _safe_str(caso.get("zona"), "Centro"),
            _safe_str(caso.get("jefe_trafico"), "Jefe de Tráfico de Zona"),
            _safe_str(caso.get("jefe_telefono"), "—"),
            _safe_str(caso.get("origen"), "—"),
            _safe_str(caso.get("destino"), "—"),
            _safe_str(caso.get("cita"), "—"),
            _safe_str(caso.get("transporte"), "—"),
            _safe_str(caso.get("remolque"), "—"),
            _safe_str(caso.get("telefono_conductor"), "—"),
            _safe_str(caso.get("estado"), "En seguimiento"),
            _safe_str(caso.get("gestor"), "—"),
            _safe_str(caso.get("canal_contacto"), "WhatsApp + Llamada"),
            _safe_str(caso.get("hora_contacto"), "—"),
            _safe_str(caso.get("motivo"), "Escalado sin respuesta"),
            impacto_val,
            _safe_str(caso.get("explicacion"), ""),
            _safe_str(caso.get("observaciones"), ""),
        ]

        is_even = (idx_c % 2 == 0)
        for col_i, val in enumerate(row_vals, start=1):
            cell = ws_det.cell(row=idx_c, column=col_i, value=val)
            cell.border = border_cell
            cell.font = font_bold if col_i == 1 else font_body
            cell.alignment = align_center_top if col_i in center_cols_det else align_left_top
            if col_i == 4 and es_top_caso:
                cell.fill = fill_alto
                cell.font = font_alto
            elif col_i == 19:
                low_imp = impacto_val.lower()
                if "crít" in low_imp or "crit" in low_imp:
                    cell.fill = fill_critico
                    cell.font = font_critico
                elif "alt" in low_imp:
                    cell.fill = fill_alto
                    cell.font = font_alto
                else:
                    cell.fill = fill_medio
                    cell.font = font_medio
            elif is_even:
                cell.fill = fill_zebra

        expl_len = len(row_vals[19])
        obs_len = len(row_vals[20])
        est_lines = max(2, (max(expl_len, obs_len) // 48) + 1)
        ws_det.row_dimensions[idx_c].height = min(130, est_lines * 15)

    last_col_letter = get_column_letter(len(headers_det))
    ws_det.auto_filter.ref = f"A1:{last_col_letter}{max(1, len(casos) + 1)}"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


def generar_excel_pendientes_albaran(
    filas: List[Dict[str, Any]],
    subtitulo: str = "",
    incluir_columna_top: bool = False,
    resaltar_top: bool = True,
) -> io.BytesIO:
    """
    Genera libro Excel (.xlsx) con la tabla corporativa de Pedidos Pendientes por Albarán
    en estética petrol/azul corporativo (#135D7A), con las 6 columnas oficiales y opcionalmente
    la 7ª columna CLIENTE TOP y resaltado suave en ámbar para clientes TOP (6 empresas).
    """
    wb = Workbook()
    ws = wb.active
    ws.title = "Pendientes_Albaran"
    ws.views.sheetView[0].showGridLines = True
    ws.freeze_panes = "A2"

    fill_petrol = PatternFill(start_color="135D7A", end_color="135D7A", fill_type="solid")
    fill_white = PatternFill(start_color="FFFFFF", end_color="FFFFFF", fill_type="solid")
    fill_zebra = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    fill_top = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")

    font_header = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    font_body = Font(name="Calibri", size=11, bold=False, color="000000")
    font_top_badge = Font(name="Calibri", size=11, bold=True, color="92400E")

    black_thin = Side(style="thin", color="000000")
    border_black = Border(left=black_thin, right=black_thin, top=black_thin, bottom=black_thin)

    headers = [
        ("PEDIDO", 16),
        ("NOMBRE DE LA EMPRESA - DESTINO", 34),
        ("LUGAR - DESTINO", 28),
        ("FECHA DE DESCARGA", 22),
        ("PERIODO DE DESCARGA", 24),
        ("AJENO", 18),
    ]
    if incluir_columna_top:
        headers.append(("CLIENTE TOP", 22))

    align_center = Alignment(horizontal="center", vertical="center", wrap_text=True)

    for col_i, (h_title, h_width) in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=col_i, value=h_title)
        cell.font = font_header
        cell.fill = fill_petrol
        cell.alignment = align_center
        cell.border = border_black
        ws.column_dimensions[get_column_letter(col_i)].width = h_width
    ws.row_dimensions[1].height = 24

    for idx_r, fila in enumerate(filas, start=2):
        es_top_fila, etiqueta_top_fila = _detectar_cliente_top(fila)
        vals = [
            _safe_str(fila.get("pedido"), ""),
            _safe_str(fila.get("nombre_empresa_destino"), "").upper(),
            _safe_str(fila.get("lugar_destino"), "").upper(),
            _safe_str(fila.get("fecha_descarga"), ""),
            _safe_str(fila.get("periodo_descarga"), ""),
            _safe_str(fila.get("ajeno"), "").upper(),
        ]
        if incluir_columna_top:
            vals.append(etiqueta_top_fila)

        if resaltar_top and es_top_fila:
            row_fill = fill_top
        else:
            row_fill = fill_zebra if (idx_r % 2 == 1) else fill_white

        for col_i, val in enumerate(vals, start=1):
            c = ws.cell(row=idx_r, column=col_i, value=val)
            c.font = font_top_badge if (incluir_columna_top and col_i == 7 and es_top_fila) else font_body
            c.fill = row_fill
            c.alignment = align_center
            c.border = border_black
        ws.row_dimensions[idx_r].height = 21

    last_col_letter = get_column_letter(len(headers))
    ws.auto_filter.ref = f"A1:{last_col_letter}{max(1, len(filas) + 1)}"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf
