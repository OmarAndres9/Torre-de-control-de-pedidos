import React, { useState, useMemo, useCallback, useEffect } from 'react';
import {
  FileText,
  Download,
  Printer,
  Copy,
  Check,
  Plus,
  Trash2,
  Search,
  AlertTriangle,
  Sparkles,
  UserCheck,
  RefreshCw,
  ExternalLink,
  Building2,
  ShieldAlert,
  Calendar,
  Star,
} from 'lucide-react';
import { resolverZonaPedido, buscarJefeTrafico } from '../utils/zonas';
import { resolverTransporteYConductor } from '../utils/transporteHelper';
import { extraerHorarioDescarga, extraerHorarioCarga } from '../utils/alertasHorario';
import { esPedidoCerradoOFinalizado } from '../utils/clasificacionPedidos';
import { esDestinoTop, normalizarTexto } from '../utils/contrasteTurnos';
import { resolverFechaOperativa } from '../utils/fechas';
import { copyToClipboard } from '../utils/clipboard';

const EMPRESAS_TOP_6 = [
  { id: 'SUPERCADENA CENTRAL', label: 'SuperCadena Central', regex: /\bSUPERCADENA CENTRAL\b/i },
  { id: 'HIPERMERCADO NORTE', label: 'HiperMercado Norte', regex: /\bHIPERMERCADO NORTE\b/i },
  { id: 'MERCADOS IBERICOS', label: 'Mercados Ibéricos', regex: /\bMERCADOS IBERICOS\b/i },
  { id: 'DISTRIBUIDORA SUR', label: 'Distribuidora Sur', regex: /\bDISTRIBUIDORA SUR\b/i },
  { id: 'ECI', label: 'Grupo Comercial Este', regex: /\b(GRUPO COMERCIAL ESTE|ECI)\b/i },
  { id: 'DIA', label: 'DIA', regex: /\bDIA\b/i },
];

function getHoyISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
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

function extraerFechaIsoPedido(p) {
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
  const texto = normalizarTexto(`${p?.nombre_destino || ''} ${p?.lugar_destino || ''} ${p?.destino || ''}`);
  if (!texto) return null;
  for (const emp of EMPRESAS_TOP_6) {
    if (emp.regex.test(texto)) return emp.id;
  }
  return null;
}

function obtenerEtiquetaEmpresaTop(empId) {
  if (!empId) return null;
  const found = EMPRESAS_TOP_6.find((e) => e.id === empId);
  return found ? found.label.toUpperCase() : String(empId).toUpperCase();
}

const MOTIVOS_ESCALADO = [
  'Conductor no contesta / sin localización en ruta',
  'Retraso o incumplimiento de cita sin alternativa asignada',
  'Incidencia operativa en carga o descarga sin resolución',
  'Falta de asignación / cambio de camión sin confirmar',
  'Rechazo de viaje por conductor sin reemplazo',
  'Albarán / cierre de servicio pendiente sin soporte',
  'Otro motivo operativo escalado a Jefatura de Tráfico',
];

const CANALES_CONTACTO = [
  'WhatsApp + Llamada telefónica',
  'WhatsApp al Jefe de Tráfico',
  'Llamada telefónica (Telefonía IP)',
  'Microsoft Teams + WhatsApp',
  'Correo electrónico + WhatsApp',
];

const NIVELES_IMPACTO = ['Crítico', 'Alto', 'Medio'];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatearFechaHoraActual() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

function extraerHoraActual() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function extraerCitaPedido(p) {
  const desc = extraerHorarioDescarga(p)?.texto;
  const carg = extraerHorarioCarga(p)?.texto;
  const fecha = p?.fecha_descarga_tms || p?.fecha_entrega_drive || p?.fecha_descarga || p?.fecha_base || '';
  const fechaClean = String(fecha || '').slice(0, 10);
  const horaStr = desc || carg || p?.periodo_descarga_tms || p?.hora_entrega_drive || '';
  return [fechaClean, horaStr].filter(Boolean).join(' · ') || 'Según cita pactada';
}

function detectarMotivoInicial(p) {
  const blob = `${p?.observaciones || ''} ${p?.alerta || ''} ${p?.comentario || ''} ${p?.comentario_final || ''}`.toLowerCase();
  if (blob.includes('rechaz')) return MOTIVOS_ESCALADO[4];
  if (blob.includes('albaran') || blob.includes('albarán')) return MOTIVOS_ESCALADO[5];
  if (blob.includes('retras') || blob.includes('demora') || blob.includes('tarde')) return MOTIVOS_ESCALADO[1];
  if (blob.includes('no contesta') || blob.includes('sin ubic') || blob.includes('sin localizar')) return MOTIVOS_ESCALADO[0];
  if (blob.includes('sin asignar') || blob.includes('sin mat') || blob.includes('cambio de cam')) return MOTIVOS_ESCALADO[3];
  return MOTIVOS_ESCALADO[2];
}

function extraerHoraDeObservaciones(p) {
  const obs = String(p?.observaciones || p?.comentario || '');
  const matches = obs.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
  if (matches && matches.length > 0) return matches[matches.length - 1];
  return extraerHoraActual();
}

function redactarExplicacionCaso(caso) {
  const ped = caso.pedido || 'S/N';
  const cli = caso.cliente || 'CLIENTE_A';
  const zona = caso.zona || 'Zona asignada';
  const jefe = caso.jefe_trafico || `Jefe de Tráfico (${zona})`;
  const destino = caso.destino || 'destino asignado';
  const cita = caso.cita || 'cita programada';
  const canal = (caso.canal_contacto || 'WhatsApp y llamada telefónica').toLowerCase();
  const hora = caso.hora_contacto || 'el turno operativo';
  const motivo = (caso.motivo || 'incidencia operativa sin resolución').toLowerCase();

  return (
    `Se contactó oportunamente al Jefe de Tráfico responsable (${jefe} · Zona ${zona}) vía ${canal} a las ${hora} ` +
    `para escalar el pedido #${ped} (${cli}, destino ${destino}, cita ${cita}) debido a: ${motivo}. ` +
    `Pese a los intentos de seguimiento realizados por el equipo de control, no se recibió respuesta ni solución operativa ` +
    `por parte de Jefatura de Tráfico, quedando el servicio expuesto a incumplimiento de ventana horaria / SLA.`
  );
}

