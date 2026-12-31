import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  FileSpreadsheet, Search, Filter, Download, ArrowUpDown, 
  CheckCircle, AlertCircle, Clock, Truck, FileText, User, 
  Calendar, ExternalLink, MessageSquare, ChevronRight, ChevronDown, X, Plus,
  UserCheck, Loader2, Layers, MapPin, CalendarDays, Copy, ClipboardCopy, Sparkles, History,
  Send, PhoneCall, Check, Archive, Trash2, FileCheck, Eye, Info, RotateCcw,
  SlidersHorizontal, Sun, Moon, Sunset, LayoutList, Rows3, Bell
} from 'lucide-react';
import { buscarContactoFijo, formatearTelefonoVisual } from '../utils/directorioFijos';
import { resolverTransporteYConductor } from '../utils/transporteHelper';
import { evaluarDiscrepanciaHoraria, generarPlantillaAvisoDemora } from '../utils/discrepanciaHoraria';
import { evaluarViabilidadDescarga } from '../utils/viabilidadDescarga';
import { resolverZonaPedido } from '../utils/zonas';
import { resolverFechaOperativa, esPedidoDeFecha } from '../utils/fechas';
import { copyToClipboard } from '../utils/clipboard';
import { 
  evaluarContrasteCarga,
  resolverReglaHorariaCompleta, 
  getVisualContrasteDescarga,
  resolverEstadoDescargaVisual, 
  siguienteEstadoDescarga, 
  getVisualModoVigilancia, 
  siguienteModoVigilancia 
} from '../utils/contrasteTurnos';
import ModalAprobarAlbaran from './ModalAprobarAlbaran';
import ModalLiberarSeguimientos from './ModalLiberarSeguimientos';
import ModalEnvioMasivoWhatsApp from './ModalEnvioMasivoWhatsApp';
import ModalAutoCargaDiscreta from './ModalAutoCargaDiscreta';
import { descargarAlbaranArchivo } from '../utils/albaranHelper';
import { esPedidoFinalizado } from '../utils/whatsappTemplates';
import {
  esPedidoCerradoOFinalizado,
  tieneSeguimientoActivo,
} from '../utils/clasificacionPedidos';
import {
  dividirParadasDestino,
  dividirVentanasHorarias,
  formatearVentanaHoraria,
  esPedidoMultiparadaTexto,
} from '../utils/formatoOperativo';
import {
  normalizarTelefonoTelefonia,
  construirTrazabilidadTelefonia,
} from '../utils/trazabilidadComunicaciones';
import { subscribeSSE } from '../utils/sseBus';
import { playAlertSound } from '../utils/audio';
import {
  obtenerRangosCargaYDescarga,
  coincideRangoHorario,
  evaluarPilotoIA,
} from '../utils/pilotoIA';
import {
  coincideHorarioManual,
  evaluarAlertaHorariaPedido,
  extraerHorarioCarga,
  extraerHorarioDescarga,
} from '../utils/alertasHorario';

// Helper: Determina de forma precisa el conteo de contactos de un pedido
// Aplica fallback inteligente si p.conteo no está inicializado pero existen notas u observaciones
export const calcularContactosPedido = (p) => {
  if (!p) return 0;
  const numDb = parseInt(p.conteo, 10);
  if (!isNaN(numDb) && numDb > 0) {
    return numDb;
  }
  let countFallback = 0;
  if (p.observaciones && typeof p.observaciones === 'string' && p.observaciones.trim()) {
    const lineas = p.observaciones.split('\n').filter(l => l.trim().length > 3);
    countFallback = Math.max(countFallback, lineas.length);
  }
  if (p.comentario_transporte_interno && typeof p.comentario_transporte_interno === 'string' && p.comentario_transporte_interno.trim()) {
    const lineasInt = p.comentario_transporte_interno.split('\n').filter(l => l.trim().length > 3);
    countFallback = Math.max(countFallback, lineasInt.length);
  }
  return countFallback;
};

// Helper: Rango de prioridad de albarán (Requisito senior de tráfico):
// 1º Por Validar / Recibidos -> 2º Sin Albarán / Pendientes -> 3º Rechazados -> 4º Aprobados / Validados
export const getAlbaranPriorityRank = (p) => {
  if (!p) return 99;
  const estadoAlb = (p.estado_albaran || '').toLowerCase().trim();
  const esRechazado = estadoAlb === 'rechazado' || estadoAlb.includes('requiere');
  const yaAprobado = estadoAlb === 'aprobado' || estadoAlb === 'validado';
  const tieneDoc = !esRechazado && Boolean(p.tiene_albaran || p.albaran_documento_url || p.foto_albaran || p.url_albaran);
  const esPorValidar = estadoAlb === 'recibido' || (tieneDoc && !yaAprobado);

  if (esPorValidar) return 1; // 1º Primero los que están por validar
  if (esRechazado) return 3; // 3º Rechazados (sin albarán válido, incluso con URL vieja)
  if (!tieneDoc && !yaAprobado) return 2; // 2º Sin albarán
  if (yaAprobado) return 4; // 4º Al final los aprobados
  return 5;
};

const esDescargadoSinAlbaranValido = (p) => {
  if (!p) return false;
  const rank = getAlbaranPriorityRank(p);
  if (rank !== 2 && rank !== 3) return false;
  const estPed = String(p.estado_pedido || '').toLowerCase();
  const estEM = String(p.estado_event_management || '').toLowerCase();
  const est = String(p.estado || '').toLowerCase();
  return (
    estPed.includes('descargad') ||
    estEM.includes('fin de descarga') ||
    est.includes('finaliz') ||
    est.includes('cerrad')
  );
};

