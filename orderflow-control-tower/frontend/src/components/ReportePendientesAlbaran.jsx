import React, { useState, useMemo, useCallback, useEffect } from 'react';
import {
  FileCheck2,
  Download,
  Copy,
  Check,
  Printer,
  Search,
  Plus,
  Trash2,
  Star,
  Calendar,
  Hash,
  ExternalLink,
  RotateCcw,
  Image as ImageIcon,
} from 'lucide-react';
import { esDestinoTop, normalizarTexto } from '../utils/contrasteTurnos';
import { extraerHorarioDescarga } from '../utils/alertasHorario';
import { resolverFechaOperativa } from '../utils/fechas';
import { copyToClipboard } from '../utils/clipboard';

const PAGE_SIZE_PREVIEW = 100;

const EMPRESAS_TOP_6 = [
  { id: 'SUPERCADENA CENTRAL', label: 'SuperCadena Central', regex: /\bSUPERCADENA CENTRAL\b/i },
  { id: 'HIPERMERCADO NORTE', label: 'HiperMercado Norte', regex: /\bHIPERMERCADO NORTE\b/i },
  { id: 'MERCADOS IBERICOS', label: 'Mercados Ibéricos', regex: /\bMERCADOS IBERICOS\b/i },
  { id: 'DISTRIBUIDORA SUR', label: 'Distribuidora Sur', regex: /\bDISTRIBUIDORA SUR\b/i },
  { id: 'ECI', label: 'Grupo Comercial Este', regex: /\b(GRUPO COMERCIAL ESTE|ECI)\b/i },
  { id: 'DIA', label: 'DIA', regex: /\bDIA\b/i },
];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getHoyISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getAyerISO() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getHaceDiasISO(dias) {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getInicioMesISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function getMesActualYYYYMM() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function obtenerEtiquetaEmpresaTop(empId) {
  if (!empId) return null;
  const found = EMPRESAS_TOP_6.find((e) => e.id === empId);
  return found ? found.label.toUpperCase() : String(empId).toUpperCase();
}

function extraerFechaDescargaYYYYMMDD(p) {
  const candidates = [
    p?.fecha_descarga_tms,
    p?.fecha_entrega_drive,
    p?.fecha_descarga,
    p?.fecha_base,
    resolverFechaOperativa(p),
  ];
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const mIso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
    const mLat = s.match(/(\d{2})[/-](\d{2})[/-](\d{4})/);
    if (mLat) return `${mLat[3]}-${mLat[2]}-${mLat[1]}`;
  }
  return '';
}