function construirCasoDesdePedido(p, jefesTrafico = [], transportistasAjenos = []) {
  const zona = resolverZonaPedido(p) || 'Centro';
  const jefeObj = buscarJefeTrafico(zona, jefesTrafico);
  const infoTte = resolverTransporteYConductor(p, transportistasAjenos);
  const motivo = detectarMotivoInicial(p);
  const horaContacto = extraerHoraDeObservaciones(p);
  const alertaLow = `${p?.alerta || ''} ${p?.observaciones || ''}`.toLowerCase();
  const impacto = (alertaLow.includes('rechaz') || alertaLow.includes('urgente') || alertaLow.includes('retraso'))
    ? 'Crítico'
    : 'Alto';

  const fechaIso = extraerFechaIsoPedido(p);
  const empTop = detectarEmpresaTop6(p);
  const esTop = Boolean(empTop) || esDestinoTop(`${p?.nombre_destino || ''} ${p?.lugar_destino || ''}`);
  const etiquetaTop = empTop ? `TOP (${obtenerEtiquetaEmpresaTop(empTop)})` : (esTop ? 'TOP' : 'Estándar');

  const base = {
    pedido: String(p.pedido || ''),
    referencia: String(p.referencia || p.numero_transporte || '—'),
    cliente: String(p.cliente || 'CLIENTE_A'),
    zona,
    jefe_trafico: jefeObj?.nombre || `Jefe de Tráfico ${zona}`,
    jefe_telefono: jefeObj?.telefono || '—',
    origen: String(p.lugar_origen || p.cargador || 'Origen asignado'),
    destino: String(p.nombre_destino || p.lugar_destino || 'Destino asignado'),
    cita: extraerCitaPedido(p),
    fecha_iso: fechaIso,
    es_top: esTop,
    empresa_top: empTop,
    etiqueta_top: etiquetaTop,
    transporte: String(infoTte?.empresa || p.ajeno || p.transportista || 'Sin asignar'),
    remolque: String(p.remolque || p.matricula || p.matricula_tms || '—'),
    telefono_conductor: String(infoTte?.telefono || p.telefono || '—'),
    estado: String(p.estado_pedido || p.estado || 'En seguimiento'),
    gestor: String(p.responsable || p.gestor || '—').split('@')[0],
    canal_contacto: CANALES_CONTACTO[0],
    hora_contacto: horaContacto,
    motivo,
    impacto,
    observaciones: String(p.observaciones || p.comentario || '').trim(),
    explicacion: '',
  };
  base.explicacion = redactarExplicacionCaso(base);
  return base;
}