export default function SeguimientoExcel({ 
  pedidos = [], 
  onSelectPedido, 
  role = 'operador', 
  session = null, 
  isDark = false,
  onRefresh,
  onSolicitarAlbaran,
  onOpenWhatsApp,
  onQuickAction,
  onLogAction,
  modoVista = 'seguimiento_activo', // 'hoy_sin_asignar' | 'seguimiento_activo' | 'finalizados'
  fechaOperativaHoyProp = null,
  filterFechaModoProp = null,
  fechaEspecificaProp = null,
  onFilterFechaChange = null,
  transportistasAjenos = [],
  onFilteredCountChange = null,
  cambiosNoLeidosPorPedido = null,
  pedidosModificadosPorPedido = null,
  onMarcarCambioVisto = null,
  gestorIniciales = 'OP'
}) {
  // Datos del usuario actual para enlazar seguimiento
  const currentUserEmail = session?.user?.email || (role === 'administrator' ? 'admin@orderflow.demo' : 'operador@orderflow.demo');
  const currentUserName = session?.user?.user_metadata?.nombre || currentUserEmail.split('@')[0];

  // Estado de acción rápida de seguimiento
  const [loadingSeguimientoPedido, setLoadingSeguimientoPedido] = useState(null);
  const [actionTick, setActionTick] = useState(0);
  const [filtroSoloMisSeguimientos, setFiltroSoloMisSeguimientos] = useState(false);
  const [filtroSoloMultiparada, setFiltroSoloMultiparada] = useState(false);
  const [filtroSoloSinAlbaran, setFiltroSoloSinAlbaran] = useState(false);
  const [filtroSoloPorValidar, setFiltroSoloPorValidar] = useState(false);
  const [filtroContrastarCarga, setFiltroContrastarCarga] = useState(false);
  const [showModalReglasCarga, setShowModalReglasCarga] = useState(false);

  // Modal de Aprobación / Validación de Albaranes (POD)
  const [modalAprobarAlbaranOpen, setModalAprobarAlbaranOpen] = useState(false);
  const [pedidoAprobarAlbaran, setPedidoAprobarAlbaran] = useState(null);
  const [modalLiberarTodosOpen, setModalLiberarTodosOpen] = useState(false);

  // Filtros combinables (sincronizados con el prop padre si existe)
  const [searchTerm, setSearchTerm] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchBoxRef = useRef(null);
  const defaultFechaModo = (modoVista === 'finalizados' || modoVista === 'seguimiento_activo') ? 'TODOS' : 'HOY';
  const [filterFechaModo, setFilterFechaModo] = useState(filterFechaModoProp || defaultFechaModo);
  const [fechaEspecifica, setFechaEspecifica] = useState(fechaEspecificaProp || '');

  // Sincronizar con props del padre
  useEffect(() => {
    if (filterFechaModoProp) {
      setFilterFechaModo(filterFechaModoProp);
    }
  }, [filterFechaModoProp]);

  useEffect(() => {
    if (fechaEspecificaProp) {
      setFechaEspecifica(fechaEspecificaProp);
    }
  }, [fechaEspecificaProp]);

  const handleCambiarFechaModo = (nuevoModo, nuevaFecha = null) => {
    setFilterFechaModo(nuevoModo);
    if (nuevaFecha !== null) {
      setFechaEspecifica(nuevaFecha);
    }
    if (onFilterFechaChange) {
      onFilterFechaChange(nuevoModo, nuevaFecha !== null ? nuevaFecha : (nuevaFecha || fechaEspecifica));
    }
  };
  const [filterCliente, setFilterCliente] = useState('TODOS');
  const [filterZona, setFilterZona] = useState('TODAS');
  const [filterFlota, setFilterFlota] = useState('TODOS'); // 'TODOS' | 'PROPIA' | 'AJENO'
  const [filterHoraModo, setFilterHoraModo] = useState('TODAS'); // 'TODAS', 'MANANA', 'TARDE', 'NOCHE', 'RANGO'
  const [filterHoraTipoHito, setFilterHoraTipoHito] = useState('AMBAS'); // 'AMBAS' | 'CARGA' | 'DESCARGA'
  const [horaManualInput, setHoraManualInput] = useState(''); // Ej. "-18:30", "17:30-", "18:00"
  const [filtroSoloAlertasHorarias, setFiltroSoloAlertasHorarias] = useState(false);
  const [nowAlertaTick, setNowAlertaTick] = useState(() => new Date());
  const [confirmTomarTarget, setConfirmTomarTarget] = useState(null); // { mode: 'single', pedido } | { mode: 'batch', pedidos }
  const [modalMasivoModo, setModalMasivoModo] = useState(null); // null | 'aceptar_hoy' | 'consultar_carga' | 'confirmar_cierre'
  const [modalAutoCargaOpen, setModalAutoCargaOpen] = useState(false);
  const [modalAutoCargaTab, setModalAutoCargaTab] = useState('carga_llamadas');
  const [colasResumen, setColasResumen] = useState({ carga: 0, descarga: 0 });
  const [alertaColaBanner, setAlertaColaBanner] = useState(null); // { tipo, titulo, mensaje }
  const [excludedPhonesItems, setExcludedPhonesItems] = useState([]);
  const [togglingExcludedTel, setTogglingExcludedTel] = useState('');
  const [yaCargoMenuOpen, setYaCargoMenuOpen] = useState(false);

  const normalizarTelTail9 = (tel) => {
    const d = String(tel || '').replace(/\D/g, '');
    return d.length >= 8 ? (d.length >= 9 ? d.slice(-9) : d) : '';
  };

  const excludedPhonesTailSet = useMemo(() => {
    const s = new Set();
    for (const it of excludedPhonesItems) {
      const tail = normalizarTelTail9(it?.phone || it);
      if (tail) s.add(tail);
    }
    return s;
  }, [excludedPhonesItems]);

  const esTelefonoExcluido = (tel) => {
    const tail = normalizarTelTail9(tel);
    return Boolean(tail && excludedPhonesTailSet.has(tail));
  };

  const handleToggleTelefonoExcluido = async (tel, nombre = '', e = null) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const tail = normalizarTelTail9(tel);
    if (!tail || !session?.access_token) return;
    const nextExcluded = !excludedPhonesTailSet.has(tail);
    setTogglingExcludedTel(tail);
    // Actualización optimista inmediata en todos los pedidos con ese número
    setExcludedPhonesItems((prev) => {
      const filtered = prev.filter((it) => normalizarTelTail9(it?.phone || it) !== tail);
      if (!nextExcluded) return filtered;
      return [{ phone: String(tel).replace(/\D/g, ''), nombre: String(nombre || '').trim(), motivo: 'Conductor de confianza' }, ...filtered];
    });
    try {
      const res = await fetch('/api/whatsapp/excluded-phones/toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          phone: String(tel),
          excluded: nextExcluded,
          nombre: String(nombre || '').trim(),
          motivo: 'Conductor de confianza (no enviar masivo)',
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.items)) {
          setExcludedPhonesItems(json.items);
        }
      }
    } catch (_) {
    } finally {
      setTogglingExcludedTel('');
    }
  };

  // Cargar teléfonos excluidos de envíos masivos y escuchar cambios SSE en vivo
  useEffect(() => {
    if (!session?.access_token) return;
    let cancelled = false;
    fetch('/api/whatsapp/excluded-phones', {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && Array.isArray(json?.items)) {
          setExcludedPhonesItems(json.items);
        }
      })
      .catch(() => {});

    const unsubExcl = subscribeSSE('excluded_phones_updated', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (Array.isArray(data?.items)) {
          setExcludedPhonesItems(data.items);
        }
      } catch (_) {}
    });
    return () => {
      cancelled = true;
      if (typeof unsubExcl === 'function') unsubExcl();
    };
  }, [session?.access_token]);

  // Sincronización en vivo de contadores y notificaciones de Colas de Carga (90m) y Descarga (90m)
  useEffect(() => {
    if (!session?.access_token) return;
    let cancelled = false;
    const cargarResumenColas = async () => {
      try {
        const res = await fetch('/api/whatsapp/colas-operativas/status', {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!res.ok || cancelled) return;
        const json = await res.json();
        const m = json?.metrics || {};
        setColasResumen({
          carga: Number(m.llamadas_carga_pendientes || 0),
          descarga: Number(m.llamadas_descarga_pendientes || 0),
        });
      } catch (_) {}
    };
    cargarResumenColas();
    const poll = setInterval(cargarResumenColas, 60000);

    const unsubAlerta = subscribeSSE('cola_llamada_alerta', (e) => {
      try {
        const payload = JSON.parse(e.data);
        setColasResumen({
          carga: Number(payload.total_carga || 0),
          descarga: Number(payload.total_descarga || 0),
        });
        const esDescarga = payload.tipo === 'descarga';
        const nuevos = Array.isArray(payload.nuevos) ? payload.nuevos : [];
        if (nuevos.length > 0) {
          playAlertSound();
          const primero = nuevos[0];
          const extra = nuevos.length > 1 ? ` (+${nuevos.length - 1} más)` : '';
          setAlertaColaBanner({
            tipo: esDescarga ? 'descarga' : 'carga',
            titulo: esDescarga
              ? `🚚 Cola de Descarga (90 min) — Debes llamar al conductor`
              : `📞 Cola de Carga (90 min) — Debes llamar al conductor`,
            mensaje: `Pedido #${primero.pedido_id} (${primero.destino || 'Sin destino'}) · Hora ${primero.hora_hito || ''}${extra}. Si no contesta: Skip + WhatsApp.`,
          });
        }
      } catch (_) {}
    });

    const unsubAct = subscribeSSE('cola_llamada_actualizada', () => {
      cargarResumenColas();
    });

    return () => {
      cancelled = true;
      clearInterval(poll);
      if (typeof unsubAlerta === 'function') unsubAlerta();
      if (typeof unsubAct === 'function') unsubAct();
    };
  }, [session?.access_token]);
  const [horaDesde, setHoraDesde] = useState('06:00');
  const [horaHasta, setHoraHasta] = useState('07:00');

  useEffect(() => {
    const t = setInterval(() => setNowAlertaTick(new Date()), 60000);
    return () => clearInterval(t);
  }, []);
  const [filterEstadoTransporte, setFilterEstadoTransporte] = useState('TODOS');
  const [filterEstadoEM, setFilterEstadoEM] = useState('TODOS');
  const [filterEstadoPedido, setFilterEstadoPedido] = useState('TODOS');
  const [filterResponsable, setFilterResponsable] = useState('TODOS');
  const [filterAlbaran, setFilterAlbaran] = useState('TODOS');
  const [showFiltrosAvanzados, setShowFiltrosAvanzados] = useState(false);
  const [filtroAccionPiloto, setFiltroAccionPiloto] = useState('TODOS'); // 'TODOS' | 'VERIFICAR_CARGA' | 'VERIFICAR_DESCARGA' | 'ALBARAN' | 'COMPLETAR_DATOS'
  const [sortField, setSortField] = useState('actualizado_en');
  const [sortAsc, setSortAsc] = useState(false);
  const [selectedRowPedido, setSelectedRowPedido] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [vistaAgrupada, setVistaAgrupada] = useState(() => modoVista !== 'finalizados');
  const [selectedPedidoIds, setSelectedPedidoIds] = useState(() => new Set());
  const [batchWorking, setBatchWorking] = useState(false);

  useEffect(() => {
    setVistaAgrupada(modoVista !== 'finalizados');
    setSelectedPedidoIds(new Set());
  }, [modoVista]);

  // Modal y formulario de Alta Rápida de Pedidos CLIENTE_B
  const [modalCLIENTE_BOpen, setModalCLIENTE_BOpen] = useState(false);
  const [cliente_bLoading, setCLIENTE_BLoading] = useState(false);
  const [cliente_bError, setCLIENTE_BError] = useState('');
  const [cliente_bForm, setCLIENTE_BForm] = useState({
    pedido: '',
    cliente: 'CLIENTE_B',
    referencia: '',
    nombre_destino: '',
    lugar_destino: '',
    zona: 'Centro',
    hora_entrega_drive: '14:00 - 15:00',
    fecha_base: new Date().toISOString().split('T')[0],
    remolque: '',
    telefono: '',
    ajeno: 'Flota Propia OrderFlow',
    estado: 'Disponible',
    estado_transporte: 'Disponible',
    estado_event_management: 'Pendiente',
    observaciones: ''
  });

  const [pegadoExitoso, setPegadoExitoso] = useState(false);
  const [pedidosMasivos, setPedidosMasivos] = useState([]);
  const [masivoLoading, setMasivoLoading] = useState(false);

  const [modalPedirAlbaranesOpen, setModalPedirAlbaranesOpen] = useState(false);
  const [batchSolicitando, setBatchSolicitando] = useState(false);
  const [albaranesFeedback, setAlbaranesFeedback] = useState(null);

  const hoyLocalISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const normalizarFechaPegadoISO = (raw) => {
    if (!raw) return '';
    const s = String(raw).trim();
    if (!s) return '';
    const mIso = s.match(/\b(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})\b/);
    if (mIso) {
      const mo = Number(mIso[2]);
      const da = Number(mIso[3]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return `${mIso[1]}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
      }
    }
    const mEur = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|\d{2})\b/);
    if (mEur) {
      const da = Number(mEur[1]);
      const mo = Number(mEur[2]);
      const yr = mEur[3].length === 2 ? `20${mEur[3]}` : mEur[3];
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return `${yr}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
      }
    }
    return '';
  };

  // Helper para parsear una sola fila copiada de TMS / Excel (Soporta CLIENTE_A, CLIENTE_B y re-ingesta)
  const parseTMSFila = (rawLine) => {
    if (!rawLine || !rawLine.trim()) return null;
    const delimiter = rawLine.includes('\t') ? '\t' : (rawLine.includes(';') ? ';' : ',');
    const p = rawLine.trim().split(delimiter).map(s => s.trim());
    if (p.length < 2) return null;

    // Si es fila de encabezados copiada de Excel ("Pedido", "Cliente", etc.), se ignora
    const p0Lower = (p[0] || '').toLowerCase();
    if (p0Lower.includes('pedido') || p0Lower.includes('número') || p0Lower === '#') return null;

    const numPedido = (p[0] || '').replace(/^0+/, '') || p[0] || '';
    if (!numPedido) return null;

    // FORMATO A: Re-ingesta desde tabla cuadrada copiada de Teams / Excel
    // Columnas: [0: Pedido, 1: Cliente, 2: Zona, 3: Destino, 4: Ref, 5: Ventana, 6: Matrícula, 7: Conductor/Flota, 8: Teléfono, 9: Faltantes]
    const p1Lower = (p[1] || '').toLowerCase();
    const p2Lower = (p[2] || '').toLowerCase();
    const esFormatoReingesta = p.length <= 15 && (
      ['cliente_b', 'cliente_b', 'cliente_a', 'cliente_a', 'cliente_a'].includes(p1Lower) ||
      ['centro', 'norte', 'sur', 'levante', 'cataluña', 'todas'].includes(p2Lower)
    );

    if (esFormatoReingesta) {
      const clienteDetectado = (p1Lower.includes('cliente_a') || p1Lower.includes('cliente_a')) ? 'CLIENTE_A' : 'CLIENTE_B';
      const zona = p[2] || 'Centro';
      const destino = p[3] || '';
      const referencias = p[4] && p[4] !== '-' ? p[4] : '';
      const ventana = p[5] && p[5] !== '-' ? p[5] : '14:00 - 15:00';
      
      const rawMat = p[6] || '';
      const remolqueMatricula = (rawMat.toLowerCase().includes('falta') || rawMat.toLowerCase().includes('sin') || rawMat === '-') ? '' : rawMat.toUpperCase().trim();
      
      const rawFlota = p[7] || '';
      const transportista = (rawFlota.toLowerCase().includes('sin asignar') || rawFlota === '-') ? 'Flota Propia OrderFlow' : rawFlota.trim();

      const rawTel = p[8] || '';
      let telefonoAuto = (rawTel.toLowerCase().includes('falta') || rawTel.toLowerCase().includes('sin') || rawTel === '-') ? '' : rawTel.trim();

      if (!telefonoAuto) {
        const contactoAuto = buscarContactoFijo(transportista);
        if (contactoAuto) telefonoAuto = contactoAuto.telefono;
      }

      const fechaReingesta = hoyLocalISO();
      return {
        pedido: numPedido,
        cliente: clienteDetectado,
        cargador: clienteDetectado === 'CLIENTE_A' ? 'Cliente Corporativo A S.A.' : 'Cliente Corporativo B S.A.',
        lugar_origen: clienteDetectado === 'CLIENTE_A' ? 'Cliente Corporativo A S.A.' : 'Cliente Corporativo B S.A.',
        referencia: referencias,
        nombre_destino: destino,
        lugar_destino: destino,
        zona: zona,
        hora_entrega_drive: ventana,
        periodo_descarga_tms: ventana,
        fecha_base: fechaReingesta,
        fecha_descarga_tms: fechaReingesta,
        fecha_entrega_drive: fechaReingesta,
        remolque: remolqueMatricula,
        matricula: remolqueMatricula,
        telefono: telefonoAuto,
        conductor: transportista,
        ajeno: transportista,
        estado: 'Disponible',
        estado_transporte: 'Disponible',
        estado_event_management: 'Pendiente',
        observaciones: 'Actualizado vía re-ingesta de Excel / Teams'
      };
    }

    // FORMATO D: Fila copiada directamente de Excel de Zona (Sur / Centro / Norte / Oeste, ~16-23 columnas)
    // [0:Peso, 1:Palets, 2:CodRuta, 3:Pedido(0028326169), 4:Referencia, 5:Nombre Destino, 6:Lugar Destino,
    //  7:Cargador, 8:Fecha Carga, 9:Ventana, 10:Fecha Descarga, 11:Hora Carga, 12:Ajeno, 13:Remolque,
    //  14:Tractora, 15:Telefono, 16:Alias, 17:Precio, 18:Ingreso, 19:Margen, 20:%Margen, 21:Ref2]
    const pedCol3 = (p[3] || '').replace(/^0+/, '').trim();
    const esFormatoExcelZona =
      p.length >= 16 &&
      /^[23]\d{6,8}$/.test(pedCol3) &&
      (Boolean(normalizarFechaPegadoISO(p[8])) || Boolean(normalizarFechaPegadoISO(p[10])));

    if (esFormatoExcelZona) {
      const fCarga = normalizarFechaPegadoISO(p[8]) || hoyLocalISO();
      const fDesc = normalizarFechaPegadoISO(p[10]) || fCarga;
      const ventanaZona = (p[9] || '').trim();
      const parseNumEs = (raw) => {
        const s = String(raw || '').replace(/[^\d.,-]/g, '').trim();
        if (!s) return undefined;
        const norm = (s.includes('.') && s.includes(','))
          ? s.replace(/\./g, '').replace(',', '.')
          : s.replace(',', '.');
        const n = Number(norm);
        return Number.isFinite(n) ? n : undefined;
      };
      const cliZona = pedCol3.startsWith('3') ? 'CLIENTE_B' : 'CLIENTE_A';
      return {
        pedido: pedCol3,
        cliente: cliZona,
        referencia: (p[4] || p[21] || '').trim(),
        nombre_destino: (p[5] || '').trim(),
        lugar_destino: (p[6] || p[5] || '').trim(),
        cargador: (p[7] || '').trim() || (cliZona === 'CLIENTE_A' ? 'Cliente Corporativo A S.A.' : 'Cliente Corporativo B S.A.'),
        fecha_drive: fCarga,
        fecha_carga_tms: fCarga,
        fecha_descarga_tms: fDesc,
        fecha_entrega_drive: fDesc,
        fecha_base: fDesc,
        hora_entrega_drive: ventanaZona,
        periodo_descarga_tms: ventanaZona,
        ajeno: (p[12] || '').trim(),
        remolque: (p[13] || '').trim().toUpperCase(),
        matricula_tms: (p[14] || '').trim().toUpperCase(),
        telefono: (p[15] || '').trim(),
        alias: (p[16] || '').trim().toUpperCase(),
        peso: parseNumEs(p[0]),
        precio: parseNumEs(p[17]),
        ingreso: parseNumEs(p[18]),
        margen: parseNumEs(p[19]),
        estado: 'Disponible',
        origen_hoja: 'Manual',
      };
    }

    // FORMATO C: Fila copiada directamente desde la tabla hermana ESTADO_ACTUAL (24 columnas)
    // [0:Pedido, 1:Fecha Gestion, 2:Hora, 3:Estado, 4:Gestor, 5:Canal, 6:Conteo, 7:Comentario,
    //  8:Comentario Final, 9:Observaciones, 10:Alerta, 11:Event Mgmt, 12:Nombre Destino,
    //  13:Lugar Destino, 14:Fecha Descarga, 15:Periodo Descarga, 16:Ajeno, 17:Remolque,
    //  18:Telefono, 19:Referencia, 20:Estado Albaran, 21:Cerrado, 22:Cliente, 23:Zona]
    const esFormatoEstadoActual =
      p.length >= 20 &&
      Boolean(normalizarFechaPegadoISO(p[1])) &&
      ['verdadero', 'falso', 'true', 'false', ''].includes((p[21] || '').toLowerCase()) &&
      (['cliente_a', 'cliente_b', 'cliente_b'].includes((p[22] || '').toLowerCase()) ||
        ['revisar', 'pendiente', 'cerrado', ''].includes((p[10] || '').toLowerCase()));

    if (esFormatoEstadoActual) {
      const fDesc = normalizarFechaPegadoISO(p[14]) || normalizarFechaPegadoISO(p[1]) || hoyLocalISO();
      const fGest = normalizarFechaPegadoISO(p[1]) || hoyLocalISO();
      const cliRaw = (p[22] || '').trim().toUpperCase();
      const cli = cliRaw.includes('CLIENTE_B') ? 'CLIENTE_B' : 'CLIENTE_A';
      const estadoRaw = (p[3] || '').trim();
      const cerradoBool = ['verdadero', 'true', '1', 'si', 'sí'].includes((p[21] || '').toLowerCase());
      const estadoNorm = cerradoBool
        ? 'Finalizado'
        : (!estadoRaw || estadoRaw.toLowerCase() === 'sin gestionar' ? 'Pendiente' : estadoRaw);
      return {
        pedido: numPedido,
        cliente: cli,
        cargador: cli === 'CLIENTE_A' ? 'Cliente Corporativo A S.A.' : 'Cliente Corporativo B S.A.',
        fecha_gestion: fGest,
        hora_comentario: p[2] || '',
        estado: estadoNorm,
        estado_pedido: cerradoBool ? 'Finalizado' : 'Pendiente',
        gestor: p[4] || '',
        canal_gestion: p[5] || '',
        conteo: p[6] ? Number(p[6]) || 0 : 0,
        comentario: p[7] || '',
        comentario_final: p[8] || '',
        observaciones: p[9] || '',
        alerta: p[10] || '',
        estado_event_management: p[11] || '',
        nombre_destino: p[12] || '',
        lugar_destino: p[13] || p[12] || '',
        fecha_base: fDesc,
        fecha_descarga_tms: fDesc,
        fecha_entrega_drive: fDesc,
        periodo_descarga_tms: p[15] || '',
        hora_entrega_drive: p[15] || '',
        ajeno: p[16] || '',
        remolque: (p[17] || '').toUpperCase(),
        telefono: p[18] || '',
        referencia: p[19] || '',
        estado_albaran: p[20] || (cerradoBool ? 'Validado' : 'Pendiente'),
        alerta2: cerradoBool,
        zona: p[23] || '',
        origen_hoja: 'CONSOLIDADO · ESTADO_ACTUAL',
      };
    }

    // FORMATO B: Fila estándar de TMS (23 columnas completas)
    const referencias = p[1] || '';
    const estadoTte = p[2] || 'Disponible';
    const estadoEM = p[3] || 'Pendiente';
    const fechaISO =
      normalizarFechaPegadoISO(p[4]) ||
      p.map(normalizarFechaPegadoISO).find(Boolean) ||
      hoyLocalISO();
    const ventana = p[5] || '';
    const destino = p[6] || '';
    const transportista = p[7] || 'Flota Propia OrderFlow';
    const remolqueMatricula = p[8] || '';
    const provincia = (p[11] || '').toUpperCase();
    const poblacion = p[12] || '';
    const peso = p[22] || '';

    // Detección automática inteligente del cliente (CLIENTE_A vs CLIENTE_B)
    const rawLower = rawLine.toLowerCase();
    let clienteDetectado = 'CLIENTE_B';
    let cargadorDetectado = 'Cliente Corporativo B S.A.';
    let origenDetectado = 'Cliente Corporativo B S.A.';

    if (
      numPedido.startsWith('27') ||
      numPedido.startsWith('28') ||
      rawLower.includes('cliente_a') ||
      rawLower.includes('cliente_a') ||
      rawLower.includes('iberian')
    ) {
      clienteDetectado = 'CLIENTE_A';
      cargadorDetectado = 'Cliente Corporativo A S.A.';
      origenDetectado = 'Cliente Corporativo A S.A.';
    } else if (
      numPedido.startsWith('3') ||
      rawLower.includes('cliente_b') ||
      rawLower.includes('purina')
    ) {
      clienteDetectado = 'CLIENTE_B';
      cargadorDetectado = 'Cliente Corporativo B S.A.';
      origenDetectado = 'Cliente Corporativo B S.A.';
    }

    let zonaDetectada = 'Centro';
    if (['VALENCIA', 'CASTELLON', 'ALICANTE'].some(pr => provincia.includes(pr))) {
      zonaDetectada = 'Levante';
    } else if (['SEVILLA', 'MALAGA', 'CORDOBA', 'CADIZ', 'GRANADA', 'HUELVA', 'JAEN', 'ALMERIA', 'MURCIA'].some(pr => provincia.includes(pr))) {
      zonaDetectada = 'Sur';
    } else if (['BARCELONA', 'GERONA', 'GIRONA', 'TARRAGONA', 'LERIDA', 'LLEIDA'].some(pr => provincia.includes(pr))) {
      zonaDetectada = 'Cataluña';
    } else if (['BILBAO', 'VIZCAYA', 'BIZKAIA', 'ALAVA', 'GUIPUZCOA', 'SANTANDER', 'ZARAGOZA', 'NAVARRA'].some(pr => provincia.includes(pr))) {
      zonaDetectada = 'Norte';
    }

    const contactoAuto = buscarContactoFijo(transportista);
    const telefonoAuto = contactoAuto ? contactoAuto.telefono : '';
    let obsTexto = peso ? `Peso cargado: ${peso} kg` : '';
    if (contactoAuto) {
      obsTexto = `[Directorio: ${contactoAuto.contacto} | Tel: ${contactoAuto.telefono}] ${obsTexto}`.trim();
    }

    return {
      pedido: numPedido,
      cliente: clienteDetectado,
      cargador: cargadorDetectado,
      lugar_origen: origenDetectado,
      referencia: referencias,
      nombre_destino: destino,
      lugar_destino: poblacion || destino,
      zona: contactoAuto?.zona || zonaDetectada,
      hora_entrega_drive: ventana || '14:00 - 15:00',
      periodo_descarga_tms: ventana || '',
      fecha_base: fechaISO,
      fecha_descarga_tms: fechaISO,
      fecha_entrega_drive: fechaISO,
      remolque: remolqueMatricula,
      matricula: remolqueMatricula,
      telefono: telefonoAuto,
      conductor: contactoAuto?.contacto || '',
      ajeno: transportista,
      estado: 'Disponible',
      estado_transporte: estadoTte,
      estado_event_management: estadoEM,
      observaciones: obsTexto
    };
  };

  // Parser inteligente: admite 1 fila o múltiples filas de golpe
  const handleAutoPegarTMS = (rawText) => {
    if (!rawText || !rawText.trim()) return;

    // Detectar si vienen múltiples líneas (separadas por salto de línea)
    const lines = rawText.trim().split(/\r?\n/).filter(l => l.trim().length > 0);

    if (lines.length > 1) {
      const parsedList = lines.map(parseTMSFila).filter(Boolean);
      if (parsedList.length > 0) {
        setPedidosMasivos(parsedList);
        setPegadoExitoso(true);
        setTimeout(() => setPegadoExitoso(false), 5000);
        return;
      }
    }

    // Fila individual
    const single = parseTMSFila(lines[0] || rawText);
    if (single) {
      setPedidosMasivos([single]);
      setCLIENTE_BForm(prev => ({
        ...prev,
        ...single
      }));
      setPegadoExitoso(true);
      setTimeout(() => setPegadoExitoso(false), 4000);
    } else {
      alert("⚠️ No se detectó formato de tabla de TMS. Copia la(s) fila(s) completa(s) desde TMS o Excel.");
    }
  };

  const handleEliminarPedidoMasivo = (idx) => {
    setPedidosMasivos(prev => prev.filter((_, i) => i !== idx));
  };

  const formatearErrorImportacion = (rawDetail, status) => {
    const txt = typeof rawDetail === 'string' ? rawDetail.trim() : '';
    if (!txt) {
      return status >= 500
        ? 'El servidor no pudo guardar los pedidos en este momento. Inténtalo de nuevo en unos segundos.'
        : 'No se pudieron importar los pedidos. Revisa los datos pegados e inténtalo de nuevo.';
    }
    const up = txt.toUpperCase();
    if (up.includes('PGRST204') || up.includes('COULD NOT FIND THE')) {
      return 'Alguna columna del pegado no coincide con la base de datos. Actualiza la página o avisa a soporte.';
    }
    if (up.includes('21000') || up.includes('AFFECT ROW A SECOND TIME')) {
      return 'Hay pedidos repetidos dentro del mismo lote. Quita los duplicados e inténtalo de nuevo.';
    }
    if (up.includes('22001') || up.includes('VALUE TOO LONG')) {
      return 'Algún campo pegado supera el tamaño máximo permitido (posible columna desplazada al copiar). Revisa las filas e inténtalo de nuevo.';
    }
    if (up.includes('22P02') || up.includes('22007') || up.includes('INVALID INPUT SYNTAX')) {
      return 'Hay una fecha, hora o número con formato inválido en el lote pegado. Revísalo e inténtalo de nuevo.';
    }
    if (txt.includes('{') && txt.includes('}')) {
      return 'No se pudo guardar el lote de pedidos por un error interno de formato. Inténtalo de nuevo o revisa las columnas.';
    }
    return txt;
  };

  const handleImportarMasivo = async () => {
    if (!pedidosMasivos.length) return;
    setMasivoLoading(true);
    setCLIENTE_BError('');
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/pedidos/masivo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ pedidos: pedidosMasivos })
      });
      let data = {};
      try {
        data = await res.json();
      } catch (_) {
        data = {};
      }
      if (res.ok) {
        const fechasImportadas = pedidosMasivos
          .map((item) => normalizarFechaPegadoISO(item.fecha_descarga_tms || item.fecha_entrega_drive || item.fecha_base))
          .filter(Boolean)
          .sort((a, b) => b.localeCompare(a));
        const fechaObjetivo = fechasImportadas[0] || hoyLocalISO();
        alert(`🚀 ¡Éxito! Se han importado ${data.count || pedidosMasivos.length} pedidos de golpe.`);
        setModalCLIENTE_BOpen(false);
        setPedidosMasivos([]);
        if (onRefresh) await onRefresh();
        if (fechaObjetivo === hoyLocalISO()) {
          handleCambiarFechaModo('HOY', fechaObjetivo);
        } else {
          handleCambiarFechaModo('ESPECIFICA', fechaObjetivo);
        }
      } else {
        setCLIENTE_BError(formatearErrorImportacion(data.detail, res.status));
      }
    } catch (e) {
      setCLIENTE_BError('No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.');
    } finally {
      setMasivoLoading(false);
    }
  };

  // Copiado a Teams: Pedidos con datos faltantes (matrícula o teléfono)
  const handleCrearPedidoCLIENTE_B = async (e) => {
    e.preventDefault();
    if (!cliente_bForm.pedido.trim()) {
      setCLIENTE_BError('El número de pedido es obligatorio.');
      return;
    }
    setCLIENTE_BLoading(true);
    setCLIENTE_BError('');
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/pedidos/manual', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(cliente_bForm)
      });
      const data = await res.json();
      if (res.ok) {
        setModalCLIENTE_BOpen(false);
        setCLIENTE_BForm({
          pedido: '',
          cliente: 'CLIENTE_B',
          referencia: '',
          nombre_destino: '',
          lugar_destino: '',
          zona: 'Centro',
          hora_entrega_drive: '14:00 - 15:00',
          fecha_base: new Date().toISOString().split('T')[0],
          remolque: '',
          telefono: '',
          ajeno: 'Flota Propia OrderFlow',
          estado: 'Disponible',
          estado_transporte: 'Disponible',
          estado_event_management: 'Pendiente',
          observaciones: ''
        });
        alert(`✅ Pedido CLIENTE_B #${data.pedido?.pedido || cliente_bForm.pedido} creado exitosamente.`);
        if (onRefresh) onRefresh();
      } else {
        setCLIENTE_BError(data.detail || 'Error al crear el pedido.');
      }
    } catch (err) {
      setCLIENTE_BError('Error de red al conectar con el servidor.');
    } finally {
      setCLIENTE_BLoading(false);
    }
  };

  // Extrae rango en minutos [inicio, fin] de las columnas horarias del pedido de forma precisa
  const obtenerRangoHorasPedido = (p) => {
    // 1. Evaluar fuentes específicas de hora pactada (descarga / entrega / cita)
    // Se prioriza la hora específica para evitar que un periodo genérico '00:00 - 23:59' sobreescriba la hora real
    const fuentesEspecificas = [
      p.hora_entrega_drive,
      p.hora_drive,
      p.ventana_descarga_texto,
      p.ventana_descarga_inicio && p.ventana_descarga_fin ? `${p.ventana_descarga_inicio} - ${p.ventana_descarga_fin}` : null,
      p.ventana_descarga_fin,
      p.periodo_descarga_tms
    ].filter(Boolean);

    for (const f of fuentesEspecificas) {
      if (!f || typeof f !== 'string') continue;
      const matches = [...f.matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
      if (!matches.length) continue;

      const tiempos = matches.map(m => parseInt(m[1], 10) * 60 + parseInt(m[2], 10));
      const inicio = Math.min(...tiempos);
      const fin = Math.max(...tiempos);

      // Si no es un comodín de día completo (00:00 - 23:59), este es el horario específico real
      const esDiaCompleto = (inicio <= 60 && fin >= 23 * 60);
      if (!esDiaCompleto) {
        return { inicio, fin, esDiaCompleto: false };
      }
    }

    // 2. Si solo tiene día completo (00:00 - 23:59) o no tiene horas explícitas,
    // inferir según la regla oficial de turno de OrderFlow / Gran Cuenta TOP
    try {
      const regla = resolverReglaHorariaCompleta(p);
      if (regla?.turnoCodigo === 'NOCTURNO') {
        return { inicio: 22 * 60, fin: 5 * 60 + 59, esDiaCompleto: false, turno: 'NOCTURNO' };
      } else if (regla?.turnoCodigo === 'MOM2') {
        return { inicio: 14 * 60, fin: 21 * 60 + 59, esDiaCompleto: false, turno: 'MOM2' };
      } else if (regla?.turnoCodigo === 'MOM1') {
        return { inicio: 6 * 60, fin: 13 * 60 + 59, esDiaCompleto: false, turno: 'MOM1' };
      }
    } catch (_) {}

    return null;
  };

  // Fecha del día operativo: respeta siempre fechaOperativaHoyProp de App.jsx (calculada sobre TODO el universo)
  // para que "Agenda de Pedidos" nunca retroceda a días viejos (ej. 2026-11-26) cuando los pedidos de hoy ya fueron tomados en Seguimiento.
  const fechaOperativaHoy = useMemo(() => {
    const d = new Date();
    const hoyReal = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (fechaOperativaHoyProp) return fechaOperativaHoyProp;
    if (!pedidos.length) return hoyReal;

    const tieneHoy = pedidos.some(p => resolverFechaOperativa(p) === hoyReal);
    if (tieneHoy) return hoyReal;

    const dManana = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const mananaReal = `${dManana.getFullYear()}-${String(dManana.getMonth() + 1).padStart(2, '0')}-${String(dManana.getDate()).padStart(2, '0')}`;
    if (pedidos.some(p => resolverFechaOperativa(p) === mananaReal)) return mananaReal;

    const conteoFechas = {};
    pedidos.forEach(p => {
      const f = resolverFechaOperativa(p);
      if (/^\d{4}-\d{2}-\d{2}$/.test(f) && f <= hoyReal) {
        conteoFechas[f] = (conteoFechas[f] || 0) + 1;
      }
    });
    const fechasOrdenadas = Object.keys(conteoFechas).sort((a, b) => b.localeCompare(a));
    return fechasOrdenadas.length ? fechasOrdenadas[0] : (fechaOperativaHoyProp || hoyReal);
  }, [fechaOperativaHoyProp, pedidos]);

  // Fecha del día operativo de ayer (jornada anterior)
  const fechaAyer = useMemo(() => {
    if (!fechaOperativaHoy) return '';
    try {
      const [y, m, d] = fechaOperativaHoy.split('-').map(Number);
      const prev = new Date(y, m - 1, d);
      prev.setDate(prev.getDate() - 1);
      return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;
    } catch {
      return '';
    }
  }, [fechaOperativaHoy]);

  // Fecha del día operativo de mañana (jornada siguiente)
  const fechaManana = useMemo(() => {
    if (!fechaOperativaHoy) return '';
    try {
      const [y, m, d] = fechaOperativaHoy.split('-').map(Number);
      const next = new Date(y, m - 1, d);
      next.setDate(next.getDate() + 1);
      return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
    } catch {
      return '';
    }
  }, [fechaOperativaHoy]);

  // Sincroniza el modo de fecha y fecha específica según el apartado operativo
  useEffect(() => {
    if (filterFechaModoProp) return;
    if (modoVista === 'finalizados' || modoVista === 'seguimiento_activo') {
      setFilterFechaModo('TODOS');
    } else {
      setFilterFechaModo('HOY');
    }
  }, [modoVista, filterFechaModoProp]);

  useEffect(() => {
    if (fechaOperativaHoy && (!fechaEspecifica || filterFechaModo === 'HOY')) {
      setFechaEspecifica(fechaOperativaHoy);
    }
  }, [fechaOperativaHoy, filterFechaModo]);

  // Opciones únicas para selectores (coherentes con el apartado y los datos cargados)
  const clientes = useMemo(() => ['TODOS', ...new Set(pedidos.map(p => p.cliente).filter(Boolean))], [pedidos]);
  const zonas = useMemo(() => ['TODAS', ...new Set(pedidos.map(p => resolverZonaPedido(p)).filter(Boolean))], [pedidos]);

  const estadosTransporte = useMemo(() => {
    if (modoVista === 'finalizados') {
      const distinct = [...new Set(pedidos.map(p => p.estado_transporte).filter(Boolean))];
      return ['TODOS', ...(distinct.length ? distinct : ['Finalizado'])];
    }
    return ['TODOS', 'Disponible', 'Asignado', 'En ruta', 'Detenido', 'Llegando', 'Finalizado'];
  }, [pedidos, modoVista]);

  const estadosEM = useMemo(() => {
    if (modoVista === 'finalizados') {
      const distinct = [...new Set(pedidos.map(p => p.estado || p.estado_event_management).filter(Boolean))];
      return ['TODOS', ...(distinct.length ? distinct : ['Cerrado', 'Gestionado'])];
    }
    return ['TODOS', 'Pendiente', 'En gestión', 'En seguimiento', 'Incidencia', 'Gestionado', 'Cerrado'];
  }, [pedidos, modoVista]);

  const estadosPedido = useMemo(() => {
    if (modoVista === 'finalizados') {
      const distinct = [...new Set(pedidos.map(p => p.estado_pedido || p.estado).filter(Boolean))];
      return ['TODOS', ...(distinct.length ? distinct : ['Finalizado', 'Descargado', 'Cerrado'])];
    }
    return ['TODOS', 'Pendiente', 'Asignado', 'Recogido', 'En tránsito', 'En destino', 'Descargando', 'Descargado', 'Finalizado'];
  }, [pedidos, modoVista]);

  // Opciones de filtro de albaranes ordenadas según requerimiento senior:
  // 1º Por Validar / Recibidos -> 2º Sin Albarán / Pendientes -> 3º Solicitados -> 4º Aprobados -> 5º Rechazados
  const estadosAlbaran = [
    { id: 'TODOS', label: 'Todos los Albaranes' },
    { id: 'POR_VALIDAR', label: '🟣 1º Por Validar / Recibidos' },
    { id: 'SIN_ALBARAN', label: '🔴 2º Sin Albarán / Pendientes' },
    { id: 'SOLICITADO', label: '🟡 Albarán Solicitado' },
    { id: 'APROBADO', label: '🟢 Aprobados / Validados' },
    { id: 'RECHAZADO', label: '⚠️ Requiere Nueva Foto / Rechazados' }
  ];
  const responsables = useMemo(() => ['TODOS', ...new Set(pedidos.map(p => (p.responsable || p.gestor || '').trim()).filter(Boolean))], [pedidos]);

  // Resumen por gestor para la vista de Seguimiento Activo (clave para que Admin vea a todo el equipo)
  const gestoresSeguimientoStats = useMemo(() => {
    if (modoVista !== 'seguimiento_activo') return [];
    const counts = new Map();
    pedidos.forEach(p => {
      const resp = (p.responsable || '').trim();
      const gest = (p.gestor || '').trim();
      const owner = (resp && resp.toLowerCase() !== 'sin asignar')
        ? resp
        : ((gest && gest.toLowerCase() !== 'sin asignar') ? gest : '__SIN_GESTOR__');
      counts.set(owner, (counts.get(owner) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([id, count]) => ({
        id,
        label: id === '__SIN_GESTOR__' ? 'Sin gestor asignado' : id.split('@')[0],
        count,
      }))
      .sort((a, b) => b.count - a.count);
  }, [pedidos, modoVista]);

  // Mapa de pedidos agrupados por matrícula / remolque en la misma jornada (Punto 6)
  const mapaMultiparadasPorCamion = useMemo(() => {
    const map = new Map();
    pedidos.forEach(p => {
      const mat = (p.remolque || p.matricula || p.matricula_tms || '').trim().toUpperCase();
      if (!mat || mat === 'SIN MATRÍCULA' || mat === 'SIN MATRICULA' || mat === 'SIN ASIGNAR' || mat === 'SIN REMOLQUE') return;
      const f = resolverFechaOperativa(p);
      const key = `${f}___${mat}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(String(p.pedido));
    });
    return map;
  }, [pedidos]);

  // Contador reactivo de pedidos que requieren Contrastar Carga (Turnos y TOP)
  const pedidosRequierenContraste = useMemo(() => {
    if (modoVista === 'finalizados') return [];
    return pedidos.filter(p => {
      if (esPedidoCerradoOFinalizado(p)) return false;
      const tieneSeguimiento = tieneSeguimientoActivo(p);
      if (modoVista === 'hoy_sin_asignar' && tieneSeguimiento) return false;
      if (modoVista === 'seguimiento_activo' && !tieneSeguimiento) return false;
      if (!esPedidoDeFecha(p, fechaOperativaHoy) && !esPedidoDeFecha(p, fechaManana)) return false;
      return evaluarContrasteCarga(p, null, fechaOperativaHoy).requiereContraste;
    });
  }, [pedidos, modoVista, fechaOperativaHoy, fechaManana, actionTick]);

  // Contadores reactivos de los 4 atajos operativos del Piloto IA sobre la fecha/vista activa
  const conteosPilotoIA = useMemo(() => {
    const res = {
      verificarCarga: 0,
      verificarDescarga: 0,
      albaran: 0,
      datosFaltantes: 0,
    };
    if (modoVista === 'finalizados') return res;

    const targetFecha = filterFechaModo === 'HOY'
      ? fechaOperativaHoy
      : (filterFechaModo === 'MANANA' || filterFechaModo === 'MAÑANA')
        ? fechaManana
        : filterFechaModo === 'AYER'
          ? fechaAyer
          : filterFechaModo === 'ESPECIFICA'
            ? (fechaEspecifica || fechaOperativaHoy)
            : null;

    pedidos.forEach(p => {
      if (esPedidoCerradoOFinalizado(p)) return;
      const tieneSeguimiento = tieneSeguimientoActivo(p);
      if (modoVista === 'hoy_sin_asignar' && tieneSeguimiento) return;
      if (modoVista === 'seguimiento_activo' && !tieneSeguimiento) return;
      if (targetFecha && !esPedidoDeFecha(p, targetFecha)) return;

      const piloto = evaluarPilotoIA(p, fechaOperativaHoy);
      if (piloto.accionCodigo === 'VERIFICAR_CARGA') res.verificarCarga += 1;
      else if (piloto.accionCodigo === 'VERIFICAR_DESCARGA') res.verificarDescarga += 1;
      else if (['PEDIR_ALBARAN', 'REPEDIR_ALBARAN', 'VALIDAR_ALBARAN'].includes(piloto.accionCodigo)) res.albaran += 1;
      else if (piloto.accionCodigo === 'COMPLETAR_DATOS') res.datosFaltantes += 1;
    });
    return res;
  }, [pedidos, modoVista, filterFechaModo, fechaOperativaHoy, fechaManana, fechaAyer, fechaEspecifica, actionTick]);

  const filtrosAvanzadosActivosCount = useMemo(() => {
    let count = 0;
    if (filterFlota !== 'TODOS') count += 1;
    if (modoVista !== 'finalizados') {
      if (filterAlbaran !== 'TODOS') count += 1;
      if (filterEstadoTransporte !== 'TODOS') count += 1;
      if (filterEstadoEM !== 'TODOS') count += 1;
      if (filterEstadoPedido !== 'TODOS') count += 1;
    }
    return count;
  }, [modoVista, filterFlota, filterAlbaran, filterEstadoTransporte, filterEstadoEM, filterEstadoPedido]);

  // Filtrado reactivo de pedidos (coherente con el apartado operativo)
  const filteredPedidos = useMemo(() => {
    return pedidos.filter(p => {
      // 0. Coherencia del Apartado: Finalizados vs Operación Activa
      const esCerrado = esPedidoCerradoOFinalizado(p);

      if (modoVista === 'finalizados') {
        if (!esCerrado) return false; // En Finalizados solo deben aparecer expediciones cerradas
      } else {
        if (esCerrado) return false; // En Sin Asignar y Seguimiento Activo NO deben colarse pedidos ya finalizados
      }

      const tieneSeguimiento = tieneSeguimientoActivo(p);

      if (modoVista === 'hoy_sin_asignar' && tieneSeguimiento) {
        return false; // En Pedidos del Día solo pedidos abiertos sin gestor ni seguimiento activo
      }
      if (modoVista === 'seguimiento_activo' && !tieneSeguimiento) {
        return false; // Solo pedidos con seguimiento activo
      }

      // 1. Filtro por Fecha: En Finalizados por defecto es 'TODOS' (Histórico completo)
      const targetFecha = filterFechaModo === 'HOY' 
        ? fechaOperativaHoy 
        : (filterFechaModo === 'MANANA' || filterFechaModo === 'MAÑANA')
          ? fechaManana
          : filterFechaModo === 'AYER'
            ? fechaAyer
            : filterFechaModo === 'ESPECIFICA' 
              ? (fechaEspecifica || fechaOperativaHoy) 
              : null;

      if (targetFecha) {
        const esMatchFecha = esPedidoDeFecha(p, targetFecha);
        if (!esMatchFecha) return false;
      }

      // 2. Filtro por Horario Manual exacto (ej. "18:00" para descarga/carga/ambos)
      if (horaManualInput.trim()) {
        if (!coincideHorarioManual(p, horaManualInput, filterHoraTipoHito)) return false;
      }

      // 2b. Filtro rápido de Alertas Horarias activas (Pre-alerta -30m o Alerta #1/#2/#3 cada 15m)
      if (filtroSoloAlertasHorarias) {
        if (!evaluarAlertaHorariaPedido(p, nowAlertaTick, fechaOperativaHoy).tieneAlerta) return false;
      }

      // 2c. Filtro por Horas / Turno / Ventana de Carga y/o Descarga (OrderFlow / Operador)
      if (filterHoraModo !== 'TODAS') {
        if (filterHoraModo === 'RANGO') {
          const [hD, mD] = (horaDesde || '00:00').split(':').map(Number);
          const [hH, mH] = (horaHasta || '23:59').split(':').map(Number);
          const targetDesde = (Number.isFinite(hD) ? hD : 0) * 60 + (Number.isFinite(mD) ? mD : 0);
          const targetHasta = (Number.isFinite(hH) ? hH : 24) * 60 + (Number.isFinite(mH) ? mH : 0);

          const { carga, descarga } = obtenerRangosCargaYDescarga(p);
          const matchCarga = coincideRangoHorario(carga, targetDesde, targetHasta);
          const matchDescarga = coincideRangoHorario(descarga, targetDesde, targetHasta);

          if (filterHoraTipoHito === 'CARGA' && !matchCarga) return false;
          if (filterHoraTipoHito === 'DESCARGA' && !matchDescarga) return false;
          if (filterHoraTipoHito === 'AMBAS' && !matchCarga && !matchDescarga) return false;
        } else {
          const rango = obtenerRangoHorasPedido(p);
          if (!rango) return false;

          if (filterHoraModo === 'MADRUGADA') {
            // 00:00 a 08:00
            const coincide = (rango.inicio >= 0 && rango.inicio < 8 * 60) || 
                             (rango.fin > 0 && rango.fin <= 8 * 60);
            if (!coincide) return false;
          } else if (filterHoraModo === 'MANANA') {
            // 06:00 / 08:00 a 14:00 (MOM1)
            const coincide = rango.turno === 'MOM1' || 
                             (rango.inicio >= 6 * 60 && rango.inicio < 14 * 60) || 
                             (rango.fin > 6 * 60 && rango.fin <= 14 * 60);
            if (!coincide) return false;
          } else if (filterHoraModo === 'TARDE') {
            // 14:00 a 20:00 / 22:00 (MOM2)
            const coincide = rango.turno === 'MOM2' || 
                             (rango.inicio >= 14 * 60 && rango.inicio < 22 * 60) || 
                             (rango.fin > 14 * 60 && rango.fin <= 22 * 60);
            if (!coincide) return false;
          } else if (filterHoraModo === 'NOCHE') {
            // 20:00 a 06:00 (Nocturno TOP) - cruza medianoche
            const coincide = rango.turno === 'NOCTURNO' || 
                             rango.inicio >= 20 * 60 || 
                             rango.fin >= 20 * 60 || 
                             rango.inicio < 6 * 60 || 
                             rango.fin < 6 * 60;
            if (!coincide) return false;
          }
        }
      }

      // Búsqueda general (por pedido, celular/móvil, chofer, matrícula, destino, etc.)
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase().trim();
        const termDigits = term.replace(/\D/g, '');

        let matchPhone = false;
        if (termDigits.length >= 4) {
          const telDigits = String(p.telefono || '').replace(/\D/g, '');
          const telTransDigits = String(p.telefono_tms || '').replace(/\D/g, '');
          const obsDigits = String(p.observaciones || '').replace(/\D/g, '');
          const infoTte = resolverTransporteYConductor(p);
          const choferDigits = String(infoTte?.telefono || '').replace(/\D/g, '');

          matchPhone = 
            telDigits.includes(termDigits) || 
            telTransDigits.includes(termDigits) || 
            choferDigits.includes(termDigits) || 
            obsDigits.includes(termDigits) ||
            (termDigits.startsWith('34') && termDigits.length >= 7 && (
              telDigits.includes(termDigits.slice(2)) ||
              choferDigits.includes(termDigits.slice(2))
            ));
        }

        const match = 
          matchPhone ||
          (p.pedido || '').toLowerCase().includes(term) ||
          (p.referencia || '').toLowerCase().includes(term) ||
          (p.matricula || p.matricula_tms || '').toLowerCase().includes(term) ||
          (p.telefono || '').toLowerCase().includes(term) ||
          (p.lugar_destino || p.nombre_destino || '').toLowerCase().includes(term) ||
          (p.lugar_origen || '').toLowerCase().includes(term) ||
          (p.conductor || p.chofer || p.ajeno || '').toLowerCase().includes(term) ||
          (p.observaciones || '').toLowerCase().includes(term);
        if (!match) return false;
      }

      if (filterCliente !== 'TODOS' && (p.cliente || '').toUpperCase() !== filterCliente.toUpperCase()) return false;
      if (filterZona !== 'TODAS' && resolverZonaPedido(p).toUpperCase() !== filterZona.toUpperCase()) return false;

      // Filtro por Tipo de Flota (Flota Propia OrderFlow vs Transportista Ajeno)
      if (filterFlota !== 'TODOS') {
        const ajenoStr = String(p.ajeno || '').toLowerCase().trim();
        const esPropia = !ajenoStr || ajenoStr.includes('propia') || ajenoStr.includes('orderflow');
        if (filterFlota === 'PROPIA' && !esPropia) return false;
        if (filterFlota === 'AJENO' && esPropia) return false;
      }

      if (filterEstadoTransporte !== 'TODOS' && (p.estado_transporte || 'Disponible') !== filterEstadoTransporte) return false;
      if (filterEstadoEM !== 'TODOS' && (p.estado || p.estado_event_management || '') !== filterEstadoEM) return false;
      if (filterEstadoPedido !== 'TODOS' && (p.estado_pedido || p.estado || 'Pendiente') !== filterEstadoPedido) return false;
      if (filterResponsable !== 'TODOS') {
        const respVal = (p.responsable || '').trim();
        const gestVal = (p.gestor || '').trim();
        const ownerVal = (respVal && respVal.toLowerCase() !== 'sin asignar')
          ? respVal
          : ((gestVal && gestVal.toLowerCase() !== 'sin asignar') ? gestVal : '');
        if (filterResponsable === '__SIN_GESTOR__') {
          if (ownerVal !== '') return false;
        } else if (ownerVal.toLowerCase() !== filterResponsable.trim().toLowerCase()) {
          return false;
        }
      }
      // Filtro inteligente de albaranes por prioridad
      if (filterAlbaran !== 'TODOS') {
        const rank = getAlbaranPriorityRank(p);
        if (filterAlbaran === 'POR_VALIDAR' && rank !== 1) return false;
        if (filterAlbaran === 'SIN_ALBARAN' && rank !== 2) return false;
        if (filterAlbaran === 'RECHAZADO' && rank !== 3) return false;
        if (filterAlbaran === 'APROBADO' && rank !== 4) return false;
        if (filterAlbaran === 'SOLICITADO') {
          const estAlb = (p.estado_albaran || '').toLowerCase();
          if (estAlb !== 'solicitado') return false;
        }
        if (filterAlbaran === 'Recibido' && rank !== 1) return false;
        if (filterAlbaran === 'Pendiente' && rank !== 2) return false;
      }

      // Filtro rápido de Mis Seguimientos / Mis Finalizados
      if (filtroSoloMisSeguimientos) {
        if (p.responsable !== currentUserEmail && p.gestor !== currentUserEmail) return false;
      }

      // Filtro rápido: Descargados sin albarán válido (incluye rechazados con URL antigua)
      if (filtroSoloSinAlbaran) {
        if (modoVista === 'finalizados') {
          const rAlb = getAlbaranPriorityRank(p);
          if (rAlb !== 2 && rAlb !== 3) return false;
        } else if (!esDescargadoSinAlbaranValido(p)) {
          return false;
        }
      }

      // Filtro rápido: Albarán por validar (Recibido pendiente de aprobación)
      if (filtroSoloPorValidar) {
        if (getAlbaranPriorityRank(p) !== 1) return false;
      }

      // Filtro rápido de Contrastar Carga (Reglas oficiales MOM1, MOM2 y Nocturno TOP)
      if (filtroContrastarCarga) {
        if (!esPedidoDeFecha(p, fechaOperativaHoy) && !esPedidoDeFecha(p, fechaManana)) return false;
        if (!evaluarContrasteCarga(p, null, fechaOperativaHoy).requiereContraste) return false;
      }

      // Filtro rápido por Acción Recomendada del Piloto IA (1 clic)
      if (filtroAccionPiloto !== 'TODOS') {
        const pilotoItem = evaluarPilotoIA(p, fechaOperativaHoy);
        if (filtroAccionPiloto === 'ALBARAN') {
          if (!['PEDIR_ALBARAN', 'REPEDIR_ALBARAN', 'VALIDAR_ALBARAN'].includes(pilotoItem.accionCodigo)) return false;
        } else if (pilotoItem.accionCodigo !== filtroAccionPiloto) {
          return false;
        }
      }

      // Filtro rápido de Pedidos Multiparada / Múltiples referencias o mismo camión
      if (filtroSoloMultiparada) {
        const esMultiRef = esPedidoMultiparadaTexto(p);
        const mat = (p.remolque || p.matricula || p.matricula_tms || '').trim().toUpperCase();
        const f = resolverFechaOperativa(p);
        const key = `${f}___${mat}`;
        const esMultiCamion = Boolean(mat && (mapaMultiparadasPorCamion.get(key)?.length > 1));
        if (!esMultiRef && !esMultiCamion) return false;
      }

      return true;
    }).sort((a, b) => {
      // Prioridad estricta si se ordena por columna Albarán: 1º Por Validar -> 2º Sin Albarán -> 3º Rechazados -> 4º Aprobados
      if (sortField === 'albaran') {
        const rankA = getAlbaranPriorityRank(a);
        const rankB = getAlbaranPriorityRank(b);
        if (rankA !== rankB) {
          return sortAsc ? rankB - rankA : rankA - rankB;
        }
      }
      if (sortField === 'actualizado_en') {
        const fA = resolverFechaOperativa(a) || '';
        const fB = resolverFechaOperativa(b) || '';
        if (fA !== fB) {
          return sortAsc ? fA.localeCompare(fB) : fB.localeCompare(fA);
        }
        const actA = a.actualizado_en || '';
        const actB = b.actualizado_en || '';
        if (actA !== actB) {
          return sortAsc ? actA.localeCompare(actB) : actB.localeCompare(actA);
        }
        return String(b.pedido || '').localeCompare(String(a.pedido || ''));
      }
      let valA = a[sortField] || '';
      let valB = b[sortField] || '';
      if (valA < valB) return sortAsc ? -1 : 1;
      if (valA > valB) return sortAsc ? 1 : -1;
      return 0;
    });
  }, [pedidos, modoVista, filterFechaModo, fechaOperativaHoy, fechaManana, fechaAyer, fechaEspecifica, filterHoraModo, filterHoraTipoHito, horaManualInput, filtroSoloAlertasHorarias, nowAlertaTick, horaDesde, horaHasta, filtroSoloMisSeguimientos, filtroSoloMultiparada, filtroSoloSinAlbaran, filtroSoloPorValidar, filtroContrastarCarga, filtroAccionPiloto, mapaMultiparadasPorCamion, currentUserEmail, searchTerm, filterCliente, filterZona, filterFlota, filterEstadoTransporte, filterEstadoEM, filterEstadoPedido, filterResponsable, filterAlbaran, sortField, sortAsc, actionTick]);

  // Contador vivo de pedidos en la jornada actual con alerta horaria (-30m preventiva o vencida cada 15m)
  const alertasHorariasCount = useMemo(() => {
    if (modoVista === 'finalizados') return 0;
    let total = 0;
    for (const p of pedidos) {
      if (evaluarAlertaHorariaPedido(p, nowAlertaTick, fechaOperativaHoy).tieneAlerta) total += 1;
    }
    return total;
  }, [pedidos, modoVista, nowAlertaTick, fechaOperativaHoy]);

  useEffect(() => {
    if (typeof onFilteredCountChange === 'function') {
      onFilteredCountChange(filteredPedidos.length, pedidos.length);
    }
  }, [onFilteredCountChange, filteredPedidos.length, pedidos.length]);

  // Resetear a la página 1 cuando cambian los filtros o la vista
  useEffect(() => {
    setCurrentPage(1);
  }, [
    modoVista, searchTerm, filterFechaModo, fechaEspecifica, filterHoraModo,
    filterHoraTipoHito, horaDesde, horaHasta, filterCliente, filterZona, filterFlota,
    filterEstadoTransporte, filterEstadoEM, filterEstadoPedido,
    filterResponsable, filterAlbaran, filtroSoloMisSeguimientos,
    filtroSoloMultiparada, filtroSoloSinAlbaran, filtroSoloPorValidar,
    filtroContrastarCarga, filtroAccionPiloto
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredPedidos.length / pageSize));
  const paginatedPedidos = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredPedidos.slice(start, start + pageSize);
  }, [filteredPedidos, currentPage, pageSize]);

  // 1º Albaranes recibidos pendientes de validar/aprobar (Prioridad 1)
  const albaranesPorValidar = useMemo(() => {
    return filteredPedidos.filter(p => getAlbaranPriorityRank(p) === 1);
  }, [filteredPedidos]);

  // 2º Pedidos descargados pendientes de albarán válido (sin albarán o rechazados con URL vieja)
  const albaranesPendientes = useMemo(() => {
    return filteredPedidos.filter(p =>
      modoVista === 'finalizados'
        ? (getAlbaranPriorityRank(p) === 2 || getAlbaranPriorityRank(p) === 3)
        : esDescargadoSinAlbaranValido(p)
    );
  }, [filteredPedidos, modoVista]);

  const albaranesConTelefono = useMemo(() => {
    return albaranesPendientes.filter(p => p.telefono && p.telefono.trim() !== '' && p.telefono.toLowerCase() !== 'sin teléfono' && p.telefono.toLowerCase() !== 'sin telefono');
  }, [albaranesPendientes]);

  // Acciones de Aprobación y Rechazo de Albarán con persistencia y eventos
  const handleAprobarAlbaran = async (p) => {
    const token = session?.access_token || '';
    const pedNum = String(p.pedido);
    
    // Actualización visual reactiva inmediata: al aprobar albarán, el viaje pasa a Finalizado
    p.estado = 'Finalizado';
    p.estado_transporte = 'Completado';
    p.estado_pedido = 'Descargado';
    p.estado_event_management = 'Finalizado';
    p.estado_albaran = 'Aprobado';
    p.tiene_albaran = true;
    p.albaran_aprobado_por = currentUserEmail;
    p.albaran_aprobado_en = new Date().toISOString();

    try {
      const res = await fetch(`/api/pedidos/${pedNum}/albaran-review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ action: 'aprobar' })
      });

      if (!res.ok) {
        await fetch(`/api/pedidos/${pedNum}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            estado: 'Finalizado',
            estado_transporte: 'Completado',
            estado_pedido: 'Descargado',
            estado_event_management: 'Finalizado',
            estado_albaran: 'Aprobado',
            tiene_albaran: true,
            albaran_aprobado_por: currentUserEmail,
            albaran_aprobado_en: new Date().toISOString(),
            comentario: `Albarán validado y aprobado por ${currentUserEmail} el ${new Date().toLocaleTimeString('es-ES')}. Viaje Finalizado.`
          })
        });
      }
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error("Error aprobando albarán:", err);
    }
  };

  const handleRechazarAlbaran = async (p, motivo, notificar = true) => {
    const token = session?.access_token || '';
    const pedNum = String(p.pedido);

    p.estado_albaran = 'Rechazado';
    p.albaran_motivo_rechazo = motivo;

    try {
      const res = await fetch(`/api/pedidos/${pedNum}/albaran-review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ action: 'rechazar_borroso', motivo: motivo, notificar_whatsapp: notificar })
      });

      if (!res.ok) {
        await fetch(`/api/pedidos/${pedNum}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            estado_albaran: 'Rechazado',
            albaran_motivo_rechazo: motivo,
            comentario: `Albarán rechazado (${motivo}) por ${currentUserEmail}`
          })
        });
      }
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error("Error rechazando albarán:", err);
    }
  };

  const handleCopiarSolicitudTráfico = async () => {
    if (albaranesPendientes.length === 0) return;
    const headers = ['#', 'Pedido', 'Destino / Cliente', 'Matrícula', 'Chofer / Flota', 'Teléfono', 'Estado Albarán'];
    const filasData = albaranesPendientes.map((p, idx) => [
      idx + 1,
      p.pedido || 'S/N',
      p.nombre_destino || p.lugar_destino || p.cliente || '-',
      p.remolque || p.matricula_tms || 'Sin Matrícula',
      p.conductor || p.ajeno || 'Sin Chofer',
      p.telefono || 'Sin Teléfono',
      p.estado_albaran || 'Pendiente'
    ]);

    const tsvContent = [
      headers.join('\t'),
      ...filasData.map(fila => fila.join('\t'))
    ].join('\n');

    const htmlContent = `
      <table border="1" style="border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; text-align: left;">
        <thead>
          <tr style="background-color: #fef3c7; font-weight: bold; border-bottom: 2px solid #fde68a;">
            ${headers.map(h => `<th style="padding: 6px 10px; border: 1px solid #fde68a;">${h}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${filasData.map((fila, idx) => `
            <tr style="background-color: ${idx % 2 === 0 ? '#ffffff' : '#fffbeb'};">
              ${fila.map(celda => `<td style="padding: 5px 10px; border: 1px solid #fed7aa;">${celda}</td>`).join('')}
            </tr>
          `).join('')}
        </tbody>
      </table>
    `.trim();

    try {
      if (typeof window !== 'undefined' && window.isSecureContext && navigator.clipboard && window.ClipboardItem) {
        const item = new ClipboardItem({
          'text/plain': new Blob([tsvContent], { type: 'text/plain' }),
          'text/html': new Blob([htmlContent], { type: 'text/html' })
        });
        await navigator.clipboard.write([item]);
      } else {
        await copyToClipboard(tsvContent);
      }
      setAlbaranesFeedback("✔ Tabla cuadrada de albaranes copiada para Excel / Teams.");
      setTimeout(() => setAlbaranesFeedback(null), 4000);
    } catch (e) {
      await copyToClipboard(tsvContent);
    }
  };

  const handleMarcarTodosSolicitados = async () => {
    if (albaranesPendientes.length === 0) return;
    setBatchSolicitando(true);
    try {
      const token = session?.access_token || '';
      const promises = albaranesPendientes.map(p => {
        p.estado_albaran = 'Solicitado';
        return fetch(`/api/pedidos/${p.pedido}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({
            estado_albaran: 'Solicitado',
            comentario: `Albarán solicitado en lote por ${session?.user?.email || 'Gestor'} el ${new Date().toLocaleTimeString('es-ES')}`
          })
        });
      });

      await Promise.allSettled(promises);
      setAlbaranesFeedback(`✔ Se han marcado ${albaranesPendientes.length} pedidos como 'Albarán Solicitado'.`);
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error("Error marcando albaranes solicitados:", err);
      setAlbaranesFeedback("⚠️ Error al actualizar el estado de los albaranes.");
    } finally {
      setBatchSolicitando(false);
      setTimeout(() => setAlbaranesFeedback(null), 4000);
    }
  };

  // Ejecución real tras confirmación explícita del gestor
  const ejecutarTomarSeguimiento = async (p) => {
    const pedNum = p.pedido;
    setLoadingSeguimientoPedido(pedNum);

    const yaAsignadoAMi = (p.responsable === currentUserEmail || p.gestor === currentUserEmail);
    const nuevoResponsable = yaAsignadoAMi ? '' : currentUserEmail;
    const nuevoGestor = yaAsignadoAMi ? '' : currentUserEmail;
    const nuevoEstado = yaAsignadoAMi ? 'Pendiente' : 'En seguimiento';

    // Actualización visual inmediata (optimistic UI)
    p.responsable = nuevoResponsable;
    p.gestor = nuevoGestor;
    p.estado = nuevoEstado;
    p.estado_event_management = nuevoEstado;
    if (yaAsignadoAMi) {
      p.ultimo_gestor = currentUserEmail;
    }

    try {
      const token = session?.access_token || '';
      const payload = {
        responsable: nuevoResponsable,
        gestor: nuevoGestor,
        estado: nuevoEstado,
        comentario: yaAsignadoAMi 
          ? `Seguimiento liberado por ${currentUserEmail}. Se conserva registro histórico de su gestión.` 
          : `Seguimiento tomado por ${currentUserEmail} el ${new Date().toLocaleTimeString('es-ES')}`
      };
      if (yaAsignadoAMi) {
        payload.ultimo_gestor = currentUserEmail;
      }

      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        if (onRefresh) onRefresh();
      }
    } catch (err) {
      console.error("Error al actualizar seguimiento del pedido:", err);
    } finally {
      setLoadingSeguimientoPedido(null);
    }
  };

  // Solicitar confirmación antes de tomar (o liberar) un pedido
  const handleTomarSeguimiento = (p, e, skipConfirm = false) => {
    if (e) e.stopPropagation();
    if (skipConfirm) {
      return ejecutarTomarSeguimiento(p);
    }
    setConfirmTomarTarget({ mode: 'single', pedido: p });
  };

  // Liberar seguimiento (para el administrador sobre cualquier gestor o para el propio gestor)
  const handleLiberarSeguimiento = async (p, e) => {
    if (e) e.stopPropagation();
    const pedNum = p.pedido;
    setLoadingSeguimientoPedido(pedNum);

    const emLower = String(p.estado_event_management || '').toLowerCase();
    const debeResetearEM = emLower.includes('seguimiento') || emLower.includes('gesti');

    // Actualización visual inmediata sin sobrescribir comentarios operativos
    p.responsable = '';
    p.gestor = '';
    p.estado = 'Pendiente';
    if (debeResetearEM) {
      p.estado_event_management = 'Pendiente';
    }
    setActionTick(t => t + 1);

    try {
      const token = session?.access_token || '';
      const payload = {
        responsable: '',
        gestor: '',
        estado: 'Pendiente',
      };
      if (debeResetearEM) {
        payload.estado_event_management = 'Pendiente';
      }

      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (res.ok && onRefresh) {
        onRefresh();
      }
    } catch (err) {
      console.error("Error al liberar seguimiento del pedido:", err);
    } finally {
      setLoadingSeguimientoPedido(null);
    }
  };

  // ─── ACCIONES DE CONTRASTE Y VIGILANCIA (REGLAS OPERATIVAS) ───────────────

  // 1. Switch de Contraste de Descarga (Pendiente -> Contrastada -> Descargada)
  const handleToggleContrasteDescarga = async (p, e) => {
    if (e) e.stopPropagation();
    const pedNum = p.pedido;
    const estadoActual = p.contraste_descarga || 'Pendiente';
    const nuevoEstado = siguienteEstadoDescarga(estadoActual);

    // Actualización visual optimista inmediata
    p.contraste_descarga = nuevoEstado;
    p.usuario_contraste_descarga = currentUserEmail;
    p.fecha_contraste_descarga = new Date().toISOString();
    setActionTick(t => t + 1);
    if (nuevoEstado === 'Descargada') {
      p.estado_pedido = 'Descargado';
    }

    try {
      const token = session?.access_token || '';
      const payload = {
        contraste_descarga: nuevoEstado,
        usuario_contraste_descarga: currentUserEmail,
        fecha_contraste_descarga: new Date().toISOString()
      };
      if (nuevoEstado === 'Descargada') {
        payload.estado_pedido = 'Descargado';
      }

      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });
      if (res.ok && onRefresh) {
        onRefresh();
      }
    } catch (err) {
      console.error('Error al actualizar contraste de descarga:', err);
    }
  };

  // 2. Confirmación de Carga TOP (Desactiva badge persistente de CONTRASTAR CARGA)
  const handleConfirmarCargaTop = async (p, e) => {
    if (e) e.stopPropagation();
    const pedNum = p.pedido;

    // Actualización visual optimista inmediata
    p.carga_confirmada_top = true;
    setActionTick(t => t + 1);
    p.estado_pedido = 'Recogido';
    if (!p.estado_transporte || p.estado_transporte === 'Disponible') {
      p.estado_transporte = 'En ruta';
    }

    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          carga_confirmada_top: true,
          estado_pedido: 'Recogido',
          estado_transporte: 'En ruta',
          comentario: `Carga contrastada y confirmada por ${currentUserEmail} el ${new Date().toLocaleTimeString('es-ES')}`
        })
      });
      if (res.ok && onRefresh) {
        onRefresh();
      }
    } catch (err) {
      console.error('Error al confirmar carga TOP:', err);
    }
  };

  // 3. Switch de Modo de Vigilancia de Bot (Normal -> Mínima -> Solo Gestor)
  const handleToggleModoVigilancia = async (p, e) => {
    if (e) e.stopPropagation();
    const pedNum = p.pedido;
    const modoActual = p.modo_vigilancia_bot || 'NORMAL';
    const nuevoModo = siguienteModoVigilancia(modoActual);

    // Actualización visual optimista inmediata
    p.modo_vigilancia_bot = nuevoModo;
    setActionTick(t => t + 1);

    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          modo_vigilancia_bot: nuevoModo
        })
      });
      if (res.ok && onRefresh) {
        onRefresh();
      }
    } catch (err) {
      console.error('Error al alternar modo vigilancia del bot:', err);
    }
  };

  // 1-Click: Llamar directamente en Telefonía IP y registrar trazabilidad automática (+1 conteo)
  const handleRegistrarLlamadaRapida = async (p, e) => {
    if (e) e.stopPropagation();
    const tel = p.telefono;
    const infoTelefonia = normalizarTelefonoTelefonia(tel);
    const trazaTelefonia = construirTrazabilidadTelefonia(gestorIniciales);

    if (infoTelefonia.valido) {
      copyToClipboard(infoTelefonia.numeroLimpio).catch(() => {});
      window.location.href = infoTelefonia.dialUrl;
    }

    if (onLogAction) {
      await onLogAction(p.pedido, 'LLAMADA_REGISTRADA', trazaTelefonia, {
        canal: 'TELEFONIA_IP',
        phone: infoTelefonia.numeroLimpio || tel || '',
      });
    } else if (onQuickAction) {
      await onQuickAction(p.pedido, 'llamada', trazaTelefonia, tel);
    }
  };

  const handleSort = (field) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  // Pedidos en rojo / incompletos (sin matrícula, sin teléfono o sin contacto 0/2)
  const pedidosIncompletos = useMemo(() => {
    return filteredPedidos.filter(p => {
      if (filterFechaModo === 'TODOS' && !esPedidoDeFecha(p, fechaOperativaHoy)) return false;
      const esCerrado = (p.estado || '').toLowerCase().includes('cerrad') || (p.estado || '').toLowerCase().includes('finaliz');
      if (esCerrado) return false;
      const sinRemolque = !p.remolque || p.remolque === 'Sin Asignar' || p.remolque.trim() === '';
      const sinTelefono = !p.telefono || p.telefono.trim() === '' || p.telefono === 'Sin Teléfono' || p.telefono === 'SIN DATOS';
      const contactos = calcularContactosPedido(p);
      const sinContacto = contactos === 0 && (!p.responsable || p.responsable.trim() === '');
      return sinRemolque || sinTelefono || sinContacto;
    });
  }, [filteredPedidos, filterFechaModo, fechaOperativaHoy]);

  const handleCopiarFaltantesTeams = async () => {
    const listaACopiar = pedidosIncompletos.length > 0 ? pedidosIncompletos : filteredPedidos;
    if (listaACopiar.length === 0) {
      alert("⚠️ No hay pedidos en la vista actual para copiar.");
      return;
    }

    const headers = [
      'Número de Pedido',
      'Lugar Destino',
      'Fecha',
      'Rango de Descarga',
      'Estado (Último Estado)'
    ];

    const cleanCell = (v) => String(v || '').replace(/[\r\n\t]+/g, ' ').trim();

    const filasData = listaACopiar.map(p => {
      const dest = p.nombre_destino || p.lugar_destino || 'Destino por confirmar';
      const lugar = (p.lugar_destino && p.nombre_destino && p.lugar_destino !== p.nombre_destino) ? ` (${p.lugar_destino})` : '';
      const destinoCompleto = `${dest}${lugar}`;
      const fechaOp = resolverFechaOperativa(p) || '-';
      const rawVentana = p.ventana_descarga_texto || p.hora_entrega_drive || p.periodo_descarga_tms || '';
      const ventana = formatearVentanaHoraria(rawVentana, '00:00 - 23:59');
      const piloto = evaluarPilotoIA(p, fechaOperativaHoy);
      const ultimoEstado = piloto.hitoLabel || p.estado_event_management || p.estado_pedido || p.estado || 'Pendiente';

      return [
        cleanCell(p.pedido),
        cleanCell(destinoCompleto),
        cleanCell(fechaOp),
        cleanCell(ventana),
        cleanCell(ultimoEstado)
      ];
    });

    // 1. Formato TSV (Tab-Separated Values): Pega directamente en celdas cuadradas de Excel
    const tsvContent = [
      headers.join('\t'),
      ...filasData.map(fila => fila.join('\t'))
    ].join('\n');

    // 2. Formato HTML Table: Teams y Microsoft 365 lo reconocen como tabla interactiva con bordes
    const htmlContent = `
      <table border="1" style="border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; text-align: left;">
        <thead>
          <tr style="background-color: #f1f5f9; font-weight: bold; border-bottom: 2px solid #cbd5e1;">
            ${headers.map(h => `<th style="padding: 6px 10px; border: 1px solid #cbd5e1;">${h}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${filasData.map((fila, idx) => `
            <tr style="background-color: ${idx % 2 === 0 ? '#ffffff' : '#f8fafc'};">
              ${fila.map(celda => `<td style="padding: 5px 10px; border: 1px solid #e2e8f0;">${celda}</td>`).join('')}
            </tr>
          `).join('')}
        </tbody>
      </table>
    `.trim();

    try {
      if (typeof window !== 'undefined' && window.isSecureContext && navigator.clipboard && window.ClipboardItem) {
        const item = new ClipboardItem({
          'text/plain': new Blob([tsvContent], { type: 'text/plain' }),
          'text/html': new Blob([htmlContent], { type: 'text/html' })
        });
        await navigator.clipboard.write([item]);
      } else {
        await copyToClipboard(tsvContent);
      }
      setAlbaranesFeedback(`📋 Tabla de ${pedidosIncompletos.length} pedidos copiada en formato cuadrícula para Excel / Teams.`);
      setTimeout(() => setAlbaranesFeedback(null), 4000);
      alert(`📋 ¡Tabla copiada en formato cuadrado para Excel y Teams!\n\nAl pegarla con Ctrl+V en Excel o Teams se colocará automáticamente en su cuadrícula de celdas.`);
    } catch (e) {
      const ok = await copyToClipboard(tsvContent);
      if (ok) {
        alert(`📋 ¡Tabla de pedidos copiada en formato Excel (TSV)!\n\nPégala directamente en Excel o Teams.`);
      } else {
        alert("⚠️ No se pudo copiar al portapapeles automáticamente.");
      }
    }
  };

  // Badges de colores
  const getEstadoBadge = (p) => {
    const est = (p.estado || p.estado_pedido || '').toLowerCase();
    const trans = (p.estado_transporte || '').toLowerCase();
    const estAlb = (p.estado_albaran || '').toLowerCase();
    const tieneDoc = Boolean(p.tiene_albaran || p.albaran_documento_url || p.foto_albaran || p.url_albaran || estAlb === 'aprobado' || estAlb === 'validado' || estAlb === 'recibido');
    const hasPhone = p.telefono && p.telefono.trim() !== '' && p.telefono !== 'SIN DATOS';
    const isDescargadoSinAlbaran = est.includes('descargad') && (!p.tiene_albaran && p.estado_albaran !== 'Recibido');

    // 🟢 Verde: cerrado / finalizado o si ya tiene albarán (entrega completada)
    if (tieneDoc || est.includes('cerrado') || est.includes('finalizado')) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5"></span>
          Finalizado
        </span>
      );
    }

    // 🔴 Rojo: Incidencias explícitas, rechazos o falta crítica de teléfono
    if (est.includes('rechaz') || est.includes('incidencia') || trans.includes('incidencia') || !hasPhone || isDescargadoSinAlbaran || (p.alerta && p.alerta.includes('demora'))) {
      const label = (!hasPhone) 
        ? 'Sin Teléfono' 
        : (est.includes('rechaz')) 
        ? 'Rechazo Muelle' 
        : (est.includes('incidencia') || trans.includes('incidencia')) 
        ? 'Incidencia' 
        : isDescargadoSinAlbaran 
        ? 'Sin Albarán' 
        : 'Demora';
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-300 dark:border-rose-800 animate-pulse">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mr-1.5"></span>
          {label}
        </span>
      );
    }

    // 🟣 Púrpura / Cian: En destino o descargando en muelle del cliente
    if (est.includes('destino') || trans.includes('destino') || est.includes('descargando') || trans.includes('descargando')) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-100 text-cyan-900 dark:bg-cyan-950/70 dark:text-cyan-300 border border-cyan-300 dark:border-cyan-800">
          <span className="w-1.5 h-1.5 rounded-full bg-cyan-500 mr-1.5"></span>
          En Destino (Muelle)
        </span>
      );
    }

    // 🟡 Amarillo: seguimiento pendiente de cerrar o atención requerida
    if (est.includes('seguimiento') || p.alerta2 || trans === 'detenido') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 mr-1.5"></span>
          Atención Req.
        </span>
      );
    }

    // 🔵 Azul: en ruta / tránsito normal
    if (trans === 'en ruta' || est.includes('tránsito') || est.includes('curso')) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-300 dark:border-blue-800">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-500 mr-1.5"></span>
          En Ruta
        </span>
      );
    }

    // Default gris
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700">
        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 mr-1.5"></span>
        {p.estado || p.estado_pedido || 'Pendiente'}
      </span>
    );
  };

  const getAlbaranBadge = (p) => {
    const rank = getAlbaranPriorityRank(p);
    const hasImage = Boolean(p.albaran_documento_url || p.foto_albaran || p.url_albaran);

    // 1º Por Validar (Tiene foto o está recibido, esperando visto bueno del operador)
    if (rank === 1) {
      return (
        <div className="flex items-center space-x-1">
          <span className="text-[10px] font-bold text-purple-700 dark:text-purple-300 flex items-center bg-purple-50 dark:bg-purple-950/60 px-1.5 py-0.5 rounded border border-purple-200 dark:border-purple-800">
            <Clock className="w-3 h-3 mr-1 inline text-purple-600" />
            Por Validar
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPedidoAprobarAlbaran(p);
              setModalAprobarAlbaranOpen(true);
            }}
            className="text-[9px] px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white font-bold cursor-pointer transition shadow-2xs flex items-center gap-1 active:scale-95"
            title="Abrir imagen y validar albarán para facturación"
          >
            <Eye className="w-3 h-3" />
            <span>Validar</span>
          </button>
        </div>
      );
    }

    // 4º Aprobado / Validado
    if (rank === 4) {
      return (
        <div className="flex items-center space-x-1">
          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800" title={p.albaran_aprobado_por ? `Aprobado por ${p.albaran_aprobado_por}` : 'Albarán validado y aprobado'}>
            <CheckCircle className="w-3 h-3 mr-1 inline text-emerald-600" />
            Aprobado
          </span>
          {hasImage && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPedidoAprobarAlbaran(p);
                  setModalAprobarAlbaranOpen(true);
                }}
                className="p-1 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Ver imagen del albarán aprobado"
              >
                <Eye className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  descargarAlbaranArchivo(p.albaran_documento_url || p.foto_albaran || p.url_albaran, p.pedido);
                }}
                className="p-1 rounded text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Descargar albarán validado"
              >
                <Download className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              </button>
            </>
          )}
        </div>
      );
    }

    // 3º Rechazado / Requiere nueva foto
    if (rank === 3) {
      return (
        <div className="flex items-center space-x-1">
          <span className="text-[10px] font-bold text-rose-700 dark:text-rose-300 flex items-center bg-rose-50 dark:bg-rose-950/60 px-1.5 py-0.5 rounded border border-rose-200 dark:border-rose-800" title={p.albaran_motivo_rechazo || 'Requiere nueva foto nítida'}>
            <AlertCircle className="w-3 h-3 mr-1 inline text-rose-600" />
            Rechazado
          </span>
          {p.telefono && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSolicitarAlbaran && onSolicitarAlbaran(p);
              }}
              className="text-[9px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100 font-bold cursor-pointer"
              title="Re-solicitar foto clara por WhatsApp"
            >
              Re-pedir
            </button>
          )}
        </div>
      );
    }

    // 2º Solicitado o Sin Albarán
    const estado = p.estado_albaran || 'Pendiente';
    if (estado === 'Solicitado') {
      return (
        <div className="flex items-center space-x-1">
          <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 flex items-center">
            <Clock className="w-3 h-3 mr-1 inline" />
            Solicitado
          </span>
          {p.telefono && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSolicitarAlbaran && onSolicitarAlbaran(p);
              }}
              className="text-[9px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100 font-bold cursor-pointer"
              title="Reenviar solicitud por WhatsApp"
            >
              Reenviar
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="flex items-center space-x-1">
        <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500 flex items-center">
          <AlertCircle className="w-3 h-3 mr-1 inline text-rose-500" />
          Sin Albarán
        </span>
        {p.telefono && p.telefono !== 'Sin teléfono' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSolicitarAlbaran && onSolicitarAlbaran(p);
            }}
            className="text-[9px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 font-bold cursor-pointer transition ml-1 shadow-2xs"
            title="Solicitar albarán al conductor por WhatsApp bajo demanda"
          >
            Pedir
          </button>
        )}
      </div>
    );
  };

  // Agrupación en franjas horarias colapsables (Agenda Operativa Pro — Azul Rey)
  const franjaGrupos = useMemo(() => {
    const grupos = [
      { id: 'MADRUGADA', label: 'Franja Madrugada · 00:00 – 08:00', icon: 'moon', defaultOpen: false, items: [] },
      { id: 'MANANA', label: 'Franja Mañana · 08:00 – 14:00', icon: 'sun', defaultOpen: true, items: [] },
      { id: 'TARDE', label: 'Franja Tarde · 14:00 – 20:00', icon: 'sunset', defaultOpen: true, items: [] },
      { id: 'NOCHE', label: 'Franja Noche · 20:00 – 06:00', icon: 'moon', defaultOpen: false, items: [] },
      { id: 'ABIERTA', label: 'Franja Abierta / Todo el día · 00:00 – 23:59', icon: 'clock', defaultOpen: true, items: [] },
    ];
    for (const p of paginatedPedidos) {
      const { descarga, carga } = obtenerRangosCargaYDescarga(p);
      const refRango = descarga || carga;
      if (!refRango || refRango.esDiaCompleto) {
        grupos[4].items.push(p);
      } else {
        const min = refRango.inicio % 1440;
        if (min < 8 * 60) grupos[0].items.push(p);
        else if (min < 14 * 60) grupos[1].items.push(p);
        else if (min < 20 * 60) grupos[2].items.push(p);
        else grupos[3].items.push(p);
      }
    }
    return grupos.filter((g) => g.items.length > 0);
  }, [paginatedPedidos]);

  const selectedPedidosList = useMemo(() => {
    if (selectedPedidoIds.size === 0) return [];
    return filteredPedidos.filter((p) => selectedPedidoIds.has(String(p.pedido)));
  }, [filteredPedidos, selectedPedidoIds]);

  const toggleSelectPedido = (pedidoNum, e) => {
    if (e) e.stopPropagation();
    const key = String(pedidoNum);
    setSelectedPedidoIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectGroup = (items, e) => {
    if (e) e.stopPropagation();
    const keys = items.map((p) => String(p.pedido));
    const allSelected = keys.length > 0 && keys.every((k) => selectedPedidoIds.has(k));
    setSelectedPedidoIds((prev) => {
      const next = new Set(prev);
      if (allSelected) keys.forEach((k) => next.delete(k));
      else keys.forEach((k) => next.add(k));
      return next;
    });
  };

  const handleBatchAction = async (tipo, skipConfirm = false) => {
    if (selectedPedidosList.length === 0 || batchWorking) return;
    if (tipo === 'tomar' && !skipConfirm) {
      const porTomar = selectedPedidosList.filter((p) => p.responsable !== currentUserEmail);
      if (porTomar.length === 0) return;
      setConfirmTomarTarget({ mode: 'batch', pedidos: porTomar });
      return;
    }
    setBatchWorking(true);
    try {
      for (const p of selectedPedidosList) {
        if (tipo === 'tomar') {
          if (p.responsable !== currentUserEmail) {
            await ejecutarTomarSeguimiento(p);
          }
        } else if (tipo === 'liberar') {
          await handleLiberarSeguimiento(p);
        } else if (tipo === 'confirmar_carga') {
          await handleConfirmarCargaTop(p);
        } else if (tipo === 'pedir_albaran') {
          if (onSolicitarAlbaran && p.telefono && !['sin teléfono', 'sin telefono', 'sin datos'].includes(String(p.telefono).toLowerCase())) {
            await onSolicitarAlbaran(p);
          }
        }
      }
      setSelectedPedidoIds(new Set());
    } finally {
      setBatchWorking(false);
    }
  };

  const resetAllFilters = () => {
    handleCambiarFechaModo((modoVista === 'finalizados' || (modoVista === 'seguimiento_activo' && role === 'administrator')) ? 'TODOS' : 'HOY');
    setFilterHoraModo('TODAS');
    setHoraManualInput('');
    setFiltroSoloAlertasHorarias(false);
    setFiltroSoloMisSeguimientos(false);
    setFiltroSoloMultiparada(false);
    setFiltroSoloSinAlbaran(false);
    setFiltroSoloPorValidar(false);
    setFiltroContrastarCarga(false);
    setFiltroAccionPiloto('TODOS');
    setFilterCliente('TODOS');
    setFilterZona('TODAS');
    setFilterFlota('TODOS');
    setFilterAlbaran('TODOS');
    setFilterEstadoTransporte('TODOS');
    setFilterEstadoEM('TODOS');
    setFilterEstadoPedido('TODOS');
    setFilterResponsable('TODOS');
    setSearchTerm('');
  };

  const hasActiveFilters = (
    (modoVista === 'finalizados' || (modoVista === 'seguimiento_activo' && role === 'administrator') ? filterFechaModo !== 'TODOS' : filterFechaModo !== 'HOY') ||
    filterHoraModo !== 'TODAS' ||
    horaManualInput.trim() !== '' ||
    filtroSoloAlertasHorarias ||
    filtroSoloMisSeguimientos ||
    filtroSoloMultiparada ||
    filtroSoloSinAlbaran ||
    filtroSoloPorValidar ||
    filtroContrastarCarga ||
    filtroAccionPiloto !== 'TODOS' ||
    filterCliente !== 'TODOS' ||
    filterZona !== 'TODAS' ||
    filterFlota !== 'TODOS' ||
    filterAlbaran !== 'TODOS' ||
    filterEstadoPedido !== 'TODOS' ||
    filterEstadoTransporte !== 'TODOS' ||
    filterEstadoEM !== 'TODOS' ||
    filterResponsable !== 'TODOS' ||
    searchTerm !== ''
  );

  // Renderizador unificado de fila (12 cols) estilo Agenda Operativa Pro (Azul Rey)
  const renderAgendaRow = (p, idx) => {
    const keyStr = String(p.pedido);
    const isSelected = selectedPedidoIds.has(keyStr);
    const cambioNoLeido = cambiosNoLeidosPorPedido ? cambiosNoLeidosPorPedido[keyStr] : null;
    const marcaModificado = (!cambioNoLeido && pedidosModificadosPorPedido) ? pedidosModificadosPorPedido[keyStr] : null;
    const mat = (p.remolque || p.matricula || p.matricula_tms || '').trim().toUpperCase();
    const fDesc = resolverFechaOperativa(p);
    const keyCamion = `${fDesc}___${mat}`;
    const hermanosCamion = (mat && mapaMultiparadasPorCamion.get(keyCamion)) || [];
    const esMultiCamion = hermanosCamion.length > 1;
    const ordenCamion = hermanosCamion.indexOf(keyStr) + 1;
    const paradasDestino = dividirParadasDestino(p.lugar_destino || p.nombre_destino || '');
    const rawVentana = p.ventana_descarga_texto || p.hora_entrega_drive || p.periodo_descarga || p.periodo_descarga_tms || '';
    const ventanas = dividirVentanasHorarias(rawVentana);
    const infoTte = resolverTransporteYConductor(p, transportistasAjenos);
    const conductorLimpio = (infoTte.conductor || '').trim();
    const esConductorGenerico = !conductorLimpio ||
      conductorLimpio.toLowerCase().includes('conductor orderflow') ||
      conductorLimpio.toLowerCase().includes('conductor flota propia') ||
      infoTte.esMismoConductor;
    const piloto = evaluarPilotoIA(p, fechaOperativaHoy);
    const tieneTel = Boolean(infoTte.telefono);
    const esCerrado = modoVista === 'finalizados' || esPedidoCerradoOFinalizado(p);
    const gestorRaw = (p.responsable || p.gestor || '').trim();
    const gestorCorto = gestorRaw === currentUserEmail
      ? (gestorIniciales || 'YO')
      : gestorRaw
        ? gestorRaw.split('@')[0].slice(0, 6).toUpperCase()
        : '';
    const dotColor = esCerrado
      ? 'bg-teal-dot'
      : piloto.tipoBoton === 'completar_datos' || piloto.tipoBoton === 'verificar_carga'
        ? 'bg-amber-dot'
        : piloto.tipoBoton === 'verificar_descarga'
          ? 'bg-indigo-brand'
          : 'bg-teal-dot';

    const partesF = fDesc ? fDesc.split('-') : [];
    const labelFecha = partesF.length === 3 ? `${partesF[2]}/${partesF[1]}` : fDesc;
    const esHoyF = fDesc === fechaOperativaHoy;
    const esMananaF = fDesc === fechaManana;
    const esAyerF = fDesc === fechaAyer;

    return (
      <div
        key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)}
        onClick={() => setSelectedRowPedido(p)}
        className={`px-4 py-2.5 grid grid-cols-12 items-center gap-3 transition text-xs ${
          isSelected
            ? 'bg-indigo-soft/55 dark:bg-blue-950/40 hover:bg-indigo-soft/80 dark:hover:bg-blue-950/55'
            : cambioNoLeido
              ? 'border-l-4 border-l-amber-dot bg-amber-50/40 dark:bg-amber-950/20 hover:bg-amber-50/75 dark:hover:bg-amber-950/35'
              : 'hover:bg-mist/70 dark:hover:bg-slate-800/45'
        }`}
      >
        {/* Col 1-2: Checkbox + Pedido + Refs */}
        <div className="col-span-12 md:col-span-2 flex items-start gap-2.5 min-w-0">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={(e) => toggleSelectPedido(p.pedido, e)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Seleccionar pedido ${p.pedido}`}
            className="mt-0.5 rounded border-slate-border dark:border-slate-700 text-indigo-brand focus:ring-indigo-brand cursor-pointer shrink-0"
          />
          <div className="flex flex-col min-w-0 gap-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (cambioNoLeido && onMarcarCambioVisto) onMarcarCambioVisto(p.pedido, cambioNoLeido.creado_en);
                  if (onSelectPedido) onSelectPedido(p);
                }}
                className="font-mono text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline tabular-nums cursor-pointer text-left"
                title="Abrir ficha detallada del pedido"
              >
                #{p.pedido}
              </button>
              {cambioNoLeido && (
                <span className="px-1.5 py-0.5 rounded bg-amber-dot text-white text-[9px] font-semibold" title={cambioNoLeido.alerta_resumen || 'Dato actualizado'}>
                  Cambio
                </span>
              )}
              {!cambioNoLeido && marcaModificado && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 text-[9px] font-semibold">
                  Modif.{Number(marcaModificado.total_cambios) > 1 ? ` (${marcaModificado.total_cambios})` : ''}
                </span>
              )}
            </div>
            {p.referencia && (
              <span className="text-[11px] text-slate-muted dark:text-slate-400 font-mono truncate" title={p.referencia}>
                #{p.referencia.split(/[,/]+/)[0].trim()}
                {p.referencia.split(/[,/]+/).filter(Boolean).length > 1 ? ` +${p.referencia.split(/[,/]+/).filter(Boolean).length - 1}` : ''}
              </span>
            )}
            {esMultiCamion && (
              <span className="text-[10px] text-indigo-brand dark:text-blue-400 font-medium">
                Parada {ordenCamion}/{hermanosCamion.length}
              </span>
            )}
          </div>
        </div>

        {/* Col 3-4: Lugar de descarga + Cliente · Zona */}
        <div className="col-span-12 md:col-span-2 flex flex-col min-w-0">
          {paradasDestino.length > 1 ? (
            <div className="space-y-0.5">
              {paradasDestino.slice(0, 2).map((dest, dIdx) => (
                <span key={dIdx} className="text-xs font-semibold text-navy dark:text-white truncate block" title={dest}>
                  {dIdx + 1}. {dest}
                </span>
              ))}
              {paradasDestino.length > 2 && (
                <span className="text-[10px] text-slate-muted">+{paradasDestino.length - 2} paradas</span>
              )}
            </div>
          ) : (
            <span className="text-sm font-semibold text-navy dark:text-white truncate" title={paradasDestino[0] || p.nombre_destino || p.lugar_destino || 'Sin destino'}>
              {paradasDestino[0] || p.nombre_destino || p.lugar_destino || 'Destino asignado'}
            </span>
          )}
          <span className="text-xs text-slate-muted dark:text-slate-400 truncate">
            {p.cliente || 'CLIENTE_A'} · {resolverZonaPedido(p)}
          </span>
        </div>

        {/* Col 5-6: Fecha, Horarios (Carga y Descarga) y Alerta Horaria (-30m / cada 15m) */}
        {(() => {
          const hCargaRow = extraerHorarioCarga(p);
          const alertaRow = modoVista !== 'finalizados'
            ? evaluarAlertaHorariaPedido(p, nowAlertaTick, fechaOperativaHoy)
            : { tieneAlerta: false };
          return (
            <div className="col-span-6 md:col-span-2 flex flex-col items-start gap-1 min-w-0 overflow-hidden">
              {fDesc && (
                <span className="font-mono text-[11px] font-semibold text-navy dark:text-slate-200 tabular-nums truncate max-w-full">
                  {labelFecha}{esHoyF ? ' · Hoy' : esMananaF ? ' · Mañana' : esAyerF ? ' · Ayer' : ''}
                </span>
              )}
              <div className="flex flex-wrap items-center gap-1 max-w-full">
                <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 tabular-nums whitespace-nowrap" title="Horario de descarga">
                  {String(ventanas[0] || '00:00 – 23:59').replace(/(\d{1,2}:\d{2})(?::\d{2})?\.\d+/g, '$1')}
                </span>
                {hCargaRow && (
                  <span className="font-mono text-[10px] font-medium px-1.5 py-0.5 rounded bg-mist dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted dark:text-slate-300 tabular-nums whitespace-nowrap" title={`Horario de carga: ${hCargaRow.texto}`}>
                    C: {hCargaRow.texto}
                  </span>
                )}
              </div>
              {alertaRow.tieneAlerta && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSelectPedido) onSelectPedido(p);
                  }}
                  title={`${alertaRow.resumen} — Clic para validar en TMS o contactar`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] font-bold tabular-nums cursor-pointer transition ${
                    alertaRow.esPreventiva
                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                      : 'bg-rose-100 text-rose-900 dark:bg-rose-950/70 dark:text-rose-300 border border-rose-300 dark:border-rose-800'
                  }`}
                >
                  <Bell className="w-2.5 h-2.5 shrink-0" />
                  <span>{alertaRow.hito === 'CARGA' ? 'Carga' : 'Desc.'} · {alertaRow.esPreventiva ? `-${alertaRow.minutosRestantes}m` : `#${alertaRow.numeroAlerta} (+${alertaRow.minutosVencidos}m)`}</span>
                </button>
              )}
            </div>
          );
        })()}

        {/* Col 7-8: Transporte / Chofer / Teléfono */}
        <div className="col-span-6 md:col-span-2 flex flex-col min-w-0 overflow-hidden gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-mono text-xs font-semibold text-navy dark:text-slate-100 truncate">
              {infoTte.matricula}
            </span>
            {infoTte.empresa && (
              <span className="text-xs text-slate-muted dark:text-slate-400 truncate" title={infoTte.empresa}>
                · {infoTte.empresa}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {tieneTel ? (
              <>
                <button
                  type="button"
                  onClick={(e) => handleRegistrarLlamadaRapida({ ...p, telefono: infoTte.telefono }, e)}
                  title={`Llamar a ${formatearTelefonoVisual(infoTte.telefono)} en Telefonía IP (+1 contacto)`}
                  className="font-mono text-xs text-indigo-brand dark:text-blue-400 hover:underline inline-flex items-center gap-1 truncate cursor-pointer"
                >
                  <PhoneCall className="w-3 h-3 shrink-0" />
                  <span className="tabular-nums">{formatearTelefonoVisual(infoTte.telefono)}</span>
                </button>
                {(() => {
                  const telExcluido = esTelefonoExcluido(infoTte.telefono);
                  const tail9 = normalizarTelTail9(infoTte.telefono);
                  return (
                    <label
                      onClick={(e) => e.stopPropagation()}
                      title={
                        telExcluido
                          ? 'Número excluido de envíos masivos/automáticos en TODOS sus pedidos (conductor de confianza). Clic para quitar exclusión.'
                          : 'Marcar chulito para excluir este número de teléfono de envíos masivos/automáticos en todos los pedidos'
                      }
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 cursor-pointer select-none border transition-colors ${
                        telExcluido
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                          : 'bg-transparent border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:border-slate-400'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={telExcluido}
                        disabled={togglingExcludedTel === tail9}
                        onChange={(e) => handleToggleTelefonoExcluido(infoTte.telefono, conductorLimpio || p.ajeno || '', e)}
                        className="w-3 h-3 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                      />
                      <span>{telExcluido ? 'No masivo' : 'Excluir nº'}</span>
                    </label>
                  );
                })()}
              </>
            ) : (
              <span className="text-xs font-medium text-rose-ink dark:text-rose-400">Sin teléfono</span>
            )}
            {!esConductorGenerico && (
              <span className="text-[11px] text-slate-muted dark:text-slate-400 truncate hidden xl:inline" title={conductorLimpio}>
                · {conductorLimpio}
              </span>
            )}
          </div>
        </div>

        {/* Col 9-12: Gestor + Estado / Piloto IA + Albarán + Acciones */}
        <div className="col-span-12 md:col-span-4 flex items-center justify-end gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
          {/* Badge de Gestor en Seguimiento / Finalizados */}
          {gestorCorto && (
            <span
              className={`px-2 py-1 rounded-md border text-xs font-semibold tabular-nums ${
                gestorRaw === currentUserEmail
                  ? 'bg-indigo-soft dark:bg-blue-950 border-blue-200 dark:border-blue-800 text-indigo-brand dark:text-blue-300'
                  : 'bg-paper dark:bg-slate-800 border-slate-border dark:border-slate-700 text-navy dark:text-slate-200'
              }`}
              title={`Responsable: ${gestorRaw}`}
            >
              {gestorCorto}
            </span>
          )}

          {/* En Finalizados: badge de Albarán / POD */}
          {modoVista === 'finalizados' ? (
            <div className="flex items-center gap-1.5">
              {getAlbaranBadge(p)}
            </div>
          ) : (
            /* En Pedidos del Día / Seguimiento: Pill sobrio de Estado + Piloto IA */
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (piloto.tipoBoton === 'validar_albaran') {
                  setPedidoAprobarAlbaran(p);
                  setModalAprobarAlbaranOpen(true);
                } else if (piloto.tipoBoton === 'pedir_albaran') {
                  if (onSolicitarAlbaran && tieneTel) onSolicitarAlbaran(p);
                  else if (onSelectPedido) onSelectPedido(p);
                } else if (piloto.tipoBoton === 'verificar_carga') {
                  handleConfirmarCargaTop(p, e);
                } else if (piloto.tipoBoton === 'verificar_descarga') {
                  handleToggleContrasteDescarga(p, e);
                } else if (onSelectPedido) {
                  onSelectPedido(p);
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-700 text-xs font-medium whitespace-nowrap cursor-pointer transition"
              title={`${piloto.hitoLabel} · Piloto IA: ${piloto.accionLabel} — ${piloto.accionDetalle}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColor}`} />
              <span>{piloto.hitoLabel} · {piloto.accionLabel}</span>
            </button>
          )}

          {/* Botón rápido + Tomar (solo en Pedidos del Día sin asignar) */}
          {!esCerrado && !gestorRaw && (
            <button
              type="button"
              onClick={(e) => handleTomarSeguimiento(p, e)}
              disabled={loadingSeguimientoPedido === p.pedido}
              className="px-2.5 py-1 rounded-md bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Tomar este pedido en mi seguimiento"
            >
              {loadingSeguimientoPedido === p.pedido ? '...' : 'Tomar'}
            </button>
          )}

          {/* Menú Acciones (desplegable limpio estilo Azul Rey) */}
          <details className="relative">
            <summary className="list-none cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 text-xs font-semibold hover:bg-mist dark:hover:bg-slate-700 whitespace-nowrap">
              <span>Acciones</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-muted" />
            </summary>
            <div className="absolute right-0 mt-1 w-52 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl py-1 z-30">
              {!esCerrado && (
                <>
                  {gestorRaw === currentUserEmail ? (
                    <button
                      type="button"
                      onClick={(e) => handleTomarSeguimiento(p, e)}
                      className="w-full px-3 py-1.5 text-left text-xs font-medium text-rose-ink dark:text-rose-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Liberar seguimiento
                    </button>
                  ) : gestorRaw ? (
                    <>
                      <button
                        type="button"
                        onClick={(e) => handleTomarSeguimiento(p, e)}
                        className="w-full px-3 py-1.5 text-left text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Reasignar a mi cuenta
                      </button>
                      {role === 'administrator' && (
                        <button
                          type="button"
                          onClick={(e) => handleLiberarSeguimiento(p, e)}
                          className="w-full px-3 py-1.5 text-left text-xs font-medium text-rose-ink dark:text-rose-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                        >
                          Liberar (Admin)
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => handleTomarSeguimiento(p, e)}
                      className="w-full px-3 py-1.5 text-left text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Tomar seguimiento
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => handleConfirmarCargaTop(p, e)}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Confirmar carga (Ya cargó)
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleToggleContrasteDescarga(p, e)}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Avanzar descarga
                  </button>
                </>
              )}

              {modoVista === 'finalizados' && (
                <>
                  {onSolicitarAlbaran && tieneTel && (
                    <button
                      type="button"
                      onClick={() => onSolicitarAlbaran(p)}
                      className="w-full px-3 py-1.5 text-left text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Pedir albarán (WhatsApp)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPedidoAprobarAlbaran(p);
                      setModalAprobarAlbaranOpen(true);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Validar / Subir POD
                  </button>
                </>
              )}

              <div className="my-1 border-t border-slate-border dark:border-slate-800" />
              {onOpenWhatsApp && (
                <button
                  type="button"
                  onClick={() => onOpenWhatsApp(p)}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                >
                  Abrir WhatsApp conductor
                </button>
              )}
              {onQuickAction && (
                <button
                  type="button"
                  onClick={() => onQuickAction(p.pedido, 'ping_estado', null, p.telefono)}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                >
                  Enviar ping de estado
                </button>
              )}
              <button
                type="button"
                onClick={(e) => handleRegistrarLlamadaRapida(p, e)}
                className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
              >
                Llamar Telefonía IP (+1)
              </button>
              {tieneTel && (
                <button
                  type="button"
                  onClick={(e) => handleToggleModoVigilancia(p, e)}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium text-slate-muted dark:text-slate-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                >
                  Bot: {getVisualModoVigilancia(p.modo_vigilancia_bot).label} (cambiar)
                </button>
              )}
              <div className="my-1 border-t border-slate-border dark:border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  if (cambioNoLeido && onMarcarCambioVisto) onMarcarCambioVisto(p.pedido, cambioNoLeido.creado_en);
                  if (onSelectPedido) onSelectPedido(p);
                }}
                className="w-full px-3 py-1.5 text-left text-xs font-semibold text-navy dark:text-white hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
              >
                Ver ficha detallada
              </button>
            </div>
          </details>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {/* ── TOP HEADER AZUL REY (AGENDA OPERATIVA PRO) ── */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight tabular-nums">
            {modoVista === 'hoy_sin_asignar'
              ? `Agenda de Pedidos · ${filterFechaModo === 'HOY' ? fechaOperativaHoy : filterFechaModo === 'MANANA' || filterFechaModo === 'MAÑANA' ? fechaManana : filterFechaModo === 'AYER' ? fechaAyer : filterFechaModo === 'ESPECIFICA' ? (fechaEspecifica || fechaOperativaHoy) : `Histórico (${filteredPedidos.length})`}`
              : modoVista === 'finalizados'
                ? `Finalizados / POD · ${filteredPedidos.length.toLocaleString()}`
                : `Seguimiento Operativo · ${filteredPedidos.length.toLocaleString()} activos`}
          </h1>
          <p className="text-sm text-slate-muted dark:text-slate-400 truncate">
            {modoVista === 'hoy_sin_asignar'
              ? 'Vista operativa por franja de descarga con selección en lote y toma en 1 clic.'
              : modoVista === 'finalizados'
                ? 'Histórico por día de expediciones entregadas y control de albaranes (POD).'
                : 'Monitoreo de pedidos en curso, gestor asignado, contraste de carga y albaranes.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Buscador rápido colapsable (solo esta vista) */}
          {(() => {
            const nombreEntorno = modoVista === 'hoy_sin_asignar'
              ? 'Pedidos del Día'
              : modoVista === 'finalizados'
                ? 'Finalizados'
                : 'Seguimiento';
            return searchExpanded || searchTerm ? (
              <label className="relative flex items-center w-72 transition-all duration-200">
                <Search className="w-4 h-4 text-indigo-brand dark:text-blue-400 absolute left-2.5 pointer-events-none" />
                <input
                  ref={searchBoxRef}
                  type="text"
                  placeholder={`Filtrar en ${nombreEntorno}...`}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  onBlur={() => {
                    if (!searchTerm.trim()) setSearchExpanded(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setSearchTerm('');
                      setSearchExpanded(false);
                    }
                  }}
                  className="w-full pl-8 pr-24 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-indigo-brand/70 dark:border-blue-500 text-xs text-navy dark:text-slate-100 placeholder-slate-muted focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none shadow-sm"
                />
                <span className="absolute right-7 px-1.5 py-0.5 rounded bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[10px] font-semibold text-slate-muted dark:text-slate-300 pointer-events-none">
                  Esta vista
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearchTerm('');
                    setSearchExpanded(false);
                  }}
                  className="absolute right-2 text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                  title="Cerrar buscador"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </label>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchExpanded(true);
                  setTimeout(() => searchBoxRef.current?.focus(), 20);
                }}
                aria-label={`Buscar solo en ${nombreEntorno}`}
                title={`Buscar solo en ${nombreEntorno} (vista actual)`}
                className="w-9 h-9 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-indigo-brand dark:hover:text-blue-400 hover:border-indigo-brand/60 flex items-center justify-center transition cursor-pointer"
              >
                <Search className="w-4 h-4" />
              </button>
            );
          })()}

          {/* Toggle Franjas colapsables / Tabla plana (en Pedidos del Día y Seguimiento) */}
          {modoVista !== 'finalizados' && (
            <div className="inline-flex p-0.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700" role="group" aria-label="Modo de visualización">
              <button
                type="button"
                onClick={() => setVistaAgrupada(true)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                  vistaAgrupada
                    ? 'bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300'
                    : 'text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                }`}
                title="Agrupar por franjas horarias colapsables (Madrugada, Mañana, Tarde, Noche)"
              >
                <Rows3 className="w-3.5 h-3.5" />
                <span>Franjas</span>
              </button>
              <button
                type="button"
                onClick={() => setVistaAgrupada(false)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                  !vistaAgrupada
                    ? 'bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300'
                    : 'text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                }`}
                title="Mostrar en listado plano continuo"
              >
                <LayoutList className="w-3.5 h-3.5" />
                <span>Tabla</span>
              </button>
            </div>
          )}

          {/* Acceso directo a Colas de Carga (90m) y Descarga (90m) */}
          {modoVista !== 'finalizados' && (
            <button
              type="button"
              onClick={() => {
                setModalAutoCargaTab(colasResumen.descarga > 0 && colasResumen.carga === 0 ? 'descarga_llamadas' : 'carga_llamadas');
                setModalAutoCargaOpen(true);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${
                (colasResumen.carga + colasResumen.descarga) > 0
                  ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50'
                  : 'bg-paper dark:bg-slate-900 border-slate-border dark:border-slate-700 text-navy dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              title={`Cola de Carga: ${colasResumen.carga} · Cola de Descarga: ${colasResumen.descarga}`}
            >
              <PhoneCall className={`w-3.5 h-3.5 ${(colasResumen.carga + colasResumen.descarga) > 0 ? 'animate-pulse text-rose-600 dark:text-rose-400' : 'text-emerald-600'}`} />
              <span>Colas</span>
              {(colasResumen.carga + colasResumen.descarga) > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold tabular-nums">
                  {colasResumen.carga + colasResumen.descarga}
                </span>
              )}
            </button>
          )}

          {/* Menú Opciones */}
          <details
            className="relative"
            onClick={(e) => {
              if (e.target.closest('button')) {
                e.currentTarget.open = false;
              }
            }}
          >
            <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-sm font-semibold text-navy dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800">
              <span>Opciones</span>
              <ChevronDown className="w-4 h-4 text-slate-muted" />
            </summary>
            <div className="absolute right-0 mt-1.5 w-60 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl py-1 z-30">
              {modoVista === 'finalizados' ? (
                <button
                  type="button"
                  onClick={() => {
                    const primerPorValidar = albaranesPorValidar[0] || filteredPedidos.find(p => getAlbaranPriorityRank(p) === 1);
                    if (primerPorValidar) {
                      setPedidoAprobarAlbaran(primerPorValidar);
                      setModalAprobarAlbaranOpen(true);
                    } else if (filteredPedidos.length > 0) {
                      setPedidoAprobarAlbaran(filteredPedidos[0]);
                      setModalAprobarAlbaranOpen(true);
                    } else {
                      alert('No hay expediciones para validar en la vista actual.');
                    }
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                >
                  <span>Validar albaranes</span>
                  {albaranesPorValidar.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-soft text-indigo-brand font-semibold tabular-nums">
                      {albaranesPorValidar.length}
                    </span>
                  )}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setModalMasivoModo('aceptar_hoy')}
                    className="w-full px-3 py-2 text-left text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-indigo-soft/60 dark:hover:bg-blue-950/50 flex items-center justify-between cursor-pointer"
                  >
                    <span>Aceptar pedido masivo (Hoy)</span>
                    <Send className="w-3.5 h-3.5 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalMasivoModo('consultar_carga')}
                    className="w-full px-3 py-2 text-left text-xs font-semibold text-navy dark:text-slate-100 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                  >
                    <span>Preguntar si ya cargó (WhatsApp)</span>
                    <MessageSquare className="w-3.5 h-3.5 shrink-0 text-teal-dot" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setModalAutoCargaTab('carga_llamadas');
                      setModalAutoCargaOpen(true);
                    }}
                    className="w-full px-3 py-2 text-left text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/40 flex items-center justify-between cursor-pointer"
                  >
                    <span>Colas Carga y Descarga (90m / 12h)</span>
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalMasivoModo('confirmar_cierre')}
                    className="w-full px-3 py-2 text-left text-xs font-semibold text-teal-dot dark:text-emerald-400 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                  >
                    <span>Confirmar si ya cerró (Masivo)</span>
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  </button>
                  <div className="my-1 border-t border-slate-border dark:border-slate-800" />
                  <button
                    type="button"
                    onClick={handleCopiarFaltantesTeams}
                    className="w-full px-3 py-2 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                  >
                    <span>Copiar para Teams / Excel</span>
                    {pedidosIncompletos.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-soft dark:bg-rose-950 text-rose-ink dark:text-rose-300 font-semibold tabular-nums">
                        {pedidosIncompletos.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const activar = !filtroContrastarCarga;
                      setFiltroContrastarCarga(activar);
                      if (activar) {
                        handleCambiarFechaModo('TODOS');
                        setFilterHoraModo('TODAS');
                        setFiltroSoloMisSeguimientos(false);
                        setFiltroSoloMultiparada(false);
                        setSearchTerm('');
                      } else {
                        handleCambiarFechaModo(defaultFechaModo, fechaOperativaHoy);
                      }
                    }}
                    className="w-full px-3 py-2 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                  >
                    <span>{filtroContrastarCarga ? '✓ Contrastar carga (activo)' : 'Contrastar carga'}</span>
                    <span className="text-slate-muted tabular-nums">{pedidosRequierenContraste.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowModalReglasCarga(true)}
                    className="w-full px-3 py-2 text-left text-xs font-medium text-slate-muted dark:text-slate-400 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Ver reglas de carga y turnos
                  </button>
                  {role === 'administrator' && modoVista === 'seguimiento_activo' && (
                    <>
                      <div className="my-1 border-t border-slate-border dark:border-slate-800" />
                      <button
                        type="button"
                        disabled={pedidos.length === 0}
                        onClick={() => setModalLiberarTodosOpen(true)}
                        className="w-full px-3 py-2 text-left text-xs font-semibold text-rose-ink dark:text-rose-400 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer disabled:opacity-50"
                      >
                        <span>Liberar todos</span>
                        <span className="tabular-nums">{pedidos.length}</span>
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </details>

          {/* CTA Principal */}
          {modoVista === 'finalizados' ? (
            <button
              type="button"
              onClick={() => setModalPedirAlbaranesOpen(true)}
              className="px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-sm font-semibold transition-colors whitespace-nowrap shadow-sm cursor-pointer tabular-nums"
              title="Abrir asistente para solicitar albaranes pendientes a conductores o tráfico"
            >
              Pedir Albaranes ({albaranesPendientes.length})
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setModalCLIENTE_BOpen(true)}
              className="px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-sm font-semibold transition-colors whitespace-nowrap shadow-sm cursor-pointer"
              title="Dar de alta manualmente o pegar en lote pedidos de CLIENTE_A o CLIENTE_B"
            >
              + Nuevo Pedido
            </button>
          )}
        </div>
      </header>

      {/* ── BARRA DE FILTROS OPERATIVA UNIFICADA (AZUL REY) ── */}
      <section aria-label="Filtros de agenda" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Izquierda: Tabs de jornada + Selector 24h / Día */}
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Jornada" className="inline-flex p-0.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800">
              <button
                role="tab"
                aria-selected={filterFechaModo === 'HOY'}
                type="button"
                onClick={() => handleCambiarFechaModo('HOY', fechaOperativaHoy)}
                title={`Jornada de hoy (${fechaOperativaHoy})`}
                className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer tabular-nums ${
                  filterFechaModo === 'HOY'
                    ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                    : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                }`}
              >
                Hoy
              </button>
              {modoVista !== 'finalizados' && (
                <button
                  role="tab"
                  aria-selected={filterFechaModo === 'MANANA' || filterFechaModo === 'MAÑANA'}
                  type="button"
                  onClick={() => handleCambiarFechaModo('MANANA', fechaManana)}
                  title={`Jornada de mañana (${fechaManana})`}
                  className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer tabular-nums ${
                    filterFechaModo === 'MANANA' || filterFechaModo === 'MAÑANA'
                      ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                      : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                  }`}
                >
                  Mañana
                </button>
              )}
              <button
                role="tab"
                aria-selected={filterFechaModo === 'AYER'}
                type="button"
                onClick={() => handleCambiarFechaModo('AYER', fechaAyer)}
                title={`Jornada de ayer (${fechaAyer})`}
                className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer tabular-nums ${
                  filterFechaModo === 'AYER'
                    ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                    : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                }`}
              >
                Ayer
              </button>
              <button
                role="tab"
                aria-selected={filterFechaModo === 'TODOS'}
                type="button"
                onClick={() => handleCambiarFechaModo('TODOS')}
                title="Histórico total sin filtro de fecha"
                className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer tabular-nums ${
                  filterFechaModo === 'TODOS'
                    ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                    : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                }`}
              >
                Histórico ({pedidos.length})
              </button>
            </div>

            {/* Selector de Día específico visible siempre en Agenda, Seguimiento y Finalizados */}
            <label
              title="Filtrar por un día específico"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs ${
                filterFechaModo === 'ESPECIFICA'
                  ? 'bg-indigo-soft dark:bg-blue-950/60 border-indigo-brand text-indigo-brand dark:text-blue-300'
                  : 'bg-mist dark:bg-slate-950 border-slate-border dark:border-slate-800 text-navy dark:text-slate-200'
              }`}
            >
              <Calendar className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400 shrink-0" />
              <span className="text-slate-muted dark:text-slate-400 font-medium">Día:</span>
              <input
                type="date"
                value={fechaEspecifica || fechaOperativaHoy}
                onFocus={() => handleCambiarFechaModo('ESPECIFICA', fechaEspecifica || fechaOperativaHoy)}
                onChange={(e) => handleCambiarFechaModo('ESPECIFICA', e.target.value)}
                className="bg-transparent border-0 p-0 text-xs font-mono font-semibold text-navy dark:text-slate-100 focus:ring-0 focus:outline-none cursor-pointer"
              />
            </label>

            {/* Selector 24h y horario manual (en Pedidos / Seguimiento) */}
            {modoVista !== 'finalizados' && (
              <div className="flex flex-wrap items-center gap-2">
                <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs ${
                  filterHoraModo !== 'TODAS'
                    ? 'bg-indigo-soft dark:bg-blue-950/60 border-indigo-brand/60 text-indigo-brand dark:text-blue-300'
                    : 'bg-mist dark:bg-slate-950 border-slate-border dark:border-slate-800 text-navy dark:text-slate-200'
                }`}>
                  <Clock className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400 shrink-0" />
                  <span className="text-slate-muted dark:text-slate-400 font-medium">24h:</span>
                  <select
                    aria-label="Franja horaria"
                    value={filterHoraModo}
                    onChange={(e) => setFilterHoraModo(e.target.value)}
                    className="bg-transparent border-0 p-0 pr-4 text-xs font-mono font-semibold text-navy dark:text-slate-100 focus:ring-0 focus:outline-none cursor-pointer"
                  >
                    <option value="TODAS">00:00 – 23:59</option>
                    <option value="MADRUGADA">00:00 – 08:00</option>
                    <option value="MANANA">08:00 – 14:00</option>
                    <option value="TARDE">14:00 – 20:00</option>
                    <option value="NOCHE">20:00 – 06:00</option>
                    <option value="RANGO">Rango ({horaDesde}–{horaHasta})</option>
                  </select>
                </div>

                {/* Horario manual estilo Excel (ej. -18:30, 17:30-, 18:00) para Carga / Descarga */}
                <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs ${
                  horaManualInput.trim()
                    ? 'bg-indigo-soft dark:bg-blue-950/60 border-indigo-brand text-indigo-brand dark:text-blue-300'
                    : 'bg-mist dark:bg-slate-950 border-slate-border dark:border-slate-800 text-navy dark:text-slate-200'
                }`}>
                  <select
                    aria-label="Tipo de horario manual"
                    value={filterHoraTipoHito}
                    onChange={(e) => setFilterHoraTipoHito(e.target.value)}
                    className="bg-transparent border-0 p-0 pr-1 text-[11px] font-semibold text-slate-muted dark:text-slate-300 focus:ring-0 focus:outline-none cursor-pointer"
                  >
                    <option value="AMBAS">Carga/Desc:</option>
                    <option value="CARGA">Carga:</option>
                    <option value="DESCARGA">Descarga:</option>
                  </select>
                  <input
                    type="text"
                    value={horaManualInput}
                    onChange={(e) => setHoraManualInput(e.target.value)}
                    placeholder="-18:30"
                    title="Escribe parte del horario como en Excel: ej. -18:30 (termina a las 18:30), 17:30- (inicia 17:30) o 18:00"
                    className="w-24 bg-transparent border-0 p-0 text-xs font-mono font-semibold text-navy dark:text-white placeholder:text-slate-400 focus:ring-0 focus:outline-none"
                  />
                  {horaManualInput && (
                    <button
                      type="button"
                      onClick={() => setHoraManualInput('')}
                      title="Limpiar horario manual"
                      className="text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Pill rápido de Alertas Horarias activas (-30m antes y cada 15m al vencer) */}
                <button
                  type="button"
                  onClick={() => setFiltroSoloAlertasHorarias((v) => !v)}
                  title="Ver pedidos a ≤30 min de vencer o ya vencidos (alertas cada 15 min)"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition cursor-pointer tabular-nums ${
                    filtroSoloAlertasHorarias
                      ? 'bg-rose-600 border-rose-600 text-white shadow-sm'
                      : alertasHorariasCount > 0
                        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-300 hover:border-rose-500'
                        : 'bg-mist dark:bg-slate-950 border-slate-border dark:border-slate-800 text-slate-muted hover:text-navy dark:hover:text-white'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5 shrink-0" />
                  <span>Alertas horario</span>
                  <span className={`px-1.5 py-0.2 rounded font-mono text-[11px] ${
                    filtroSoloAlertasHorarias ? 'bg-white/20 text-white' : 'bg-paper dark:bg-slate-800'
                  }`}>
                    {alertasHorariasCount}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Derecha: Selects sobrios + Popover Más */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Estado Piloto IA (en Pedidos/Seguimiento) o Albarán (en Finalizados) */}
            {modoVista === 'finalizados' ? (
              <select
                aria-label="Albarán"
                value={filterAlbaran}
                onChange={(e) => {
                  setFilterAlbaran(e.target.value);
                  setFiltroSoloPorValidar(false);
                  setFiltroSoloSinAlbaran(false);
                }}
                className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
              >
                {estadosAlbaran.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.id === 'TODOS' ? 'Albarán: Todos' : e.label}
                  </option>
                ))}
              </select>
            ) : (
              <select
                aria-label="Estado operativo Piloto IA"
                value={filtroAccionPiloto}
                onChange={(e) => setFiltroAccionPiloto(e.target.value)}
                className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
              >
                <option value="TODOS">Estado: Todos</option>
                <option value="VERIFICAR_CARGA">Verificar carga ({conteosPilotoIA.verificarCarga})</option>
                <option value="VERIFICAR_DESCARGA">Verificar descarga ({conteosPilotoIA.verificarDescarga})</option>
                <option value="COMPLETAR_DATOS">Falta matrícula / móvil ({conteosPilotoIA.datosFaltantes})</option>
                <option value="ALBARAN">Albarán / POD ({conteosPilotoIA.albaran})</option>
              </select>
            )}

            {/* Gestor / Responsable */}
            {modoVista === 'seguimiento_activo' && gestoresSeguimientoStats.length > 0 ? (
              <select
                aria-label="Gestor"
                value={filterResponsable}
                onChange={(e) => {
                  setFiltroSoloMisSeguimientos(false);
                  setFilterResponsable(e.target.value);
                }}
                className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
              >
                <option value="TODOS">Gestor: Todos ({pedidos.length})</option>
                {gestoresSeguimientoStats.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label} ({g.count})
                  </option>
                ))}
              </select>
            ) : (
              <select
                aria-label="Responsable"
                value={filterResponsable}
                onChange={(e) => setFilterResponsable(e.target.value)}
                className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
              >
                {responsables.map((r) => (
                  <option key={r} value={r}>
                    {r === 'TODOS' ? 'Resp: Todos' : r}
                  </option>
                ))}
              </select>
            )}

            {/* Cliente */}
            <select
              aria-label="Cliente"
              value={filterCliente}
              onChange={(e) => setFilterCliente(e.target.value)}
              className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
            >
              {clientes.map((c) => (
                <option key={c} value={c}>
                  {c === 'TODOS' ? 'Cliente: Todos' : c}
                </option>
              ))}
            </select>

            {/* Zona */}
            <select
              aria-label="Zona"
              value={filterZona}
              onChange={(e) => setFilterZona(e.target.value)}
              className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
            >
              {zonas.map((z) => (
                <option key={z} value={z}>
                  {z === 'TODAS' ? 'Zona: Todas' : z}
                </option>
              ))}
            </select>

            {/* Popover Más filtros */}
            <details className="relative">
              <summary className="list-none cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-muted" />
                <span>Más</span>
              </summary>
              <div className="absolute right-0 mt-1.5 w-64 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl p-3 flex flex-col gap-2 z-30">
                <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-mist dark:hover:bg-slate-800 text-xs text-navy dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filtroSoloMisSeguimientos}
                    onChange={() => setFiltroSoloMisSeguimientos(!filtroSoloMisSeguimientos)}
                    className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                  />
                  <span>{modoVista === 'finalizados' ? 'Mis finalizados' : 'Mis seguimientos'}</span>
                </label>

                <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-mist dark:hover:bg-slate-800 text-xs text-navy dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filtroSoloMultiparada}
                    onChange={() => setFiltroSoloMultiparada(!filtroSoloMultiparada)}
                    className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                  />
                  <span>Solo multiparada / múltiples refs</span>
                </label>

                {modoVista !== 'finalizados' && (
                  <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-mist dark:hover:bg-slate-800 text-xs text-navy dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={filtroContrastarCarga}
                      onChange={() => {
                        const activar = !filtroContrastarCarga;
                        setFiltroContrastarCarga(activar);
                        if (activar) {
                          handleCambiarFechaModo('TODOS');
                          setFilterHoraModo('TODAS');
                        } else {
                          handleCambiarFechaModo(defaultFechaModo, fechaOperativaHoy);
                        }
                      }}
                      className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                    />
                    <span>Contrastar carga ({pedidosRequierenContraste.length})</span>
                  </label>
                )}

                {(modoVista === 'finalizados' || modoVista === 'seguimiento_activo') && (
                  <>
                    <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-mist dark:hover:bg-slate-800 text-xs text-navy dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={filtroSoloPorValidar}
                        onChange={() => {
                          setFiltroSoloPorValidar(!filtroSoloPorValidar);
                          if (!filtroSoloPorValidar) setFiltroSoloSinAlbaran(false);
                        }}
                        className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                      />
                      <span>Albarán por validar ({albaranesPorValidar.length})</span>
                    </label>
                    <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-mist dark:hover:bg-slate-800 text-xs text-navy dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={filtroSoloSinAlbaran}
                        onChange={() => {
                          setFiltroSoloSinAlbaran(!filtroSoloSinAlbaran);
                          if (!filtroSoloSinAlbaran) setFiltroSoloPorValidar(false);
                        }}
                        className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                      />
                      <span>Descargados sin albarán ({albaranesPendientes.length})</span>
                    </label>
                  </>
                )}

                <div className="border-t border-slate-border dark:border-slate-800 pt-2 space-y-2">
                  <div>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Día específico</span>
                    <input
                      type="date"
                      value={fechaEspecifica || fechaOperativaHoy}
                      onChange={(e) => handleCambiarFechaModo('ESPECIFICA', e.target.value)}
                      className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-mono text-navy dark:text-slate-200"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Flota</span>
                    <select
                      value={filterFlota}
                      onChange={(e) => setFilterFlota(e.target.value)}
                      className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-slate-200"
                    >
                      <option value="TODOS">Todas las flotas</option>
                      <option value="PROPIA">Flota Propia OrderFlow</option>
                      <option value="AJENO">Transportistas Ajenos</option>
                    </select>
                  </div>
                  {modoVista !== 'finalizados' && (
                    <>
                      <div>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Albarán (POD)</span>
                        <select
                          value={filterAlbaran}
                          onChange={(e) => setFilterAlbaran(e.target.value)}
                          className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-slate-200"
                        >
                          {estadosAlbaran.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
                        </select>
                      </div>
                      <div>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Estado Transporte</span>
                        <select
                          value={filterEstadoTransporte}
                          onChange={(e) => setFilterEstadoTransporte(e.target.value)}
                          className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-slate-200"
                        >
                          {estadosTransporte.map((e) => <option key={e} value={e}>{e}</option>)}
                        </select>
                      </div>
                      <div>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Event Mgmt</span>
                        <select
                          value={filterEstadoEM}
                          onChange={(e) => setFilterEstadoEM(e.target.value)}
                          className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-slate-200"
                        >
                          {estadosEM.map((e) => <option key={e} value={e}>{e}</option>)}
                        </select>
                      </div>
                    </>
                  )}
                  <div>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block mb-0.5">Estado Pedido</span>
                    <select
                      value={filterEstadoPedido}
                      onChange={(e) => setFilterEstadoPedido(e.target.value)}
                      className="w-full px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-slate-200"
                    >
                      {estadosPedido.map((e) => <option key={e} value={e}>{e}</option>)}
                    </select>
                  </div>
                </div>
              </div>
            </details>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="px-2 py-1 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
              >
                Limpiar
              </button>
            )}
          </div>
        </div>

        {/* Panel de Rango Horario Personalizado (cuando filterHoraModo === 'RANGO') */}
        {filterHoraModo === 'RANGO' && (
          <div className="pt-2 border-t border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800">
                {[
                  { key: 'AMBAS', label: 'Carga y Descarga' },
                  { key: 'CARGA', label: 'Solo Carga' },
                  { key: 'DESCARGA', label: 'Solo Descarga' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setFilterHoraTipoHito(opt.key)}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                      filterHoraTipoHito === opt.key
                        ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 shadow-sm'
                        : 'text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  value={horaDesde}
                  onChange={(e) => setHoraDesde(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-mono font-semibold text-navy dark:text-slate-100"
                />
                <span className="text-slate-muted">–</span>
                <input
                  type="time"
                  value={horaHasta}
                  onChange={(e) => setHoraHasta(e.target.value)}
                  className="px-2 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-mono font-semibold text-navy dark:text-slate-100"
                />
              </div>
              <div className="flex items-center gap-1">
                {[
                  { label: '06-07h', d: '06:00', h: '07:00' },
                  { label: '07-08h', d: '07:00', h: '08:00' },
                  { label: '08-10h', d: '08:00', h: '10:00' },
                  { label: '14-16h', d: '14:00', h: '16:00' },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setHoraDesde(preset.d);
                      setHoraHasta(preset.h);
                    }}
                    className={`px-2 py-1 rounded-md text-[11px] font-mono font-semibold border transition cursor-pointer ${
                      horaDesde === preset.d && horaHasta === preset.h
                        ? 'bg-indigo-brand text-white border-indigo-brand'
                        : 'bg-paper dark:bg-slate-900 text-slate-muted dark:text-slate-300 border-slate-border dark:border-slate-700 hover:text-navy'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFilterHoraModo('TODAS')}
              className="text-xs font-semibold text-rose-ink dark:text-rose-400 hover:underline cursor-pointer"
            >
              Quitar rango
            </button>
          </div>
        )}
      </section>

      {/* ── ACTIVE BATCH ACTION STRIP (CUANDO HAY 1+ SELECCIONADOS) ── */}
      {selectedPedidosList.length > 0 && (
        <div className="rounded-xl bg-indigo-soft dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 px-4 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs min-w-0">
            <span className="px-2 py-0.5 rounded bg-indigo-brand text-white font-semibold tabular-nums shrink-0">
              {selectedPedidosList.length} {selectedPedidosList.length === 1 ? 'seleccionado' : 'seleccionados'}
            </span>
            <span className="font-medium text-navy dark:text-slate-100 truncate">
              #{selectedPedidosList[0].pedido} · {selectedPedidosList[0].lugar_destino || selectedPedidosList[0].nombre_destino || 'Sin destino'} ({selectedPedidosList[0].cliente || 'CLIENTE_A'})
              {selectedPedidosList.length > 1 ? ` y ${selectedPedidosList.length - 1} más` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {modoVista === 'hoy_sin_asignar' && (
              <button
                type="button"
                disabled={batchWorking}
                onClick={() => handleBatchAction('tomar')}
                className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-semibold text-indigo-brand dark:text-blue-300 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {batchWorking ? 'Procesando...' : 'Tomar'}
              </button>
            )}
            {modoVista !== 'finalizados' && (
              <>
                <button
                  type="button"
                  disabled={batchWorking}
                  onClick={() => setModalMasivoModo('aceptar_hoy')}
                  className="px-2.5 py-1 rounded-md bg-indigo-brand hover:bg-royal text-white text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Enviar solicitud de aceptación por WhatsApp (solo pedidos de Hoy)"
                >
                  Aceptar pedido (Hoy)
                </button>
                <button
                  type="button"
                  disabled={batchWorking}
                  onClick={() => setModalMasivoModo('confirmar_cierre')}
                  className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-teal-dot/50 text-xs font-semibold text-teal-dot dark:text-emerald-400 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Consultar masivamente si ya descargó/cerró (IA actualiza al responder)"
                >
                  Confirmar cierre
                </button>
              </>
            )}
            {modoVista !== 'finalizados' && (
              <div className="relative">
                <button
                  type="button"
                  disabled={batchWorking}
                  onClick={() => setYaCargoMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Elige si deseas confirmar que ya cargaron o preguntarles por WhatsApp"
                >
                  <span>Ya cargó</span>
                  <ChevronDown className={`w-3.5 h-3.5 text-slate-muted transition-transform ${yaCargoMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {yaCargoMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setYaCargoMenuOpen(false)}
                    />
                    <div className="absolute right-0 mt-1.5 w-64 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl py-1 z-30 overflow-hidden">
                      <button
                        type="button"
                        disabled={batchWorking}
                        onClick={() => {
                          setYaCargoMenuOpen(false);
                          handleBatchAction('confirmar_carga');
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-mist dark:hover:bg-slate-800 transition cursor-pointer flex items-start gap-2.5"
                      >
                        <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-navy dark:text-slate-100">Confirmar que ya cargó</div>
                          <div className="text-[11px] text-slate-muted leading-snug">Marca los seleccionados como cargados en el sistema</div>
                        </div>
                      </button>
                      <div className="my-0.5 border-t border-slate-border/70 dark:border-slate-800" />
                      <button
                        type="button"
                        disabled={batchWorking}
                        onClick={() => {
                          setYaCargoMenuOpen(false);
                          setModalMasivoModo('consultar_carga');
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-indigo-soft/60 dark:hover:bg-blue-950/50 transition cursor-pointer flex items-start gap-2.5"
                      >
                        <MessageSquare className="w-4 h-4 text-teal-dot dark:text-emerald-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-navy dark:text-slate-100">Enviar WhatsApp (¿Ya cargó?)</div>
                          <div className="text-[11px] text-slate-muted leading-snug">Consulta a estos conductores con el Bot activo</div>
                        </div>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {modoVista !== 'hoy_sin_asignar' && onSolicitarAlbaran && (
              <button
                type="button"
                disabled={batchWorking}
                onClick={() => handleBatchAction('pedir_albaran')}
                className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-semibold text-indigo-brand dark:text-blue-300 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                Pedir albarán
              </button>
            )}
            {modoVista === 'seguimiento_activo' && (
              <button
                type="button"
                disabled={batchWorking}
                onClick={() => handleBatchAction('liberar')}
                className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-medium text-rose-ink dark:text-rose-400 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                Liberar
              </button>
            )}
            {modoVista === 'hoy_sin_asignar' && (
              <button
                type="button"
                onClick={handleCopiarFaltantesTeams}
                className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                Copiar para Teams
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedPedidoIds(new Set())}
              className="px-2 py-1 text-xs font-medium text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
            >
              Limpiar
            </button>
          </div>
        </div>
      )}

      {/* ── LISTADO PRINCIPAL: FRANJAS COLAPSABLES (DEFECTO) O TABLA PLANA ── */}
      {filteredPedidos.length === 0 ? (
        <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 py-14 px-6 text-center">
          <div className="max-w-md mx-auto space-y-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400 mx-auto flex items-center justify-center">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display font-bold text-sm text-navy dark:text-white">
                {filterFechaModo === 'ESPECIFICA'
                  ? `No hay expediciones para la fecha ${fechaEspecifica || fechaOperativaHoy}`
                  : modoVista === 'finalizados'
                    ? 'No se encontraron expediciones finalizadas con los filtros aplicados'
                    : 'No se encontraron pedidos con los filtros aplicados'}
              </h3>
              <p className="text-xs text-slate-muted dark:text-slate-400 mt-1">
                {modoVista === 'finalizados'
                  ? `Hay ${pedidos.length.toLocaleString()} expediciones finalizadas registradas en el sistema.`
                  : `La jornada activa configurada es ${fechaOperativaHoy}.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {modoVista !== 'finalizados' && (
                <button
                  type="button"
                  onClick={() => handleCambiarFechaModo('HOY', fechaOperativaHoy)}
                  className="px-3 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold cursor-pointer transition"
                >
                  Ver Jornada de Hoy ({fechaOperativaHoy})
                </button>
              )}
              <button
                type="button"
                onClick={resetAllFilters}
                className="px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
              >
                Restablecer filtros ({pedidos.length})
              </button>
            </div>
          </div>
        </section>
      ) : vistaAgrupada && modoVista !== 'finalizados' ? (
        <div className="space-y-3">
          {franjaGrupos.map((grupo) => {
            const allGroupSelected = grupo.items.length > 0 && grupo.items.every((p) => selectedPedidoIds.has(String(p.pedido)));
            const forceOpen = grupo.defaultOpen || filterHoraModo === grupo.id || franjaGrupos.length === 1;

            return (
              <details
                key={grupo.id}
                open={forceOpen}
                className="group rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800"
              >
                <summary className="list-none cursor-pointer px-4 py-2.5 bg-mist dark:bg-slate-950 rounded-xl group-open:rounded-b-none group-open:border-b border-slate-border dark:border-slate-800 flex items-center justify-between hover:bg-slate-100/70 dark:hover:bg-slate-900/90 transition">
                  <div className="flex items-center gap-2">
                    <ChevronRight className="w-4 h-4 text-slate-muted group-open:rotate-90 transition-transform shrink-0" />
                    {grupo.icon === 'sun' ? (
                      <Sun className="w-4 h-4 text-indigo-brand dark:text-blue-400 shrink-0" />
                    ) : grupo.icon === 'sunset' ? (
                      <Sunset className="w-4 h-4 text-amber-dot dark:text-amber-400 shrink-0" />
                    ) : grupo.icon === 'moon' ? (
                      <Moon className="w-4 h-4 text-slate-muted shrink-0" />
                    ) : (
                      <Clock className="w-4 h-4 text-slate-muted shrink-0" />
                    )}
                    <h2 className="font-display font-bold text-sm text-navy dark:text-white">{grupo.label}</h2>
                  </div>
                  <span className="text-xs font-semibold text-slate-muted dark:text-slate-400 tabular-nums">
                    {grupo.items.length} {grupo.items.length === 1 ? 'pedido' : 'pedidos'}
                  </span>
                </summary>

                {/* Column Headers */}
                <div className="hidden md:grid px-4 py-2 bg-paper dark:bg-slate-900 border-b border-slate-border dark:border-slate-800 grid-cols-12 items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-muted dark:text-slate-400">
                  <div className="col-span-2 flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={allGroupSelected}
                      onChange={(e) => toggleSelectGroup(grupo.items, e)}
                      aria-label={`Seleccionar ${grupo.label}`}
                      className="rounded border-slate-border dark:border-slate-700 text-indigo-brand focus:ring-indigo-brand cursor-pointer"
                    />
                    <span>Pedido</span>
                  </div>
                  <div className="col-span-2">Lugar de descarga</div>
                  <div className="col-span-2">Franja horaria</div>
                  <div className="col-span-2">Transporte</div>
                  <div className="col-span-4 text-right">
                    {modoVista === 'seguimiento_activo' ? 'Gestor · Estado y acciones' : 'Estado y acciones'}
                  </div>
                </div>

                <div className="divide-y divide-slate-border dark:divide-slate-800/70">
                  {grupo.items.map((p, idx) => renderAgendaRow(p, idx))}
                </div>
              </details>
            );
          })}
        </div>
      ) : (
        /* Flat Table Card (Finalizados / POD o modo Tabla plana) */
        <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 overflow-hidden">
          <div className="px-4 py-2.5 bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {modoVista === 'finalizados' ? (
                <CheckCircle className="w-4 h-4 text-teal-dot shrink-0" />
              ) : (
                <LayoutList className="w-4 h-4 text-indigo-brand dark:text-blue-400 shrink-0" />
              )}
              <h2 className="font-display font-bold text-sm text-navy dark:text-white">
                {modoVista === 'finalizados'
                  ? `Finalizados · ${filterFechaModo === 'HOY' ? fechaOperativaHoy : filterFechaModo === 'AYER' ? fechaAyer : filterFechaModo === 'ESPECIFICA' ? (fechaEspecifica || fechaOperativaHoy) : 'Histórico completo'}`
                  : `Listado Plano · ${filteredPedidos.length.toLocaleString()} pedidos`}
              </h2>
            </div>
            <span className="text-xs font-semibold text-slate-muted dark:text-slate-400 tabular-nums">
              Mostrando {paginatedPedidos.length} de {filteredPedidos.length.toLocaleString()}
            </span>
          </div>

          {/* Column Headers */}
          <div className="hidden md:grid px-4 py-2 bg-paper dark:bg-slate-900 border-b border-slate-border dark:border-slate-800 grid-cols-12 items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-muted dark:text-slate-400 select-none">
            <div className="col-span-2 flex items-center gap-2.5">
              <input
                type="checkbox"
                checked={paginatedPedidos.length > 0 && paginatedPedidos.every((p) => selectedPedidoIds.has(String(p.pedido)))}
                onChange={(e) => toggleSelectGroup(paginatedPedidos, e)}
                aria-label="Seleccionar todos los pedidos de esta página"
                className="rounded border-slate-border dark:border-slate-700 text-indigo-brand focus:ring-indigo-brand cursor-pointer"
              />
              <button type="button" onClick={() => handleSort('pedido')} className="inline-flex items-center gap-1 hover:text-navy dark:hover:text-white cursor-pointer">
                <span>Pedido</span>
                <ArrowUpDown className="w-3 h-3" />
              </button>
            </div>
            <div className="col-span-2">
              <button type="button" onClick={() => handleSort('cliente')} className="inline-flex items-center gap-1 hover:text-navy dark:hover:text-white cursor-pointer">
                <span>Lugar de descarga</span>
              </button>
            </div>
            <div className="col-span-2">{modoVista === 'finalizados' ? 'Fecha y descarga' : 'Franja horaria'}</div>
            <div className="col-span-2">Transporte</div>
            <div className="col-span-4 text-right">
              {modoVista === 'finalizados' ? 'Cierre · Albarán y acciones' : 'Estado y acciones'}
            </div>
          </div>

          <div className="divide-y divide-slate-border dark:divide-slate-800/70">
            {paginatedPedidos.map((p, idx) => renderAgendaRow(p, idx))}
          </div>
        </section>
      )}

      {/* ── PAGINACIÓN LIMPIA AZUL REY ── */}
      {filteredPedidos.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 text-xs text-slate-muted dark:text-slate-300">
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              Mostrando <strong className="text-navy dark:text-white">{Math.min((currentPage - 1) * pageSize + 1, filteredPedidos.length)}</strong>–<strong className="text-navy dark:text-white">{Math.min(currentPage * pageSize, filteredPedidos.length)}</strong> de <strong className="text-navy dark:text-white">{filteredPedidos.length.toLocaleString()}</strong> pedidos
            </span>
            <select
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
              className="ml-1 px-2 py-1 rounded-lg border border-slate-border dark:border-slate-700 bg-mist dark:bg-slate-950 text-xs font-semibold text-navy dark:text-slate-200"
            >
              <option value={100}>100 / pág.</option>
              <option value={250}>250 / pág.</option>
              <option value={500}>500 / pág.</option>
            </select>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg border border-slate-border dark:border-slate-700 bg-mist dark:bg-slate-800 font-semibold text-navy dark:text-slate-200 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Anterior
              </button>
              <span className="px-2 font-semibold text-navy dark:text-white tabular-nums">
                Página {currentPage} de {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                className="px-3 py-1 rounded-lg border border-slate-border dark:border-slate-700 bg-mist dark:bg-slate-800 font-semibold text-navy dark:text-slate-200 disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Siguiente
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── MODAL: ALTA RÁPIDA DE PEDIDOS CLIENTE_B ── */}
      {/* ── MODAL: ALTA Y CARGA RÁPIDA DE PEDIDOS (CLIENTE_A / CLIENTE_B) ── */}
      {modalCLIENTE_BOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs animate-in fade-in duration-200">
          <div className={`w-full ${pedidosMasivos.length > 0 ? 'max-w-5xl' : 'max-w-2xl'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-2xl relative space-y-4 max-h-[90vh] overflow-y-auto transition-all duration-300`}>
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400">
                  <Truck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <span>Alta y Carga Rápida de Pedidos</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 font-mono font-bold">
                      CLIENTE_A / CLIENTE_B
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Pega filas directamente desde TMS o Excel para cargarlas automáticamente en el seguimiento activo.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalCLIENTE_BOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {cliente_bError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {cliente_bError}
              </div>
            )}

            {/* ── CAJA DE AUTOCOMPLETADO RÁPIDO DESDE TMS / EXCEL ── */}
            <div className="p-3.5 rounded-2xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/80 space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-black text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-amber-500" />
                  <span>Pegar Filas de TMS o Excel (Autocompletar Todo)</span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text) {
                        handleAutoPegarTMS(text);
                      } else {
                        alert("El portapapeles está vacío. Copia las filas en TMS o Excel primero.");
                      }
                    } catch (e) {
                      alert("Haz clic en el recuadro de abajo y presiona Ctrl + V para pegar.");
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer shadow-2xs"
                  title="Leer portapapeles y rellenar automáticamente"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  <span>Pegar del Portapapeles</span>
                </button>
              </div>

              <textarea
                rows={2}
                placeholder="Pega aquí una o varias filas copiadas de TMS o Excel con Ctrl + V..."
                onPaste={(e) => {
                  const text = e.clipboardData?.getData('text');
                  if (text) {
                    handleAutoPegarTMS(text);
                  }
                }}
                onChange={(e) => {
                  if (e.target.value) {
                    handleAutoPegarTMS(e.target.value);
                    e.target.value = '';
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-amber-300 dark:border-amber-800 rounded-xl focus:ring-2 focus:ring-amber-500 outline-none font-mono text-slate-800 dark:text-slate-200 shadow-2xs resize-none"
              />

              {pegadoExitoso && (
                <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 animate-in fade-in">
                  <CheckCircle className="w-3.5 h-3.5 inline text-emerald-500 shrink-0" />
                  {pedidosMasivos.length > 0
                    ? `¡Detectados ${pedidosMasivos.length} pedidos en bloque listos para importar!`
                    : '¡Fila importada con éxito! Todos los campos han sido rellenados.'}
                </p>
              )}
            </div>

            {pedidosMasivos.length > 0 ? (
              /* VISTA PREVIA Y ACCIÓN DE IMPORTACIÓN MASIVA - FORMATO IDÉNTICO A TABLA DE SEGUIMIENTO */
              <div className="space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2 px-1">
                  <div className="flex items-center space-x-2">
                    <span className="px-2.5 py-0.5 rounded-full bg-amber-500 text-slate-950 font-black text-xs">
                      {pedidosMasivos.length} pedidos
                    </span>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      ({pedidosMasivos.filter(p => p.cliente === 'CLIENTE_A').length} CLIENTE_A · {pedidosMasivos.filter(p => p.cliente !== 'CLIENTE_A').length} CLIENTE_B)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPedidosMasivos([])}
                    className="text-xs text-rose-500 hover:text-rose-700 dark:hover:text-rose-400 font-semibold cursor-pointer underline"
                  >
                    Volver a edición individual
                  </button>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
                  <div className="max-h-[50vh] overflow-y-auto">
                    <table className="w-full text-left font-sans text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10 text-[11px] font-bold text-slate-600 dark:text-slate-400 select-none">
                        <tr>
                          <th className="p-2.5 whitespace-nowrap">#</th>
                          <th className="p-2.5 whitespace-nowrap">Pedido / TTE</th>
                          <th className="p-2.5 whitespace-nowrap">Cliente / Zona</th>
                          <th className="p-2.5 whitespace-nowrap">Origen ➔ Destino</th>
                          <th className="p-2.5 whitespace-nowrap">Ventana de Descarga</th>
                          <th className="p-2.5 whitespace-nowrap">Transporte / Chofer</th>
                          <th className="p-2.5 whitespace-nowrap">Estado Inicial</th>
                          <th className="p-2.5 text-center whitespace-nowrap">Acción</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-mono text-[11px]">
                        {pedidosMasivos.map((p, idx) => {
                          const esCLIENTE_A = p.cliente === 'CLIENTE_A';
                          return (
                            <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                              <td className="p-2.5 text-slate-400 font-mono">{idx + 1}</td>

                              {/* Pedido / Ref */}
                              <td className="p-2.5 font-bold whitespace-nowrap">
                                <div className="space-y-1">
                                  <span className={`font-mono font-bold text-xs ${esCLIENTE_A ? 'text-indigo-600 dark:text-indigo-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                    {p.pedido}
                                  </span>
                                  {p.referencia && (
                                    <div className="flex flex-wrap gap-1 max-w-[180px]">
                                      <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-mono font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700" title={p.referencia}>
                                        #{p.referencia}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </td>

                              {/* Cliente / Zona */}
                              <td className="p-2.5 whitespace-nowrap font-sans">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  esCLIENTE_A 
                                    ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800' 
                                    : 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                                }`}>
                                  {p.cliente || 'CLIENTE_B'}
                                </span>
                                <span className="text-slate-400 text-[10px] block mt-0.5">{resolverZonaPedido(p)}</span>
                              </td>

                              {/* Origen ➔ Destino */}
                              <td className="p-2.5 whitespace-nowrap max-w-[220px] font-sans">
                                <div className="flex flex-col gap-0.5">
                                  <div className="flex items-center gap-1 text-[11px]" title={`Origen: ${p.lugar_origen || p.cargador}`}>
                                    <span className="text-emerald-500 font-bold shrink-0">📍</span>
                                    <span className="truncate max-w-[170px] text-slate-500 dark:text-slate-400 font-medium">
                                      {p.lugar_origen || p.cargador || 'Origen Asignado'}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1 text-[11px]" title={`Destino: ${p.lugar_destino || p.nombre_destino}`}>
                                    <span className="text-rose-500 font-bold shrink-0">🏁</span>
                                    <span className="truncate max-w-[170px] font-bold text-slate-900 dark:text-white">
                                      {p.lugar_destino || p.nombre_destino || 'Destino Asignado'}
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* Ventana de Descarga */}
                              <td className="p-2.5 whitespace-nowrap font-sans">
                                {(() => {
                                  const viab = evaluarViabilidadDescarga(p);
                                  return (
                                    <div className="space-y-1">
                                      <div className="text-[11px] font-mono font-bold text-slate-800 dark:text-slate-200">
                                        {formatearVentanaHoraria(p.hora_entrega_drive || p.periodo_descarga_tms, '14:00 - 15:00')}
                                      </div>
                                      <span 
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9px] font-bold border ${viab.colorBg} ${viab.colorTexto} ${viab.colorBorde}`}
                                        title={viab.detalle}
                                      >
                                        <span>{viab.icono}</span>
                                        <span>{viab.titulo}</span>
                                      </span>
                                    </div>
                                  );
                                })()}
                              </td>

                              {/* Transporte / Chofer */}
                              <td className="p-2.5 whitespace-nowrap font-sans">
                                <div className="font-mono text-[11px] font-bold text-slate-800 dark:text-slate-200">
                                  {p.remolque || p.matricula || <span className="text-slate-400 font-normal italic">Sin Matrícula</span>}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[130px]">
                                  {p.ajeno || 'Flota Propia OrderFlow'}
                                </div>
                                {p.telefono ? (
                                  <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[9px] font-mono font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                    🟢 {p.telefono}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                                    🔴 Sin Teléfono
                                  </span>
                                )}
                              </td>

                              {/* Estado Inicial */}
                              <td className="p-2.5 whitespace-nowrap font-sans">
                                <div className="space-y-1">
                                  <div className="flex items-center space-x-1.5">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                                      Disponible
                                    </span>
                                    <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300 border border-rose-300 dark:border-rose-800" title="Contactos de seguimiento: 0 de 2 mínimos">
                                      0/2
                                    </span>
                                  </div>
                                </div>
                              </td>

                              {/* Acción */}
                              <td className="p-2.5 text-center whitespace-nowrap font-sans">
                                <button
                                  type="button"
                                  onClick={() => handleEliminarPedidoMasivo(idx)}
                                  className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                  title="Descartar este pedido de la lista"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 flex-wrap gap-2">
                  <span className="text-[11px] text-slate-500">
                    Se crearán en estado <strong>Disponible</strong> para la jornada operativa de hoy.
                  </span>
                  <button
                    type="button"
                    disabled={masivoLoading}
                    onClick={handleImportarMasivo}
                    className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs flex items-center space-x-2 transition cursor-pointer shadow-md disabled:opacity-50"
                  >
                    {masivoLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Insertando {pedidosMasivos.length} pedidos...</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-4 h-4" />
                        <span>🚀 Importar los {pedidosMasivos.length} Pedidos al Seguimiento Activo</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCrearPedidoCLIENTE_B} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Nº Pedido <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Ej: 38319024 o 28001234"
                    value={cliente_bForm.pedido}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, pedido: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono font-bold focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Cliente
                  </label>
                  <select
                    value={cliente_bForm.cliente}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, cliente: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-bold focus:ring-2 focus:ring-amber-500 outline-none"
                  >
                    <option value="CLIENTE_B">CLIENTE_B</option>
                    <option value="CLIENTE_A">CLIENTE_A (Cliente Corporativo A)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Destino / Cliente Final
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: SuperCadena Central Ciempozuelos"
                    value={cliente_bForm.nombre_destino}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, nombre_destino: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Población / Lugar
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: Madrid / Ciempozuelos"
                    value={cliente_bForm.lugar_destino}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, lugar_destino: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Zona Operativa
                  </label>
                  <select
                    value={cliente_bForm.zona}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, zona: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500 outline-none"
                  >
                    <option value="Centro">Centro</option>
                    <option value="Norte">Norte</option>
                    <option value="Sur">Sur</option>
                    <option value="Cataluña">Cataluña</option>
                    <option value="Levante">Levante</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Ventana / Slot de Entrega
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: 14:00 - 15:00"
                    value={cliente_bForm.hora_entrega_drive}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, hora_entrega_drive: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Fecha de la Jornada
                  </label>
                  <input
                    type="date"
                    value={cliente_bForm.fecha_base}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, fecha_base: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Nº Referencia del Lugar de Entrega
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: 8681180452, 8681254460 (Ref. de entrega)"
                    value={cliente_bForm.referencia}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, referencia: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Matrícula / Remolque (Opcional)
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: R-1234-BBB (rellenar luego si falta)"
                    value={cliente_bForm.remolque}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, remolque: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-amber-500 outline-none uppercase"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Teléfono Chofer (Opcional)
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: 612345678"
                    value={cliente_bForm.telefono}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, telefono: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Flota / Transportista
                  </label>
                  <input
                    type="text"
                    placeholder="Ej: Flota Propia OrderFlow o Colaborador"
                    value={cliente_bForm.ajeno}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, ajeno: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                    Observaciones Iniciales
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Notas para el equipo de tráfico..."
                    value={cliente_bForm.observaciones}
                    onChange={(e) => setCLIENTE_BForm({ ...cliente_bForm, observaciones: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500 outline-none resize-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalCLIENTE_BOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={cliente_bLoading}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-slate-950 transition flex items-center space-x-1.5 cursor-pointer shadow-sm disabled:opacity-50"
                >
                  {cliente_bLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      <span>Crear Pedido ({cliente_bForm.cliente || 'Manual'})</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
          </div>
        </div>
      )}

      {/* ── MODAL SOLICITUD MASIVA DE ALBARANES EN PEDIDOS FINALIZADOS ── */}
      {modalPedirAlbaranesOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Header */}
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-gradient-to-r from-amber-500/10 via-transparent to-transparent">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-2xl bg-amber-500 text-white shadow-md shadow-amber-500/20">
                  <Send className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-white tracking-tight">
                    Solicitar Albaranes de Viajes Finalizados
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Petición masiva bajo demanda para choferes y flotas colaboradoras
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setModalPedirAlbaranesOpen(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Contenido Principal */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs select-text">
              
              {/* Feedback Alert */}
              {albaranesFeedback && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-bold flex items-center space-x-2">
                  <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{albaranesFeedback}</span>
                </div>
              )}

              {/* Métricas de Albaranes Pendientes */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 block mb-1">
                    Pendientes de Albarán
                  </span>
                  <span className="text-xl font-black text-amber-800 dark:text-amber-200 font-mono">
                    {albaranesPendientes.length}
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Viajes completados sin doc</span>
                </div>

                <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 block mb-1">
                    Con Teléfono Directo
                  </span>
                  <span className="text-xl font-black text-emerald-800 dark:text-emerald-200 font-mono">
                    {albaranesConTelefono.length}
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Listos para WhatsApp</span>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
                    Sin Teléfono Chofer
                  </span>
                  <span className="text-xl font-black text-slate-700 dark:text-slate-300 font-mono">
                    {albaranesPendientes.length - albaranesConTelefono.length}
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">A solicitar a Tráfico/Flota</span>
                </div>
              </div>

              {/* Botones de Acción Masiva */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopiarSolicitudTráfico}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer shadow-xs active:scale-95"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copiar Lista Formateada para Tráfico / Flotas</span>
                </button>

                <button
                  type="button"
                  onClick={handleMarcarTodosSolicitados}
                  disabled={batchSolicitando || albaranesPendientes.length === 0}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-bold text-xs flex items-center space-x-1.5 transition cursor-pointer border border-slate-200 dark:border-slate-700 disabled:opacity-50"
                >
                  {batchSolicitando ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                      <span>Actualizando...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-3.5 h-3.5 text-amber-500" />
                      <span>Marcar Todos como 'Albarán Solicitado'</span>
                    </>
                  )}
                </button>
              </div>

              {/* Lista Detallada de Pedidos a los que se les puede pedir albarán */}
              <div className="space-y-2 pt-2">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                  Desglose de Viajes Pendientes ({albaranesPendientes.length})
                </span>

                <div className="max-h-[280px] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/60 select-text">
                  {albaranesPendientes.map((p, idx) => (
                    <div key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)} className="p-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                      <div className="min-w-0">
                        <div className="flex items-center space-x-2">
                          <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                            {p.pedido}
                          </span>
                          <span className="font-bold text-slate-800 dark:text-slate-200 truncate max-w-[180px]">
                            {p.nombre_destino || p.lugar_destino || p.cliente}
                          </span>
                        </div>
                        {(() => {
                          const infoTte = resolverTransporteYConductor(p, transportistasAjenos);
                          return (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                              <span>Matrícula: <strong className="text-slate-700 dark:text-slate-200 font-mono font-bold">{infoTte.matricula}</strong></span>
                              <span>•</span>
                              <span>Empresa: <strong className="text-slate-700 dark:text-slate-200">{infoTte.empresa}</strong></span>
                              {infoTte.conductor && !infoTte.esMismoConductor && (
                                <>
                                  <span>•</span>
                                  <span>Chofer: <strong className="text-slate-700 dark:text-slate-200">{infoTte.conductor}</strong></span>
                                </>
                              )}
                              {infoTte.telefono && (
                                <>
                                  <span>•</span>
                                  <span className="font-mono font-bold text-xs text-indigo-600 dark:text-indigo-400">📞 {formatearTelefonoVisual(infoTte.telefono)}</span>
                                </>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="shrink-0 flex items-center space-x-1.5">
                        {p.telefono && p.telefono !== 'Sin teléfono' ? (
                          <button
                            type="button"
                            onClick={() => onSolicitarAlbaran && onSolicitarAlbaran(p)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 text-[10px] font-bold flex items-center space-x-1 cursor-pointer transition shadow-2xs"
                            title={`Abrir chat con ${p.telefono}`}
                          >
                            <PhoneCall className="w-3 h-3 text-emerald-600" />
                            <span>Pedir WhatsApp</span>
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-400 italic px-2 py-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg">
                            Sin Teléfono
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex justify-end">
              <button
                type="button"
                onClick={() => setModalPedirAlbaranesOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL EXPLICATIVO DE REGLAS DE CARGA Y TURNOS ── */}
      {showModalReglasCarga && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="text-xl">📋</span>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Reglas Operativas de Carga y Turnos (OrderFlow)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Criterios automáticos de vigilancia de carga y contraste
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowModalReglasCarga(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 space-y-1.5">
                <div className="flex items-center gap-1.5 font-bold text-amber-900 dark:text-amber-200 text-xs">
                  <span>⭐</span>
                  <span>Regla Crítica 1: Validación Persistente TOP</span>
                  <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 font-extrabold">PRIORIDAD ALTA</span>
                </div>
                <p className="text-amber-800 dark:text-amber-300">
                  Para destinos clave (<strong>SuperCadena Central, HiperMercado Norte, Mercados Ibéricos, Distribuidora Sur, Grupo Comercial Este, DIA</strong>), el botón <strong>CONTRASTAR CARGA</strong> permanece activo sin desaparecer hasta que se confirme expresamente que el camión ya cargó en la planta.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 space-y-2">
                <div className="font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                  <span>🕒</span>
                  <span>Matriz de Franjas Horarias y Turnos</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 pl-2 text-indigo-900 dark:text-indigo-300 text-[11px]">
                  <div><strong>MOM1 (06:00 – 13:59 HE):</strong> Vigilar y contrastar pedidos de hoy cuya entrega pactada sea de 12:00 a 17:59 HE si no han cargado.</div>
                  <div><strong>MOM2 (14:00 – 21:59 HE):</strong> Vigilar pedidos pendientes de hoy y anticipadas de mañana hasta las 11:59 HE si no han cargado.</div>
                  <div><strong>Nocturno (22:00 – 05:59 HE):</strong> Exclusivamente cuentas TOP prioritarias (SuperCadena Central, HiperMercado Norte, Mercados Ibéricos, Distribuidora Sur, Grupo Comercial Este, DIA) que no hayan cargado.</div>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                <div className="flex items-center gap-1.5 font-bold text-emerald-950 dark:text-emerald-200 text-xs">
                  <span>✅</span>
                  <span>¿Cómo se confirma la carga y desaparece el aviso?</span>
                </div>
                <ul className="list-disc list-inside space-y-1 text-emerald-900 dark:text-emerald-300 pl-1">
                  <li><strong>Chatbot WhatsApp:</strong> Cuando el conductor envía <strong>1 (Cargando)</strong> o reporta carga por chat.</li>
                  <li><strong>1 Clic en la Aplicación:</strong> Haciendo clic en el botón rojo <strong>CONTRASTAR CARGA</strong> en la tabla o en la Ficha del Pedido. Pasa instantáneamente a <em>🏭 Cargó en origen</em>.</li>
                </ul>
              </div>
            </div>
            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowModalReglasCarga(false)}
                className="px-4 py-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold hover:bg-slate-800 transition cursor-pointer shadow-xs"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL VISOR Y APROBACIÓN DE ALBARÁN (POD) ── */}
      <ModalAprobarAlbaran
        isOpen={modalAprobarAlbaranOpen}
        onClose={() => {
          setModalAprobarAlbaranOpen(false);
          setPedidoAprobarAlbaran(null);
        }}
        pedido={pedidoAprobarAlbaran}
        pedidosPorValidar={albaranesPorValidar}
        onAprobar={handleAprobarAlbaran}
        onRechazar={handleRechazarAlbaran}
        onSelectPedido={(nuevoPed) => setPedidoAprobarAlbaran(nuevoPed)}
      />

      {/* ── MODAL CONFIRMAR PEDIDO A TOMAR / LIBERAR ── */}
      {confirmTomarTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar pedido a tomar"
          onClick={() => setConfirmTomarTarget(null)}
          className="fixed inset-0 z-50 bg-navy/60 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 bg-royal text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-blue-200" />
                <h3 className="font-display font-bold text-sm">
                  {confirmTomarTarget.mode === 'batch'
                    ? `Confirmar toma de ${confirmTomarTarget.pedidos.length} pedidos`
                    : (confirmTomarTarget.pedido.responsable === currentUserEmail || confirmTomarTarget.pedido.gestor === currentUserEmail)
                      ? 'Confirmar liberación de seguimiento'
                      : 'Confirmar pedido a tomar'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmTomarTarget(null)}
                className="p-1 rounded-md hover:bg-white/15 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs">
              {confirmTomarTarget.mode === 'single' ? (() => {
                const ped = confirmTomarTarget.pedido;
                const hC = extraerHorarioCarga(ped);
                const hD = extraerHorarioDescarga(ped);
                const yaEsMio = ped.responsable === currentUserEmail || ped.gestor === currentUserEmail;
                const otroGestor = !yaEsMio && (ped.responsable || ped.gestor) ? (ped.responsable || ped.gestor) : '';
                return (
                  <>
                    <div className="rounded-xl bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-bold text-indigo-brand dark:text-blue-400">#{ped.pedido}</span>
                        <span className="font-mono text-[11px] font-semibold text-navy dark:text-slate-200">
                          {ped.remolque || ped.matricula || ped.matricula_tms || 'Sin matrícula'}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-navy dark:text-white">
                        {ped.nombre_destino || ped.lugar_destino || 'Destino por confirmar'}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted">
                          Carga: <strong className="text-navy dark:text-white">{hC?.texto || 'Sin hora'}</strong>
                        </span>
                        <span className="px-2 py-0.5 rounded bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted">
                          Descarga: <strong className="text-navy dark:text-white">{hD?.texto || 'Sin hora'}</strong>
                        </span>
                      </div>
                    </div>

                    {otroGestor && (
                      <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-[11px] font-medium">
                        Este pedido actualmente está asignado a <strong>{otroGestor}</strong>. Si confirmas, pasará a tus siglas (<strong>{gestorIniciales}</strong>).
                      </div>
                    )}

                    <p className="text-slate-muted dark:text-slate-300">
                      {yaEsMio
                        ? '¿Deseas liberar este pedido de tu seguimiento? Se conservará el historial de tu gestión.'
                        : `¿Confirmas que deseas tomar el seguimiento del pedido #${ped.pedido}?`}
                    </p>
                  </>
                );
              })() : (
                <>
                  <p className="text-slate-muted dark:text-slate-300">
                    Vas a tomar el seguimiento de <strong>{confirmTomarTarget.pedidos.length} pedidos</strong> con tus siglas (<strong>{gestorIniciales}</strong>):
                  </p>
                  <div className="max-h-40 overflow-y-auto space-y-1 rounded-xl bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 p-2.5">
                    {confirmTomarTarget.pedidos.map((p) => (
                      <div key={p.pedido} className="flex items-center justify-between gap-2 text-[11px] py-0.5 border-b border-slate-border/50 dark:border-slate-800 last:border-0">
                        <span className="font-mono font-bold text-indigo-brand dark:text-blue-400">#{p.pedido}</span>
                        <span className="truncate flex-1 text-navy dark:text-slate-200">{p.nombre_destino || p.lugar_destino || ''}</span>
                        <span className="font-mono text-slate-muted shrink-0">{extraerHorarioDescarga(p)?.texto || '—'}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-border dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setConfirmTomarTarget(null)}
                  className="px-3.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const target = confirmTomarTarget;
                    setConfirmTomarTarget(null);
                    if (target.mode === 'single') {
                      await ejecutarTomarSeguimiento(target.pedido);
                    } else {
                      await handleBatchAction('tomar', true);
                    }
                  }}
                  className="px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold shadow-sm cursor-pointer"
                >
                  {confirmTomarTarget.mode === 'single' && (confirmTomarTarget.pedido.responsable === currentUserEmail || confirmTomarTarget.pedido.gestor === currentUserEmail)
                    ? 'Confirmar liberación'
                    : 'Confirmar toma'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL ENVÍO MASIVO WHATSAPP (ACEPTAR PEDIDO HOY + CONFIRMAR CIERRE AJUSTABLE) ── */}
      <ModalEnvioMasivoWhatsApp
        isOpen={Boolean(modalMasivoModo)}
        onClose={() => setModalMasivoModo(null)}
        modo={modalMasivoModo || 'aceptar_hoy'}
        allPedidos={pedidos}
        filteredPedidos={filteredPedidos}
        selectedPedidos={selectedPedidosList}
        fechaOperativaHoy={fechaOperativaHoy}
        fechaManana={fechaManana}
        fechaAyer={fechaAyer}
        transportistasAjenos={transportistasAjenos}
        session={session}
        gestorIniciales={gestorIniciales}
        excludedPhonesItems={excludedPhonesItems}
        esTelefonoExcluido={esTelefonoExcluido}
        onToggleTelefonoExcluido={handleToggleTelefonoExcluido}
        onCompleted={() => {
          setSelectedPedidoIds(new Set());
          if (onRefresh) onRefresh();
        }}
      />

      {/* ── BANNER FLOTANTE DE ALERTA DE COLA DE LLAMADA (CARGA / DESCARGA 90 MIN) ── */}
      {alertaColaBanner && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md rounded-2xl border-2 border-rose-400 dark:border-rose-600 bg-white dark:bg-slate-900 shadow-2xl p-4 flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <PhoneCall className="w-5 h-5 animate-pulse" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-extrabold text-slate-900 dark:text-white">
              {alertaColaBanner.titulo}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {alertaColaBanner.mensaje}
            </div>
            <div className="flex items-center gap-2 pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setModalAutoCargaTab(alertaColaBanner.tipo === 'descarga' ? 'descarga_llamadas' : 'carga_llamadas');
                  setModalAutoCargaOpen(true);
                  setAlertaColaBanner(null);
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Abrir Cola ahora
              </button>
              <button
                type="button"
                onClick={() => setAlertaColaBanner(null)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL COLAS OPERATIVAS DE CARGA Y DESCARGA (90M LLAMADAS / 12H SIN HORA) ── */}
      <ModalAutoCargaDiscreta
        isOpen={modalAutoCargaOpen}
        onClose={() => setModalAutoCargaOpen(false)}
        session={session}
        gestorIniciales={gestorIniciales}
        initialTab={modalAutoCargaTab}
        onRefreshPedidos={onRefresh}
      />

      {/* ── MODAL LIBERAR TODOS LOS SEGUIMIENTOS (ADMIN ONLY) ── */}
      <ModalLiberarSeguimientos
        isOpen={modalLiberarTodosOpen}
        onClose={() => setModalLiberarTodosOpen(false)}
        totalEnSeguimiento={pedidos.length}
        session={session}
        role={role}
        onSuccess={() => {
          if (onRefresh) onRefresh();
        }}
      />
    </div>
  );
}