function formatearFechaDDMMYYYY(yyyyMmDd) {
  const m = String(yyyyMmDd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return yyyyMmDd || '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function detectarEmpresaTop6(p) {
  const texto = normalizarTexto(`${p?.nombre_destino || ''} ${p?.lugar_destino || ''}`);
  if (!texto) return null;
  for (const emp of EMPRESAS_TOP_6) {
    if (emp.regex.test(texto)) return emp.id;
  }
  return null;
}

export function esPedidoPendienteAlbaran(p) {
  if (!p || !p.pedido) return false;
  const estAlb = String(p.estado_albaran || '').toLowerCase().trim();
  // Un pedido rechazado ('Requiere nueva foto' / 'Rechazado') SIEMPRE cuenta como pendiente,
  // incluso si conserva la URL de la foto anterior borrosa.
  if (estAlb === 'rechazado' || estAlb.includes('requiere')) return true;
  const tieneAlbaranValidoORecibido = Boolean(
    ['aprobado', 'validado', 'recibido'].includes(estAlb) ||
    p.tiene_albaran ||
    p.albaran_documento_url ||
    p.foto_albaran ||
    p.url_albaran
  );
  return !tieneAlbaranValidoORecibido;
}

function estaDescargadoOEntregado(p) {
  const est = String(p?.estado || '').toLowerCase();
  const estPed = String(p?.estado_pedido || '').toLowerCase();
  const estTte = String(p?.estado_transporte || '').toLowerCase();
  const estEM = String(p?.estado_event_management || '').toLowerCase();
  const contraste = String(p?.contraste_descarga || '').toLowerCase();
  return (
    est.includes('finaliz') ||
    est.includes('cerrad') ||
    estPed.includes('descarg') ||
    estPed.includes('finaliz') ||
    estTte.includes('completad') ||
    estTte.includes('descarg') ||
    estEM.includes('fin de descarga') ||
    estEM.includes('descarg') ||
    contraste === 'contrastada'
  );
}

function construirFilaAlbaran(p) {
  const fechaIso = extraerFechaDescargaYYYYMMDD(p);
  const hDesc = p?.periodo_descarga_tms || p?.hora_entrega_drive || extraerHorarioDescarga(p)?.texto || '—';
  const ajenoRaw = String(p?.ajeno || p?.transportista || '').trim();
  const nombreEmpresa = String(p?.nombre_destino || p?.lugar_destino || '').trim().toUpperCase();
  const lugarDestino = String(p?.lugar_destino || p?.nombre_destino || '').trim().toUpperCase();

  const empTop = detectarEmpresaTop6(p);
  const esTop = Boolean(empTop) || esDestinoTop(`${p?.nombre_destino || ''} ${p?.lugar_destino || ''}`);
  const etiquetaTop = empTop ? `TOP (${obtenerEtiquetaEmpresaTop(empTop)})` : (esTop ? 'TOP' : 'Estándar');

  return {
    pedido: String(p.pedido || '').trim(),
    nombre_empresa_destino: nombreEmpresa || '—',
    lugar_destino: lugarDestino || '—',
    fecha_descarga: formatearFechaDDMMYYYY(fechaIso),
    fecha_iso: fechaIso,
    periodo_descarga: String(hDesc || '—').trim(),
    ajeno: ajenoRaw ? ajenoRaw.toUpperCase() : '—',
    cliente: String(p?.cliente || 'CLIENTE_A').toUpperCase(),
    empresa_top: empTop,
    es_top: esTop,
    etiqueta_top: etiquetaTop,
    descargado: estaDescargadoOEntregado(p),
  };
}

export default function ReportePendientesAlbaran({
  allPedidos = [],
  session,
  onSelectPedido = null,
}) {
  const token = session?.access_token || '';

  // Filtros flexibles: Día / Rango (Día A → Día B) / Mes / Todos + TOP 6 + Cantidad X + Cliente + Descargados
  const [modoPeriodo, setModoPeriodo] = useState('rango'); // 'dia' | 'rango' | 'mes' | 'todos'
  const [fechaDia, setFechaDia] = useState(() => getHoyISO());
  const [fechaDesde, setFechaDesde] = useState(() => getHaceDiasISO(7));
  const [fechaHasta, setFechaHasta] = useState(() => getHoyISO());
  const [fechaMes, setFechaMes] = useState(() => getMesActualYYYYMM());
  const [soloTop6, setSoloTop6] = useState(false);
  const [empresasTopSeleccionadas, setEmpresasTopSeleccionadas] = useState(() => new Set());
  const [soloDescargados, setSoloDescargados] = useState(false);
  const [clienteFiltro, setClienteFiltro] = useState('TODOS');
  const [cantidadLimite, setCantidadLimite] = useState(''); // '' = todos, o un número X
  const [ordenFecha, setOrdenFecha] = useState('desc'); // 'desc' | 'asc'
  const [resaltarTop, setResaltarTop] = useState(true);
  const [incluirColumnaTop, setIncluirColumnaTop] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE_PREVIEW);

  // Ajustes manuales: pedidos añadidos a mano o excluidos a mano
  const [manualAddedIds, setManualAddedIds] = useState([]);
  const [excludedIds, setExcludedIds] = useState(() => new Set());
  const [busquedaManual, setBusquedaManual] = useState('');

  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [copiadoOk, setCopiadoOk] = useState(false);
  const [copiadoImgOk, setCopiadoImgOk] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // Pre-indexar UNA sola vez al recibir allPedidos (evita recalcular fechas, horarios y regex TOP en cada clic)
  const { pendientesIndexados, pedidosById } = useMemo(() => {
    const byId = new Map();
    const indexados = [];
    for (const p of (allPedidos || [])) {
      if (!p || !p.pedido) continue;
      byId.set(String(p.pedido), p);
      if (esPedidoPendienteAlbaran(p)) {
        indexados.push(construirFilaAlbaran(p));
      }
    }
    return { pendientesIndexados: indexados, pedidosById: byId };
  }, [allPedidos]);

  // Normaliza el rango de fechas para tolerar si el usuario invierte Día A > Día B
  const rangoFechasNorm = useMemo(() => {
    const a = String(fechaDesde || '').trim();
    const b = String(fechaHasta || '').trim();
    if (a && b && a > b) return { desde: b, hasta: a, invertido: true };
    return { desde: a, hasta: b, invertido: false };
  }, [fechaDesde, fechaHasta]);

  // Al cambiar filtros principales, resetear la paginación visual a 100 filas para mantener el DOM instantáneo
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE_PREVIEW);
  }, [modoPeriodo, fechaDia, fechaDesde, fechaHasta, fechaMes, clienteFiltro, soloDescargados, soloTop6, empresasTopSeleccionadas, ordenFecha, cantidadLimite]);

  const descripcionPeriodo = useMemo(() => {
    if (modoPeriodo === 'dia') {
      return fechaDia ? `Día ${formatearFechaDDMMYYYY(fechaDia)}` : 'Por Día';
    }
    if (modoPeriodo === 'rango') {
      if (rangoFechasNorm.desde && rangoFechasNorm.hasta) {
        return `Del ${formatearFechaDDMMYYYY(rangoFechasNorm.desde)} al ${formatearFechaDDMMYYYY(rangoFechasNorm.hasta)}`;
      }
      if (rangoFechasNorm.desde) return `Desde ${formatearFechaDDMMYYYY(rangoFechasNorm.desde)}`;
      if (rangoFechasNorm.hasta) return `Hasta ${formatearFechaDDMMYYYY(rangoFechasNorm.hasta)}`;
      return 'Rango de fechas';
    }
    if (modoPeriodo === 'mes') {
      return fechaMes ? `Mes ${fechaMes}` : 'Por Mes';
    }
    return 'Todos los periodos';
  }, [modoPeriodo, fechaDia, fechaMes, rangoFechasNorm]);

  // Conteo O(N) ligero sobre filas ya pre-indexadas (sin recalcular regex ni fechas)
  const conteoTop6 = useMemo(() => {
    const counts = { 'SUPERCADENA CENTRAL': 0, 'HIPERMERCADO NORTE': 0, 'MERCADOS IBERICOS': 0, 'DISTRIBUIDORA SUR': 0, GCE: 0, 'CADENA GLOBAL': 0 };
    for (const f of pendientesIndexados) {
      if (!f.empresa_top) continue;
      if (clienteFiltro !== 'TODOS') {
        const isCLIENTE_B = f.cliente.includes('CLIENTE_B');
        if (clienteFiltro === 'CLIENTE_B' && !isCLIENTE_B) continue;
        if (clienteFiltro === 'CLIENTE_A' && isCLIENTE_B) continue;
      }
      if (soloDescargados && !f.descargado) continue;
      const fIso = f.fecha_iso;
      if (modoPeriodo === 'dia' && fechaDia && fIso !== fechaDia) continue;
      if (modoPeriodo === 'rango') {
        if (!fIso) continue;
        if (rangoFechasNorm.desde && fIso < rangoFechasNorm.desde) continue;
        if (rangoFechasNorm.hasta && fIso > rangoFechasNorm.hasta) continue;
      }
      if (modoPeriodo === 'mes' && fechaMes && !fIso.startsWith(fechaMes)) continue;
      if (counts[f.empresa_top] !== undefined) counts[f.empresa_top] += 1;
    }
    return counts;
  }, [pendientesIndexados, clienteFiltro, soloDescargados, modoPeriodo, fechaDia, fechaMes, rangoFechasNorm]);

  // Filas generadas en <1ms sobre objetos pre-indexados + manuales - excluidos + límite X
  const filasTabla = useMemo(() => {
    const filtrados = [];
    for (const f of pendientesIndexados) {
      if (excludedIds.has(f.pedido)) continue;

      if (clienteFiltro !== 'TODOS') {
        const isCLIENTE_B = f.cliente.includes('CLIENTE_B');
        if (clienteFiltro === 'CLIENTE_B' && !isCLIENTE_B) continue;
        if (clienteFiltro === 'CLIENTE_A' && isCLIENTE_B) continue;
      }
      if (soloDescargados && !f.descargado) continue;

      const fIso = f.fecha_iso;
      if (modoPeriodo === 'dia' && fechaDia && fIso !== fechaDia) continue;
      if (modoPeriodo === 'rango') {
        if (!fIso) continue;
        if (rangoFechasNorm.desde && fIso < rangoFechasNorm.desde) continue;
        if (rangoFechasNorm.hasta && fIso > rangoFechasNorm.hasta) continue;
      }
      if (modoPeriodo === 'mes' && fechaMes && !fIso.startsWith(fechaMes)) continue;

      if (empresasTopSeleccionadas.size > 0) {
        if (!f.empresa_top || !empresasTopSeleccionadas.has(f.empresa_top)) continue;
      } else if (soloTop6) {
        if (!f.es_top) continue;
      }

      filtrados.push(f);
    }

    filtrados.sort((a, b) => {
      if (a.fecha_iso !== b.fecha_iso) {
        const cmp = a.fecha_iso < b.fecha_iso ? -1 : 1;
        return ordenFecha === 'desc' ? -cmp : cmp;
      }
      return a.pedido < b.pedido ? -1 : (a.pedido > b.pedido ? 1 : 0);
    });

    // Incorporar pedidos añadidos manualmente al principio sin duplicar
    let result = filtrados;
    if (manualAddedIds.length > 0) {
      const merged = [];
      const seen = new Set();
      for (const mid of manualAddedIds) {
        if (excludedIds.has(mid) || seen.has(mid)) continue;
        const pObj = pedidosById.get(mid);
        if (pObj) {
          seen.add(mid);
          merged.push({ ...construirFilaAlbaran(pObj), _manual: true });
        }
      }
      for (const f of filtrados) {
        if (seen.has(f.pedido)) continue;
        seen.add(f.pedido);
        merged.push(f);
      }
      result = merged;
    }

    const limNum = parseInt(String(cantidadLimite || '').trim(), 10);
    if (Number.isFinite(limNum) && limNum > 0) {
      return result.slice(0, limNum);
    }
    return result;
  }, [
    pendientesIndexados,
    pedidosById,
    excludedIds,
    clienteFiltro,
    soloDescargados,
    modoPeriodo,
    fechaDia,
    fechaMes,
    rangoFechasNorm,
    soloTop6,
    empresasTopSeleccionadas,
    ordenFecha,
    manualAddedIds,
    cantidadLimite,
  ]);

  const filasVisibles = useMemo(
    () => filasTabla.slice(0, visibleLimit),
    [filasTabla, visibleLimit]
  );

  const resumenTopTabla = useMemo(() => {
    let top = 0;
    for (const f of filasTabla) {
      if (f.es_top) top += 1;
    }
    return {
      total: filasTabla.length,
      top,
      estandar: filasTabla.length - top,
    };
  }, [filasTabla]);

  const idsVisibles = useMemo(() => new Set(filasTabla.map((f) => f.pedido)), [filasTabla]);

  const resultadosBusqueda = useMemo(() => {
    const q = busquedaManual.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    for (const p of (allPedidos || [])) {
      const pid = String(p.pedido || '');
      if (!pid || idsVisibles.has(pid)) continue;
      const hay = [
        pid,
        p.nombre_destino,
        p.lugar_destino,
        p.ajeno,
        p.remolque,
        p.referencia,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (hay.includes(q)) {
        out.push(p);
        if (out.length >= 8) break;
      }
    }
    return out;
  }, [busquedaManual, allPedidos, idsVisibles]);

  const toggleEmpresaTop = useCallback((empId) => {
    setEmpresasTopSeleccionadas((prev) => {
      const next = new Set(prev);
      if (next.has(empId)) next.delete(empId);
      else next.add(empId);
      return next;
    });
  }, []);

  const handleAgregarManual = useCallback((p) => {
    const pid = String(p.pedido || '');
    if (!pid) return;
    setExcludedIds((prev) => {
      if (!prev.has(pid)) return prev;
      const next = new Set(prev);
      next.delete(pid);
      return next;
    });
    setManualAddedIds((prev) => (prev.includes(pid) ? prev : [pid, ...prev]));
    setBusquedaManual('');
    setFeedback({ tipo: 'ok', texto: `Pedido #${pid} añadido a la tabla de pendientes por albarán.` });
  }, []);

  const handleQuitarFila = useCallback((pid) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      next.add(String(pid));
      return next;
    });
    setManualAddedIds((prev) => prev.filter((id) => id !== String(pid)));
  }, []);

  const handleRestaurarExcluidos = useCallback(() => {
    setExcludedIds(new Set());
    setManualAddedIds([]);
    setFeedback(null);
  }, []);

  // Construye tabla HTML pura (SIN bloque <style> para que nunca filtre CSS como texto al pegar)
  // Compatible con Excel, Outlook, Gmail, Word y Teams usando únicamente estilos inline + atributos HTML
  const buildStyledTableHtml = useCallback((rows) => {
    const thStyle =
      'background-color:#135D7A;color:#FFFFFF;font-weight:700;text-align:center;vertical-align:middle;padding:6px 14px;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:11pt;white-space:nowrap;';
    const tdCommon =
      'color:#000000;text-align:center;vertical-align:middle;padding:5px 14px;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:11pt;white-space:nowrap;mso-number-format:"\\@";';

    const colWidths = incluirColumnaTop
      ? [115, 260, 220, 155, 165, 130, 165]
      : [115, 260, 220, 155, 165, 130];

    const colgroupHtml = `<colgroup>${colWidths
      .map((w) => `<col width="${w}" style="width:${w}px;" />`)
      .join('')}</colgroup>`;

    const bodyHtml = rows
      .map((r) => {
        const isTopRow = Boolean(r.es_top);
        const bgHex = (resaltarTop && isTopRow) ? '#FEF3C7' : '#FFFFFF';
        const tdStyle = `background-color:${bgHex};${tdCommon}`;
        const tdTopStyle = isTopRow
          ? `background-color:${bgHex};${tdCommon}font-weight:700;color:#92400E;`
          : `background-color:${bgHex};${tdCommon}color:#475569;`;
        return (
          `<tr>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.pedido)}</td>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.nombre_empresa_destino)}</td>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.lugar_destino)}</td>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.fecha_descarga)}</td>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.periodo_descarga)}</td>` +
          `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdStyle}">${escapeHtml(r.ajeno)}</td>` +
          (incluirColumnaTop
            ? `<td bgcolor="${bgHex}" align="center" valign="middle" style="${tdTopStyle}">${escapeHtml(r.etiqueta_top || (isTopRow ? 'TOP' : 'Estándar'))}</td>`
            : '') +
          `</tr>`
        );
      })
      .join('');

    const thCell = (label) =>
      `<th bgcolor="#135D7A" align="center" valign="middle" style="${thStyle}"><b><font color="#FFFFFF">${label}</font></b></th>`;

    return (
      `<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;border:1px solid #000000;font-family:Calibri,Arial,sans-serif;font-size:11pt;">` +
      colgroupHtml +
      `<thead><tr>` +
      thCell('PEDIDO') +
      thCell('NOMBRE DE LA EMPRESA - DESTINO') +
      thCell('LUGAR - DESTINO') +
      thCell('FECHA DE DESCARGA') +
      thCell('PERIODO DE DESCARGA') +
      thCell('AJENO') +
      (incluirColumnaTop ? thCell('CLIENTE TOP') : '') +
      `</tr></thead>` +
      `<tbody>${bodyHtml}</tbody>` +
      `</table>`
    );
  }, [resaltarTop, incluirColumnaTop]);

  // Fallback de copiado HTML enriquecido que funciona también en HTTP (IP local / sin HTTPS)
  const copyRichHtmlViaExecCommand = useCallback((htmlFragment, plainText) => {
    let intercepted = false;
    const onCopy = (e) => {
      if (e.clipboardData) {
        e.clipboardData.setData('text/html', htmlFragment);
        e.clipboardData.setData('text/plain', plainText);
        e.preventDefault();
        intercepted = true;
      }
    };
    document.addEventListener('copy', onCopy);
    const ta = document.createElement('textarea');
    ta.value = plainText;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand('copy');
    } catch (_) {
      intercepted = false;
    } finally {
      document.removeEventListener('copy', onCopy);
      document.body.removeChild(ta);
    }
    return intercepted;
  }, []);

  // 1. Copiar tabla con formato HTML limpio (sin <style> suelto) para pegar en Excel / Outlook / Word / Gmail
  const handleCopiarTabla = async () => {
    if (filasTabla.length === 0) return;
    const tableHtml = buildStyledTableHtml(filasTabla);
    const headersTsv = [
      'PEDIDO',
      'NOMBRE DE LA EMPRESA - DESTINO',
      'LUGAR - DESTINO',
      'FECHA DE DESCARGA',
      'PERIODO DE DESCARGA',
      'AJENO',
      ...(incluirColumnaTop ? ['CLIENTE TOP'] : []),
    ];
    const tsvPlain = [
      headersTsv.join('\t'),
      ...filasTabla.map((r) =>
        [
          r.pedido,
          r.nombre_empresa_destino,
          r.lugar_destino,
          r.fecha_descarga,
          r.periodo_descarga,
          r.ajeno,
          ...(incluirColumnaTop ? [r.etiqueta_top || (r.es_top ? 'TOP' : 'Estándar')] : []),
        ].join('\t')
      ),
    ].join('\n');

    let copiedRich = false;
    try {
      if (navigator.clipboard && typeof window.ClipboardItem !== 'undefined') {
        const item = new window.ClipboardItem({
          'text/html': new Blob([tableHtml], { type: 'text/html' }),
          'text/plain': new Blob([tsvPlain], { type: 'text/plain' }),
        });
        await navigator.clipboard.write([item]);
        copiedRich = true;
      }
    } catch (_) {
      copiedRich = false;
    }

    if (!copiedRich) {
      copiedRich = copyRichHtmlViaExecCommand(tableHtml, tsvPlain);
    }

    if (!copiedRich) {
      await copyToClipboard(tsvPlain);
    }

    setCopiadoOk(true);
    setTimeout(() => setCopiadoOk(false), 2500);
    setFeedback({
      tipo: 'ok',
      texto: copiedRich
        ? `Tabla (${filasTabla.length} filas) copiada con formato Excel. Pégala con Ctrl+V en Excel, Outlook o Gmail (para WhatsApp/Teams usa "Copiar Imagen").`
        : `Tabla (${filasTabla.length} filas) copiada en texto tabulado.`,
    });
  };

  // 1B. Renderizar la tabla exacta estilo Excel en Canvas 2x y copiar como imagen PNG (perfecta para WhatsApp, Teams y Correo)
  const handleCopiarImagenTabla = async () => {
    if (filasTabla.length === 0) return;
    const rowsToDraw = filasTabla.slice(0, 120);
    const headers = [
      'PEDIDO',
      'NOMBRE DE LA EMPRESA - DESTINO',
      'LUGAR - DESTINO',
      'FECHA DE DESCARGA',
      'PERIODO DE DESCARGA',
      'AJENO',
      ...(incluirColumnaTop ? ['CLIENTE TOP'] : []),
    ];

    const dataMatrix = rowsToDraw.map((r) => [
      String(r.pedido || ''),
      String(r.nombre_empresa_destino || ''),
      String(r.lugar_destino || ''),
      String(r.fecha_descarga || ''),
      String(r.periodo_descarga || ''),
      String(r.ajeno || ''),
      ...(incluirColumnaTop ? [String(r.etiqueta_top || (r.es_top ? 'TOP' : 'Estándar'))] : []),
    ]);

    const scale = 2;
    const padX = 16;
    const headerH = 34;
    const rowH = 30;
    const outerPad = 12;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const fontHeader = '700 13px Calibri, Arial, sans-serif';
    const fontCell = '400 13px Calibri, Arial, sans-serif';
    const fontTop = '700 13px Calibri, Arial, sans-serif';

    // Calcular anchos exactos de cada columna según el texto más ancho
    const colWidths = headers.map((h, colIdx) => {
      ctx.font = fontHeader;
      let maxW = ctx.measureText(h).width + padX * 2;
      ctx.font = fontCell;
      for (const row of dataMatrix) {
        const w = ctx.measureText(row[colIdx] || '').width + padX * 2;
        if (w > maxW) maxW = w;
      }
      return Math.ceil(Math.max(maxW, 95));
    });

    const tableW = colWidths.reduce((a, b) => a + b, 0);
    const tableH = headerH + dataMatrix.length * rowH;
    const totalW = tableW + outerPad * 2;
    const totalH = tableH + outerPad * 2;

    canvas.width = totalW * scale;
    canvas.height = totalH * scale;
    ctx.scale(scale, scale);

    // Fondo blanco exterior limpio
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, totalW, totalH);

    // Encabezado petrol #135D7A
    let x = outerPad;
    const y0 = outerPad;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < headers.length; i += 1) {
      const w = colWidths[i];
      ctx.fillStyle = '#135D7A';
      ctx.fillRect(x, y0, w, headerH);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y0 + 0.5, w, headerH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = fontHeader;
      ctx.fillText(headers[i], x + w / 2, y0 + headerH / 2 + 0.5);
      x += w;
    }

    // Filas de datos
    for (let rIdx = 0; rIdx < dataMatrix.length; rIdx += 1) {
      const y = y0 + headerH + rIdx * rowH;
      const isTopRow = Boolean(rowsToDraw[rIdx]?.es_top);
      const rowBg = (resaltarTop && isTopRow) ? '#FEF3C7' : '#FFFFFF';
      x = outerPad;
      for (let cIdx = 0; cIdx < headers.length; cIdx += 1) {
        const w = colWidths[cIdx];
        ctx.fillStyle = rowBg;
        ctx.fillRect(x, y, w, rowH);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w, rowH);

        const isTopCol = incluirColumnaTop && cIdx === 6 && isTopRow;
        ctx.fillStyle = isTopCol ? '#92400E' : '#000000';
        ctx.font = isTopCol ? fontTop : fontCell;
        ctx.fillText(dataMatrix[rIdx][cIdx] || '', x + w / 2, y + rowH / 2 + 0.5);
        x += w;
      }
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;

    let copiedPng = false;
    try {
      if (navigator.clipboard && typeof window.ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        copiedPng = true;
      }
    } catch (_) {
      copiedPng = false;
    }

    if (copiedPng) {
      setCopiadoImgOk(true);
      setTimeout(() => setCopiadoImgOk(false), 2500);
      setFeedback({
        tipo: 'ok',
        texto: `Imagen de la tabla (${rowsToDraw.length} filas) copiada. Pégala con Ctrl+V directo en WhatsApp, Teams o Correo.`,
      });
    } else {
      // En HTTP sin HTTPS el navegador bloquea copiar PNG al portapapeles -> descarga automática del PNG listo para arrastrar/pegar
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Pendientes_Albaran_${getHoyISO()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({
        tipo: 'ok',
        texto: `Tu navegador bloqueó copiar imagen en HTTP; se descargó la imagen PNG exacta (${rowsToDraw.length} filas) lista para enviar.`,
      });
    }
  };

  // 2. Descargar Excel (.xlsx) con el formato corporativo + identificación de clientes TOP y rango de fechas
  const handleDescargarExcel = async () => {
    if (exportandoExcel || filasTabla.length === 0) return;
    setExportandoExcel(true);
    setFeedback(null);
    try {
      const fDesdeExport = modoPeriodo === 'rango'
        ? rangoFechasNorm.desde
        : (modoPeriodo === 'dia' ? fechaDia : '');
      const fHastaExport = modoPeriodo === 'rango'
        ? rangoFechasNorm.hasta
        : (modoPeriodo === 'dia' ? fechaDia : '');

      const res = await fetch('/api/consolidado/reporte-pendientes-albaran-excel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          subtitulo: descripcionPeriodo,
          fecha_desde: fDesdeExport || null,
          fecha_hasta: fHastaExport || null,
          incluir_columna_top: incluirColumnaTop,
          resaltar_top: resaltarTop,
          filas: filasTabla,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setFeedback({ tipo: 'error', texto: err.detail || 'No se pudo generar el Excel de pendientes por albarán.' });
        return;
      }
      const blob = await res.blob();
      const customName = res.headers.get('X-Filename');
      const fechaSlug = getHoyISO();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = customName || `Pendientes_Albaran_${fechaSlug}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({
        tipo: 'ok',
        texto: `Excel descargado (${descripcionPeriodo} · ${filasTabla.length} pedidos · ${resumenTopTabla.top} Clientes TOP).`,
      });
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de red descargando el Excel.' });
    } finally {
      setExportandoExcel(false);
    }
  };

  // 3. Imprimir / Guardar como PDF
  const handleImprimirPDF = () => {
    if (filasTabla.length === 0) return;
    const win = window.open('', '_blank', 'width=1024,height=720');
    if (!win) {
      setFeedback({ tipo: 'error', texto: 'Permite ventanas emergentes para imprimir o guardar en PDF.' });
      return;
    }
    const tableHtml = buildStyledTableHtml(filasTabla);
    win.document.write(`<!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="utf-8" />
        <title>Pedidos Pendientes por Albarán</title>
        <style>
          body { font-family: Calibri, 'Segoe UI', Arial, sans-serif; margin: 24px; color: #0f172a; }
          h1 { font-size: 16px; margin: 0 0 4px 0; color: #135D7A; }
          p { font-size: 11px; color: #475569; margin: 0 0 14px 0; }
          table { width: 100%; border-collapse: collapse; }
          @media print { th, td { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
        </style>
      </head>
      <body>
        <h1>Pedidos Pendientes por Albarán (${filasTabla.length}) — ${escapeHtml(descripcionPeriodo)}</h1>
        <p>OrderFlow Control Tower · Reportes de Gestión · Clientes TOP: ${resumenTopTabla.top} | Estándar: ${resumenTopTabla.estandar} · Generado el ${escapeHtml(new Date().toLocaleString('es-ES'))}</p>
        ${tableHtml}
      </body>
      </html>`);
    win.document.close();
    setTimeout(() => {
      win.focus();
      win.print();
    }, 250);
  };

  const totalTop6Periodo = Object.values(conteoTop6).reduce((acc, n) => acc + n, 0);

  return (
    <div className="space-y-4">
      {/* Cabecera y botones de exportación */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#135D7A]/15 border border-[#135D7A]/30 text-[#135D7A] dark:text-cyan-300 flex items-center justify-center shrink-0">
            <FileCheck2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-base text-navy dark:text-white leading-tight">
              Tabla de Pedidos Pendientes por Albarán
            </h2>
            <p className="text-xs text-slate-muted dark:text-slate-400 mt-0.5">
              Filtra por día, rango de fechas (Día A → Día B), mes, cantidad exacta (X pedidos) o las 6 empresas TOP, identifica clientes TOP y exporta a Excel, PDF o Correo.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={filasTabla.length === 0}
            onClick={handleCopiarImagenTabla}
            className="px-3.5 py-1.5 rounded-lg bg-[#135D7A] hover:bg-[#0e4a61] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50 transition"
            title="Copia la tabla exacta estilo Excel como imagen PNG (mantiene el azul petróleo y bordes negros al pegar en Teams y WhatsApp)"
          >
            {copiadoImgOk ? <Check className="w-3.5 h-3.5" /> : <ImageIcon className="w-3.5 h-3.5" />}
            <span>{copiadoImgOk ? 'Imagen Copiada' : 'Copiar Imagen (Teams/WA)'}</span>
          </button>

          <button
            type="button"
            disabled={filasTabla.length === 0}
            onClick={handleCopiarTabla}
            className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
            title="Copia las celdas editables (sin CSS suelto) para pegar directo en Excel, Outlook o Gmail"
          >
            {copiadoOk ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-muted" />}
            <span>{copiadoOk ? 'Tabla Copiada' : 'Copiar Tabla (Excel/Correo)'}</span>
          </button>

          <button
            type="button"
            disabled={filasTabla.length === 0}
            onClick={handleImprimirPDF}
            className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
          >
            <Printer className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
            <span>Imprimir / PDF</span>
          </button>

          <button
            type="button"
            disabled={filasTabla.length === 0 || exportandoExcel}
            onClick={handleDescargarExcel}
            className="px-3.5 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50 transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportandoExcel ? 'Generando...' : 'Descargar Excel (.xlsx)'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3 ${
            feedback.tipo === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <span>{feedback.texto}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-[11px] font-bold opacity-75 hover:opacity-100 cursor-pointer">
            Cerrar
          </button>
        </div>
      )}

      {/* Panel de Filtros: Periodo (Día / Mes / Todos) + Cantidad X + TOP 6 Empresas + Buscador manual */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 space-y-3.5">
        {/* Fila 1: Periodo, Cantidad X, Cliente y Orden */}
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted flex items-center gap-1 mb-1">
              <Calendar className="w-3 h-3" />
              <span>Periodo</span>
            </label>
            <div className="inline-flex rounded-lg border border-slate-border dark:border-slate-700 overflow-hidden bg-mist dark:bg-slate-950">
              {[
                { id: 'dia', label: 'Por Día' },
                { id: 'rango', label: 'Rango (Día A → B)' },
                { id: 'mes', label: 'Por Mes' },
                { id: 'todos', label: 'Todos' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setModoPeriodo(opt.id)}
                  className={`px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    modoPeriodo === opt.id
                      ? 'bg-[#135D7A] text-white'
                      : 'text-navy dark:text-slate-300 hover:bg-paper dark:hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {modoPeriodo === 'dia' && (
            <div className="flex items-end gap-1.5">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Día</label>
                <input
                  type="date"
                  value={fechaDia}
                  onChange={(e) => setFechaDia(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => setFechaDia(getHoyISO())}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
              >
                Hoy
              </button>
              <button
                type="button"
                onClick={() => setFechaDia(getAyerISO())}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
              >
                Ayer
              </button>
            </div>
          )}

          {modoPeriodo === 'rango' && (
            <div className="flex flex-wrap items-end gap-1.5">
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Desde (Día A)</label>
                <input
                  type="date"
                  value={fechaDesde}
                  onChange={(e) => setFechaDesde(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Hasta (Día B)</label>
                <input
                  type="date"
                  value={fechaHasta}
                  onChange={(e) => setFechaHasta(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setFechaDesde(getHaceDiasISO(7));
                  setFechaHasta(getHoyISO());
                }}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
              >
                7 días
              </button>
              <button
                type="button"
                onClick={() => {
                  setFechaDesde(getHaceDiasISO(15));
                  setFechaHasta(getHoyISO());
                }}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
              >
                15 días
              </button>
              <button
                type="button"
                onClick={() => {
                  setFechaDesde(getInicioMesISO());
                  setFechaHasta(getHoyISO());
                }}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
              >
                Este mes
              </button>
            </div>
          )}

          {modoPeriodo === 'mes' && (
            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Mes</label>
              <input
                type="month"
                value={fechaMes}
                onChange={(e) => setFechaMes(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
              />
            </div>
          )}

          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted flex items-center gap-1 mb-1">
              <Hash className="w-3 h-3" />
              <span>Cantidad (X pedidos)</span>
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min="1"
                max="500"
                value={cantidadLimite}
                onChange={(e) => setCantidadLimite(e.target.value)}
                placeholder="Todos"
                className="w-24 px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
              />
              {[5, 10, 20, 50].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCantidadLimite(String(n))}
                  className={`px-2 py-1.5 rounded-lg border text-[11px] font-mono font-semibold cursor-pointer transition ${
                    String(cantidadLimite) === String(n)
                      ? 'bg-indigo-brand border-indigo-brand text-white'
                      : 'bg-mist dark:bg-slate-800 border-slate-border dark:border-slate-700 text-navy dark:text-slate-300 hover:border-indigo-brand'
                  }`}
                >
                  {n}
                </button>
              ))}
              {cantidadLimite && (
                <button
                  type="button"
                  onClick={() => setCantidadLimite('')}
                  className="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                >
                  Todos
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Cliente</label>
            <select
              value={clienteFiltro}
              onChange={(e) => setClienteFiltro(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-white"
            >
              <option value="TODOS">Todos</option>
              <option value="CLIENTE_A">CLIENTE_A</option>
              <option value="CLIENTE_B">CLIENTE_B</option>
            </select>
          </div>

          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">Orden</label>
            <select
              value={ordenFecha}
              onChange={(e) => setOrdenFecha(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-white"
            >
              <option value="desc">Más recientes</option>
              <option value="asc">Más antiguos</option>
            </select>
          </div>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={soloDescargados}
              onChange={(e) => setSoloDescargados(e.target.checked)}
              className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
            />
            <span>Solo ya descargados</span>
          </label>
        </div>

        {/* Fila 2: Filtro TOP 6 Empresas (SuperCadena Central, HiperMercado Norte, Mercados Ibéricos, Distribuidora Sur, Grupo Comercial Este, DIA) */}
        <div className="pt-3 border-t border-slate-border/70 dark:border-slate-800 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEmpresasTopSeleccionadas(new Set());
              setSoloTop6((prev) => !prev);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition cursor-pointer ${
              soloTop6 && empresasTopSeleccionadas.size === 0
                ? 'bg-amber-500 border-amber-500 text-white shadow-xs'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 hover:bg-amber-100'
            }`}
          >
            <Star className="w-3.5 h-3.5" />
            <span>TOP 6 Empresas ({totalTop6Periodo})</span>
          </button>

          <span className="text-[11px] text-slate-muted">o elige específicas:</span>

          {EMPRESAS_TOP_6.map((emp) => {
            const active = empresasTopSeleccionadas.has(emp.id);
            const cnt = conteoTop6[emp.id] || 0;
            return (
              <button
                key={emp.id}
                type="button"
                onClick={() => {
                  setSoloTop6(false);
                  toggleEmpresaTop(emp.id);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition cursor-pointer inline-flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#135D7A] border-[#135D7A] text-white'
                    : 'bg-mist dark:bg-slate-800 border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:border-[#135D7A]'
                }`}
              >
                <span>{emp.label}</span>
                <span className={`text-[10px] font-mono tabular-nums px-1 rounded ${active ? 'bg-white/20 text-white' : 'bg-paper dark:bg-slate-900 text-slate-muted'}`}>
                  {cnt}
                </span>
              </button>
            );
          })}

          {(soloTop6 || empresasTopSeleccionadas.size > 0) && (
            <button
              type="button"
              onClick={() => {
                setSoloTop6(false);
                setEmpresasTopSeleccionadas(new Set());
              }}
              className="text-[11px] font-semibold text-rose-ink dark:text-rose-400 hover:underline cursor-pointer ml-1"
            >
              Quitar filtro TOP
            </button>
          )}
        </div>

        {/* Fila 3: Agregar pedidos manualmente */}
        <div className="pt-3 border-t border-slate-border/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[260px] max-w-xl">
            <Search className="w-3.5 h-3.5 text-slate-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={busquedaManual}
              onChange={(e) => setBusquedaManual(e.target.value)}
              placeholder="Añadir pedido manual a la tabla (busca por #pedido, empresa destino, lugar o ajeno)..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
            />
            {resultadosBusqueda.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-30 max-h-56 overflow-y-auto rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl divide-y divide-slate-border/60 dark:divide-slate-800">
                {resultadosBusqueda.map((p) => (
                  <button
                    key={p.pedido}
                    type="button"
                    onClick={() => handleAgregarManual(p)}
                    className="w-full px-3 py-2 text-left hover:bg-indigo-soft/60 dark:hover:bg-blue-950/50 transition flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0 text-xs">
                      <span className="font-mono font-bold text-indigo-brand dark:text-blue-400 mr-2">#{p.pedido}</span>
                      <span className="font-semibold text-navy dark:text-white">{p.nombre_destino || p.lugar_destino || 'Sin destino'}</span>
                      <span className="text-[11px] text-slate-muted ml-2">
                        {p.ajeno ? `· ${p.ajeno}` : ''}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded bg-[#135D7A] text-white text-[10px] font-bold shrink-0">
                      <Plus className="w-3 h-3" /> Añadir
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50/70 dark:bg-amber-950/35 border border-amber-300/80 dark:border-amber-800 text-[11px] font-semibold text-amber-900 dark:text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={resaltarTop}
                onChange={(e) => setResaltarTop(e.target.checked)}
                className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
              />
              <span>Resaltar clientes TOP</span>
            </label>
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-navy dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={incluirColumnaTop}
                onChange={(e) => setIncluirColumnaTop(e.target.checked)}
                className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
              />
              <span>Columna CLIENTE TOP</span>
            </label>
            <span className="font-semibold text-navy dark:text-slate-200 tabular-nums">
              Mostrando <strong className="font-mono text-[#135D7A] dark:text-cyan-400">{resumenTopTabla.total}</strong> pedido{resumenTopTabla.total === 1 ? '' : 's'}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800 text-[11px] font-bold tabular-nums">
              <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
              <span>{resumenTopTabla.top} TOP</span>
            </span>
            <span className="text-[11px] text-slate-muted tabular-nums">
              {resumenTopTabla.estandar} Estándar · {descripcionPeriodo}
            </span>
            {(excludedIds.size > 0 || manualAddedIds.length > 0) && (
              <button
                type="button"
                onClick={handleRestaurarExcluidos}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Restaurar cambios manuales</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Vista Previa Corporativa Exacta (6 columnas oficiales + columna opcional CLIENTE TOP) */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 overflow-hidden">
        {filasTabla.length === 0 ? (
          <div className="py-10 text-center space-y-1.5">
            <FileCheck2 className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-semibold text-navy dark:text-slate-200">
              No hay pedidos pendientes por albarán para este filtro
            </p>
            <p className="text-xs text-slate-muted">
              Cambia el periodo (Día / Rango Día A → B / Mes / Todos), ajusta el filtro TOP 6 o añade pedidos manualmente desde el buscador.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    PEDIDO
                  </th>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    NOMBRE DE LA EMPRESA - DESTINO
                  </th>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    LUGAR - DESTINO
                  </th>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    FECHA DE DESCARGA
                  </th>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    PERIODO DE DESCARGA
                  </th>
                  <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                    AJENO
                  </th>
                  {incluirColumnaTop && (
                    <th className="bg-[#135D7A] text-white font-bold uppercase tracking-wide text-center px-3 py-2 border border-black whitespace-nowrap">
                      CLIENTE TOP
                    </th>
                  )}
                  <th className="bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-semibold text-center px-2 py-2 border border-slate-border dark:border-slate-700 w-16 whitespace-nowrap">
                    Acción
                  </th>
                </tr>
              </thead>
              <tbody>
                {filasVisibles.map((r) => (
                  <tr
                    key={r.pedido}
                    className={`${
                      resaltarTop && r.es_top
                        ? 'bg-amber-50/90 dark:bg-amber-950/30 hover:bg-amber-100/75 dark:hover:bg-amber-950/45'
                        : 'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    } transition`}
                  >
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 font-mono font-semibold text-black dark:text-white whitespace-nowrap">
                      {onSelectPedido ? (
                        <button
                          type="button"
                          onClick={() => onSelectPedido(r.pedido)}
                          className="hover:underline inline-flex items-center gap-1 cursor-pointer"
                          title="Abrir ficha del pedido"
                        >
                          <span>{r.pedido}</span>
                          <ExternalLink className="w-3 h-3 opacity-50" />
                        </button>
                      ) : (
                        r.pedido
                      )}
                    </td>
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 text-black dark:text-slate-100">
                      <div className="inline-flex items-center justify-center gap-1.5 flex-wrap">
                        <span>{r.nombre_empresa_destino}</span>
                        {r.es_top && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500 text-white text-[9px] font-extrabold uppercase tracking-wide">
                            <Star className="w-2.5 h-2.5 fill-white" />
                            <span>TOP</span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 text-black dark:text-slate-100">
                      {r.lugar_destino}
                    </td>
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 font-mono text-black dark:text-slate-100 whitespace-nowrap">
                      {r.fecha_descarga}
                    </td>
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 font-mono text-black dark:text-slate-100 whitespace-nowrap">
                      {r.periodo_descarga}
                    </td>
                    <td className="text-center px-3 py-2 border border-black dark:border-slate-700 font-medium text-black dark:text-slate-100 whitespace-nowrap">
                      {r.ajeno}
                    </td>
                    {incluirColumnaTop && (
                      <td className="text-center px-3 py-2 border border-black dark:border-slate-700 whitespace-nowrap">
                        {r.es_top ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800 text-[10px] font-extrabold">
                            <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                            <span>{r.etiqueta_top}</span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">Estándar</span>
                        )}
                      </td>
                    )}
                    <td className="text-center px-2 py-1.5 border border-slate-border dark:border-slate-700">
                      <button
                        type="button"
                        onClick={() => handleQuitarFila(r.pedido)}
                        className="p-1 rounded text-slate-400 hover:text-rose-ink hover:bg-rose-soft dark:hover:bg-rose-950/40 cursor-pointer transition"
                        title="Quitar de la tabla"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {filasTabla.length > filasVisibles.length && (
              <div className="mt-3 px-3 py-2 rounded-xl bg-mist/70 dark:bg-slate-950 border border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-muted">
                  Vista previa: <strong className="font-mono text-navy dark:text-white">{filasVisibles.length}</strong> de <strong className="font-mono text-navy dark:text-white">{filasTabla.length}</strong> filas (al exportar a Excel, PDF o Copiar se incluyen <strong>todas las {filasTabla.length} filas</strong>).
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE_PREVIEW)}
                    className="px-3 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 font-semibold text-navy dark:text-slate-200 hover:border-[#135D7A] cursor-pointer transition"
                  >
                    Mostrar {Math.min(PAGE_SIZE_PREVIEW, filasTabla.length - filasVisibles.length)} más
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(filasTabla.length)}
                    className="px-3 py-1 rounded-lg bg-[#135D7A] text-white font-semibold hover:bg-[#0e4a61] cursor-pointer transition"
                  >
                    Ver todas ({filasTabla.length})
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