export function esPedidoCandidatoEscaladoJefe(p) {
  if (!p || !p.pedido) return false;
  const blob = [
    p.observaciones,
    p.alerta,
    p.comentario,
    p.comentario_final,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Mención directa de escalado a Jefe de Tráfico
  if (
    blob.includes('jefe de trafico') ||
    blob.includes('jefe de tráfico') ||
    blob.includes('jefatura de trafico') ||
    blob.includes('jefatura de tráfico') ||
    blob.includes('escalado a jefe') ||
    blob.includes('escalado a trafico') ||
    blob.includes('escalado a tráfico')
  ) {
    return true;
  }

  // Pedidos abiertos con alerta crítica activa o sin respuesta
  if (!esPedidoCerradoOFinalizado(p)) {
    if (
      Boolean(p.alerta2) &&
      (blob.includes('sin respuesta') || blob.includes('no contesta') || blob.includes('revisar') || blob.includes('rechaz'))
    ) {
      return true;
    }
  }
  return false;
}

export default function ReporteEscaladosJefeTrafico({
  allPedidos = [],
  jefesTrafico = [],
  transportistasAjenos = [],
  session,
  gestorIniciales = 'OP',
  onSelectPedido = null,
}) {
  const token = session?.access_token || '';
  const autorDefault = useMemo(() => {
    const email = session?.user?.email || '';
    const nombre = session?.user?.nombre || session?.user?.full_name || (email ? email.split('@')[0] : 'Equipo de Seguimiento');
    return `${nombre} (${gestorIniciales})`;
  }, [session, gestorIniciales]);

  const [titulo, setTitulo] = useState('Informe de Gestión — Pedidos Escalados a Jefatura de Tráfico sin Respuesta');
  const [fechaReporte, setFechaReporte] = useState(() => formatearFechaHoraActual());
  const [elaboradoPor, setElaboradoPor] = useState(autorDefault);
  const [introEditadaManual, setIntroEditadaManual] = useState(false);
  const [introduccion, setIntroduccion] = useState('');
  const [conclusiones, setConclusiones] = useState(
    'Se solicita a Dirección y Coordinación de Operaciones reforzar los tiempos de respuesta y el protocolo de escalado con las Jefaturas de Tráfico responsables, garantizando alternativas oportunas (reasignación de flota, gestión de nueva cita o confirmación directa al cliente) para proteger el cumplimiento de SLA y evitar penalizaciones.'
  );

  const [casos, setCasos] = useState([]);
  const [inicializado, setInicializado] = useState(false);
  const [fechaDesde, setFechaDesde] = useState('');
  const [fechaHasta, setFechaHasta] = useState('');
  const [soloTop6, setSoloTop6] = useState(false);
  const [busquedaAgregar, setBusquedaAgregar] = useState('');
  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [copiadoOk, setCopiadoOk] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setElaboradoPor((prev) => (prev ? prev : autorDefault));
  }, [autorDefault]);

  const rangoFechasNorm = useMemo(() => {
    const a = String(fechaDesde || '').trim();
    const b = String(fechaHasta || '').trim();
    if (a && b && a > b) return { desde: b, hasta: a };
    return { desde: a, hasta: b };
  }, [fechaDesde, fechaHasta]);

  const descripcionRango = useMemo(() => {
    if (rangoFechasNorm.desde && rangoFechasNorm.hasta) {
      return `Del ${formatearFechaDDMMYYYY(rangoFechasNorm.desde)} al ${formatearFechaDDMMYYYY(rangoFechasNorm.hasta)}`;
    }
    if (rangoFechasNorm.desde) return `Desde ${formatearFechaDDMMYYYY(rangoFechasNorm.desde)}`;
    if (rangoFechasNorm.hasta) return `Hasta ${formatearFechaDDMMYYYY(rangoFechasNorm.hasta)}`;
    return 'Todas las fechas';
  }, [rangoFechasNorm]);

  // Pre-indexar candidatos escalados UNA sola vez cuando cambia allPedidos (evita re-escanear miles de pedidos en cada cambio de fecha)
  const candidatosBaseIndexados = useMemo(() => {
    const list = [];
    for (const p of (allPedidos || [])) {
      if (!esPedidoCandidatoEscaladoJefe(p)) continue;
      const empTop = detectarEmpresaTop6(p);
      const esTop = Boolean(empTop) || esDestinoTop(`${p?.nombre_destino || ''} ${p?.lugar_destino || ''}`);
      list.push({
        pedidoObj: p,
        fecha_iso: extraerFechaIsoPedido(p),
        es_top: esTop,
      });
    }
    return list;
  }, [allPedidos]);

  const candidatosAuto = useMemo(() => {
    const out = [];
    for (const item of candidatosBaseIndexados) {
      if (rangoFechasNorm.desde || rangoFechasNorm.hasta) {
        if (!item.fecha_iso) continue;
        if (rangoFechasNorm.desde && item.fecha_iso < rangoFechasNorm.desde) continue;
        if (rangoFechasNorm.hasta && item.fecha_iso > rangoFechasNorm.hasta) continue;
      }
      if (soloTop6 && !item.es_top) continue;
      out.push(item.pedidoObj);
      if (out.length >= 60) break;
    }
    return out;
  }, [candidatosBaseIndexados, rangoFechasNorm, soloTop6]);

  // Pre-cargar candidatos auto-detectados la primera vez que llegan pedidos
  useEffect(() => {
    if (inicializado || !allPedidos || allPedidos.length === 0) return;
    setInicializado(true);
    if (candidatosAuto.length > 0) {
      setCasos(candidatosAuto.map((p) => construirCasoDesdePedido(p, jefesTrafico, transportistasAjenos)));
    }
  }, [inicializado, allPedidos, candidatosAuto, jefesTrafico, transportistasAjenos]);

  // Casos visibles / exportables aplicando rango de fechas (Día A → Día B) y filtro TOP 6
  const casosVisibles = useMemo(() => {
    return casos.filter((c) => {
      if (rangoFechasNorm.desde || rangoFechasNorm.hasta) {
        const fIso = String(c.fecha_iso || '').trim();
        if (!fIso) return false;
        if (rangoFechasNorm.desde && fIso < rangoFechasNorm.desde) return false;
        if (rangoFechasNorm.hasta && fIso > rangoFechasNorm.hasta) return false;
      }
      if (soloTop6 && !c.es_top) return false;
      return true;
    });
  }, [casos, rangoFechasNorm, soloTop6]);

  // Auto-redactar introducción ejecutiva mientras el usuario no la haya editado manualmente
  useEffect(() => {
    if (introEditadaManual) return;
    const total = casosVisibles.length;
    const totalTop = casosVisibles.filter((c) => c.es_top).length;
    const zonas = Array.from(new Set(casosVisibles.map((c) => c.zona).filter(Boolean)));
    const clientes = Array.from(new Set(casosVisibles.map((c) => c.cliente).filter(Boolean)));
    const periodoTxt = (rangoFechasNorm.desde || rangoFechasNorm.hasta) ? ` durante el periodo ${descripcionRango}` : '';
    const topTxt = totalTop > 0 ? `, incluyendo ${totalTop} correspondiente${totalTop === 1 ? '' : 's'} a clientes TOP` : '';
    if (total === 0) {
      setIntroduccion(
        'El presente informe consolida los pedidos operativos escalados a Jefatura de Tráfico que no obtuvieron respuesta ni solución oportuna por parte del responsable de zona. Agrega pedidos desde el buscador, ajusta el rango de fechas o usa "Auto-detectar" para completar el detalle.'
      );
      return;
    }
    setIntroduccion(
      `El presente informe de gestión documenta ${total} pedido${total === 1 ? '' : 's'} operativo${total === 1 ? '' : 's'}${periodoTxt}${topTxt} ` +
      `(${clientes.join(', ') || 'CLIENTE_A'} · Zona${zonas.length === 1 ? '' : 's'}: ${zonas.join(', ') || 'N/D'}) ` +
      `que requirieron escalamiento formal hacia Jefatura de Tráfico por incidencias críticas de seguimiento. ` +
      `En todos los casos relacionados se realizaron contactos oportunos por los canales establecidos sin obtener respuesta ni solución efectiva por parte de los Jefes de Tráfico responsables, afectando la continuidad operativa y el control de cumplimiento horario.`
    );
  }, [casosVisibles, introEditadaManual, rangoFechasNorm, descripcionRango]);

  const idsIncluidos = useMemo(() => new Set(casos.map((c) => String(c.pedido))), [casos]);

  const resultadosBusqueda = useMemo(() => {
    const q = busquedaAgregar.trim().toLowerCase();
    if (!q || q.length < 2) return [];
    const matches = [];
    for (const p of (allPedidos || [])) {
      const pid = String(p.pedido || '');
      if (!pid || idsIncluidos.has(pid)) continue;
      const hay = [
        pid,
        p.referencia,
        p.nombre_destino,
        p.lugar_destino,
        p.remolque,
        p.matricula,
        p.ajeno,
        p.cliente,
        p.zona,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (hay.includes(q)) {
        matches.push(p);
        if (matches.length >= 8) break;
      }
    }
    return matches;
  }, [busquedaAgregar, allPedidos, idsIncluidos]);

  const handleAgregarPedido = useCallback((p) => {
    if (!p?.pedido) return;
    const pid = String(p.pedido);
    setCasos((prev) => {
      if (prev.some((c) => String(c.pedido) === pid)) return prev;
      return [construirCasoDesdePedido(p, jefesTrafico, transportistasAjenos), ...prev];
    });
    setBusquedaAgregar('');
    setFeedback({ tipo: 'ok', texto: `Pedido #${pid} agregado al informe con explicación auto-redactada.` });
  }, [jefesTrafico, transportistasAjenos]);

  const handleAutoDetectar = useCallback(() => {
    if (candidatosAuto.length === 0) {
      setFeedback({
        tipo: 'info',
        texto: 'No se detectaron pedidos con mención automática de "Jefe de Tráfico" o alertas sin respuesta. Puedes agregar cualquier pedido manualmente desde el buscador.',
      });
      return;
    }
    let agregados = 0;
    setCasos((prev) => {
      const existing = new Set(prev.map((c) => String(c.pedido)));
      const nuevos = [];
      for (const p of candidatosAuto) {
        if (!existing.has(String(p.pedido))) {
          nuevos.push(construirCasoDesdePedido(p, jefesTrafico, transportistasAjenos));
          agregados += 1;
        }
      }
      return [...nuevos, ...prev];
    });
    setFeedback({
      tipo: 'ok',
      texto: agregados > 0
        ? `Se incorporaron ${agregados} pedido${agregados === 1 ? '' : 's'} escalado${agregados === 1 ? '' : 's'} detectado${agregados === 1 ? '' : 's'} automáticamente.`
        : 'Todos los pedidos escalados detectados ya estaban incluidos en el informe.',
    });
  }, [candidatosAuto, jefesTrafico, transportistasAjenos]);

  const handleUpdateCaso = useCallback((pedidoId, patch, regenerarTexto = false) => {
    setCasos((prev) =>
      prev.map((c) => {
        if (String(c.pedido) !== String(pedidoId)) return c;
        const next = { ...c, ...patch };
        if (regenerarTexto) {
          next.explicacion = redactarExplicacionCaso(next);
        }
        return next;
      })
    );
  }, []);

  const handleQuitarCaso = useCallback((pedidoId) => {
    setCasos((prev) => prev.filter((c) => String(c.pedido) !== String(pedidoId)));
  }, []);

  // KPIs en vivo sobre los casos visibles del rango/filtro activo
  const resumenKPI = useMemo(() => {
    const porJefe = new Map();
    let criticosAltos = 0;
    let clientesTopCount = 0;
    const clientesSet = new Set();
    for (const c of casosVisibles) {
      const k = `${c.jefe_trafico || 'Sin asignar'} (${c.zona || 'Sin zona'})`;
      porJefe.set(k, (porJefe.get(k) || 0) + 1);
      if (c.impacto === 'Crítico' || c.impacto === 'Alto') criticosAltos += 1;
      if (c.es_top) clientesTopCount += 1;
      if (c.cliente) clientesSet.add(c.cliente);
    }
    return {
      total: casosVisibles.length,
      criticosAltos,
      clientesTopCount,
      jefesCount: porJefe.size,
      clientesCount: clientesSet.size,
      porJefeLista: Array.from(porJefe.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [casosVisibles]);

  // 1. Descargar Excel Corporativo (.xlsx)
  const handleDescargarExcel = async () => {
    if (exportandoExcel || casosVisibles.length === 0) return;
    setExportandoExcel(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/consolidado/reporte-escalados-excel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          titulo,
          elaborado_por: elaboradoPor,
          fecha_reporte: fechaReporte,
          fecha_desde: rangoFechasNorm.desde || null,
          fecha_hasta: rangoFechasNorm.hasta || null,
          rango_fechas: descripcionRango,
          introduccion,
          conclusiones,
          casos: casosVisibles,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setFeedback({ tipo: 'error', texto: err.detail || 'No se pudo generar el reporte Excel.' });
        return;
      }
      const blob = await res.blob();
      const customName = res.headers.get('X-Filename');
      const fechaSlug = new Date().toISOString().slice(0, 10);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = customName || `Reporte_Gestion_Escalados_Jefe_Trafico_${fechaSlug}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({
        tipo: 'ok',
        texto: `Reporte de Gestión en Excel descargado (${descripcionRango} · ${casosVisibles.length} pedidos · ${resumenKPI.clientesTopCount} Clientes TOP).`,
      });
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de red generando el archivo Excel.' });
    } finally {
      setExportandoExcel(false);
    }
  };

  // 2. Copiar informe formateado para Outlook / Teams
  const handleCopiarTexto = async () => {
    if (casosVisibles.length === 0) return;
    const desgloseJefes = resumenKPI.porJefeLista
      .map(([j, n]) => `  - ${j}: ${n} pedido${n === 1 ? '' : 's'}`)
      .join('\n');
    const detalleCasos = casosVisibles
      .map((c, i) => {
        const topBadge = c.es_top ? ` | ⭐ ${c.etiqueta_top || 'CLIENTE TOP'}` : '';
        return (
          `${i + 1}. PEDIDO #${c.pedido} (Ref: ${c.referencia}) | ${c.cliente} · Zona ${c.zona}${topBadge} | Impacto: ${c.impacto.toUpperCase()}\n` +
          `   • Ruta / Cita: ${c.origen} -> ${c.destino} (${c.cita})\n` +
          `   • Transporte / Remolque: ${c.transporte} / ${c.remolque} (Tel. conductor: ${c.telefono_conductor})\n` +
          `   • Jefe de Tráfico escalado: ${c.jefe_trafico} (${c.jefe_telefono})\n` +
          `   • Contacto realizado: ${c.canal_contacto} a las ${c.hora_contacto} | Motivo: ${c.motivo}\n` +
          `   • Explicación: ${c.explicacion}`
        );
      })
      .join('\n\n');

    const textoCompleto = [
      `${titulo.toUpperCase()}`,
      `Fecha: ${fechaReporte} | Periodo: ${descripcionRango} | Elaborado por: ${elaboradoPor}`,
      `Total pedidos escalados: ${casosVisibles.length} | Clientes TOP: ${resumenKPI.clientesTopCount} | Crítico/Alto: ${resumenKPI.criticosAltos}`,
      '',
      '1. RESUMEN EJECUTIVO',
      introduccion,
      '',
      '2. DESGLOSE POR JEFATURA DE TRÁFICO',
      desgloseJefes,
      '',
      '3. DETALLE DE PEDIDOS ESCALADOS SIN SOLUCIÓN',
      detalleCasos,
      '',
      '4. CONCLUSIONES Y SOLICITUD',
      conclusiones,
    ].join('\n');

    await copyToClipboard(textoCompleto);
    setCopiadoOk(true);
    setTimeout(() => setCopiadoOk(false), 2500);
    setFeedback({ tipo: 'ok', texto: 'Informe copiado al portapapeles listo para pegar en Correo o Teams.' });
  };

  // 3. Imprimir / Guardar como PDF corporativo
  const handleImprimirPDF = () => {
    if (casosVisibles.length === 0) return;
    const win = window.open('', '_blank', 'width=1024,height=768');
    if (!win) {
      setFeedback({ tipo: 'error', texto: 'Tu navegador bloqueó la ventana emergente. Permite pop-ups para imprimir/PDF.' });
      return;
    }

    const jefesRowsHtml = resumenKPI.porJefeLista
      .map(([j, n]) => `<tr><td>${escapeHtml(j)}</td><td style="text-align:center;font-weight:700">${n}</td></tr>`)
      .join('');

    const casosHtml = casosVisibles
      .map((c, idx) => {
        const badgeColor = c.impacto === 'Crítico'
          ? 'background:#fee2e2;color:#991b1b;border:1px solid #fecaca;'
          : c.impacto === 'Alto'
            ? 'background:#fef3c7;color:#92400e;border:1px solid #fde68a;'
            : 'background:#e0f2fe;color:#075985;border:1px solid #bae6fd;';
        const topBadgeHtml = c.es_top
          ? `<span class="badge" style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;margin-left:6px;">★ ${escapeHtml(c.etiqueta_top || 'CLIENTE TOP')}</span>`
          : '';
        return `
          <div class="caso" style="${c.es_top ? 'border-color:#f59e0b;background:#fffbeb;' : ''}">
            <div class="caso-head">
              <div>
                <strong>${idx + 1}. Pedido #${escapeHtml(c.pedido)}</strong>
                ${topBadgeHtml}
                <span class="muted"> · Ref: ${escapeHtml(c.referencia)} · ${escapeHtml(c.cliente)} · Zona ${escapeHtml(c.zona)}</span>
              </div>
              <span class="badge" style="${badgeColor}">Impacto ${escapeHtml(c.impacto)}</span>
            </div>
            <div class="grid">
              <div><span class="lbl">Jefe de Tráfico:</span> ${escapeHtml(c.jefe_trafico)} (${escapeHtml(c.jefe_telefono)})</div>
              <div><span class="lbl">Contacto:</span> ${escapeHtml(c.canal_contacto)} · ${escapeHtml(c.hora_contacto)}</div>
              <div><span class="lbl">Ruta:</span> ${escapeHtml(c.origen)} &rarr; ${escapeHtml(c.destino)}</div>
              <div><span class="lbl">Fecha / Cita:</span> ${escapeHtml(c.cita)}</div>
              <div><span class="lbl">Transporte / Remolque:</span> ${escapeHtml(c.transporte)} · ${escapeHtml(c.remolque)}</div>
              <div><span class="lbl">Estado / Gestor:</span> ${escapeHtml(c.estado)} · ${escapeHtml(c.gestor)}</div>
            </div>
            <div class="motivo"><span class="lbl">Motivo del escalado:</span> ${escapeHtml(c.motivo)}</div>
            <div class="explicacion">${escapeHtml(c.explicacion)}</div>
          </div>
        `;
      })
      .join('');

    win.document.write(`<!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="utf-8" />
        <title>${escapeHtml(titulo)}</title>
        <style>
          body { font-family: 'Segoe UI', Calibri, Arial, sans-serif; color: #0f172a; margin: 28px; font-size: 12px; line-height: 1.45; }
          .banner { background: #1e3a8a; color: #fff; padding: 18px 22px; border-radius: 10px; margin-bottom: 18px; }
          .banner h1 { margin: 0 0 4px 0; font-size: 18px; }
          .banner .sub { font-size: 11px; color: #dbeafe; }
          .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-bottom: 16px; }
          .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
          .kpi .num { font-size: 20px; font-weight: 800; color: #1e3a8a; }
          .kpi .lbl { font-size: 10px; text-transform: uppercase; color: #475569; font-weight: 700; }
          h2 { font-size: 13px; color: #1e3a8a; border-bottom: 2px solid #e2e8f0; padding-bottom: 4px; margin: 16px 0 8px; text-transform: uppercase; letter-spacing: 0.4px; }
          .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; white-space: pre-line; }
          table { width: 100%; border-collapse: collapse; margin-top: 6px; }
          th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }
          th { background: #1e293b; color: #fff; font-size: 11px; }
          .caso { border: 1px solid #cbd5e1; border-radius: 8px; padding: 11px 13px; margin-bottom: 10px; page-break-inside: avoid; }
          .caso-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
          .badge { font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
          .muted { color: #475569; font-size: 11px; }
          .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 14px; font-size: 11px; margin-bottom: 6px; }
          .lbl { font-weight: 700; color: #334155; }
          .motivo { font-size: 11px; margin-bottom: 6px; }
          .explicacion { background: #f8fafc; border-left: 3px solid #1e3a8a; padding: 8px 10px; font-size: 11.5px; white-space: pre-line; }
          @media print { body { margin: 14px; } .banner, .caso, .badge { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
        </style>
      </head>
      <body>
        <div class="banner">
          <h1>${escapeHtml(titulo)}</h1>
          <div class="sub">OrderFlow Control Tower · Reportes de Gestión · Periodo: ${escapeHtml(descripcionRango)} · Fecha: ${escapeHtml(fechaReporte)} · Elaborado por: ${escapeHtml(elaboradoPor)}</div>
        </div>
        <div class="kpis">
          <div class="kpi"><div class="lbl">Pedidos Escalados</div><div class="num">${resumenKPI.total}</div></div>
          <div class="kpi" style="border-color:#f59e0b;background:#fffbeb;"><div class="lbl" style="color:#92400e;">Clientes TOP (6)</div><div class="num" style="color:#b45309;">${resumenKPI.clientesTopCount}</div></div>
          <div class="kpi"><div class="lbl">Impacto Crítico / Alto</div><div class="num">${resumenKPI.criticosAltos}</div></div>
          <div class="kpi"><div class="lbl">Jefaturas Involucradas</div><div class="num">${resumenKPI.jefesCount}</div></div>
          <div class="kpi"><div class="lbl">Clientes Afectados</div><div class="num">${resumenKPI.clientesCount}</div></div>
        </div>
        <h2>1. Contexto y Resumen Ejecutivo</h2>
        <div class="box">${escapeHtml(introduccion)}</div>
        <h2>2. Desglose por Jefatura de Tráfico</h2>
        <table><thead><tr><th>Jefe de Tráfico / Zona</th><th style="width:140px;text-align:center">Pedidos Escalados</th></tr></thead><tbody>${jefesRowsHtml}</tbody></table>
        <h2>3. Detalle de Pedidos Escalados sin Respuesta (${casosVisibles.length})</h2>
        ${casosHtml}
        <h2>4. Conclusiones y Solicitud de Acción</h2>
        <div class="box">${escapeHtml(conclusiones)}</div>
      </body>
      </html>`);
    win.document.close();
    setTimeout(() => {
      win.focus();
      win.print();
    }, 250);
  };

  return (
    <div className="space-y-4">
      {/* Barra superior de acciones del generador */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-rose-soft dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 text-rose-ink dark:text-rose-300 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-bold text-base text-navy dark:text-white leading-tight">
              Generador de Informe · Escalados a Jefe de Tráfico sin Respuesta
            </h2>
            <p className="text-xs text-slate-muted dark:text-slate-400 mt-0.5">
              Documenta los pedidos escalados que no obtuvieron solución, con datos reales del viaje, explicación ejecutiva editable y exportación a Excel, PDF o Correo/Teams.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleAutoDetectar}
            className="px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-800 hover:bg-indigo-soft/70 dark:hover:bg-slate-700 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-100 inline-flex items-center gap-1.5 cursor-pointer transition"
            title="Detecta automáticamente pedidos con mención de Jefe de Tráfico o alertas sin respuesta"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
            <span>Auto-detectar ({candidatosAuto.length})</span>
          </button>

          <button
            type="button"
            disabled={casosVisibles.length === 0}
            onClick={handleCopiarTexto}
            className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
          >
            {copiadoOk ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-muted" />}
            <span>{copiadoOk ? 'Copiado' : 'Copiar Correo/Teams'}</span>
          </button>

          <button
            type="button"
            disabled={casosVisibles.length === 0}
            onClick={handleImprimirPDF}
            className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition"
          >
            <Printer className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
            <span>Imprimir / PDF</span>
          </button>

          <button
            type="button"
            disabled={casosVisibles.length === 0 || exportandoExcel}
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
              : feedback.tipo === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                : 'bg-indigo-soft/70 dark:bg-blue-950/45 border-blue-200 dark:border-blue-800 text-navy dark:text-blue-200'
          }`}
        >
          <span>{feedback.texto}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-[11px] font-bold opacity-75 hover:opacity-100 cursor-pointer">
            Cerrar
          </button>
        </div>
      )}

      {/* Barra de filtro por rango de fechas (Día A → Día B) y Clientes TOP */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted flex items-center gap-1 mb-1">
              <Calendar className="w-3 h-3" />
              <span>Desde (Día A)</span>
            </label>
            <input
              type="date"
              value={fechaDesde}
              onChange={(e) => setFechaDesde(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block mb-1">
              Hasta (Día B)
            </label>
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
              const hoy = getHoyISO();
              setFechaDesde(hoy);
              setFechaHasta(hoy);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
          >
            Hoy
          </button>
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
              setFechaDesde(getInicioMesISO());
              setFechaHasta(getHoyISO());
            }}
            className="px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer"
          >
            Este mes
          </button>
          {(fechaDesde || fechaHasta) && (
            <button
              type="button"
              onClick={() => {
                setFechaDesde('');
                setFechaHasta('');
              }}
              className="px-2 py-1.5 text-xs font-semibold text-rose-ink dark:text-rose-400 hover:underline cursor-pointer"
            >
              Todas las fechas
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSoloTop6((prev) => !prev)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 border transition cursor-pointer ${
              soloTop6
                ? 'bg-amber-500 border-amber-500 text-white shadow-xs'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 hover:bg-amber-100'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${soloTop6 ? 'fill-white' : 'fill-amber-500 text-amber-500'}`} />
            <span>Solo Clientes TOP (6)</span>
          </button>
          <span className="text-[11px] font-medium text-slate-muted">
            Periodo: <strong className="text-navy dark:text-slate-200">{descripcionRango}</strong>
          </span>
        </div>
      </div>

      {/* 5 KPIs ejecutivos */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-muted">Pedidos en el Informe</div>
          <div className="mt-1 text-2xl font-black font-mono text-navy dark:text-white tabular-nums">{resumenKPI.total}</div>
          <div className="text-[11px] text-slate-muted">Sin solución de Jefatura</div>
        </div>
        <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-800/70 rounded-xl p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300 flex items-center gap-1">
            <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
            <span>Clientes TOP (6)</span>
          </div>
          <div className="mt-1 text-2xl font-black font-mono text-amber-700 dark:text-amber-300 tabular-nums">{resumenKPI.clientesTopCount}</div>
          <div className="text-[11px] text-amber-800/80 dark:text-amber-300/80">SuperCadena Central, HiperMercado Norte, Distribuidora Sur...</div>
        </div>
        <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-muted">Impacto Crítico / Alto</div>
          <div className="mt-1 text-2xl font-black font-mono text-rose-ink dark:text-rose-400 tabular-nums">{resumenKPI.criticosAltos}</div>
          <div className="text-[11px] text-slate-muted">Riesgo directo de SLA</div>
        </div>
        <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-muted">Jefaturas Involucradas</div>
          <div className="mt-1 text-2xl font-black font-mono text-indigo-brand dark:text-blue-400 tabular-nums">{resumenKPI.jefesCount}</div>
          <div className="text-[11px] text-slate-muted truncate">
            {resumenKPI.porJefeLista[0] ? `Mayor foco: ${resumenKPI.porJefeLista[0][0]}` : 'Sin casos cargados'}
          </div>
        </div>
        <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-muted">Clientes Afectados</div>
          <div className="mt-1 text-2xl font-black font-mono text-navy dark:text-white tabular-nums">{resumenKPI.clientesCount}</div>
          <div className="text-[11px] text-slate-muted">Cuentas con escalamiento</div>
        </div>
      </div>

      {/* Configuración ejecutiva del informe + Buscador para agregar pedidos */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Columna Izquierda: Cabecera del Informe y Redacción Ejecutiva */}
        <div className="lg:col-span-7 bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center gap-2 border-b border-slate-border/70 dark:border-slate-800 pb-2">
            <FileText className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-navy dark:text-slate-200">
              Encabezado y Redacción Ejecutiva del Informe
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="sm:col-span-3">
              <label className="text-[11px] font-semibold text-slate-muted block mb-1">Título del Informe</label>
              <input
                type="text"
                value={titulo}
                onChange={(e) => setTitulo(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-muted block mb-1">Fecha / Corte</label>
              <input
                type="text"
                value={fechaReporte}
                onChange={(e) => setFechaReporte(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[11px] font-semibold text-slate-muted block mb-1">Elaborado por</label>
              <input
                type="text"
                value={elaboradoPor}
                onChange={(e) => setElaboradoPor(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-semibold text-slate-muted">Contexto / Resumen Ejecutivo</label>
              {introEditadaManual && (
                <button
                  type="button"
                  onClick={() => setIntroEditadaManual(false)}
                  className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Restaurar texto automático
                </button>
              )}
            </div>
            <textarea
              rows={3}
              value={introduccion}
              onChange={(e) => {
                setIntroEditadaManual(true);
                setIntroduccion(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white leading-relaxed focus:border-indigo-brand focus:outline-none"
            />
          </div>

          <div>
            <label className="text-[11px] font-semibold text-slate-muted block mb-1">Conclusiones y Solicitud a Dirección / Jefatura</label>
            <textarea
              rows={2}
              value={conclusiones}
              onChange={(e) => setConclusiones(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white leading-relaxed focus:border-indigo-brand focus:outline-none"
            />
          </div>
        </div>

        {/* Columna Derecha: Buscador rápido para añadir pedidos + Desglose por Jefe */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2 border-b border-slate-border/70 dark:border-slate-800 pb-2">
              <Plus className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-navy dark:text-slate-200">
                Agregar Pedidos al Informe
              </h3>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={busquedaAgregar}
                onChange={(e) => setBusquedaAgregar(e.target.value)}
                placeholder="Buscar por #pedido, destino, remolque, zona o transportista..."
                className="w-full pl-8 pr-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
              />
            </div>

            {resultadosBusqueda.length > 0 ? (
              <div className="max-h-52 overflow-y-auto divide-y divide-slate-border/60 dark:divide-slate-800 rounded-xl border border-slate-border dark:border-slate-800 bg-mist/40 dark:bg-slate-950/60">
                {resultadosBusqueda.map((p) => {
                  const z = resolverZonaPedido(p) || 'Centro';
                  const j = buscarJefeTrafico(z, jefesTrafico);
                  return (
                    <button
                      key={p.pedido}
                      type="button"
                      onClick={() => handleAgregarPedido(p)}
                      className="w-full px-3 py-2 text-left hover:bg-indigo-soft/60 dark:hover:bg-blue-950/50 transition flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs">
                          <span className="font-mono font-bold text-indigo-brand dark:text-blue-400">#{p.pedido}</span>
                          <span className="font-semibold text-navy dark:text-slate-100 truncate">
                            {p.nombre_destino || p.lugar_destino || 'Sin destino'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-muted truncate">
                          {p.cliente || 'CLIENTE_A'} · Zona {z}{j?.nombre ? ` (${j.nombre})` : ''} · {p.remolque || p.ajeno || 'Sin transporte'}
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-indigo-brand text-white text-[10px] font-bold shrink-0">
                        + Añadir
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : busquedaAgregar.trim().length >= 2 ? (
              <p className="text-[11px] text-slate-muted px-1">
                No se encontraron pedidos disponibles que coincidan con "{busquedaAgregar}".
              </p>
            ) : (
              <p className="text-[11px] text-slate-muted px-1">
                Escribe al menos 2 caracteres para buscar cualquier pedido activo o histórico e incluirlo con su Jefe de Tráfico de zona.
              </p>
            )}
          </div>

          <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl p-4 space-y-2 flex-1">
            <div className="flex items-center gap-2 border-b border-slate-border/70 dark:border-slate-800 pb-2">
              <Building2 className="w-4 h-4 text-slate-muted" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-navy dark:text-slate-200">
                Desglose por Jefe de Tráfico / Zona
              </h3>
            </div>
            {resumenKPI.porJefeLista.length > 0 ? (
              <ul className="space-y-1.5">
                {resumenKPI.porJefeLista.map(([jefeLbl, count]) => (
                  <li key={jefeLbl} className="flex items-center justify-between gap-2 text-xs px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border/60 dark:border-slate-800">
                    <span className="font-medium text-navy dark:text-slate-200 truncate">{jefeLbl}</span>
                    <span className="px-2 py-0.5 rounded-full bg-rose-soft dark:bg-rose-950 text-rose-ink dark:text-rose-300 font-mono font-bold text-[11px] tabular-nums shrink-0">
                      {count}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-muted">Agrega al menos un pedido para ver el desglose por Jefatura.</p>
            )}
          </div>
        </div>
      </div>

      {/* Lista editable de fichas de pedidos escalados */}
      <div className="bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 bg-mist/70 dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-ink dark:text-rose-400" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-navy dark:text-slate-100">
              Detalle de Pedidos Incluidos en el Informe ({casosVisibles.length}
              {casosVisibles.length !== casos.length ? ` de ${casos.length} cargados` : ''})
            </h3>
          </div>
          {casos.length > 0 && (
            <button
              type="button"
              onClick={() => setCasos([])}
              className="text-[11px] font-semibold text-rose-ink dark:text-rose-400 hover:underline cursor-pointer"
            >
              Vaciar lista
            </button>
          )}
        </div>

        {casosVisibles.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <UserCheck className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-semibold text-navy dark:text-slate-200">
              {casos.length > 0
                ? 'Ningún pedido cargado coincide con el rango de fechas o el filtro de Clientes TOP'
                : 'Aún no hay pedidos en este informe'}
            </p>
            <p className="text-xs text-slate-muted max-w-md mx-auto">
              Usa el buscador de arriba para agregar pedidos, ajusta el rango de fechas (Día A → Día B) o pulsa <strong>Auto-detectar</strong> para buscar menciones en observaciones y alertas.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-border/70 dark:divide-slate-800">
            {casosVisibles.map((c, idx) => (
              <div
                key={c.pedido}
                className={`p-4 space-y-3 transition ${
                  c.es_top
                    ? 'bg-amber-50/40 dark:bg-amber-950/15 border-l-4 border-l-amber-500 hover:bg-amber-50/70 dark:hover:bg-amber-950/25'
                    : 'hover:bg-mist/30 dark:hover:bg-slate-950/30'
                }`}
              >
                {/* Cabecera del caso */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="px-2 py-0.5 rounded bg-royal text-white font-mono font-bold">
                      #{idx + 1} · {c.pedido}
                    </span>
                    {c.es_top && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 font-extrabold text-[10px]">
                        <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                        <span>{c.etiqueta_top || 'CLIENTE TOP'}</span>
                      </span>
                    )}
                    <span className="font-semibold text-navy dark:text-white">
                      {c.origen} → {c.destino}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-indigo-soft dark:bg-blue-950/70 text-indigo-brand dark:text-blue-300 font-semibold text-[11px]">
                      {c.cliente} · Zona {c.zona}
                    </span>
                    <span className="font-mono text-[11px] text-slate-muted">
                      Cita: {c.cita}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {onSelectPedido && (
                      <button
                        type="button"
                        onClick={() => onSelectPedido(c.pedido)}
                        className="px-2 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-indigo-brand dark:text-blue-400 hover:border-indigo-brand inline-flex items-center gap-1 cursor-pointer"
                        title="Abrir ficha completa del pedido"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Ver pedido</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleUpdateCaso(c.pedido, {}, true)}
                      className="px-2 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand inline-flex items-center gap-1 cursor-pointer"
                      title="Regenerar explicación automática con los campos actuales"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Regenerar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuitarCaso(c.pedido)}
                      className="p-1.5 rounded-md text-slate-muted hover:text-rose-ink hover:bg-rose-soft dark:hover:bg-rose-950/40 cursor-pointer transition"
                      title="Quitar del informe"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Datos operativos de referencia (solo lectura rápida) */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-muted bg-mist/60 dark:bg-slate-950/60 px-3 py-1.5 rounded-lg border border-slate-border/60 dark:border-slate-800">
                  <span><strong>Ref:</strong> {c.referencia}</span>
                  <span><strong>Transporte:</strong> {c.transporte}</span>
                  <span><strong>Remolque:</strong> {c.remolque}</span>
                  <span><strong>Tel. Conductor:</strong> {c.telefono_conductor}</span>
                  <span><strong>Estado:</strong> {c.estado}</span>
                  <span><strong>Gestor:</strong> {c.gestor}</span>
                </div>

                {/* Campos editables del escalado */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-muted block mb-0.5">Jefe de Tráfico</label>
                    <input
                      type="text"
                      value={c.jefe_trafico}
                      onChange={(e) => handleUpdateCaso(c.pedido, { jefe_trafico: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-muted block mb-0.5">Canal de Contacto</label>
                    <select
                      value={c.canal_contacto}
                      onChange={(e) => handleUpdateCaso(c.pedido, { canal_contacto: e.target.value }, true)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white"
                    >
                      {CANALES_CONTACTO.map((ch) => (
                        <option key={ch} value={ch}>{ch}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-muted block mb-0.5">Hora Contacto</label>
                    <input
                      type="text"
                      value={c.hora_contacto}
                      onChange={(e) => handleUpdateCaso(c.pedido, { hora_contacto: e.target.value })}
                      placeholder="HH:MM"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs font-mono text-navy dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-muted block mb-0.5">Motivo del Escalado</label>
                    <select
                      value={c.motivo}
                      onChange={(e) => handleUpdateCaso(c.pedido, { motivo: e.target.value }, true)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white"
                    >
                      {MOTIVOS_ESCALADO.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-muted block mb-0.5">Impacto Operativo</label>
                    <select
                      value={c.impacto}
                      onChange={(e) => handleUpdateCaso(c.pedido, { impacto: e.target.value })}
                      className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-bold ${
                        c.impacto === 'Crítico'
                          ? 'bg-rose-soft dark:bg-rose-950/60 border-rose-300 dark:border-rose-800 text-rose-ink dark:text-rose-300'
                          : c.impacto === 'Alto'
                            ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                            : 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-800 text-sky-800 dark:text-sky-300'
                      }`}
                    >
                      {NIVELES_IMPACTO.map((imp) => (
                        <option key={imp} value={imp}>{imp}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Explicación ejecutiva editable */}
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-muted block mb-1">
                    Explicación ejecutiva (contacto con Jefe de Tráfico sin solución)
                  </label>
                  <textarea
                    rows={2}
                    value={c.explicacion}
                    onChange={(e) => handleUpdateCaso(c.pedido, { explicacion: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white leading-relaxed focus:border-indigo-brand focus:outline-none"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
