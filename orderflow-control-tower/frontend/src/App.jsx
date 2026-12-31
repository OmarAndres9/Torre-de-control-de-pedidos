import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense, lazy } from 'react';
import { createClient } from '@supabase/supabase-js';

const _runtimeEnv = (typeof window !== 'undefined' && window.__ENV__) || {};
let supabaseUrl = (_runtimeEnv.VITE_SUPABASE_URL || '').trim();
let supabaseAnonKey = (_runtimeEnv.VITE_SUPABASE_ANON_KEY || '').trim();

const _supabaseTabAuthOpts = typeof window !== 'undefined'
  ? { auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true } }
  : {};

let supabase = (supabaseUrl && supabaseAnonKey) 
  ? createClient(supabaseUrl, supabaseAnonKey, _supabaseTabAuthOpts) 
  : null;


import SeguimientoExcel from './components/SeguimientoExcel';
import EstadisticasProyectoOverview from './components/EstadisticasProyectoOverview';
const PanelAdmin = lazy(() => import('./components/PanelAdmin'));
const PanelConsolidado = lazy(() => import('./components/PanelConsolidado'));
import { 
  Search, 
  User, 
  MessageSquare, 
  Phone, 
  Truck, 
  AlertTriangle, 
  CheckCircle, 
  Clock, 
  RefreshCw, 
  Save, 
  Info,
  Calendar,
  Layers,
  MapPin,
  ListFilter,
  BarChart3,
  TrendingUp,
  XCircle,
  FileText,
  Copy,
  Volume2,
  VolumeX,
  Map as MapIcon,
  Sparkles,
  History,
  ShieldCheck,
  Bell,
  Download,
  FileSpreadsheet,
  Filter,
  Sun,
  Moon,
  CalendarDays,
  ChevronRight,
  Shield,
  Activity,
  LogOut,
  SlidersHorizontal,
  LayoutDashboard,
  Radio,
  Zap,
  Check,
  Building2,
  Compass,
  Lock,
  X,
  Scale,
  AlertCircle,
  PhoneCall,
  UserCheck,
  Send,
  CheckCheck,
  Loader2,
  ClipboardCopy,
  PanelLeftClose,
  PanelLeft,
  Menu,
  Upload,
  Edit3,
  Plus,
  Key,
  UploadCloud,
  Eye,
  FileCheck,
  CheckCircle2,
  CalendarClock,
  ArrowRight,
  ArrowLeft,
  ChevronDown
} from 'lucide-react';

const MapaTrafico = lazy(() => import('./components/MapaTrafico'));
import WhatsAppModal from './components/WhatsAppModal';
import ModalEditarPedido from './components/ModalEditarPedido';
import CheckboxExcluirTelefono from './components/CheckboxExcluirTelefono';
import ModalAprobarAlbaran from './components/ModalAprobarAlbaran';
import TimelineHistorial from './components/TimelineHistorial';
const ChatConductores = lazy(() => import('./components/ChatConductores'));
const MiniMapaRuta = lazy(() => import('./components/MiniMapaRuta'));
import PanelAlertasConductorBot from './components/PanelAlertasConductorBot';
import PanelControlHorarioObservaciones from './components/PanelControlHorarioObservaciones';
import HistorialCambiosDatos from './components/HistorialCambiosDatos';
import FichaDetalladaPedido from './components/FichaDetalladaPedido';
import FichaDrawer from './components/FichaDrawer';
import { isAudioMuted, setAudioMuted, playNotificationSound } from './utils/audio';
import { startGlobalSSE, stopGlobalSSE, subscribeSSE, subscribeSSEStatus } from './utils/sseBus';
import { PLANTILLAS_WHATSAPP, buildWhatsAppLink, esPedidoFinalizado, MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO } from './utils/whatsappTemplates';
import { evaluarDiscrepanciaHoraria, generarPlantillaAvisoDemora } from './utils/discrepanciaHoraria';
import { siguienteEstadoDescarga, getVisualContrasteDescarga,
  resolverEstadoDescargaVisual, evaluarContrasteCarga,
  resolverReglaHorariaCompleta, haCargadoPedido } from './utils/contrasteTurnos';
import { sanitizarTelefonoEspana, formatearTelefonoVisual } from './utils/directorioFijos';
import { buscarContactoAjeno, DIRECTORIO_AJENOS } from './utils/directorioAjenos';
import { resolverTransporteYConductor } from './utils/transporteHelper';
import { resolverZonaPedido, buscarJefeTrafico } from './utils/zonas';
import { resolverFechaOperativa } from './utils/fechas';
import { copyToClipboard } from './utils/clipboard';
import {
  agruparAlertasCambiosPorPedido,
  clasificarCambiosPorEstado,
  marcarPedidoComoVisto,
  marcarTodosComoVistos,
  formatearTiempoRelativoCambio,
} from './utils/cambiosGlobales';
import {
  esPedidoCerradoOFinalizado,
  tieneSeguimientoActivo,
  esPedidoSinAsignar,
  esIncidenciaActiva,
  resolverContadoresSidebar,
} from './utils/clasificacionPedidos';
import {
  normalizarSiglas,
  derivarSiglasUsuario,
  construirTrazabilidadWhatsApp,
  construirTrazabilidadTelefonia,
  normalizarTelefonoTelefonia,
  formatearHoraCorta,
  esMensajeAutomaticoBot,
  resolverEstadoLecturaConversacion,
} from './utils/trazabilidadComunicaciones';
import {
  dividirParadasDestino,
  dividirVentanasHorarias,
  formatearVentanaHoraria,
} from './utils/formatoOperativo';

// Devuelve la fecha operativa local (YYYY-MM-DD, hora España con fallback local)
function obtenerFechaHoyLocalISO() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Madrid',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch (_) {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

// Limpia emojis, viñetas decorativas y caracteres no ASCII de las notas para TMS
export function limpiarEmojis(texto) {
  if (!texto || typeof texto !== 'string') return '';
  return texto
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B50}\u{2B55}\u{FE0F}\u{200D}]/gu, '')
    .replace(/^[\s•\-*✓✔xX🏁🟡🟢📦⚠️📄📋]+\s*/, '')
    .trim();
}

// Extrae entradas estructuradas de TMS ([Texto] / [INICIALES] ; [DD/MM/AAAA] ; [H:mm]),
// ya sea que estén en una sola línea continua o separadas por saltos de línea
export function extraerEntradasObservaciones(texto) {
  if (!texto || typeof texto !== 'string') return [];
  const raw = texto.replace(/\r/g, '').trim();
  if (!raw) return [];

  // Expresión regular que detecta cada entrada de TMS:
  // [Cualquier texto antes del slash] / [INICIALES] ; [DD/MM/AAAA o DD/MM/día] ; [H:mm]
  const regex = /(.*?)\s*\/\s*([A-Za-z0-9_#-]+)\s*;\s*(\d{1,2}\/\d{1,2}\/(?:\d{4}|\w+))\s*;\s*(\d{1,2}:\d{2})/g;
  const entradas = [];
  let m;

  while ((m = regex.exec(raw)) !== null) {
    const bloque = m[0].trim();
    if (bloque && !entradas.includes(bloque)) {
      entradas.push(bloque);
    }
  }

  // Fallback a líneas simples si no sigue el formato estructurado
  if (entradas.length === 0) {
    return raw.split('\n').map(l => limpiarEmojis(l)).filter(Boolean);
  }

  return entradas;
}

export const CATEGORIAS_OBSERVACIONES = [
  {
    id: 'frecuentes',
    nombre: '⭐ Más Usados',
    items: [
      'Pedido cerrado',
      'Pedido cargado, en tránsito a destino. Seguimiento',
      'Seguimiento de carga, Mensaje de WhatsApp',
      'Seguimiento de descarga del pedido, mensaje a Whatsapp #',
      'Conductor no contesta, mensaje enviado por WhatsApp #',
      'Conductor informa que está cargando. Seguimiento',
      'Conductor informa que está descargando. Seguimiento',
      'Conductor en lugar de descarga. A la espera de ingreso. Seguimiento',
      'Pedido descargado, reclamar albarán'
    ]
  },
  {
    id: 'carga',
    nombre: '📦 Carga',
    items: [
      'Seguimiento de carga, Mensaje de WhatsApp',
      'Conductor se encuentra en el punto de carga, a la espera de llamado a ingreso. Seguimiento',
      'Conductor informa que está cargando. Seguimiento',
      'Demora en carga, se envía correo',
      'Incidencia en la carga, correo al cliente'
    ]
  },
  {
    id: 'ruta',
    nombre: '🚚 Ruta / Tránsito',
    items: [
      'Pedido cargado, en tránsito a destino. Seguimiento',
      'Conductor va de camino al lugar de descarga. Seguimiento',
      'Conductor informa que llegará a tiempo para descargar la mercancía. Seguimiento'
    ]
  },
  {
    id: 'descarga',
    nombre: '📍 Descarga / Albarán',
    items: [
      'Seguimiento de descarga del pedido, mensaje a Whatsapp #',
      'Conductor en lugar de descarga. A la espera de ingreso. Seguimiento',
      'Conductor informa que está descargando. Seguimiento',
      'Incidencia en la descarga, correo al cliente',
      'Pedido descargado, reclamar albarán',
      'Whatsapp Chofer, informa pedido descargado, solicitamos albaran'
    ]
  },
  {
    id: 'escalamiento',
    nombre: '⚠️ No contesta / Ajeno',
    items: [
      'Conductor no contesta, mensaje enviado por WhatsApp #',
      'Conductor no contesta, se envia WhatsApp al ajeno',
      'Conductor no hace la descarga, WhatsApp a Ajeno #',
      'Llamada a Ajeno, no contesta, se envia mensaje al Whatsapp',
      'Mensaje enviado a WhatsApp del Ajeno',
      'Mensaje enviado a WhatsApp al Jefe de Trafico',
      'TEAMS Mensaje enviado a WhatsApp del Ajeno'
    ]
  },
  {
    id: 'cierre',
    nombre: '🏁 Cierre & Admin',
    items: [
      'Pedido cerrado',
      'Pedido cerrado con reclamacion informado correo',
      'Cambio de matricula',
      'Asignacion de alias'
    ]
  }
];

export const CHIPS_OBSERVACIONES = Array.from(
  new Set(CATEGORIAS_OBSERVACIONES.flatMap(c => c.items))
);

export default function App() {
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const saved = localStorage.getItem('orderflow_active_tab');
      const validTabs = ['dashboard', 'hoy', 'seguimiento', 'mapa', 'finalizados', 'alertas', 'cambios', 'consolidado', 'chat', 'admin', 'buscador'];
      return (saved && validTabs.includes(saved)) ? saved : 'dashboard';
    } catch {
      return 'dashboard';
    }
  });

  useEffect(() => {
    try {
      if (activeTab) localStorage.setItem('orderflow_active_tab', activeTab);
    } catch (_) {}
  }, [activeTab]);

  const [sidebarOpen, setSidebarOpen] = useState(false); // Fijar barra lateral abierta (por defecto colapsada en modo iconos)
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [sidebarSearchFocused, setSidebarSearchFocused] = useState(false);
  const sidebarExpanded = sidebarOpen || sidebarHovered || sidebarSearchFocused;
  const [alertasSearchOpen, setAlertasSearchOpen] = useState(false);
  const alertasSearchRef = useRef(null);
  
  // Tema Claro / Nocturno
  const [isDarkMode, setIsDarkMode] = useState(() => {
    return localStorage.getItem('theme') === 'dark';
  });

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  const toggleTheme = () => setIsDarkMode(prev => !prev);
 // 'buscador', 'mapa', 'kanban', 'alertas', 'dashboard'
  const [detailSubTab, setDetailSubTab] = useState('operativa'); // 'operativa' o 'auditoria'
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const searchInputRef = useRef(null);

  // Atajo de teclado global: Cmd+K o Ctrl+K para enfocar el buscador rápido
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSidebarSearchFocused(true);
        setTimeout(() => {
          if (searchInputRef.current) {
            searchInputRef.current.focus();
            searchInputRef.current.select();
          }
        }, 30);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const [results, setResults] = useState([]);
  const [allPedidos, setAllPedidos] = useState([]);
  const [alertOrders, setAlertOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [loadingAlerts, setLoadingAlerts] = useState(false);
  const [selectedPedido, setSelectedPedido] = useState(null);
  const [mapFocusPedido, setMapFocusPedido] = useState(null);
  const [role, setRole] = useState('operador'); // 'operador' o 'administrator'
  const [rtStatus, setRtStatus] = useState('conectado'); // Realtime indicator
  const [errorMsg, setErrorMsg] = useState('');

  // Persistencia de pedido seleccionado si la pestaña entra en reposo o se recarga
  useEffect(() => {
    try {
      if (selectedPedido?.pedido) {
        localStorage.setItem('orderflow_selected_pedido_id', String(selectedPedido.pedido));
      } else if (selectedPedido === null) {
        localStorage.removeItem('orderflow_selected_pedido_id');
      }
    } catch (_) {}
  }, [selectedPedido]);

  useEffect(() => {
    try {
      const savedPedId = localStorage.getItem('orderflow_selected_pedido_id');
      if (savedPedId && allPedidos.length && !selectedPedido) {
        const found = allPedidos.find(p => String(p.pedido) === String(savedPedId));
        if (found) {
          setSelectedPedido(found);
        }
      }
    } catch (_) {}
  }, [allPedidos]);
  
  // Audio state
  const [audioMuted, setAudioMutedState] = useState(() => isAudioMuted());

  // WhatsApp Assistant Modal
  const [whatsappModalOpen, setWhatsappModalOpen] = useState(false);
  // Registro por pedido+teléfono de si ya se envió el primer mensaje de WhatsApp
  // (una vez enviado, el botón "WhatsApp" de la cabecera redirige directo a Chat Conductores)
  const [pedidosConPrimerWhatsApp, setPedidosConPrimerWhatsApp] = useState({});

  // Modal de Edición Manual de Pedido
  const [modalEditarPedidoOpen, setModalEditarPedidoOpen] = useState(false);

  // Modal para agregar / asignar / editar transportista ajeno y conductor
  const [showAjenoModal, setShowAjenoModal] = useState(false);
  const [ajenoInput, setAjenoInput] = useState(''); // Empresa externa
  const [ajenoTelefonoEmpresaInput, setAjenoTelefonoEmpresaInput] = useState(''); // Teléfono oficina / centralita empresa
  const [ajenoChoferInput, setAjenoChoferInput] = useState(''); // Conductor persona física
  const [ajenoTelefonoChoferInput, setAjenoTelefonoChoferInput] = useState(''); // Teléfono móvil personal conductor
  const [ajenoEsMismoConductor, setAjenoEsMismoConductor] = useState(false); // Autónomo / titular que conduce
  const [ajenoRemolqueInput, setAjenoRemolqueInput] = useState('');
  const [guardandoAjeno, setGuardandoAjeno] = useState(false);

  // Floating Toast notification for live alerts
  const [liveToast, setLiveToast] = useState(null);
  const [copiedToastVal, setCopiedToastVal] = useState(false);
  const [cambiosRefreshKey, setCambiosRefreshKey] = useState(0);
  const [cambiosRecientes, setCambiosRecientes] = useState([]);
  const [pedidosModificadosBackend, setPedidosModificadosBackend] = useState({});
  const [unreadCambiosCount, setUnreadCambiosCount] = useState(0);
  const [showCambiosModal, setShowCambiosModal] = useState(false);
  const [loadingCambiosRecientes, setLoadingCambiosRecientes] = useState(false);
  const [cambiosModalFiltro, setCambiosModalFiltro] = useState('no_leidos'); // 'no_leidos' | 'ultimas_24h' | 'todos'
  const [cambiosBannerMinimizado, setCambiosBannerMinimizado] = useState(false);
  const [alertasTabFiltro, setAlertasTabFiltro] = useState('TODOS'); // 'TODOS' | 'SIN_MATRICULA' | 'SIN_TELEFONO' | 'REVISAR'
  const [alertasBusqueda, setAlertasBusqueda] = useState('');
  const [alertasClienteFiltro, setAlertasClienteFiltro] = useState('TODOS');
  const fetchCambiosRecientesRef = useRef(null);
  const marcarCambioPedidoVistoRef = useRef(null);
  const abrirModalCambiosRef = useRef(null);

  // Observaciones y Comentarios para TMS (borrador ligado a cada pedido)
  const [observacionDraftsByPedido, setObservacionDraftsByPedido] = useState({});
  const observacionDraftsRef = useRef({});
  const selectedPedidoRef = useRef(null);
  const [fichaDrawerOpen, setFichaDrawerOpen] = useState(false);
  const fichaDrawerOpenRef = useRef(false);
  const [fichaChildDirtyMap, setFichaChildDirtyMap] = useState({});
  const fichaChildDirtyRef = useRef({});
  const abrirFichaDesdeAlertaRef = useRef(null);

  useEffect(() => {
    observacionDraftsRef.current = observacionDraftsByPedido;
  }, [observacionDraftsByPedido]);

  useEffect(() => {
    selectedPedidoRef.current = selectedPedido;
  }, [selectedPedido]);

  useEffect(() => {
    fichaDrawerOpenRef.current = fichaDrawerOpen;
  }, [fichaDrawerOpen]);

  useEffect(() => {
    fichaChildDirtyRef.current = fichaChildDirtyMap;
  }, [fichaChildDirtyMap]);

  const activePedidoKey = selectedPedido?.pedido ? String(selectedPedido.pedido) : '';
  const nuevaObservacion = activePedidoKey ? (observacionDraftsByPedido[activePedidoKey] || '') : '';
  const setNuevaObservacion = useCallback((valOrUpdater, targetPedidoId = null) => {
    const pid = String(targetPedidoId ?? selectedPedidoRef.current?.pedido ?? '');
    if (!pid) return;
    setObservacionDraftsByPedido((prev) => {
      const current = prev[pid] || '';
      const nextVal = typeof valOrUpdater === 'function' ? valOrUpdater(current) : valOrUpdater;
      if (!nextVal) {
        if (!(pid in prev)) return prev;
        const copy = { ...prev };
        delete copy[pid];
        return copy;
      }
      return { ...prev, [pid]: nextVal };
    });
  }, []);

  const handleFichaChildDirtyChange = useCallback((fieldKey, isDirty) => {
    setFichaChildDirtyMap((prev) => {
      const nextDirty = Boolean(isDirty);
      if (Boolean(prev[fieldKey]) === nextDirty) return prev;
      return { ...prev, [fieldKey]: nextDirty };
    });
  }, []);

  const tieneCambiosSinGuardarEnFicha = useCallback((pedidoId = null) => {
    const pid = String(pedidoId ?? selectedPedidoRef.current?.pedido ?? '');
    if (!pid) return false;
    if ((observacionDraftsRef.current[pid] || '').trim().length > 0) return true;
    return Object.values(fichaChildDirtyRef.current).some(Boolean);
  }, []);

  const limpiarBorradoresDePedido = useCallback((pedidoId = null) => {
    const pid = String(pedidoId ?? selectedPedidoRef.current?.pedido ?? '');
    if (pid) {
      setObservacionDraftsByPedido((prev) => {
        if (!(pid in prev)) return prev;
        const copy = { ...prev };
        delete copy[pid];
        return copy;
      });
    }
    setFichaChildDirtyMap({});
  }, []);

  const cerrarFichaDrawerConProteccion = useCallback(() => {
    const currentPid = selectedPedidoRef.current?.pedido ? String(selectedPedidoRef.current.pedido) : '';
    if (fichaDrawerOpenRef.current && currentPid && tieneCambiosSinGuardarEnFicha(currentPid)) {
      const ok = window.confirm(
        `Tienes cambios sin guardar en la ficha del pedido #${currentPid} (observación o formulario abierto).\n\n¿Descartar esos cambios y cerrar el panel?`
      );
      if (!ok) return false;
      limpiarBorradoresDePedido(currentPid);
    }
    setFichaDrawerOpen(false);
    return true;
  }, [tieneCambiosSinGuardarEnFicha, limpiarBorradoresDePedido]);

  const seleccionarPedidoConProteccion = useCallback((nuevoPedido, options = {}) => {
    const {
      abrirDrawer = false,
      cambiarATab = null,
      motivo = 'cambiar de pedido',
    } = options;
    const currentPid = selectedPedidoRef.current?.pedido ? String(selectedPedidoRef.current.pedido) : '';
    const nextPid = nuevoPedido?.pedido ? String(nuevoPedido.pedido) : '';
    const cambiaDePedido = Boolean(currentPid && nextPid && currentPid !== nextPid);
    const cambiaDeSeccion = Boolean(cambiarATab && cambiarATab !== activeTab);
    const fichaVisible = Boolean(fichaDrawerOpenRef.current || activeTab === 'buscador');

    if (fichaVisible && (cambiaDePedido || cambiaDeSeccion) && tieneCambiosSinGuardarEnFicha(currentPid)) {
      const ok = window.confirm(
        `Tienes cambios sin guardar en el pedido #${currentPid} (observación o formulario abierto).\n\n¿Descartarlos para ${motivo}?`
      );
      if (!ok) return false;
      limpiarBorradoresDePedido(currentPid);
    }

    if (nuevoPedido) {
      setSelectedPedido(nuevoPedido);
    }

    if (cambiarATab) {
      setFichaDrawerOpen(false);
      setActiveTab(cambiarATab);
    } else if (abrirDrawer || fichaDrawerOpenRef.current) {
      setFichaDrawerOpen(true);
    }
    return true;
  }, [activeTab, tieneCambiosSinGuardarEnFicha, limpiarBorradoresDePedido]);

  useEffect(() => {
    abrirFichaDesdeAlertaRef.current = (pedidoObj, motivo = 'abrir el pedido de la alerta') => {
      if (!pedidoObj) return false;
      if (fichaDrawerOpenRef.current) {
        // Mantener la sección actual (hoy / seguimiento) y actualizar dentro del panel sin cambiar de pestaña
        return seleccionarPedidoConProteccion(pedidoObj, { abrirDrawer: true, motivo });
      }
      return seleccionarPedidoConProteccion(pedidoObj, { cambiarATab: 'buscador', motivo });
    };
  }, [seleccionarPedidoConProteccion]);

  const [guardandoObservacion, setGuardandoObservacion] = useState(false);
  const [sugiriendoObsIA, setSugiriendoObsIA] = useState(false);
  const [copiadoFeedback, setCopiadoFeedback] = useState(null); // 'full' | 'text' | null
  // Iniciales declaradas por el Gestor (ej: OM, YO, JB, AP)
  const [gestorIniciales, setGestorIniciales] = useState(() => {
    try {
      const savedSession = sessionStorage.getItem('orderflow_session') || localStorage.getItem('orderflow_session');
      const parsed = savedSession ? JSON.parse(savedSession) : null;
      const email = (parsed?.user?.email || '').trim().toLowerCase();
      if (email) {
        const customUser = localStorage.getItem(`orderflow_siglas_gestor_v1_${email}`);
        if (customUser) return normalizarSiglas(customUser, 'OP');
        return derivarSiglasUsuario(parsed?.user, 'OP');
      }
      const legacy = localStorage.getItem('gestor_iniciales_tms');
      if (legacy && legacy !== 'YO') return normalizarSiglas(legacy, 'OP');
    } catch (_) {}
    return 'OP';
  });
  const [chatWaitingStats, setChatWaitingStats] = useState({ totalEspera: 0, sinRespuesta: 0, sinLeer: 0 });
  const [chatVinetaGlobal, setChatVinetaGlobal] = useState(null);
  const [pendingChatPhone, setPendingChatPhone] = useState(null);
  const [globalBotState, setGlobalBotState] = useState({
    enabled: true,
    test_only: false, // TEMPORAL: Modo Solo TEST
    updated_by: null,
    updated_at: null,
    loading: false,
  });
  const chatVinetaTimerRef = useRef(null);
  const activeTabRef = useRef(activeTab);
  const [categoriaChipSeleccionada, setCategoriaChipSeleccionada] = useState('frecuentes');

  // Directorio de Jefes de Tráfico y Transportistas Ajenos
  const [jefesTrafico, setJefesTrafico] = useState([]);
  const [transportistasAjenos, setTransportistasAjenos] = useState([]);

  // Estado y validación proactiva de sesión de SharePoint (Alerta de token expirado)



  // ─── Conexión SSE Global a Eventos de Tráfico y Chatbot ─────────────────────
  const allPedidosRef = useRef(allPedidos);
  const fetchAllOrdersRef = useRef(null);
  const refreshChatWaitingStatsRef = useRef(null);
  useEffect(() => {
    allPedidosRef.current = allPedidos;
  }, [allPedidos]);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Supabase Auth Session
  const [session, setSession] = useState(null);
  useEffect(() => {
    const userObj = session?.user;
    if (!userObj) return;
    const email = (userObj.email || '').trim().toLowerCase();
    try {
      const customUser = email ? localStorage.getItem(`orderflow_siglas_gestor_v1_${email}`) : null;
      if (customUser) {
        setGestorIniciales(normalizarSiglas(customUser, 'OP'));
      } else {
        setGestorIniciales(derivarSiglasUsuario(userObj, 'OP'));
      }
    } catch (_) {
      setGestorIniciales(derivarSiglasUsuario(userObj, 'OP'));
    }
  }, [session?.user]);

  useEffect(() => {
    const pedId = selectedPedido?.pedido ? String(selectedPedido.pedido).trim() : '';
    const telDigits = String(selectedPedido?.telefono || '').replace(/\D/g, '');
    if (!pedId || telDigits.length < 7 || !session?.access_token) return;
    const last9 = telDigits.slice(-9);
    const waKey = `${pedId}::${last9}`;
    if (pedidosConPrimerWhatsApp[waKey] === true) return;

    const controller = new AbortController();
    fetch(`/api/chat/messages/by-pedido/${encodeURIComponent(pedId)}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || controller.signal.aborted) return;
        const msgs = Array.isArray(data.messages) ? data.messages : [];
        const enviadoAEstaLinea = msgs.some((m) => {
          if (m?.direccion !== 'salida') return false;
          const mDigits = String(m?.telefono || '').replace(/\D/g, '');
          return mDigits.length >= 7 && mDigits.slice(-9) === last9;
        });
        const tieneMensajesOtroChofer = !enviadoAEstaLinea && msgs.some((m) => m?.direccion === 'salida');
        if (enviadoAEstaLinea) {
          setPedidosConPrimerWhatsApp((prev) => (prev[waKey] === true ? prev : { ...prev, [waKey]: true }));
        } else if (tieneMensajesOtroChofer) {
          // Si el pedido tuvo mensajes previos pero a OTRO chofer (cambio de conductor), forzar envío de 1er mensaje al nuevo
          setPedidosConPrimerWhatsApp((prev) => (prev[waKey] === false ? prev : { ...prev, [waKey]: false }));
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, [selectedPedido?.pedido, selectedPedido?.telefono, session?.access_token]);

  const [gobernanzaPedido, setGobernanzaPedido] = useState({ campos_protegidos: {}, conflictos: [] });
  const [resolviendoConflictoCampo, setResolviendoConflictoCampo] = useState(null);

  const cargarGobernanzaPedido = useCallback(async (pedId) => {
    const cleanId = String(pedId || '').trim();
    if (!cleanId || !session?.access_token) {
      setGobernanzaPedido({ campos_protegidos: {}, conflictos: [] });
      return;
    }
    try {
      const res = await fetch(`/api/pedidos/${encodeURIComponent(cleanId)}/conflictos-zona`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setGobernanzaPedido({
          campos_protegidos: data?.campos_protegidos || {},
          conflictos: Array.isArray(data?.conflictos) ? data.conflictos : [],
        });
      }
    } catch (_) {}
  }, [session?.access_token]);

  useEffect(() => {
    cargarGobernanzaPedido(selectedPedido?.pedido);
  }, [selectedPedido?.pedido, selectedPedido?.actualizado_en, cargarGobernanzaPedido]);

  const handleResolverConflictoZona = useCallback(async (campo, accion) => {
    const pedId = String(selectedPedido?.pedido || '').trim();
    if (!pedId || !session?.access_token || resolviendoConflictoCampo) return;
    setResolviendoConflictoCampo(`${campo}:${accion}`);
    try {
      const res = await fetch(`/api/pedidos/${encodeURIComponent(pedId)}/conflictos-zona/resolver`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ campo, accion }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.estado_gobernanza) {
          setGobernanzaPedido({
            campos_protegidos: data.estado_gobernanza.campos_protegidos || {},
            conflictos: Array.isArray(data.estado_gobernanza.conflictos) ? data.estado_gobernanza.conflictos : [],
          });
        }
        if (data?.pedido_actualizado) {
          setSelectedPedido((prev) => (prev && String(prev.pedido) === pedId ? { ...prev, ...data.pedido_actualizado } : prev));
          setAllPedidos((prev) => prev.map((p) => (String(p.pedido) === pedId ? { ...p, ...data.pedido_actualizado } : p)));
        }
      }
    } catch (_) {} finally {
      setResolviendoConflictoCampo(null);
    }
  }, [selectedPedido?.pedido, session?.access_token, resolviendoConflictoCampo]);

  const handleChangeGestorIniciales = useCallback((rawVal) => {
    const norm = normalizarSiglas(rawVal, 'OP');
    setGestorIniciales(norm);
    const email = (session?.user?.email || '').trim().toLowerCase();
    try {
      if (email) localStorage.setItem(`orderflow_siglas_gestor_v1_${email}`, norm);
      localStorage.setItem('gestor_iniciales_tms', norm);
    } catch (_) {}
  }, [session?.user?.email]);

  const refreshChatWaitingStats = useCallback(async () => {
    if (!session?.access_token) return;
    try {
      const res = await fetch('/api/chat/conversations', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) return;
      const data = await res.json();
      const convs = data.conversations || [];
      let totalEspera = 0;
      let sinRespuesta = 0;
      let sinLeer = 0;
      convs.forEach((c) => {
        const st = resolverEstadoLecturaConversacion(c);
        if (st.enEspera) totalEspera += 1;
        if (st.sinRespuestaAlerta) sinRespuesta += 1;
        if (st.sinLeer) sinLeer += 1;
      });
      setChatWaitingStats({ totalEspera, sinRespuesta, sinLeer });
    } catch (_) {}
  }, [session?.access_token]);

  refreshChatWaitingStatsRef.current = refreshChatWaitingStats;

  const fetchGlobalBotState = useCallback(async () => {
    if (!session?.access_token) return;
    try {
      const res = await fetch('/api/chat/bot-global', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setGlobalBotState({
          enabled: data.enabled !== false,
          test_only: Boolean(data.test_only),
          updated_by: data.updated_by || null,
          updated_at: data.updated_at || null,
          loading: false,
        });
      }
    } catch (_) {}
  }, [session?.access_token]);

  const handleToggleGlobalBot = useCallback(async (nextEnabled, nextTestOnly = null) => {
    if (!session?.access_token) return;
    if (nextEnabled === false) {
      const ok = window.confirm(
        '¿Deseas apagar el bot automático para TODOS los usuarios y conductores? No enviará respuestas automáticas hasta que alguien lo vuelva a activar.'
      );
      if (!ok) return;
    } else if (nextEnabled === true && nextTestOnly === false && globalBotState.test_only) {
      const ok = window.confirm(
        '¿Desactivar el Modo Solo TEST? El bot volverá a responder automáticamente a TODOS los conductores reales.\n\nSi prefieres apagar el bot por completo, pulsa Cancelar y usa el botón "Apagar".'
      );
      if (!ok) return;
    }
    setGlobalBotState((prev) => ({ ...prev, loading: true }));
    try {
      const payload = {};
      if (nextEnabled !== null && nextEnabled !== undefined) payload.enabled = Boolean(nextEnabled);
      if (nextTestOnly !== null && nextTestOnly !== undefined) payload.test_only = Boolean(nextTestOnly);
      const res = await fetch('/api/chat/bot-global', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        setGlobalBotState({
          enabled: data.enabled !== false,
          test_only: Boolean(data.test_only),
          updated_by: data.updated_by || null,
          updated_at: data.updated_at || null,
          loading: false,
        });
      } else {
        setGlobalBotState((prev) => ({ ...prev, loading: false }));
      }
    } catch (_) {
      setGlobalBotState((prev) => ({ ...prev, loading: false }));
    }
  }, [session?.access_token, globalBotState.test_only]);

  const mostrarChatVinetaGlobal = useCallback((payload) => {
    if (chatVinetaTimerRef.current) clearTimeout(chatVinetaTimerRef.current);
    setChatVinetaGlobal(payload);
    chatVinetaTimerRef.current = setTimeout(() => {
      setChatVinetaGlobal(null);
    }, 8000);
  }, []);

  // Gestionar la conexión SSE única global únicamente cuando el usuario tiene sesión autenticada
  useEffect(() => {
    const token = session?.access_token || '';
    if (!token) {
      stopGlobalSSE();
      setRtStatus('desconectado');
      return;
    }
    startGlobalSSE(token);
    return () => {
      stopGlobalSSE();
    };
  }, [session?.access_token]);

  useEffect(() => {
    const unsubStatus = subscribeSSEStatus((status) => {
      setRtStatus(status);
    });

    const unsubs = [
      unsubStatus,
      subscribeSSE('incidencia_alert', (e) => {
        try {
          const data = JSON.parse(e.data);
          setLiveToast({
            tipo: 'incidencia',
            titulo: '🚨 Alerta de Tráfico (Retraso Chofer)',
            mensaje: `Viaje #${data.pedido} (${data.destino || data.remolque || 'Destino'}): ${data.texto}`,
            action: {
              label: 'Ver Pedido',
              onClick: () => {
                const found = allPedidosRef.current.find(p => String(p.pedido) === String(data.pedido));
                if (found) {
                  abrirFichaDesdeAlertaRef.current?.(found, 'abrir el pedido de la alerta de tráfico');
                }
              }
            }
          });
        } catch (_) {}
      }),

      subscribeSSE('albaran_alert', (e) => {
        try {
          const data = JSON.parse(e.data);
          setLiveToast({
            tipo: 'albaran',
            titulo: '📸 Albarán Recibido por WhatsApp',
            mensaje: `El conductor del viaje #${data.pedido} (${data.destino || 'Destino'}) ha enviado la foto del albarán.`,
            action: {
              label: 'Ver Albarán',
              onClick: () => {
                if (data.url && (/^https?:\/\//i.test(data.url) || data.url.startsWith('/api/pedidos/albaranes/'))) {
                  window.open(data.url, '_blank', 'noopener,noreferrer');
                }
              }
            }
          });
        } catch (_) {}
      }),

      subscribeSSE('cambio_datos_transporte', (e) => {
        try {
          const data = JSON.parse(e.data);
          playNotificationSound();
          setLiveToast({
            tipo: 'cambio_transporte',
            titulo: '🔄 Actualización para TMS',
            campo: data.campo || 'matricula',
            valor_nuevo: data.valor_nuevo,
            valor_anterior: data.valor_anterior,
            pedido: data.pedido,
            mensaje: `Viaje #${data.pedido}: Cambio de ${data.campo === 'matricula' ? 'Matrícula tractora' : (data.campo === 'remolque' ? 'Remolque' : (data.campo === 'telefono' ? 'Teléfono' : (data.campo || 'datos')))}.`,
            action: {
              label: 'Ver Pedido',
              onClick: () => {
                const found = allPedidosRef.current?.find(p => String(p.pedido) === String(data.pedido));
                if (found) {
                  abrirFichaDesdeAlertaRef.current?.(found, 'abrir el pedido de la actualización de transporte');
                }
              }
            }
          });
        } catch (_) {}
      }),

      subscribeSSE('pedido_updated', (e) => {
        try {
          const raw = JSON.parse(e.data);
          const { data: nested, ...rest } = raw || {};
          const patch = (nested && typeof nested === 'object') ? { ...rest, ...nested } : rest;
          const pedId = patch.pedido;
          if (pedId) {
            const existing = allPedidosRef.current?.find(p => String(p.pedido) === String(pedId));
            const operationalFields = [
              'telefono', 'chofer', 'conductor', 'ajeno', 'matricula', 'remolque', 'tractora',
              'estado', 'estado_pedido', 'estado_transporte', 'estado_albaran',
              'carga_confirmada_top', 'contraste_descarga', 'modo_vigilancia_bot',
              'responsable', 'gestor', 'tiempo_estimado_minutos', 'hora_estimada',
              'albaran_documento_url', 'observaciones'
            ];
            const hasDataChanged = !existing || operationalFields.some(field => (
              patch[field] !== undefined && String(patch[field] ?? '').trim() !== String(existing[field] ?? '').trim()
            ));

            if (hasDataChanged) {
              playNotificationSound();
            }

            if (patch.campo_modificado && patch.valor_nuevo) {
              setLiveToast({
                tipo: 'cambio_transporte',
                titulo: '🔄 Actualización para TMS',
                campo: patch.campo_modificado,
                valor_nuevo: patch.valor_nuevo,
                valor_anterior: patch.valor_anterior,
                pedido: pedId,
                mensaje: `Viaje #${pedId}: Cambio de ${patch.campo_modificado === 'matricula' ? 'Matrícula tractora' : (patch.campo_modificado === 'remolque' ? 'Remolque' : (patch.campo_modificado === 'telefono' ? 'Teléfono' : patch.campo_modificado))}.`,
                action: {
                  label: 'Ver Pedido',
                  onClick: () => {
                    const found = allPedidosRef.current?.find(p => String(p.pedido) === String(pedId));
                    if (found) {
                      abrirFichaDesdeAlertaRef.current?.(found, 'abrir el pedido actualizado');
                    }
                  }
                }
              });
            }

            setAllPedidos(prev => prev.map(p => String(p.pedido) === String(pedId) ? { ...p, ...patch } : p));
            setResults(prev => prev.map(p => String(p.pedido) === String(pedId) ? { ...p, ...patch } : p));
            setSelectedPedido(curr => curr && String(curr.pedido) === String(pedId) ? { ...curr, ...patch } : curr);
          }
        } catch (_) {}
      }),

      subscribeSSE('pedido_created', () => {
        fetchAllOrdersRef.current?.();
      }),

      subscribeSSE('pedidos_bulk_updated', () => {
        fetchAllOrdersRef.current?.();
      }),

      subscribeSSE('dato_modificado', (e) => {
        try {
          const data = JSON.parse(e.data);
          playNotificationSound();
          setCambiosRefreshKey(k => k + 1);
          setUnreadCambiosCount(c => c + (data.count || 1));

          const isLote = data.modo === 'lote';
          const titulo = isLote
            ? `📋 ${data.count} Pedidos Actualizados (${data.origen_label || 'Excel'})`
            : `✏️ Dato Modificado · #${data.pedido}`;
          const mensaje = isLote
            ? `Archivo ${data.archivo || data.origen_label || 'Excel'}: ${(data.cambios_destacados || []).slice(0, 2).map(c => '#' + c.pedido + ' (' + c.resumen + ')').join(' · ')}`
            : `${data.origen_label || 'Sistema'}${data.autor ? ' (' + data.autor + ')' : ''}: ${data.resumen}`;

          setLiveToast({
            tipo: 'dato_modificado',
            titulo,
            mensaje,
            pedido: data.pedido,
            action: {
              label: isLote ? 'Ver Cambios' : 'Ver Ficha',
              onClick: () => {
                if (isLote) {
                  if (abrirModalCambiosRef.current) {
                    abrirModalCambiosRef.current();
                  } else {
                    setShowCambiosModal(true);
                  }
                } else {
                  marcarCambioPedidoVistoRef.current?.(data.pedido, data.modificado_en);
                  const found = allPedidosRef.current?.find(p => String(p.pedido) === String(data.pedido));
                  abrirFichaDesdeAlertaRef.current?.(found || { pedido: data.pedido, zona: data.zona }, 'abrir el pedido con datos modificados');
                }
                setLiveToast(null);
              }
            }
          });
        } catch (_) {}
      }),

      subscribeSSE('solicitud_correccion', () => {
        setCambiosRefreshKey(k => k + 1);
      }),

      subscribeSSE('seguimientos_liberados', (e) => {
        try {
          const data = JSON.parse(e.data);
          fetchAllOrdersRef.current?.();
          setLiveToast({
            tipo: 'info',
            titulo: '🔄 Seguimientos Liberados',
            mensaje: `${data.count || 0} pedidos devueltos a Pedidos del Día por ${data.liberado_por || 'Administrador'}. Historial previo guardado.`,
          });
          setTimeout(() => {
            setLiveToast(curr => (curr?.titulo === '🔄 Seguimientos Liberados' ? null : curr));
          }, 6000);
        } catch (_) {}
      }),

      subscribeSSE('pedidos_bulk_created', (e) => {
        try {
          const data = JSON.parse(e.data);
          fetchAllOrdersRef.current?.();
          setCambiosRefreshKey(k => k + 1);
          const ins = Number(data.insertados || 0);
          const act = Number(data.actualizados || 0);
          const total = ins + act || Number(data.count || 0);
          const detalle = ins > 0 || act > 0 ? `${ins} nuevos · ${act} actualizados` : `${total} pedidos actualizados`;
          setLiveToast((curr) => {
            if (curr && ['dato_modificado', 'cambio_transporte', 'incidencia', 'albaran'].includes(curr.tipo)) {
              return curr;
            }
            return {
              tipo: 'info',
              titulo: '📊 Pedidos Sincronizados',
              mensaje: `${detalle}${data.archivo ? ` (${data.archivo})` : ''}.`,
            };
          });
          setTimeout(() => {
            setLiveToast(curr => (curr?.titulo === '📊 Pedidos Sincronizados' ? null : curr));
          }, 6000);
        } catch (_) {}
      }),

      subscribeSSE('alerta_estres_conductor', (e) => {
        try {
          const alerta = JSON.parse(e.data);
          playNotificationSound();
          const ident = alerta.conductor_identificacion || {};
          const prio = String(alerta.prioridad || 'ALTA').toUpperCase();
          const nombre = ident.nombre && ident.nombre !== 'Conductor' ? ident.nombre : `+${alerta.phone || ''}`;
          const pedTxt = ident.pedido_id ? ` · Pedido #${ident.pedido_id}` : '';
          setLiveToast({
            tipo: 'incidencia',
            titulo: `🛡️ Transferencia preventiva (${prio}) — ${nombre}${pedTxt}`,
            mensaje: `${alerta.motivo_alerta || 'Señales de tensión en conversación.'}${alerta.recomendacion_intervencion ? ` · Sugerencia: ${alerta.recomendacion_intervencion}` : ''}`,
            action: {
              label: 'Atender chat',
              onClick: () => {
                if (alerta.phone) {
                  setPendingChatPhone(alerta.phone);
                }
                setActiveTab('chat');
                setLiveToast(null);
              },
            },
          });
        } catch (_) {}
      }),

      subscribeSSE('cola_llamada_alerta', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const nuevos = Array.isArray(payload.nuevos) ? payload.nuevos : [];
          if (nuevos.length === 0) return;
          // Si ya está en seguimiento, SeguimientoExcel muestra su banner directo con botón Abrir Cola
          if (activeTabRef.current === 'seguimiento') return;
          playNotificationSound();
          const esDescarga = payload.tipo === 'descarga';
          const primero = nuevos[0];
          const extra = nuevos.length > 1 ? ` (+${nuevos.length - 1} más)` : '';
          setLiveToast({
            tipo: 'incidencia',
            titulo: esDescarga
              ? '🚚 Cola de Descarga (90m) — Llamar conductor'
              : '📞 Cola de Carga (90m) — Llamar conductor',
            mensaje: `Pedido #${primero.pedido_id} (${primero.destino || 'Sin destino'}) · Hora ${primero.hora_hito || ''}${extra}. Si no contesta: Skip + WhatsApp.`,
            action: {
              label: 'Ir a Seguimiento',
              onClick: () => {
                setActiveTab('seguimiento');
                setLiveToast(null);
              },
            },
          });
        } catch (_) {}
      }),

      subscribeSSE('new_message', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const msg = payload.message;
          const phone = payload.phone;
          const esGrupo = Boolean(payload.es_grupo) || String(phone || '').toLowerCase().endsWith('@g.us');
          refreshChatWaitingStatsRef.current?.();
          if (!esGrupo && msg?.direccion === 'entrada' && activeTabRef.current !== 'chat') {
            playNotificationSound();
            mostrarChatVinetaGlobal({
              tipo: 'sin_leer',
              phone,
              pedido: msg.pedido_id || null,
              texto: 'Este chat no ha sido leído y el conductor está a la espera',
            });
          } else if (msg?.direccion === 'salida') {
            if (!esGrupo && msg?.pedido_id && phone) {
              const pDigits = String(phone).replace(/\D/g, '');
              const waKey = `${String(msg.pedido_id)}::${pDigits.slice(-9)}`;
              setPedidosConPrimerWhatsApp((prev) => (prev[waKey] ? prev : { ...prev, [waKey]: true }));
            }
            if (!esMensajeAutomaticoBot(msg.texto, msg)) {
              setChatVinetaGlobal((curr) => (curr && curr.phone === phone ? null : curr));
            }
          }
        } catch (_) {}
      }),

      subscribeSSE('chat_read', (e) => {
        try {
          const data = JSON.parse(e.data);
          refreshChatWaitingStatsRef.current?.();
          if (data?.phone) {
            setChatVinetaGlobal((curr) => (curr && curr.phone === data.phone && curr.tipo === 'sin_leer' ? null : curr));
          }
        } catch (_) {}
      }),

      subscribeSSE('chat_unanswered_alert', (e) => {
        try {
          const data = JSON.parse(e.data);
          if (String(data?.phone || '').toLowerCase().endsWith('@g.us')) return;
          refreshChatWaitingStatsRef.current?.();
          const tracking = data.tracking || {};
          const siglas = tracking.leido_por_siglas || 'Gestor';
          const hora = tracking.leido_en ? formatearHoraCorta(tracking.leido_en) : '';
          mostrarChatVinetaGlobal({
            tipo: 'sin_respuesta',
            phone: data.phone,
            pedido: data.pedido_id || tracking.pedido_id || null,
            texto: hora
              ? `Mensaje leído por ${siglas} (${hora}) pero sin respuesta — conductor a la espera`
              : `Mensaje leído por ${siglas} pero sin respuesta — conductor a la espera`,
          });
        } catch (_) {}
      }),

      subscribeSSE('chat_status_updated', () => {
        refreshChatWaitingStatsRef.current?.();
      }),

      subscribeSSE('chats_cleaned', () => {
        refreshChatWaitingStatsRef.current?.();
      }),

      subscribeSSE('bot_global_mode_changed', (e) => {
        try {
          const data = JSON.parse(e.data);
          const enabled = data.enabled !== false;
          const testOnly = Boolean(data.test_only);
          setGlobalBotState({
            enabled,
            test_only: testOnly,
            updated_by: data.updated_by || null,
            updated_at: data.updated_at || null,
            loading: false,
          });
          setLiveToast({
            tipo: 'info',
            titulo: !enabled ? 'Bot automático apagado' : testOnly ? 'Bot en Modo Solo TEST (Temporal)' : 'Bot automático activado',
            mensaje: !enabled
              ? `El bot automático fue apagado para todos por ${data.updated_by || 'un gestor'}.`
              : testOnly
                ? `Solo responderá a pedidos de prueba (TEST-*) por ${data.updated_by || 'un gestor'}.`
                : `El bot automático fue reactivado para todos por ${data.updated_by || 'un gestor'}.`,
          });
          setTimeout(() => setLiveToast(null), 4000);
        } catch (_) {}
      }),
    ];

    return () => {
      unsubs.forEach((fn) => fn && fn());
      if (chatVinetaTimerRef.current) clearTimeout(chatVinetaTimerRef.current);
    };
  }, [mostrarChatVinetaGlobal]);

  // Disparador de acciones rápidas (ping de estado, recordar albarán, etc.)
  const handleQuickAction = async (arg1, arg2, customText = null, targetPhone = null) => {
    let pedidoId = arg1;
    let actionType = arg2;
    let phone = targetPhone;

    // Normalización polimórfica: si se invierten los argumentos (actionType, pedidoObj)
    if (typeof arg1 === 'string' && ['ping_estado', 'recordar_albaran', 'pedir_foto_clara', 'custom'].includes(arg1)) {
      actionType = arg1;
      if (typeof arg2 === 'object' && arg2 !== null) {
        pedidoId = arg2.pedido || arg2.id;
        phone = phone || arg2.telefono;
      } else {
        pedidoId = arg2;
      }
    } else if (typeof arg2 === 'object' && arg2 !== null) {
      phone = phone || arg2.telefono;
      actionType = typeof customText === 'string' ? customText : 'ping_estado';
    }

    if (!pedidoId) {
      alert("⚠️ No se identificó el identificador de pedido para la acción rápida.");
      return;
    }

    try {
      const res = await fetch('/api/whatsapp/quick-action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.access_token || ''}`
        },
        body: JSON.stringify({
          pedido_id: String(pedidoId),
          action_type: String(actionType || 'ping_estado'),
          custom_text: customText,
          target_phone: phone,
          siglas: normalizarSiglas(gestorIniciales, 'OP'),
        })
      });
      if (res.ok) {
        const data = await res.json();
        const pedStr = String(pedidoId);
        const trazaUpdated = data?.trazabilidad?.updated_record || null;
        const updateLocal = (prev) => prev.map(p => {
          if (String(p.pedido) === pedStr) {
            const numActual = parseInt(p.conteo || 0, 10);
            const esCerrado = ['Completado', 'Finalizado', 'Entregado', 'Cancelado'].includes(p.estado) ||
                              (p.estado || '').toLowerCase().includes('finaliz') ||
                              (p.estado || '').toLowerCase().includes('cerrad');
            return {
              ...p,
              ...(trazaUpdated || {}),
              conteo: trazaUpdated?.conteo ?? (numActual + 1),
              estado: trazaUpdated?.estado ?? (esCerrado ? p.estado : 'En seguimiento')
            };
          }
          return p;
        });
        setResults(updateLocal);
        setAllPedidos(updateLocal);
        if (selectedPedido && String(selectedPedido.pedido) === pedStr) {
          setSelectedPedido(prev => {
            const numActual = parseInt(prev.conteo || 0, 10);
            const esCerrado = ['Completado', 'Finalizado', 'Entregado', 'Cancelado'].includes(prev.estado) ||
                              (prev.estado || '').toLowerCase().includes('finaliz') ||
                              (prev.estado || '').toLowerCase().includes('cerrad');
            return {
              ...prev,
              ...(trazaUpdated || {}),
              conteo: trazaUpdated?.conteo ?? (numActual + 1),
              estado: trazaUpdated?.estado ?? (esCerrado ? prev.estado : 'En seguimiento')
            };
          });
        }

        setLiveToast({
          tipo: 'info',
          titulo: 'Petición Enviada',
          mensaje: `Mensaje enviado al chofer (+${data.phone}): "${data.text.slice(0, 50)}..."`
        });
        setTimeout(() => setLiveToast(null), 4500);
      } else {
        const err = await res.json();
        alert(`Error: ${err.detail || 'No se pudo enviar la acción rápida'}`);
      }
    } catch (e) {
      console.error('Error enviando acción rápida:', e);
      alert('Error de conexión al enviar la acción rápida.');
    }
  };

  // Dashboard stats
  const [stats, setStats] = useState({
    total: 0,
    cliente_a: 0,
    cliente_b: 0,
    pendientes: 0,
    en_seguimiento: 0,
    finalizados: 0,
    alertas: 0,
    ingresos: 0,
    margen: 0
  });

  // Supabase Auth Session & Password Recovery
 

  // Cargar Directorios Operativos solo cuando existe sesión autenticada
  useEffect(() => {
    const token = session?.access_token || '';
    if (!token) return;
    const headers = { 'Authorization': `Bearer ${token}` };

    fetch('/api/jefes-trafico', { headers })
      .then(res => res.ok ? res.json() : { jefes: [] })
      .then(data => setJefesTrafico(data.jefes || []))
      .catch(err => console.warn('Error cargando jefes de tráfico:', err));

    fetch('/api/transportistas-ajenos', { headers })
      .then(res => res.ok ? res.json() : { transportistas: [] })
      .then(data => setTransportistasAjenos(data.transportistas || []))
      .catch(err => console.warn('Error cargando transportistas ajenos:', err));
  }, [session?.access_token]);
  const [authScreen, setAuthScreen] = useState('login'); // 'login' | 'forgot' | 'reset_password'
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryMsg, setRecoveryMsg] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Control de bloqueo de edición y contraseña
  const [isEditing, setIsEditing] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [confirmPin, setConfirmPin] = useState('');
  const [confirmError, setConfirmError] = useState('');

  // Configuración WhatsApp
  const [whatsappEmisor, setWhatsappEmisor] = useState(() => {
    return localStorage.getItem('whatsapp_emisor') || '34600000000';
  });

  // Formulario de edición
  const [editForm, setEditForm] = useState({
    observaciones: '',
    canal_gestion: '',
    chofer: '',
    matricula: '',
    tractora: '',
    remolque: '',
    telefono: '',
    transportista: '',
    estado: ''
  });

  // Filtros Avanzados para Dashboard y Tablas (Por defecto enfocado en la jornada de HOY)
  const [filterZona, setFilterZona] = useState(() => {
    try {
      return localStorage.getItem('orderflow_filter_zona') || 'TODAS';
    } catch {
      return 'TODAS';
    }
  });

  useEffect(() => {
    try {
      if (filterZona) localStorage.setItem('orderflow_filter_zona', filterZona);
    } catch (_) {}
  }, [filterZona]);

  const [filterCliente, setFilterCliente] = useState('TODOS');
  const [filterEstado, setFilterEstado] = useState('TODOS');

  const [filterFechaTipo, setFilterFechaTipo] = useState(() => {
    try {
      return localStorage.getItem('orderflow_filter_fecha_tipo') || 'HOY';
    } catch {
      return 'HOY';
    }
  });

  useEffect(() => {
    try {
      if (filterFechaTipo) localStorage.setItem('orderflow_filter_fecha_tipo', filterFechaTipo);
    } catch (_) {}
  }, [filterFechaTipo]);

  const [filterFechaInicio, setFilterFechaInicio] = useState('');
  const [filterFechaFin, setFilterFechaFin] = useState('');

  // Modal de Subida Directa de Excel de Zonas / Consolidado (Ingesta Inmediata)
  const [showUploadExcelModal, setShowUploadExcelModal] = useState(false);
  const [uploadExcelFile, setUploadExcelFile] = useState(null);
  const [uploadExcelZona, setUploadExcelZona] = useState('consolidado');
  const [uploadConsolidadoModo, setUploadConsolidadoModo] = useState('solo_huecos');
  const [uploadingExcel, setUploadingExcel] = useState(false);
  const [syncingConsolidado, setSyncingConsolidado] = useState(false);
  const [uploadExcelMsg, setUploadExcelMsg] = useState('');

  // Modal y Gestión de Albarán (POD) desde Ficha Detallada
  const [modalAprobarAlbaranOpen, setModalAprobarAlbaranOpen] = useState(false);
  const [pedidoAprobarAlbaran, setPedidoAprobarAlbaran] = useState(null);

  // Escape cierra ÚNICAMENTE la capa superior activa (modales z-50 antes que el drawer z-40)
  useEffect(() => {
    const onKeyDownEscape = (e) => {
      if (e.key !== 'Escape') return;
      if (modalAprobarAlbaranOpen) {
        e.preventDefault();
        setModalAprobarAlbaranOpen(false);
        setPedidoAprobarAlbaran(null);
        return;
      }
      if (modalEditarPedidoOpen) {
        e.preventDefault();
        setModalEditarPedidoOpen(false);
        return;
      }
      if (whatsappModalOpen) {
        e.preventDefault();
        setWhatsappModalOpen(false);
        return;
      }
      if (showAjenoModal) {
        e.preventDefault();
        setShowAjenoModal(false);
        return;
      }
      if (showCambiosModal) {
        e.preventDefault();
        setShowCambiosModal(false);
        return;
      }
      if (fichaDrawerOpenRef.current) {
        e.preventDefault();
        cerrarFichaDrawerConProteccion();
      }
    };
    window.addEventListener('keydown', onKeyDownEscape);
    return () => window.removeEventListener('keydown', onKeyDownEscape);
  }, [
    modalAprobarAlbaranOpen,
    modalEditarPedidoOpen,
    whatsappModalOpen,
    showAjenoModal,
    showCambiosModal,
    cerrarFichaDrawerConProteccion,
  ]);
  const [uploadingAlbaran, setUploadingAlbaran] = useState(false);
  const fileInputRefAlbaran = useRef(null);

  // Cola total de albaranes pendientes de validar para navegación ágil (Anterior / Siguiente)
  const pedidosPorValidarTotal = useMemo(() => {
    return (allPedidos || []).filter(p => {
      const estadoAlb = (p.estado_albaran || '').toLowerCase();
      const tieneDoc = Boolean(p.albaran_documento_url || p.foto_albaran || p.url_albaran || p.tiene_albaran);
      const yaAprobado = estadoAlb === 'aprobado' || estadoAlb === 'validado';
      const esRechazado = estadoAlb === 'rechazado' || estadoAlb.includes('requiere');
      return estadoAlb === 'recibido' || (tieneDoc && !yaAprobado && !esRechazado);
    });
  }, [allPedidos]);

  // Cargar configuración de entorno pública del servidor si no vino preinyectada
  useEffect(() => {
    fetch('/api/config')
      .then(res => res.ok ? res.json() : null)
      .then(cfg => {
        if (cfg) {
          window.__ENV__ = { ...(window.__ENV__ || {}), ...cfg };
          if (!supabase && cfg.VITE_SUPABASE_URL && cfg.VITE_SUPABASE_ANON_KEY) {
            supabase = createClient(cfg.VITE_SUPABASE_URL, cfg.VITE_SUPABASE_ANON_KEY, _supabaseTabAuthOpts);
          }
        }
      })
      .catch(() => {});
  }, []);

  // Sesión aislada por pestaña (sessionStorage) para que 2 gestores en 2 pestañas no se cierren ni recarguen entre sí
  useEffect(() => {
    // 1. Restaurar sesión propia de esta pestaña; si está vacía, copiar semilla inicial de localStorage
    let saved = sessionStorage.getItem('orderflow_session');
    if (!saved) {
      const sharedSeed = localStorage.getItem('orderflow_session');
      if (sharedSeed) {
        sessionStorage.setItem('orderflow_session', sharedSeed);
        saved = sharedSeed;
      }
    }
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed?.access_token) {
          setSession(parsed);
          if (parsed.user?.rol) setRole(parsed.user.rol);
          // Validar con el backend que el token sigue activo en base de datos
          fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${parsed.access_token}` }
          }).then(async res => {
            if (res.ok) {
              const profile = await res.json();
              if (profile.role) setRole(profile.role);
            } else if (res.status === 401 || res.status === 403) {
              sessionStorage.removeItem('orderflow_session');
              setSession(null);
              setRole('operador');
            }
          }).catch(e => console.warn("Error validando token con backend:", e));
        }
      } catch (e) {
        sessionStorage.removeItem('orderflow_session');
      }
    }

    // 2. Soporte opcional para enlaces de recuperación si vienen por URL
    const fullUrl = window.location.href;
    if (fullUrl.includes('error_code=otp_expired') || fullUrl.includes('invalid') || fullUrl.includes('expired')) {
      setLoginError('⚠️ El enlace ha caducado o ya fue utilizado.');
    } else if (fullUrl.includes('type=recovery') || fullUrl.includes('type=invite')) {
      setAuthScreen('reset_password');
    }
  }, []);



  // Debounce query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  // Cliente HTTP autenticado con validación persistente
  const authFetch = async (url, options = {}) => {
    let token = session?.access_token || '';
    const headers = { ...(options.headers || {}) };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    let response = await fetch(url, { ...options, headers });
    if (response.status === 401 && session) {
      // Sesión invalidada o expirada
      console.warn("Sesión invalidada por el servidor.");
      sessionStorage.removeItem('orderflow_session');
      setSession(null);
      setRole('operador');
    }
    return response;
  };

  // Progreso de hidratación silenciosa del histórico en segundo plano
  const [historySyncProgress, setHistorySyncProgress] = useState({ loading: false, loaded: 0, total: 0 });
  const historyLoadRunIdRef = useRef(0);

  // Hidrata el universo histórico en segundo plano por bloques paginados sin congelar la UI
  const hydrateHistoryProgressively = async (runId, targetRole, alreadyLoadedCount = 0) => {
    const CHUNK_SIZE = 2500;
    let offset = 0;
    let hasMore = true;
    let total = 0;
    let loaded = alreadyLoadedCount;

    // Dejar respirar el primer render de la jornada de hoy (~300ms)
    await new Promise((r) => setTimeout(r, 300));
    if (historyLoadRunIdRef.current !== runId) return;

    setHistorySyncProgress({ loading: true, loaded, total });

    try {
      while (hasMore && historyLoadRunIdRef.current === runId) {
        const res = await authFetch(`/api/pedidos/todos?role=${targetRole}&offset=${offset}&limit=${CHUNK_SIZE}`);
        if (historyLoadRunIdRef.current !== runId) return;
        if (!res.ok) break;

        const page = await res.json();
        const chunk = page.results || [];
        total = Number(page.total || 0);
        hasMore = Boolean(page.has_more) && chunk.length > 0;
        offset += chunk.length;

        if (chunk.length > 0) {
          setAllPedidos((prev) => {
            const ordersMap = new window.Map();
            // Mantener los existentes y completar/actualizar con el bloque histórico
            prev.forEach((p) => {
              if (p && p.pedido) ordersMap.set(String(p.pedido), p);
            });
            chunk.forEach((p) => {
              if (p && p.pedido) {
                const key = String(p.pedido);
                const existing = ordersMap.get(key);
                // Conservar la versión más reciente por actualizado_en si ya existía
                if (!existing || String(p.actualizado_en || '') >= String(existing.actualizado_en || '')) {
                  ordersMap.set(key, p);
                }
              }
            });
            loaded = ordersMap.size;
            return Array.from(ordersMap.values());
          });
        }

        setHistorySyncProgress({
          loading: hasMore,
          loaded: Math.min(total || offset, Math.max(loaded, offset)),
          total: total || offset,
        });

        if (hasMore) {
          // Respiro breve entre lotes para mantener 60fps mientras el gestor opera
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    } catch (e) {
      console.warn('Error en hidratación progresiva de histórico:', e);
    } finally {
      if (historyLoadRunIdRef.current === runId) {
        setHistorySyncProgress((prev) => ({ ...prev, loading: false }));
      }
    }
  };

  // Carga Progresiva en 2 Fases:
  // Fase 1 (<1s): Hoy + Mañana + Seguimientos activos (la app queda operativa de inmediato)
  // Fase 2 (background): Histórico completo en bloques de 2.500 pedidos sin bloquear la UI
  const fetchAllOrders = async (retryCount = 0) => {
    if (!session?.access_token) return;
    const runId = ++historyLoadRunIdRef.current;
    const isInitialLoad = allPedidosRef.current.length === 0;
    if (isInitialLoad) setLoadingAll(true);

    let initialCount = allPedidosRef.current.length;
    try {
      // Fase 1: Jornada operativa activa rápida (<500ms)
      const resHoy = await authFetch(`/api/pedidos/hoy?role=${role}`);
      if (historyLoadRunIdRef.current !== runId) return;

      if (resHoy.ok) {
        const dataHoy = await resHoy.json();
        const hoyRows = dataHoy.results || [];
        if (hoyRows.length > 0) {
          setAllPedidos((prev) => {
            const ordersMap = new window.Map();
            prev.forEach((p) => {
              if (p && p.pedido) ordersMap.set(String(p.pedido), p);
            });
            hoyRows.forEach((p) => {
              if (p && p.pedido) ordersMap.set(String(p.pedido), p);
            });
            initialCount = ordersMap.size;
            return Array.from(ordersMap.values());
          });
          setErrorMsg('');
          // Desbloquear la pantalla al instante con los pedidos de hoy
          setLoadingAll(false);
        }
      } else if (isInitialLoad && retryCount < 1) {
        await new Promise((r) => setTimeout(r, 1000));
        if (historyLoadRunIdRef.current === runId) {
          return fetchAllOrders(retryCount + 1);
        }
        return;
      }
    } catch (e) {
      console.warn('Error en Fase 1 (pedidos de hoy):', e);
      if (isInitialLoad && retryCount < 1) {
        await new Promise((r) => setTimeout(r, 1200));
        if (historyLoadRunIdRef.current === runId) {
          return fetchAllOrders(retryCount + 1);
        }
        return;
      }
    } finally {
      if (historyLoadRunIdRef.current === runId) {
        setLoadingAll(false);
      }
    }

    // Fase 2: Hidratar todo el histórico poco a poco en segundo plano
    hydrateHistoryProgressively(runId, role, initialCount);
  };
  fetchAllOrdersRef.current = fetchAllOrders;

  const fetchCambiosRecientes = async (forceRefresh = false) => {
    if (!session?.access_token) return;
    setLoadingCambiosRecientes(true);
    try {
      const qs = `/api/pedidos/auditoria/cambios-recientes?limit=1000&ventana_horas=48&incluir_modificados=true${forceRefresh ? '&force_refresh=true' : ''}`;
      const resp = await authFetch(qs);
      if (resp.ok) {
        const data = await resp.json();
        setCambiosRecientes(agruparAlertasCambiosPorPedido(data.cambios || []));
        if (data.pedidos_modificados && typeof data.pedidos_modificados === 'object') {
          setPedidosModificadosBackend(data.pedidos_modificados);
        }
        setUnreadCambiosCount(0);
      }
    } catch (e) {
      console.warn("Error cargando cambios recientes:", e);
    } finally {
      setLoadingCambiosRecientes(false);
    }
  };
  fetchCambiosRecientesRef.current = fetchCambiosRecientes;

  const cambiosSeenStorageKey = useMemo(() => {
    const rawEmail = (session?.user?.email || 'anon').trim().toLowerCase();
    const cleanKey = rawEmail.replace(/[^a-z0-9@._-]/g, '_') || 'anon';
    return `orderflow_cambios_vistos_v1_${cleanKey}`;
  }, [session?.user?.email]);

  const leerEstadoCambiosVistos = (storageKey) => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return { lastSeenAt: null, seenByPedido: {} };
      const parsed = JSON.parse(raw);
      return {
        lastSeenAt: typeof parsed?.lastSeenAt === 'number' && Number.isFinite(parsed.lastSeenAt) ? parsed.lastSeenAt : null,
        seenByPedido: parsed?.seenByPedido && typeof parsed.seenByPedido === 'object' ? parsed.seenByPedido : {},
      };
    } catch {
      return { lastSeenAt: null, seenByPedido: {} };
    }
  };

  const [cambiosVistosState, setCambiosVistosState] = useState(() => leerEstadoCambiosVistos(cambiosSeenStorageKey));

  useEffect(() => {
    setCambiosVistosState(leerEstadoCambiosVistos(cambiosSeenStorageKey));
  }, [cambiosSeenStorageKey]);

  const persistirCambiosVistos = useCallback((updaterFn) => {
    setCambiosVistosState((prev) => {
      const next = updaterFn(prev);
      try {
        localStorage.setItem(cambiosSeenStorageKey, JSON.stringify(next));
      } catch (_) {}
      return next;
    });
  }, [cambiosSeenStorageKey]);

  const estadoCambios = useMemo(
    () => clasificarCambiosPorEstado(cambiosRecientes, cambiosVistosState),
    [cambiosRecientes, cambiosVistosState]
  );
  const cambiosConEstado = estadoCambios.todos;
  const cambiosNoLeidos = estadoCambios.noLeidos;
  const cambiosUltimas24h = estadoCambios.ultimas24h;
  const mapaCambiosNoLeidos = estadoCambios.mapaNoLeidosPorPedido;
  const mapaPedidosModificados = useMemo(
    () => ({ ...pedidosModificadosBackend, ...(estadoCambios.mapaModificadosPorPedido || {}) }),
    [pedidosModificadosBackend, estadoCambios.mapaModificadosPorPedido]
  );
  const totalCambiosSinRevisar = Math.max(cambiosNoLeidos.length, unreadCambiosCount);

  const prevUnreadCambiosRef = useRef(0);
  useEffect(() => {
    if (totalCambiosSinRevisar > prevUnreadCambiosRef.current) {
      setCambiosBannerMinimizado(false);
    }
    prevUnreadCambiosRef.current = totalCambiosSinRevisar;
  }, [totalCambiosSinRevisar]);

  const handleMarcarCambioPedidoVisto = useCallback((pedidoId, creadoEn = null) => {
    if (!pedidoId) return;
    persistirCambiosVistos((prev) => marcarPedidoComoVisto(prev, pedidoId, creadoEn));
  }, [persistirCambiosVistos]);

  const handleMarcarTodosCambiosVistos = useCallback(() => {
    persistirCambiosVistos((prev) => marcarTodosComoVistos(prev, cambiosRecientes));
    setUnreadCambiosCount(0);
    setLiveToast((curr) => (curr?.tipo === 'dato_modificado' ? null : curr));
  }, [persistirCambiosVistos, cambiosRecientes]);

  const handleAbrirModalCambios = useCallback(() => {
    setCambiosModalFiltro(cambiosNoLeidos.length > 0 ? 'no_leidos' : 'todos');
    setShowCambiosModal(true);
    fetchCambiosRecientesRef.current?.();
  }, [cambiosNoLeidos.length]);

  marcarCambioPedidoVistoRef.current = handleMarcarCambioPedidoVisto;
  abrirModalCambiosRef.current = handleAbrirModalCambios;

  useEffect(() => {
    if (!session?.access_token) return;
    fetchAllOrders();
    fetchAlerts();
    fetchCambiosRecientes();
    refreshChatWaitingStats();
    fetchGlobalBotState();
  }, [session?.access_token, role]);

  useEffect(() => {
    if (cambiosRefreshKey > 0) {
      fetchCambiosRecientes(true);
    }
  }, [cambiosRefreshKey]);

  const lastVisibleRefreshRef = useRef(0);
  useEffect(() => {
    if (!session?.access_token) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const ahora = Date.now();
        if (ahora - lastVisibleRefreshRef.current >= 15000) {
          lastVisibleRefreshRef.current = ahora;
          fetchCambiosRecientesRef.current?.();
          fetchAllOrdersRef.current?.();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    const intervalId = setInterval(() => {
      if (document.visibilityState === 'visible') {
        lastVisibleRefreshRef.current = Date.now();
        fetchCambiosRecientesRef.current?.();
      }
    }, 30000);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearInterval(intervalId);
    };
  }, [session?.access_token]);



  // Fetch results when debounced query changes or role switches (con AbortController y sin depender de allPedidos)
  useEffect(() => {
    if (!session?.access_token || debouncedQuery.trim().length < 2) {
      setResults([]);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const searchPedidos = async () => {
      setLoading(true);
      setErrorMsg('');
      try {
        let apiResults = [];
        const response = await authFetch(`/api/pedidos/search?q=${encodeURIComponent(debouncedQuery)}`, {
          signal: controller.signal,
        });
        if (cancelled) return;
        if (response.ok) {
          const data = await response.json();
          apiResults = data.results || [];
        } else {
          const err = await response.json().catch(() => ({}));
          console.warn('Búsqueda remota API:', err.detail);
        }

        const cleanQuery = debouncedQuery.trim().toLowerCase();
        const queryDigits = cleanQuery.replace(/\D/g, '');

        const localMatches = (allPedidosRef.current || []).filter(p => {
          if (apiResults.some(r => String(r.pedido) === String(p.pedido))) return false;

          if (queryDigits.length >= 4) {
            const telDigits = String(p.telefono || '').replace(/\D/g, '');
            const telTransDigits = String(p.telefono_tms || '').replace(/\D/g, '');
            const obsDigits = String(p.observaciones || '').replace(/\D/g, '');
            const infoTte = resolverTransporteYConductor(p);
            const choferDigits = String(infoTte?.telefono || '').replace(/\D/g, '');

            if (
              telDigits.includes(queryDigits) ||
              telTransDigits.includes(queryDigits) ||
              choferDigits.includes(queryDigits) ||
              obsDigits.includes(queryDigits) ||
              (queryDigits.startsWith('34') && queryDigits.length >= 7 && (
                telDigits.includes(queryDigits.slice(2)) ||
                choferDigits.includes(queryDigits.slice(2))
              ))
            ) {
              return true;
            }
          }

          return (
            String(p.pedido || '').toLowerCase().includes(cleanQuery) ||
            String(p.referencia || '').toLowerCase().includes(cleanQuery) ||
            String(p.remolque || p.matricula_tms || '').toLowerCase().includes(cleanQuery) ||
            String(p.conductor || p.chofer || p.ajeno || '').toLowerCase().includes(cleanQuery) ||
            String(p.lugar_destino || p.nombre_destino || '').toLowerCase().includes(cleanQuery) ||
            String(p.lugar_origen || '').toLowerCase().includes(cleanQuery) ||
            String(p.observaciones || '').toLowerCase().includes(cleanQuery)
          );
        });

        const combined = [...apiResults, ...localMatches];
        if (!cancelled) {
          setResults(combined);
          if (selectedPedido) {
            const updated = combined.find(p => p.pedido === selectedPedido.pedido);
            if (updated) {
              setSelectedPedido(updated);
            } else if (combined.length === 1) {
              setSelectedPedido(combined[0]);
            }
          } else if (combined.length > 0) {
            setSelectedPedido(combined[0]);
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError' && !cancelled) {
          setErrorMsg('Error de conexión con la API');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    searchPedidos();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [debouncedQuery, role, session?.access_token]);

  // Cargar alertas e incidencias
  const fetchAlerts = async () => {
    setLoadingAlerts(true);
    try {
      const response = await authFetch(`/api/pedidos/alertas?role=${role}`);
      if (response.ok) {
        const data = await response.json();
        const alerts = data.results || [];
        setAlertOrders(alerts);
        setStats(prev => ({ ...prev, alertas: alerts.length }));
      }
    } catch (err) {
      console.error("Error cargando alertas:", err);
    } finally {
      setLoadingAlerts(false);
    }
  };

  const fileInputRef = useRef(null);
  const [uploadingFaltantes, setUploadingFaltantes] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState(null);

  const handleExportarPlantillaFaltantes = async () => {
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/alertas/exportar-plantilla?role=${role}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Error generando plantilla");
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Plantilla_Faltantes_TMS_${new Date().toISOString().slice(0,10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Error descargando plantilla:", err);
      alert("No se pudo descargar la plantilla de faltantes.");
    }
  };

  const handleSubirPlantillaRellenada = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingFaltantes(true);
    setUploadFeedback(null);

    const formData = new FormData();
    formData.append('file', file);

    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/alertas/importar-rellenados', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      const data = await res.json();
      if (res.ok) {
        setUploadFeedback({
          type: 'success',
          msg: data.mensaje || `✔ Se han actualizado ${data.actualizados} pedidos exitosamente.`
        });
        fetchAlerts();
        fetchAllOrders();
      } else {
        setUploadFeedback({
          type: 'error',
          msg: data.detail || "Error al procesar el archivo Excel."
        });
      }
    } catch (err) {
      console.error("Error subiendo archivo:", err);
      setUploadFeedback({
        type: 'error',
        msg: "Error de red al subir el archivo a la plataforma."
      });
    } finally {
      setUploadingFaltantes(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // ─── 0. Fecha del día operativo inteligente (usa hoy si hay pedidos, o la jornada operativa activa más reciente) ─
  const fechaOperativaHoy = useMemo(() => {
    const d = new Date();
    const hoyReal = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!allPedidos.length) return hoyReal;

    const tieneHoy = allPedidos.some(p => resolverFechaOperativa(p) === hoyReal);
    if (tieneHoy) return hoyReal;

    const dManana = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const mananaReal = `${dManana.getFullYear()}-${String(dManana.getMonth() + 1).padStart(2, '0')}-${String(dManana.getDate()).padStart(2, '0')}`;
    if (allPedidos.some(p => resolverFechaOperativa(p) === mananaReal)) return mananaReal;

    // Priorizar fechas con pedidos activos (no cerrados) hasta hoyReal
    const conteoActivas = {};
    const conteoTodas = {};
    allPedidos.forEach(p => {
      const f = resolverFechaOperativa(p);
      if (/^\d{4}-\d{2}-\d{2}$/.test(f) && f <= hoyReal) {
        conteoTodas[f] = (conteoTodas[f] || 0) + 1;
        const est = (p.estado || '').toLowerCase();
        const estGest = (p.estado_pedido_gestion || '').toLowerCase();
        const cerrado = Boolean(p.tiene_albaran || est.includes('finaliz') || est.includes('cerrad') || estGest.includes('cerrad') || estGest.includes('finaliz'));
        if (!cerrado) {
          conteoActivas[f] = (conteoActivas[f] || 0) + 1;
        }
      }
    });
    // Si hay una jornada activa con volumen operativo (>= 20 pedidos), preferir la más reciente de ellas
    const fechasActivasVolumen = Object.keys(conteoActivas).filter(f => conteoActivas[f] >= 20).sort((a, b) => b.localeCompare(a));
    if (fechasActivasVolumen.length) return fechasActivasVolumen[0];

    const fechasActivas = Object.keys(conteoActivas).sort((a, b) => b.localeCompare(a));
    if (fechasActivas.length) return fechasActivas[0];

    const fechasOrdenadas = Object.keys(conteoTodas).sort((a, b) => b.localeCompare(a));
    return fechasOrdenadas.length ? fechasOrdenadas[0] : hoyReal;
  }, [allPedidos]);

  // Semana operativa: desde el lunes de la semana de la fecha operativa hasta dicha fecha.
  const inicioSemanaActual = useMemo(() => {
    const [y, m, d] = fechaOperativaHoy.split('-').map(Number);
    const base = new Date(y, m - 1, d);
    const diasDesdeLunes = (base.getDay() + 6) % 7;
    base.setDate(base.getDate() - diasDesdeLunes);
    return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
  }, [fechaOperativaHoy]);
  const esFechaEstaSemana = (f) => /^\d{4}-\d{2}-\d{2}$/.test(f || '') && f >= inicioSemanaActual && f <= fechaOperativaHoy;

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

  // Helper: Identifica si un pedido está en ruta / tránsito activo
  const esPedidoEnRuta = (p) => {
    if (!p || esPedidoCerradoOFinalizado(p)) return false;
    if (tieneSeguimientoActivo(p)) return true;
    const est = (p.estado || '').toLowerCase();
    const estEM = (p.estado_event_management || '').toLowerCase();
    const estTte = (p.estado_transporte || '').toLowerCase();
    const estPed = (p.estado_pedido || '').toLowerCase();
    return (
      est.includes('transito') || est.includes('tránsito') || est.includes('ruta') || est.includes('curso') ||
      estEM.includes('carga') || estEM.includes('descarga') || estEM.includes('yendo') || estEM.includes('conductor') || estEM.includes('transito') || estEM.includes('ruta') ||
      est.includes('muelle') ||
      estTte.includes('transito') || estTte.includes('tránsito') || estTte.includes('curso') || estTte.includes('ruta') ||
      estPed.includes('transito') || estPed.includes('tránsito') || estPed.includes('curso')
    );
  };

  // ─── 1. Filtrado Reactivo de Pedidos para el Dashboard y Colaboradores ────────
  const filteredDashboardPedidos = useMemo(() => {
    let list = allPedidos;

    // Filtro por Zona
    if (filterZona !== 'TODAS') {
      const zTarget = filterZona.toUpperCase();
      list = list.filter(p =>
        resolverZonaPedido(p).toUpperCase().includes(zTarget) ||
        (p.zona || '').toUpperCase().includes(zTarget)
      );
    }

    // Filtro por Cliente
    if (filterCliente !== 'TODOS') {
      list = list.filter(p => (p.cliente || '').toUpperCase().includes(filterCliente.toUpperCase()));
    }

    // Filtro por Estado
    if (filterEstado !== 'TODOS') {
      if (filterEstado === 'PENDIENTE') {
        list = list.filter(p => !esPedidoCerradoOFinalizado(p) && !esPedidoEnRuta(p));
      } else if (filterEstado === 'TRANSITO') {
        list = list.filter(p => !esPedidoCerradoOFinalizado(p) && esPedidoEnRuta(p));
      } else if (filterEstado === 'FINALIZADO') {
        list = list.filter(p => esPedidoCerradoOFinalizado(p));
      } else if (filterEstado === 'INCIDENCIA') {
        list = list.filter(p => esIncidenciaActiva(p));
      }
    }

    // Filtro por Fecha (Hoy, Ayer, Esta Semana, Este Mes, Personalizado)
    if (filterFechaTipo !== 'TODAS') {
      const now = new Date();
      const hoyRealStr = fechaOperativaHoy;

      list = list.filter(p => {
        const dateStr = resolverFechaOperativa(p);
        if (!dateStr) return false;

        if (filterFechaTipo === 'HOY') {
          return dateStr === hoyRealStr || dateStr === fechaOperativaHoy;
        } else if (filterFechaTipo === 'MANANA' || filterFechaTipo === 'MAÑANA') {
          return dateStr === fechaManana;
        } else if (filterFechaTipo === 'AYER') {
          return dateStr === fechaAyer;
        } else if (filterFechaTipo === 'ESTA_SEMANA') {
          return esFechaEstaSemana(dateStr);
        } else if (filterFechaTipo === 'ESTE_MES') {
          const d = new Date(dateStr);
          if (isNaN(d.getTime())) return false;
          const base = new Date(fechaOperativaHoy || hoyRealStr);
          return d.getMonth() === base.getMonth() && d.getFullYear() === base.getFullYear();
        } else if (filterFechaTipo === 'PERSONALIZADO') {
          if (filterFechaInicio && dateStr < filterFechaInicio) return false;
          if (filterFechaFin && dateStr > filterFechaFin) return false;
          return true;
        }
        return true;
      });
    }

    return list;
  }, [allPedidos, filterZona, filterCliente, filterEstado, filterFechaTipo, filterFechaInicio, filterFechaFin, fechaOperativaHoy, fechaAyer, fechaManana]);

  // Helper: Identifica si un pedido cumple el filtro de fecha activo para módulos y badges
  const cumpleFiltroFecha = (p) => {
    if (filterFechaTipo === 'TODAS') return true;
    const f = resolverFechaOperativa(p);
    if (!f) return false;
    if (filterFechaTipo === 'HOY') {
      return f === fechaOperativaHoy;
    }
    if (filterFechaTipo === 'MANANA' || filterFechaTipo === 'MAÑANA') {
      return f === fechaManana;
    }
    if (filterFechaTipo === 'AYER') {
      return f === fechaAyer;
    }
    if (filterFechaTipo === 'PERSONALIZADO') {
      if (filterFechaInicio && f < filterFechaInicio) return false;
      if (filterFechaFin && f > filterFechaFin) return false;
      return true;
    }
    if (filterFechaTipo === 'ESTA_SEMANA') {
      return esFechaEstaSemana(f);
    }
    if (filterFechaTipo === 'ESTE_MES') {
      const d = new Date(f);
      if (isNaN(d.getTime())) return false;
      const base = new Date(fechaOperativaHoy);
      return d.getMonth() === base.getMonth() && d.getFullYear() === base.getFullYear();
    }
    return true;
  };

  // Pedidos de la Jornada del Día (estrictamente filtrados por la jornada de hoy)
  const pedidosHoy = useMemo(() => {
    return allPedidos.filter(p => {
      if (esPedidoCerradoOFinalizado(p)) return false;
      return resolverFechaOperativa(p) === fechaOperativaHoy;
    });
  }, [allPedidos, fechaOperativaHoy]);

  // 1. Pedidos Sin Asignar reactivos según el filtro de fecha activo
  const pedidosSinAsignarActivos = useMemo(() => {
    return allPedidos.filter(p => esPedidoSinAsignar(p) && cumpleFiltroFecha(p));
  }, [allPedidos, filterFechaTipo, filterFechaInicio, filterFechaFin, fechaOperativaHoy, fechaAyer, fechaManana]);

  // 2. Pedidos con Seguimiento reactivos según el filtro de fecha activo
  const pedidosSeguimientoActivos = useMemo(() => {
    return allPedidos.filter(p => tieneSeguimientoActivo(p) && cumpleFiltroFecha(p));
  }, [allPedidos, filterFechaTipo, filterFechaInicio, filterFechaFin, fechaOperativaHoy, fechaAyer, fechaManana]);

  // 3. Pedidos Finalizados reactivos según el filtro de fecha activo
  const pedidosFinalizadosActivos = useMemo(() => {
    return allPedidos.filter(p => esPedidoCerradoOFinalizado(p) && cumpleFiltroFecha(p));
  }, [allPedidos, filterFechaTipo, filterFechaInicio, filterFechaFin, fechaOperativaHoy, fechaAyer, fechaManana]);

  // Referencias para histórico o compatibilidad
  const allPedidosSinAsignar = useMemo(() => {
    return allPedidos.filter(p => esPedidoSinAsignar(p));
  }, [allPedidos]);

  const pedidosHoySinAsignar = useMemo(() => {
    return pedidosHoy.filter(p => !tieneSeguimientoActivo(p));
  }, [pedidosHoy]);

  const pedidosConSeguimientoActivo = useMemo(() => {
    return allPedidos.filter(p => tieneSeguimientoActivo(p));
  }, [allPedidos]);

  const pedidosFinalizados = useMemo(() => {
    return allPedidos.filter(p => esPedidoCerradoOFinalizado(p));
  }, [allPedidos]);

  // ─── 2. Recálculo Automático de Métricas Operativas para Colaboradores y Admin ─
  const dashboardStats = useMemo(() => {
    const list = filteredDashboardPedidos;
    const total = list.length;
    const cliente_a = list.filter(p => (p.cliente || 'CLIENTE_A').toUpperCase().includes('CLIENTE_A')).length;
    const cliente_b = list.filter(p => (p.cliente || '').toUpperCase().includes('CLIENTE_B')).length;

    const finalizados = list.filter(p => esPedidoCerradoOFinalizado(p)).length;
    const en_seguimiento = list.filter(p => !esPedidoCerradoOFinalizado(p) && esPedidoEnRuta(p)).length;
    const pendientes = list.filter(p => !esPedidoCerradoOFinalizado(p) && !esPedidoEnRuta(p)).length;

    const alertas = list.filter(p => esIncidenciaActiva(p)).length;
    
    let ingresos = 0;
    let margen = 0;
    list.forEach(p => {
      ingresos += Number(p.ingreso || 0);
      margen += Number(p.margen || 0);
    });

    return { total, cliente_a, cliente_b, pendientes, en_seguimiento, finalizados, alertas, ingresos, margen };
  }, [filteredDashboardPedidos]);

  // ─── 2b. Contadores Reactivos del Menú Lateral Izquierdo (reflejan filtros activos) ─
  const [tabFilteredCount, setTabFilteredCount] = useState({ tab: null, count: null, total: null });

  const actualizarConteoTab = useCallback((tab, count, total) => {
    setTabFilteredCount((prev) => (
      prev.tab === tab && prev.count === count && prev.total === total
        ? prev
        : { tab, count, total }
    ));
  }, []);

  const handleHoyFilteredCount = useCallback((count, total) => actualizarConteoTab('hoy', count, total), [actualizarConteoTab]);
  const handleSeguimientoFilteredCount = useCallback((count, total) => actualizarConteoTab('seguimiento', count, total), [actualizarConteoTab]);
  const handleFinalizadosFilteredCount = useCallback((count, total) => actualizarConteoTab('finalizados', count, total), [actualizarConteoTab]);

  useEffect(() => {
    if (!['hoy', 'seguimiento', 'finalizados'].includes(activeTab)) {
      setTabFilteredCount((prev) => (prev.tab === null ? prev : { tab: null, count: null, total: null }));
    }
  }, [activeTab]);

  const dashboardBucketCounts = useMemo(() => ({
    hoy: filteredDashboardPedidos.filter(esPedidoSinAsignar).length,
    seguimiento: filteredDashboardPedidos.filter(tieneSeguimientoActivo).length,
    finalizados: filteredDashboardPedidos.filter(esPedidoCerradoOFinalizado).length,
    alertas: dashboardStats.alertas,
  }), [filteredDashboardPedidos, dashboardStats.alertas]);

  const sidebarCounts = useMemo(() => resolverContadoresSidebar({
    activeTab,
    totales: {
      hoy: allPedidosSinAsignar.length,
      seguimiento: pedidosConSeguimientoActivo.length,
      finalizados: pedidosFinalizados.length,
      alertas: stats.alertas,
    },
    dashboardFiltrados: dashboardBucketCounts,
    tabFiltrado: tabFilteredCount,
  }), [
    activeTab,
    allPedidosSinAsignar.length,
    pedidosConSeguimientoActivo.length,
    pedidosFinalizados.length,
    stats.alertas,
    dashboardBucketCounts,
    tabFilteredCount,
  ]);

  // ─── 3. EXPORTACIÓN DE CONSOLIDADOS OFICIALES (CLIENTE_A / CLIENTE_B / GENERAL) ────
  const downloadCSV = (headers, rows, filename) => {
    const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${filename}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // 1. Exportar con las 29 Columnas Exactas de CONSOLIDADO_OPERATIVO
  const exportConsolidadoCLIENTE_A = (ordersToExport = filteredDashboardPedidos) => {
    const list = ordersToExport.filter(p => (p.cliente || 'CLIENTE_A').toUpperCase().includes('CLIENTE_A') || (p.cliente || '').trim() === '');
    if (list.length === 0) {
      alert("No hay pedidos de CLIENTE_A para exportar con los filtros actuales.");
      return;
    }

    const headers = [
      'FECHA_BASE',
      'ORIGEN_HOJA',
      'Fecha de Gestión',
      'Estado',
      'Gestor',
      'Hora de comentario',
      'Comentario',
      'Comentario Final',
      'Canal de gestión',
      'Conteo',
      'Estado (Nivel de entrega) - Event Management',
      'Comentario de transporte interno',
      'PEDIDO',
      'Nombre de la empresa - Destino',
      'Lugar - Destino',
      'Fecha de descarga',
      'Periodo de descarga',
      'OBSERVACIONES',
      'ALERTA',
      'TELEFONO',
      'Fórmula WhatsApp',
      'ZONA',
      'AJENO',
      'Remolque',
      'FECHA DRIVE',
      'HORA DRIVE',
      'REFERENCIA',
      'ESTADO PEDIDO',
      'ALERTA2'
    ];

    if (role === 'administrator') {
      headers.push('PRECIO_EUR', 'INGRESO_EUR', 'MARGEN_EUR');
    }

    const rows = list.map(p => {
      const fechaBase = p.fecha_carga || p.fecha_descarga || new Date().toISOString().slice(0, 10);
      const row = [
        `"${fechaBase}"`,
        `"${p.origen_hoja || p.zona || 'BASE_CLIENTE_A'}"`,
        `"${p.fecha_carga || fechaBase}"`,
        `"${(p.estado || '').replace(/"/g, '""')}"`,
        `"${(p.gestor || '').replace(/"/g, '""')}"`,
        `"${(p.hora_comentario || '').replace(/"/g, '""')}"`,
        `"${(p.comentario || '').replace(/"/g, '""')}"`,
        `"${(p.comentario_final || '').replace(/"/g, '""')}"`,
        `"${(p.canal_gestion || 'WHATSAPP').replace(/"/g, '""')}"`,
        `"1.0"`,
        `"${(p.estado_event_management || '').replace(/"/g, '""')}"`,
        `"${(p.comentario_transporte_interno || '').replace(/"/g, '""')}"`,
        `"${p.pedido || ''}"`,
        `"${(p.nombre_destino || p.lugar_destino || '').replace(/"/g, '""')}"`,
        `"${(p.lugar_destino || '').replace(/"/g, '""')}"`,
        `"${p.fecha_descarga || ''}"`,
        `"${p.periodo_descarga || p.periodo_descarga_tms || '00:00 - 23:59'}"`,
        `"${(p.observaciones || '').replace(/"/g, '""')}"`,
        `"${(p.alerta || (p.alerta2 ? 'INCIDENCIA' : 'OK')).replace(/"/g, '""')}"`,
        `"${(p.telefono || '').replace(/"/g, '""')}"`,
        `"${p.pedido || ''} | ${p.telefono || 'SIN DATOS'} | ${p.nombre_destino || ''} | ${p.lugar_destino || ''}"`,
        `"${(p.zona || '').replace(/"/g, '""')}"`,
        `"${(p.ajeno || 'SIN DATOS').replace(/"/g, '""')}"`,
        `"${(p.remolque || p.matricula_tms || '').replace(/"/g, '""')}"`,
        `"${p.fecha_drive || ''}"`,
        `"${p.hora_drive || ''}"`,
        `"${(p.referencia || '').replace(/"/g, '""')}"`,
        `"${(p.estado_pedido || p.estado || 'EN GESTION').replace(/"/g, '""')}"`,
        `"${p.alerta2 ? 'true' : 'false'}"`
      ];

      if (role === 'administrator') {
        row.push(`"${p.precio || 0}"`, `"${p.ingreso || 0}"`, `"${p.margen || 0}"`);
      }

      return row.join(';');
    });

    downloadCSV(headers, rows, `CONSOLIDADO_OPERATIVO_${new Date().toISOString().slice(0, 10)}`);
  };

  // 2. Exportar con las 17 Columnas Exactas de CONSOLIDADO_CLIENTE_B
  const exportConsolidadoCLIENTE_B = (ordersToExport = filteredDashboardPedidos) => {
    const list = ordersToExport.filter(p => (p.cliente || '').toUpperCase().includes('CLIENTE_B'));
    if (list.length === 0) {
      alert("No hay pedidos de CLIENTE_B para exportar con los filtros actuales.");
      return;
    }

    const headers = [
      'FECHA_BASE',
      'ORIGEN_HOJA',
      'Fecha de Gestión',
      'Estado',
      'Gestor',
      'Hora de comentario',
      'Comentario',
      'Comentario Final',
      'Conteo',
      'PEDIDO',
      'Nombre de la empresa - Destino',
      'Fecha de descarga',
      'Periodo de descarga',
      'AJENO',
      'TELEFONO',
      'CLIENTE',
      'GESTOR_NOMBRE'
    ];

    if (role === 'administrator') {
      headers.push('PRECIO_EUR', 'INGRESO_EUR', 'MARGEN_EUR');
    }

    const rows = list.map(p => {
      const fechaBase = p.fecha_carga || p.fecha_descarga || new Date().toISOString().slice(0, 10);
      const row = [
        `"${fechaBase}"`,
        `"${p.origen_hoja || 'BASE_CLIENTE_B'}"`,
        `"${p.fecha_carga || fechaBase}"`,
        `"${(p.estado || '').replace(/"/g, '""')}"`,
        `"${(p.gestor || '').replace(/"/g, '""')}"`,
        `"${(p.hora_comentario || '').replace(/"/g, '""')}"`,
        `"${(p.comentario || '').replace(/"/g, '""')}"`,
        `"${(p.comentario_final || '').replace(/"/g, '""')}"`,
        `"1.0"`,
        `"${p.pedido || ''}"`,
        `"${(p.nombre_destino || p.lugar_destino || '').replace(/"/g, '""')}"`,
        `"${p.fecha_descarga || ''}"`,
        `"${p.periodo_descarga || ''}"`,
        `"${(p.ajeno || '').replace(/"/g, '""')}"`,
        `"${(p.telefono || '').replace(/"/g, '""')}"`,
        `"CLIENTE_B"`,
        `"${(p.gestor_nombre || p.gestor || '').replace(/"/g, '""')}"`
      ];

      if (role === 'administrator') {
        row.push(`"${p.precio || 0}"`, `"${p.ingreso || 0}"`, `"${p.margen || 0}"`);
      }

      return row.join(';');
    });

    downloadCSV(headers, rows, `CONSOLIDADO_CLIENTE_B_${new Date().toISOString().slice(0, 10)}`);
  };

  // 3. Exportación Consolidada General (Todos los clientes)
  const exportOrdersToCSV = (ordersToExport, filenamePrefix = 'consolidado_general') => {
    if (!ordersToExport || ordersToExport.length === 0) {
      alert("No hay pedidos para exportar con los filtros seleccionados.");
      return;
    }

    const headers = [
      'PEDIDO',
      'CLIENTE',
      'ZONA',
      'FECHA_CARGA',
      'FECHA_DESCARGA',
      'ESTADO',
      'LUGAR_ORIGEN',
      'LUGAR_DESTINO',
      'NOMBRE_DESTINO',
      'TELEFONO',
      'MATRICULA',
      'REMOLQUE',
      'GESTOR',
      'ALERTA',
      'COMENTARIO_FINAL',
      'PERIODO_DESCARGA'
    ];

    if (role === 'administrator') {
      headers.push('PRECIO_EUR', 'INGRESO_EUR', 'MARGEN_EUR');
    }

    const rows = ordersToExport.map(p => {
      const row = [
        `"${p.pedido || ''}"`,
        `"${p.cliente || 'CLIENTE_A'}"`,
        `"${p.zona || ''}"`,
        `"${p.fecha_carga || p.fecha_carga_tms || ''}"`,
        `"${p.fecha_descarga || p.fecha_descarga_tms || ''}"`,
        `"${p.estado || p.estado_event_management || ''}"`,
        `"${(p.lugar_origen || '').replace(/"/g, '""')}"`,
        `"${(p.lugar_destino || '').replace(/"/g, '""')}"`,
        `"${(p.nombre_destino || '').replace(/"/g, '""')}"`,
        `"${(p.telefono || '').replace(/"/g, '""')}"`,
        `"${p.matricula || p.matricula_tms || ''}"`,
        `"${p.remolque || ''}"`,
        `"${(p.gestor || '').replace(/"/g, '""')}"`,
        `"${(p.alerta || '').replace(/"/g, '""')}"`,
        `"${(p.comentario_final || p.comentario || '').replace(/"/g, '""')}"`,
        `"${p.periodo_descarga || p.periodo_descarga_tms || ''}"`
      ];

      if (role === 'administrator') {
        row.push(`"${p.precio || 0}"`, `"${p.ingreso || 0}"`, `"${p.margen || 0}"`);
      }

      return row.join(';');
    });

    downloadCSV(headers, rows, `${filenamePrefix}_${new Date().toISOString().slice(0, 10)}`);
  };

  // Recargar datos al cambiar de pestaña
  useEffect(() => {
    if (activeTab === 'alertas') {
      fetchAlerts();
    } else if (activeTab === 'dashboard' || activeTab === 'mapa') {
      fetchAllOrders();
    }
  }, [activeTab, role]);

  // Actualizar formulario al seleccionar pedido
  useEffect(() => {
    if (selectedPedido) {
      setIsEditing(false);
      setDetailSubTab('operativa');
      setEditForm({
        estado: selectedPedido.estado || 'Pendiente',
        gestor: selectedPedido.gestor || '',
        comentario: selectedPedido.comentario || '',
        canal_gestion: selectedPedido.canal_gestion || 'WhatsApp',
        observaciones: selectedPedido.observaciones || '',
        alerta: selectedPedido.alerta || 'CERRADO',
        alerta2: selectedPedido.alerta2 || false,
        telefono: selectedPedido.telefono || '',
        remolque: selectedPedido.remolque || selectedPedido.matricula_tms || '',
        ajeno: selectedPedido.ajeno || '',
        estado_pedido_gestion: selectedPedido.estado_pedido_gestion || 'ACTIVO'
      });
    }
  }, [selectedPedido]);

  const handleUpdate = async (e) => {
    if (e) e.preventDefault();
    if (!selectedPedido) return;

    setConfirmError('');
    setConfirmPin('');
    setShowConfirmModal(true);
  };

  const executeUpdate = async () => {
    if (!session?.access_token) {
      setConfirmError("Sesión no válida. Vuelve a iniciar sesión.");
      return;
    }

    try {
      const response = await authFetch(`/api/pedidos/${selectedPedido.pedido}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(editForm)
      });

      if (response.ok) {
        const data = await response.json();
        setSelectedPedido(data.pedido);
        
        // Actualizar en cascada en las listas correspondientes
        setResults(prev => prev.map(p => p.pedido === data.pedido.pedido ? { ...p, ...data.pedido } : p));
        setAllPedidos(prev => prev.map(p => p.pedido === data.pedido.pedido ? { ...p, ...data.pedido } : p));
        
        if (activeTab === 'alertas') {
          fetchAlerts();
        }
        
        setIsEditing(false);
        setShowConfirmModal(false);

        // Mostrar toast
        setLiveToast({
          titulo: 'Pedido Actualizado',
          mensaje: `Pedido #${data.pedido.pedido} guardado y registrado en auditoría.`
        });
        setTimeout(() => setLiveToast(null), 4000);

      } else {
        const err = await response.json();
        setConfirmError(`Error al actualizar: ${err.detail}`);
      }
    } catch (err) {
      setConfirmError('Error de red al actualizar el pedido');
    }
  };

  const handleTomarPedidoFicha = async (p) => {
    if (!p) return;
    const pedNum = p.pedido;
    const miEmail = session?.user?.email || (role === 'administrator' ? 'admin@orderflow.demo' : 'operador@orderflow.demo');

    const updated = {
      ...p,
      responsable: miEmail,
      gestor: miEmail,
      estado: 'En seguimiento',
      estado_event_management: 'En seguimiento'
    };

    setSelectedPedido(updated);
    setAllPedidos(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));

    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          responsable: miEmail,
          gestor: miEmail,
          estado: 'En seguimiento',
          comentario: `Seguimiento tomado por ${miEmail} el ${new Date().toLocaleTimeString('es-ES')}`
        })
      });
      if (res.ok) {
        setLiveToast({
          titulo: 'Pedido Asignado',
          mensaje: `Has tomado el seguimiento del pedido #${pedNum}.`
        });
        setTimeout(() => setLiveToast(null), 3500);
      }
    } catch (err) {
      console.error("Error al tomar pedido:", err);
    }
  };

  // Cambio rápido de estado desde la ficha detallada (sin pasar por el modal de edición)
  const ESTADOS_RAPIDOS = [
    { key: 'pendiente', label: 'Pendiente', valor: 'Pendiente', clase: 'amber' },
    { key: 'seguimiento', label: 'En seguimiento', valor: 'En seguimiento', clase: 'indigo' },
    { key: 'ruta', label: 'En ruta', valor: 'En tránsito', clase: 'sky' },
    { key: 'muelle', label: 'En muelle', valor: 'En muelle', clase: 'violet' },
    { key: 'finalizado', label: 'Finalizado', valor: 'Finalizado', clase: 'emerald' }
  ];

  const claveEstadoActual = (p) => {
    if (!p) return '';
    if (esPedidoCerradoOFinalizado(p)) return 'finalizado';
    const est = (p.estado_pedido || p.estado || '').toLowerCase();
    if (est.includes('muelle')) return 'muelle';
    if (est.includes('transito') || est.includes('tránsito') || est.includes('ruta')) return 'ruta';
    if (est.includes('seguimiento') || est.includes('curso') || est.includes('asignado')) return 'seguimiento';
    if (esPedidoEnRuta(p)) return 'ruta';
    return 'pendiente';
  };

  const handleCambiarEstadoRapido = async (p, opcion) => {
    if (!p || !opcion) return;
    if (claveEstadoActual(p) === opcion.key) return;
    let motivoCierreManual = '';
    if (opcion.key === 'finalizado') {
      const ok = window.confirm(`¿Marcar el pedido #${p.pedido} como FINALIZADO manualmente (excepción)?`);
      if (!ok) return;
      const motivoRaw = window.prompt(`Indica el motivo obligatorio del cierre manual para el pedido #${p.pedido}:`, '');
      if (motivoRaw === null || !motivoRaw.trim()) {
        alert('Debes indicar un motivo para registrar el cierre manual en el historial.');
        return;
      }
      motivoCierreManual = motivoRaw.trim();
    }
    const pedNum = p.pedido;
    const previo = p;
    const ahora = new Date();
    const horaStr = ahora.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
    const fechaGestionIso = obtenerFechaHoyLocalISO();
    const nuevoConteo = (parseInt(p.conteo || 0, 10) || 0) + 1;
    const gestorEmail = session?.user?.email || p.gestor || '';
    const textoGestion = motivoCierreManual
      ? `Cierre manual por ${gestorIniciales || 'Gestor'} (${horaStr}) — Motivo: ${motivoCierreManual}`
      : `Estado actualizado a "${opcion.label}" por ${gestorIniciales || 'Gestor'} (${horaStr})`;

    // Mapear cada estado rápido a los hitos operativos reales (Programación y Horarios + Gestión + Excel)
    let camposHito = {
      estado: opcion.valor,
      estado_pedido: opcion.valor,
      estado_transporte: 'Disponible',
      estado_event_management: opcion.valor,
      carga_confirmada_top: false,
      contraste_descarga: 'Pendiente',
    };
    if (opcion.key === 'ruta') {
      camposHito = {
        estado: 'En tránsito',
        estado_pedido: 'En tránsito',
        estado_transporte: 'En ruta',
        estado_event_management: 'Cargado / En ruta',
        carga_confirmada_top: true,
        contraste_descarga: 'Pendiente',
      };
    } else if (opcion.key === 'muelle') {
      camposHito = {
        estado: 'En muelle',
        estado_pedido: 'En muelle',
        estado_transporte: 'En muelle',
        estado_event_management: 'En muelle',
        carga_confirmada_top: true,
        contraste_descarga: 'Pendiente',
      };
    } else if (opcion.key === 'finalizado') {
      camposHito = {
        estado: 'Finalizado',
        estado_pedido: 'Finalizado',
        estado_transporte: 'Completado',
        estado_event_management: 'Fin de descarga',
        carga_confirmada_top: true,
        contraste_descarga: 'Contrastada',
      };
    }

    const body = {
      ...camposHito,
      conteo: nuevoConteo,
      fecha_gestion: fechaGestionIso,
      hora_comentario: horaStr,
      canal_gestion: 'Contrastación TMS',
      comentario: textoGestion,
      comentario_final: textoGestion,
      ...(gestorEmail ? { gestor: gestorEmail, responsable: gestorEmail } : {}),
    };

    const updated = { ...p, ...body };
    setSelectedPedido(updated);
    setAllPedidos(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));

    try {
      const res = await authFetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json().catch(() => null);
      if (data?.pedido) {
        setSelectedPedido(prev => (prev && prev.pedido === pedNum ? { ...prev, ...data.pedido } : prev));
        setAllPedidos(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...data.pedido } : item));
      }
      setLiveToast({ titulo: 'Gestión y estado actualizados', mensaje: `Pedido #${pedNum} → ${opcion.label} (Conteo ${nuevoConteo}).` });
      setTimeout(() => setLiveToast(null), 3000);
    } catch (err) {
      console.error('Error al cambiar estado:', err);
      setSelectedPedido(previo);
      setAllPedidos(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...previo } : item));
      setResults(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...previo } : item));
      setLiveToast({ titulo: 'No se pudo cambiar el estado', mensaje: 'Revisa tu sesión e inténtalo de nuevo.' });
      setTimeout(() => setLiveToast(null), 4000);
    }
  };

  const handleLiberarPedidoFicha = async (p) => {
    if (!p) return;
    const pedNum = p.pedido;
    const gestorAnterior = p.responsable || p.gestor || 'Gestor previo';

    const updated = {
      ...p,
      responsable: '',
      gestor: '',
      estado: 'Pendiente',
      estado_event_management: 'Pendiente'
    };

    setSelectedPedido(updated);
    setAllPedidos(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => item.pedido === pedNum ? { ...item, ...updated } : item));

    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          responsable: '',
          gestor: '',
          estado: 'Pendiente',
          comentario: `Seguimiento liberado por el administrador ${session?.user?.email || 'Admin'} (anteriormente: ${gestorAnterior}) el ${new Date().toLocaleTimeString('es-ES')}`
        })
      });
      if (res.ok) {
        setLiveToast({
          titulo: 'Pedido Liberado',
          mensaje: `Pedido #${pedNum} ha sido liberado y devuelto a la bolsa de sin asignar.`
        });
        setTimeout(() => setLiveToast(null), 3500);
      }
    } catch (err) {
      console.error("Error al liberar pedido:", err);
    }
  };

  // Alternar Contraste de Descarga en Ficha Detallada (Pendiente -> Contrastada -> Descargada)
  const handleToggleContrasteDescargaFicha = async (p) => {
    if (!p) return;
    if (esPedidoFinalizado(p)) return;
    const pedNum = p.pedido;
    const estadoActual = p.contraste_descarga || 'Pendiente';
    const nuevoEstado = siguienteEstadoDescarga(estadoActual);

    // Actualización optimista local
    const actualizarLocal = (prev) => prev.map(item => {
      if (String(item.pedido) === String(pedNum)) {
        return { ...item, contraste_descarga: nuevoEstado };
      }
      return item;
    });
    setResults(actualizarLocal);
    setAllPedidos(actualizarLocal);
    setSelectedPedido(prev => (prev && String(prev.pedido) === String(pedNum)) ? { ...prev, contraste_descarga: nuevoEstado } : prev);

    try {
      const token = session?.access_token || '';
      await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          contraste_descarga: nuevoEstado,
          usuario_contraste_descarga: session?.user?.email || role || 'operador'
        })
      });
      fetchAllOrders();
    } catch (err) {
      console.error('Error al alternar contraste de descarga en ficha:', err);
    }
  };

  // Confirmar Carga TOP en Ficha Detallada
  const handleConfirmarCargaFicha = async (p) => {
    if (!p) return;
    const pedNum = p.pedido;

    // Actualización optimista local
    const actualizarLocal = (prev) => prev.map(item => {
      if (String(item.pedido) === String(pedNum)) {
        return { ...item, carga_confirmada_top: true, estado_pedido: 'Recogido' };
      }
      return item;
    });
    setResults(actualizarLocal);
    setAllPedidos(actualizarLocal);
    setSelectedPedido(prev => (prev && String(prev.pedido) === String(pedNum)) ? { ...prev, carga_confirmada_top: true, estado_pedido: 'Recogido' } : prev);

    try {
      const token = session?.access_token || '';
      await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          carga_confirmada_top: true,
          estado_pedido: 'Recogido'
        })
      });
      setLiveToast({
        tipo: 'info',
        titulo: 'Carga Confirmada',
        mensaje: `Pedido #${pedNum}: Carga confirmada. El badge de contraste se ha desactivado.`
      });
      setTimeout(() => setLiveToast(null), 3500);
      fetchAllOrders();
    } catch (err) {
      console.error('Error al confirmar carga en ficha:', err);
    }
  };

  // Abrir modal de asignación y edición de transporte ajeno y conductor
  const handleAbrirModalAjeno = (pedido = selectedPedido) => {
    if (!pedido) return;
    const infoTte = resolverTransporteYConductor(pedido, transportistasAjenos);

    // Empresa externa (no Flota Propia OrderFlow por defecto si se va a asignar ajeno)
    setAjenoInput(infoTte.esFlotaPropia ? '' : (infoTte.empresa || ''));
    setAjenoTelefonoEmpresaInput(infoTte.telefonoEmpresa || '');

    // Conductor persona física
    setAjenoChoferInput(infoTte.conductor || '');
    setAjenoTelefonoChoferInput(infoTte.telefono || '');
    setAjenoEsMismoConductor(Boolean(infoTte.esMismoConductor));

    // Remolque / Matrícula
    setAjenoRemolqueInput(pedido.remolque || pedido.matricula || pedido.matricula_tms || '');

    setShowAjenoModal(true);
  };

  // Asignar o actualizar el transportista ajeno garantizando que NO sobreescriba el chofer
  const handleGuardarAjeno = async (params = null) => {
    if (!selectedPedido) return;

    const finalEmpresa = (params?.empresa !== undefined ? params.empresa : ajenoInput).trim();
    const finalChofer = (params?.conductor !== undefined ? params.conductor : ajenoChoferInput).trim();
    const finalTelChofer = (params?.telefonoChofer !== undefined ? params.telefonoChofer : ajenoTelefonoChoferInput).trim();
    const finalRem = (params?.remolque !== undefined ? params.remolque : ajenoRemolqueInput).trim();

    if (!finalEmpresa && !finalChofer) {
      setLiveToast({
        titulo: 'Faltan Datos',
        mensaje: 'Debe ingresar el nombre de la empresa transportista o del conductor.'
      });
      setTimeout(() => setLiveToast(null), 3000);
      return;
    }

    setGuardandoAjeno(true);
    const pedNum = selectedPedido.pedido;

    // El payload solo actualiza lo que corresponda a cada entidad de forma independiente:
    // 1. Empresa ajena
    const payload = {};
    if (finalEmpresa) {
      payload.ajeno = finalEmpresa;
    }

    // 2. Conductor: solo si se especificó explícitamente en el formulario
    if (finalChofer) {
      payload.conductor = finalChofer;
    } else if (ajenoEsMismoConductor && finalEmpresa) {
      payload.conductor = finalEmpresa;
    }

    // 3. Teléfono: solo si se introdujo un móvil para el conductor. NUNCA el teléfono corporativo de la empresa.
    if (finalTelChofer) {
      payload.telefono = finalTelChofer;
    }

    // 4. Remolque / Matrícula
    if (finalRem) {
      payload.remolque = finalRem;
    }

    const updated = {
      ...selectedPedido,
      ...payload
    };

    // Actualización inmediata del estado local para feedback instantáneo
    setSelectedPedido(updated);
    setAllPedidos(prev => prev.map(item => String(item.pedido) === String(pedNum) ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => String(item.pedido) === String(pedNum) ? { ...item, ...updated } : item));

    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedNum}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        handleLogCustomAction(
          pedNum, 
          'ASIGNACION_AJENO', 
          `Transporte: Empresa: ${finalEmpresa || 'N/A'}${finalChofer ? ` | Conductor: ${finalChofer}` : ''}${finalTelChofer ? ` (Tel: ${finalTelChofer})` : ''}${finalRem ? ` (Rem: ${finalRem})` : ''}`
        );
        setLiveToast({
          titulo: 'Transporte y Conductor Guardados',
          mensaje: `Actualizado pedido #${pedNum}: ${finalEmpresa || finalChofer}`
        });
        setTimeout(() => setLiveToast(null), 3500);
        setShowAjenoModal(false);
        if (fetchAllOrders) fetchAllOrders();
      } else {
        const err = await res.json().catch(() => ({}));
        const rawDetail = err.detail || 'No se pudo guardar el transportista ajeno.';
        let friendlyMsg = `Apreciado colaborador, la asignación no fue posible`;
        if (rawDetail.includes('ya existe') || rawDetail.includes('duplicate')) {
          friendlyMsg += ' porque ya se encuentra registrado.';
        } else {
          friendlyMsg += `: ${rawDetail}.`;
        }
        setLiveToast({
          titulo: 'Atención Requerida',
          mensaje: friendlyMsg
        });
        setTimeout(() => setLiveToast(null), 5000);
      }
    } catch (err) {
      console.error("Error al guardar ajeno y conductor:", err);
      setLiveToast({
        titulo: 'Aviso de Conexión',
        mensaje: 'Apreciado colaborador, no se pudo conectar con el servidor para guardar los datos.'
      });
      setTimeout(() => setLiveToast(null), 3500);
    } finally {
      setGuardandoAjeno(false);
    }
  };

  // Guardar edición manual integral del pedido desde el ModalEditarPedido
  const handleGuardarEdicionPedido = async (pedidoNumero, payload) => {
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/pedidos/${pedidoNumero}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const rawDetail = err.detail || 'Error al actualizar el pedido';
        let friendlyMsg = `Apreciado colaborador, la actualización del pedido #${pedidoNumero} no fue posible`;
        if (rawDetail.includes('ya existe') || rawDetail.includes('duplicate') || rawDetail.includes('unique')) {
          friendlyMsg += ' porque el registro ya existe en el sistema.';
        } else if (rawDetail.includes('404') || rawDetail.includes('no encontrado')) {
          friendlyMsg += ' porque el pedido no fue encontrado en la base de datos.';
        } else {
          friendlyMsg += `: ${rawDetail}.`;
        }
        throw new Error(friendlyMsg);
      }

      const data = await res.json();
      const updatedRecord = data.pedido || { ...selectedPedido, ...payload };

      setSelectedPedido(prev => (prev && prev.pedido === pedidoNumero) ? { ...prev, ...updatedRecord } : prev);
      setAllPedidos(prev => prev.map(p => p.pedido === pedidoNumero ? { ...p, ...updatedRecord } : p));
      setResults(prev => prev.map(p => p.pedido === pedidoNumero ? { ...p, ...updatedRecord } : p));

      setLiveToast({
        titulo: 'Pedido Actualizado',
        mensaje: `Pedido #${pedidoNumero} actualizado correctamente.`
      });
      setTimeout(() => setLiveToast(null), 3500);
      return updatedRecord;
    } catch (err) {
      console.error('Error al guardar edición del pedido:', err);
      throw err;
    }
  };

  // Manejador de subida directa de archivo Excel de Zona / Ingesta
  const handleUploadExcelZona = async (e) => {
    e.preventDefault();
    if (!uploadExcelFile) {
      setUploadExcelMsg('⚠️ Por favor selecciona un archivo Excel (.xlsx o .xlsb).');
      return;
    }
    setUploadingExcel(true);
    setUploadExcelMsg('');
    try {
      const formData = new FormData();
      formData.append('file', uploadExcelFile);
      const tipoIngesta = uploadExcelZona === 'consolidado'
        ? 'consolidado'
        : uploadExcelZona === 'tms'
          ? 'tms'
          : `zona:${uploadExcelZona}`;
      formData.append('tipo', tipoIngesta);
      if (uploadExcelZona === 'consolidado') {
        formData.append('modo_consolidado', uploadConsolidadoModo);
      }
      const token = session?.access_token || '';

      const res = await fetch('/api/ingest/excel', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const omitidos = Number(data.omitidos || 0);
        let msgOk = `✅ ${data.mensaje || 'Excel procesado con éxito.'}`;
        if (omitidos > 0 && Array.isArray(data.detalle_omitidos) && data.detalle_omitidos.length > 0) {
          const muestra = data.detalle_omitidos.slice(0, 3).map(d => `#${d.pedido}: ${d.motivo}`).join(' | ');
          msgOk += ` (${muestra})`;
        }
        setUploadExcelMsg(msgOk);
        if (fetchAllOrders) fetchAllOrders();
        if (omitidos === 0) {
          setTimeout(() => {
            setShowUploadExcelModal(false);
            setUploadExcelFile(null);
            setUploadExcelMsg('');
          }, 3000);
        }
      } else {
        const detail = data.detail || 'Error en el formato o estructura de la hoja';
        let friendlyMsg = `Apreciado colaborador, el procesamiento del Excel no fue posible`;
        if (detail.includes('ya existe') || detail.includes('duplicate')) {
          friendlyMsg += ' porque los registros ya existen.';
        } else {
          friendlyMsg += `: ${detail}.`;
        }
        setUploadExcelMsg(friendlyMsg);
      }
    } catch (err) {
      setUploadExcelMsg('Apreciado colaborador, ocurrió un error de conexión al cargar el archivo.');
    } finally {
      setUploadingExcel(false);
    }
  };

  const handleSyncConsolidadoServidor = async () => {
    setSyncingConsolidado(true);
    setUploadExcelMsg('');
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/ingest/sync-consolidado', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ modo_consolidado: uploadConsolidadoModo }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const omitidos = Number(data.omitidos || 0);
        let msgOk = `✅ ${data.mensaje || 'Consolidado sincronizado desde servidor.'}`;
        if (omitidos > 0 && Array.isArray(data.detalle_omitidos) && data.detalle_omitidos.length > 0) {
          const muestra = data.detalle_omitidos.slice(0, 3).map(d => `#${d.pedido}: ${d.motivo}`).join(' | ');
          msgOk += ` (${muestra})`;
        }
        setUploadExcelMsg(msgOk);
        if (fetchAllOrders) fetchAllOrders();
      } else {
        setUploadExcelMsg(`⚠️ ${data.detail || 'No se pudo sincronizar el Consolidado desde la carpeta del servidor.'}`);
      }
    } catch (err) {
      setUploadExcelMsg('⚠️ Error de conexión al sincronizar el Consolidado del servidor.');
    } finally {
      setSyncingConsolidado(false);
    }
  };

  // Registrar eventos en el historial desde el frontend y actualizar conteo de contactos si aplica
  const handleLogCustomAction = async (pedidoNumero, tipoEvento, detalle, meta = null) => {
    try {
      const siglasAct = normalizarSiglas(meta?.siglas || gestorIniciales, 'OP');
      let detalleFinal = detalle;
      if (tipoEvento === 'WHATSAPP_ENVIADO') {
        detalleFinal = meta?.trazaBackend?.traza || construirTrazabilidadWhatsApp(siglasAct);
        const pedTargetWa =
          (selectedPedido && String(selectedPedido.pedido) === String(pedidoNumero) ? selectedPedido : null) ||
          (allPedidos || []).find((p) => String(p.pedido) === String(pedidoNumero));
        const telWaDigits = String(pedTargetWa?.telefono || '').replace(/\D/g, '');
        if (telWaDigits.length >= 7) {
          const waKey = `${String(pedidoNumero)}::${telWaDigits.slice(-9)}`;
          setPedidosConPrimerWhatsApp((prev) => (prev[waKey] ? prev : { ...prev, [waKey]: true }));
        }
      } else if (tipoEvento === 'LLAMADA_REGISTRADA') {
        detalleFinal = construirTrazabilidadTelefonia(siglasAct);
      }

      if (!meta?.alreadyLoggedOnServer) {
        await fetch(`/api/pedidos/${pedidoNumero}/historial`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session?.access_token || role}`
          },
          body: JSON.stringify({
            tipo_evento: tipoEvento,
            detalle: detalleFinal,
            meta: { ...(meta || {}), siglas: siglasAct }
          })
        });
      }

      // Si el evento representa un contacto operativo (WhatsApp enviado o llamada registrada)
      if (tipoEvento === 'WHATSAPP_ENVIADO' || tipoEvento === 'LLAMADA_REGISTRADA' || tipoEvento === 'CONTACTO_REGISTRADO') {
        const pedStr = String(pedidoNumero);
        const target = (allPedidos || []).find(p => String(p.pedido) === pedStr) ||
                       (results || []).find(p => String(p.pedido) === pedStr) ||
                       (selectedPedido && String(selectedPedido.pedido) === pedStr ? selectedPedido : null);

        const trazaUpdated = meta?.trazaBackend?.updated_record || null;
        const numActual = parseInt(target?.conteo || 0, 10);
        const nuevoConteo = trazaUpdated?.conteo ?? (numActual + 1);
        const esCerrado = target ? esPedidoCerradoOFinalizado(target) : false;
        const nuevoEstado = trazaUpdated?.estado ?? (esCerrado ? (target.estado || 'Finalizado') : 'En seguimiento');
        const nuevaObs = trazaUpdated?.observaciones ?? (target ? obtenerObservacionesCompletasUnificadas(target, detalleFinal) : formatearObservacionTMS(detalleFinal, siglasAct));
        const horaCorta = formatearHoraCorta();

        const camposLocales = trazaUpdated || {
          conteo: nuevoConteo,
          estado: nuevoEstado,
          comentario: detalleFinal,
          hora_comentario: horaCorta,
          observaciones: nuevaObs,
        };

        const updateLocal = (prev) => prev.map(p => (String(p.pedido) === pedStr ? { ...p, ...camposLocales } : p));
        setResults(updateLocal);
        setAllPedidos(updateLocal);
        if (selectedPedido && String(selectedPedido.pedido) === pedStr) {
          setSelectedPedido(prev => ({ ...prev, ...camposLocales }));
        }

        if (!meta?.alreadyLoggedOnServer) {
          const token = session?.access_token || '';
          await fetch(`/api/pedidos/${pedidoNumero}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({
              conteo: nuevoConteo,
              estado: nuevoEstado,
              comentario: detalleFinal,
              hora_comentario: horaCorta,
              observaciones: nuevaObs,
              canal_gestion: tipoEvento === 'LLAMADA_REGISTRADA' ? 'TELEFONO' : 'WHATSAPP',
            })
          });
        }

        setLiveToast({
          titulo: tipoEvento === 'LLAMADA_REGISTRADA' ? 'Llamada Telefonía IP Registrada' : 'Trazabilidad WhatsApp Guardada',
          mensaje: `${detalleFinal} · Pedido #${pedidoNumero} (${nuevoConteo}/2)`
        });
        setTimeout(() => setLiveToast(null), 3500);
      }
    } catch (e) {
      console.warn("No se pudo registrar log de acción:", e);
    }
  };

  // Llamar directamente en Telefonía IP desde Ficha Detallada y guardar trazabilidad automática
  const handleLlamarTelefoniaFicha = async (pedidoObj, telefonoOverride = null) => {
    if (!pedidoObj) return;
    const tel = telefonoOverride || pedidoObj.telefono;
    const infoTelefonia = normalizarTelefonoTelefonia(tel);
    const trazaTelefonia = construirTrazabilidadTelefonia(gestorIniciales);

    if (infoTelefonia.valido) {
      copyToClipboard(infoTelefonia.numeroLimpio).catch(() => {});
      window.location.href = infoTelefonia.dialUrl;
    }

    await handleLogCustomAction(pedidoObj.pedido, 'LLAMADA_REGISTRADA', trazaTelefonia, {
      canal: 'TELEFONIA_IP',
      phone: infoTelefonia.numeroLimpio || tel || '',
      siglas: normalizarSiglas(gestorIniciales, 'OP'),
    });
  };

  // Guardar nueva observación operativa
  // Formato estricto de TMS OrderFlow:
  // [Comentario de gestión] / [Iniciales] ; [dd/mm/aaaa] ; [h:mm]
  const formatearObservacionTMS = (texto, iniciales = gestorIniciales) => {
    const ahora = new Date();
    const dia = String(ahora.getDate()).padStart(2, '0');
    const mes = String(ahora.getMonth() + 1).padStart(2, '0');
    const anio = ahora.getFullYear();
    const hora = ahora.getHours(); // Formato H:mm sin cero inicial (ej: 9:28, 14:01)
    const min = String(ahora.getMinutes()).padStart(2, '0');
    const inis = normalizarSiglas(iniciales, 'OP');
    const limpio = limpiarEmojis(texto);
    return `${limpio} / ${inis} ; ${dia}/${mes}/${anio} ; ${hora}:${min}`;
  };

  // Unifica todas las observaciones (historial previo + nueva nota al final en orden cronológico)
  // Se unen en una sola línea continua separadas por espacio, idéntico al estándar de TMS / Excel
  const obtenerObservacionesCompletasUnificadas = (pedido = selectedPedido, textoNuevo = null) => {
    if (!pedido) return '';
    const partes = [];

    // 1. Extraer observaciones existentes previas (orden cronológico)
    if (pedido.observaciones) {
      extraerEntradasObservaciones(pedido.observaciones).forEach(line => {
        if (!partes.includes(line)) {
          partes.push(line);
        }
      });
    }

    if (pedido.comentario_transporte_interno) {
      extraerEntradasObservaciones(pedido.comentario_transporte_interno).forEach(line => {
        if (!partes.includes(line)) {
          partes.push(line);
        }
      });
    }

    // 2. La nueva observación se añade AL FINAL (orden cronológico)
    const textoAñadir = textoNuevo !== null ? textoNuevo : nuevaObservacion;
    if (textoAñadir && textoAñadir.trim()) {
      const nuevoBloque = formatearObservacionTMS(textoAñadir.trim());
      if (!partes.includes(nuevoBloque)) {
        partes.push(nuevoBloque);
      }
    }

    return partes.join(' ');
  };

  // 1. Guardar observación estándar (siempre ligada al pedido del borrador)
  const handleGuardarObservacion = async (textoPersonalizado = null) => {
    const targetPedido = selectedPedidoRef.current || selectedPedido;
    if (!targetPedido?.pedido) return;
    const targetPedId = String(targetPedido.pedido);
    const borradorPropio = observacionDraftsRef.current[targetPedId] || '';
    const textoAGuardar = (textoPersonalizado !== null ? textoPersonalizado : borradorPropio).trim();
    if (!textoAGuardar) return;

    setGuardandoObservacion(true);
    try {
      const nuevoBloque = formatearObservacionTMS(textoAGuardar);
      const observacionesActualizadas = obtenerObservacionesCompletasUnificadas(targetPedido, textoAGuardar);

      const numActual = parseInt(targetPedido.conteo, 10) || 0;
      const nuevoConteo = numActual + 1;
      const textoLower = textoAGuardar.toLowerCase();
      const esMarcandoCierre = textoLower.includes('pedido cerrado') || textoLower.includes('cerrado');
      const esCerrado = esMarcandoCierre || esPedidoCerradoOFinalizado(targetPedido);
      const nuevoEstado = esMarcandoCierre ? 'Finalizado' : (esCerrado ? targetPedido.estado : 'En seguimiento');
      const nuevoEstadoPedido = esMarcandoCierre ? 'Cerrado' : (targetPedido.estado_pedido || nuevoEstado);
      const nuevoEstadoTransporte = esMarcandoCierre ? 'Finalizado' : (targetPedido.estado_transporte || 'Disponible');

      const pedidoActualizado = {
        ...targetPedido,
        observaciones: observacionesActualizadas,
        comentario_transporte_interno: nuevoBloque,
        conteo: nuevoConteo,
        estado: nuevoEstado,
        estado_pedido: nuevoEstadoPedido,
        estado_transporte: nuevoEstadoTransporte
      };
      setSelectedPedido(prev => (prev && String(prev.pedido) === targetPedId ? pedidoActualizado : prev));
      setResults(prev => prev.map(p => String(p.pedido) === targetPedId ? pedidoActualizado : p));
      setAllPedidos(prev => prev.map(p => String(p.pedido) === targetPedId ? pedidoActualizado : p));

      await authFetch(`/api/pedidos/${targetPedId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          observaciones: observacionesActualizadas,
          comentario_transporte_interno: nuevoBloque,
          conteo: nuevoConteo,
          estado: nuevoEstado,
          comentario: `Seguimiento #${nuevoConteo} (${gestorIniciales}): ${textoAGuardar}`
        })
      });

      setNuevaObservacion('', targetPedId);
      setLiveToast({
        titulo: 'Observación Registrada',
        mensaje: `Guardada para TMS (${nuevoConteo}/2 contactos) en #${targetPedId}`
      });
      setTimeout(() => setLiveToast(null), 3000);
    } catch (err) {
      console.error('Error de red guardando observación:', err);
    } finally {
      setGuardandoObservacion(false);
    }
  };

  // 2. ⚡ Guardar y Copiar TODO para TMS en un solo paso (ligado al pedido del borrador)
  const handleGuardarYCopiarTMS = async (textoPersonalizado = null) => {
    const targetPedido = selectedPedidoRef.current || selectedPedido;
    if (!targetPedido?.pedido) return;
    const targetPedId = String(targetPedido.pedido);
    const borradorPropio = observacionDraftsRef.current[targetPedId] || '';
    const textoAGuardar = (textoPersonalizado !== null ? textoPersonalizado : borradorPropio).trim();
    if (!textoAGuardar) return;

    setGuardandoObservacion(true);
    try {
      const nuevoBloque = formatearObservacionTMS(textoAGuardar);
      const observacionesActualizadas = obtenerObservacionesCompletasUnificadas(targetPedido, textoAGuardar);

      // Copiar TODO el historial unificado al portapapeles para TMS con fallback HTTP
      await copyToClipboard(observacionesActualizadas);

      const numActual = parseInt(targetPedido.conteo, 10) || 0;
      const nuevoConteo = numActual + 1;
      const textoLower = textoAGuardar.toLowerCase();
      const esMarcandoCierre = textoLower.includes('pedido cerrado') || textoLower.includes('cerrado');
      const esCerrado = esMarcandoCierre || esPedidoCerradoOFinalizado(targetPedido);
      const nuevoEstado = esMarcandoCierre ? 'Finalizado' : (esCerrado ? targetPedido.estado : 'En seguimiento');
      const nuevoEstadoPedido = esMarcandoCierre ? 'Cerrado' : (targetPedido.estado_pedido || nuevoEstado);
      const nuevoEstadoTransporte = esMarcandoCierre ? 'Finalizado' : (targetPedido.estado_transporte || 'Disponible');

      const pedidoActualizado = {
        ...targetPedido,
        observaciones: observacionesActualizadas,
        comentario_transporte_interno: nuevoBloque,
        conteo: nuevoConteo,
        estado: nuevoEstado,
        estado_pedido: nuevoEstadoPedido,
        estado_transporte: nuevoEstadoTransporte
      };
      setSelectedPedido(prev => (prev && String(prev.pedido) === targetPedId ? pedidoActualizado : prev));
      setResults(prev => prev.map(p => String(p.pedido) === targetPedId ? pedidoActualizado : p));
      setAllPedidos(prev => prev.map(p => String(p.pedido) === targetPedId ? pedidoActualizado : p));

      await authFetch(`/api/pedidos/${targetPedId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          observaciones: observacionesActualizadas,
          comentario_transporte_interno: nuevoBloque,
          conteo: nuevoConteo,
          estado: nuevoEstado,
          comentario: `Seguimiento #${nuevoConteo} (${gestorIniciales}): ${textoAGuardar}`
        })
      });

      setNuevaObservacion('', targetPedId);
      setLiveToast({
        titulo: '⚡ ¡Guardado y Todo Copiado!',
        mensaje: `Historial unificado completo copiado para TMS (${gestorIniciales}) • Seguimiento ${nuevoConteo}/2 guardado.`
      });
      setTimeout(() => setLiveToast(null), 3500);
    } catch (err) {
      console.error('Error guardando y copiando observación:', err);
    } finally {
      setGuardandoObservacion(false);
    }
  };

  // Copiar pedido seleccionado con estilos de tabla Excel (HTML + TSV) en 1 clic
  const handleCopiarFilaExcel = async () => {
    if (!selectedPedido) return;
    const esc = (v) =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const p = selectedPedido;
    const fechaDesc = resolverFechaOperativa(p) || p.fecha_base || '';
    const ventana = p.periodo_descarga_tms || p.hora_entrega_drive || p.ventana_descarga_texto || '';
    const cols = [
      ['Pedido', p.pedido || ''],
      ['Cliente', p.cliente || 'CLIENTE_A'],
      ['Zona', resolverZonaPedido(p) || p.zona || ''],
      ['Referencia', p.referencia || ''],
      ['Nombre Destino', p.nombre_destino || ''],
      ['Lugar Destino', p.lugar_destino || ''],
      ['Fecha Descarga', fechaDesc],
      ['Periodo Descarga', ventana],
      ['Ajeno', p.ajeno || ''],
      ['Remolque', p.remolque || ''],
      ['Tractora', p.matricula_tms || ''],
      ['Telefono', p.telefono || ''],
      ['Estado', p.estado || ''],
      ['Gestor', p.gestor || p.responsable || ''],
      ['Comentario', p.comentario_final || p.comentario || ''],
      ['Observaciones', p.observaciones || ''],
      ['Alerta', p.alerta || ''],
      ['Estado Albaran', p.estado_albaran || 'Pendiente'],
    ];
    const tsv = [cols.map(([h]) => h).join('\t'), cols.map(([, v]) => String(v).replace(/[\t\r\n]+/g, ' ')).join('\t')].join('\n');
    const thStyle = 'background-color:#135D7A;color:#FFFFFF;font-family:Calibri,Arial,sans-serif;font-size:11pt;font-weight:bold;padding:6px 10px;border:1px solid #0E465C;text-align:center;white-space:nowrap;';
    const tdStyle = 'background-color:#FFFFFF;color:#0F172A;font-family:Calibri,Arial,sans-serif;font-size:10pt;padding:6px 10px;border:1px solid #CBD5E1;text-align:left;white-space:nowrap;';
    const html = `<table style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;"><thead><tr>${cols.map(([h]) => `<th style="${thStyle}">${esc(h)}</th>`).join('')}</tr></thead><tbody><tr>${cols.map(([, v]) => `<td style="${tdStyle}">${esc(v)}</td>`).join('')}</tr></tbody></table>`;

    let ok = false;
    try {
      if (navigator.clipboard && window.ClipboardItem && window.isSecureContext) {
        await navigator.clipboard.write([
          new window.ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([tsv], { type: 'text/plain' }),
          }),
        ]);
        ok = true;
      }
    } catch (_) {}

    if (!ok) {
      try {
        const onCopy = (ev) => {
          ev.clipboardData.setData('text/html', html);
          ev.clipboardData.setData('text/plain', tsv);
          ev.preventDefault();
        };
        document.addEventListener('copy', onCopy, { once: true });
        ok = document.execCommand('copy');
      } catch (_) {}
    }
    if (!ok) {
      ok = await copyToClipboard(tsv);
    }
    if (ok) {
      setCopiadoFeedback('excel');
      setTimeout(() => setCopiadoFeedback(null), 2500);
    }
  };

  // Copiar reporte completo u observaciones para TMS (unificando nueva nota + notas previas TMS + historial)
  const handleCopiarParaTMS = async (modo = 'full') => {
    if (!selectedPedido) return;

    const textoObservacionesCompleto = obtenerObservacionesCompletasUnificadas(selectedPedido) || 'Sin observaciones registradas.';

    let textoACopiar = '';
    if (modo === 'full') {
      const infoTte = resolverTransporteYConductor(selectedPedido, transportistasAjenos);
      const telDisplay = infoTte.telefonoFormateado !== 'Sin Teléfono' ? infoTte.telefonoFormateado : 'Sin Teléfono';
      const choferDisplay = infoTte.conductor || (infoTte.esFlotaPropia ? 'Conductor Flota Propia' : 'Sin Conductor Asignado');

      textoACopiar = [
        `====================================================`,
        `📋 REPORTE OPERATIVO PARA TMS`,
        `TRANSPORTE / TTE: ${selectedPedido.pedido}`,
        `CLIENTE: ${selectedPedido.cliente || 'CLIENTE_A'} | ZONA: ${resolverZonaPedido(selectedPedido)}`,
        `REFERENCIAS: ${selectedPedido.referencia || 'N/A'}`,
        `ORIGEN: ${selectedPedido.lugar_origen || 'Planta CLIENTE_A'} ➔ DESTINO: ${selectedPedido.lugar_destino || selectedPedido.nombre_destino || 'Destino'}`,
        `EMPRESA TRANSPORTISTA: ${infoTte.empresa}`,
        `CONDUCTOR: ${choferDisplay} (Tel: ${telDisplay})`,
        `MATRÍCULA: ${selectedPedido.matricula || selectedPedido.matricula_tms || 'Sin Matrícula'} ${selectedPedido.remolque ? `(Rem: ${selectedPedido.remolque})` : ''}`,
        `VENTANA DESCARGA: ${formatearVentanaHoraria(selectedPedido.ventana_descarga_texto || selectedPedido.hora_entrega_drive || selectedPedido.periodo_descarga_tms, '00:00 - 23:59')}`,
        `ESTADO ACTUAL: ${selectedPedido.estado_pedido || selectedPedido.estado || 'En seguimiento'}`,
        ``,
        `HISTORIAL DE OBSERVACIONES Y SEGUIMIENTO:`,
        textoObservacionesCompleto,
        `====================================================`
      ].join('\n');
    } else {
      // Modo 'text': Copia TODO el texto unificado (nueva nota + nota TMS + historial)
      textoACopiar = textoObservacionesCompleto;
    }

    const copiado = await copyToClipboard(textoACopiar);
    setCopiadoFeedback(modo);
    setLiveToast({
      titulo: modo === 'full' ? 'Ficha Completa Copiada' : 'Todo el Texto Copiado',
      mensaje: copiado 
        ? (modo === 'full' ? 'Reporte completo copiado al portapapeles.' : 'Todas las observaciones unificadas copiadas al portapapeles.')
        : 'Texto listo en portapapeles.'
    });
    setTimeout(() => {
      setCopiadoFeedback(null);
      setLiveToast(null);
    }, 3500);
  };


  const toggleAudioMute = () => {
    const next = !audioMuted;
    setAudioMuted(next);
    setAudioMutedState(next);
  };

  // Mapea el estado actual a un índice numérico para el Stepper (Línea de Vida)
  const getStepperStep = (estado) => {
    const est = (estado || '').toUpperCase();
    if (est.includes('CERRADO') || est.includes('FINALIZADO') || est.includes('DESCARGADO')) return 4; // Entregado
    if (est.includes('TRÁNSITO') || est.includes('TRANSITO')) return 3; // En Tránsito
    if (est.includes('CARGANDO') || est.includes('CARGADO')) return 2; // Cargando
    if (est.includes('SEGUIMIENTO') || est.includes('ASIGNADO')) return 1; // Asignado
    return 0; // Pendiente
  };

  const currentStep = selectedPedido ? getStepperStep(selectedPedido.estado) : 0;

  // Acción manual y bajo demanda del Administrador para solicitar albaranes (sin spam automático del bot)
  const handleSolicitarAlbaran = async (pedido) => {
    if (!pedido) return;
    const phone = pedido.telefono;
    if (!phone) {
      alert("⚠️ Este pedido no tiene registrado el teléfono del conductor.");
      return;
    }

    const template = PLANTILLAS_WHATSAPP.find(t => t.id === 'solicitud_albaran') || PLANTILLAS_WHATSAPP[0];
    const mensaje = template.generar(pedido);
    const link = buildWhatsAppLink(phone, mensaje);

    // Abrir WhatsApp Web con el mensaje pre-cargado bajo demanda del administrador
    window.open(link, '_blank', 'noopener,noreferrer');

    // Actualizar estado_albaran a 'Solicitado' en la base de datos
    try {
      const token = session?.access_token || '';
      await fetch(`/api/pedidos/${pedido.pedido}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          estado_albaran: 'Solicitado',
          comentario: `Albarán solicitado al chofer por ${session?.user?.email || 'Administrador'} el ${new Date().toLocaleTimeString('es-ES')}`
        })
      });

      // Actualizar estado local
      setSelectedPedido(prev => prev ? { ...prev, estado_albaran: 'Solicitado' } : null);
      setAllPedidos(prev => prev.map(p => String(p.pedido) === String(pedido.pedido) ? { ...p, estado_albaran: 'Solicitado' } : p));
      setResults(prev => prev.map(p => String(p.pedido) === String(pedido.pedido) ? { ...p, estado_albaran: 'Solicitado' } : p));
      
      setLiveToast({
        titulo: 'Albarán Solicitado',
        mensaje: `Se ha generado la solicitud de albarán para el pedido #${pedido.pedido}.`
      });
      setTimeout(() => setLiveToast(null), 3000);
    } catch (e) {
      console.error("Error al actualizar estado de albarán:", e);
    }
  };

  // Subida de albarán (documento/foto) con actualización automática a 'Por Validar'
  const handleUploadAlbaran = async (file, pedidoObj) => {
    if (!file || !pedidoObj) return;
    setUploadingAlbaran(true);
    const pedId = String(pedidoObj.pedido);
    const token = session?.access_token || '';

    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch(`/api/pedidos/${pedId}/upload-albaran`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || 'Error al subir el albarán.');
      }

      const data = await res.json();
      const updatedUrl = data.albaran_url;
      const updatedEstado = data.estado_albaran || 'Recibido';
      const nowIso = data.fecha_recepcion || new Date().toISOString();

      const updatedObj = {
        albaran_documento_url: updatedUrl,
        estado_albaran: updatedEstado,
        tiene_albaran: true,
        fecha_recepcion_albaran: nowIso,
        estado: data.estado || 'En seguimiento',
        estado_transporte: 'En destino',
        estado_pedido: data.estado_pedido || 'Descargado',
        estado_event_management: 'Fin de descarga'
      };

      // Actualizar reactivamente todas las vistas del frontend
      setSelectedPedido(prev => {
        if (!prev || String(prev.pedido) !== pedId) return prev;
        return { ...prev, ...updatedObj };
      });

      setAllPedidos(prev => prev.map(p => {
        if (String(p.pedido) === pedId) {
          return { ...p, ...updatedObj };
        }
        return p;
      }));

      setResults(prev => prev.map(p => {
        if (String(p.pedido) === pedId) {
          return { ...p, ...updatedObj };
        }
        return p;
      }));

      setLiveToast({
        titulo: 'Albarán Recibido — Pendiente de Validación',
        mensaje: `El pedido #${pedId} quedó descargado en "En seguimiento" hasta que el gestor valide el albarán.`
      });
      setTimeout(() => setLiveToast(null), 3500);

      // Abrir automáticamente el visor de albarán para que el usuario pueda validarlo de inmediato
      setPedidoAprobarAlbaran({
        ...pedidoObj,
        ...updatedObj
      });
      setModalAprobarAlbaranOpen(true);

    } catch (err) {
      alert(`⚠️ ${err.message || 'No se pudo subir el albarán'}`);
    } finally {
      setUploadingAlbaran(false);
      if (fileInputRefAlbaran.current) {
        fileInputRefAlbaran.current.value = '';
      }
    }
  };

  // Aprobar albarán desde Ficha Detallada
  const handleAprobarAlbaranFicha = async (p) => {
    const token = session?.access_token || '';
    const pedNum = String(p.pedido);
    const currentUserEmail = session?.user?.email || (role === 'administrator' ? 'admin@orderflow.demo' : 'operador@orderflow.demo');

    const updated = {
      ...p,
      estado: 'Finalizado',
      estado_transporte: 'Completado',
      estado_pedido: 'Descargado',
      estado_event_management: 'Finalizado',
      estado_albaran: 'Validado',
      tiene_albaran: true,
      albaran_aprobado_por: currentUserEmail,
      albaran_aprobado_en: new Date().toISOString()
    };

    setSelectedPedido(prev => (prev && String(prev.pedido) === pedNum ? { ...prev, ...updated } : prev));
    setAllPedidos(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...updated } : item));

    try {
      await fetch(`/api/pedidos/${pedNum}/albaran-review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ action: 'aprobar' })
      });
    } catch (e) {
      console.error("Error aprobando albarán:", e);
    }
  };

  // Rechazar albarán desde Ficha Detallada
  const handleRechazarAlbaranFicha = async (p, motivo) => {
    const token = session?.access_token || '';
    const pedNum = String(p.pedido);
    const previo = p;

    const updated = {
      ...p,
      estado: 'En seguimiento',
      estado_pedido: 'Descargado',
      estado_pedido_gestion: 'En seguimiento',
      estado_transporte: 'En destino',
      estado_event_management: 'Fin de descarga',
      estado_albaran: 'Requiere nueva foto',
      tiene_albaran: false,
      albaran_motivo_rechazo: motivo
    };

    const restaurarPrevio = () => {
      setSelectedPedido(prev => (prev && String(prev.pedido) === pedNum ? previo : prev));
      setAllPedidos(prev => prev.map(item => String(item.pedido) === pedNum ? previo : item));
      setResults(prev => prev.map(item => String(item.pedido) === pedNum ? previo : item));
    };

    setSelectedPedido(prev => (prev && String(prev.pedido) === pedNum ? { ...prev, ...updated } : prev));
    setAllPedidos(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...updated } : item));
    setResults(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...updated } : item));

    try {
      const res = await fetch(`/api/pedidos/${pedNum}/albaran-review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ action: 'rechazar_borroso', motivo: motivo })
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) {
        restaurarPrevio();
        const errMsg = resData.detail || `Error HTTP ${res.status} al rechazar el albarán.`;
        setLiveToast({
          titulo: '❌ No se pudo rechazar el albarán',
          mensaje: `El rechazo del pedido #${pedNum} no se guardó (${errMsg}).`
        });
        window.alert(`❌ No se pudo guardar el rechazo del albarán #${pedNum}.\n\nDetalle: ${errMsg}\n\nSe revirtió el cambio en pantalla.`);
        return;
      }
      if (resData.whatsapp_notificado === false) {
        const msgManual = resData.mensaje_chofer || `Hola, la foto del albarán del viaje #${pedNum} requiere reenvío (${motivo || 'foto borrosa/incompleta'}).`;
        setLiveToast({
          titulo: '⚠️ Rechazo guardado sin envío WhatsApp',
          mensaje: `Envía manualmente al chofer del #${pedNum}: ${msgManual}`
        });
        window.alert(
          `⚠️ El albarán del pedido #${pedNum} quedó marcado como "Requiere nueva foto", pero NO se pudo enviar el aviso automático por WhatsApp.\n\nCopia y envía este texto manualmente al conductor:\n\n${msgManual}`
        );
      }
    } catch (e) {
      console.error("Error rechazando albarán:", e);
      restaurarPrevio();
      let recargado = false;
      try {
        const resReload = await fetch(`/api/pedidos/search?q=${encodeURIComponent(pedNum)}`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (resReload.ok) {
          const dataReload = await resReload.json().catch(() => ({}));
          const fresco = (dataReload.results || []).find(item => String(item.pedido) === pedNum);
          if (fresco) {
            recargado = true;
            setSelectedPedido(prev => (prev && String(prev.pedido) === pedNum ? { ...prev, ...fresco } : prev));
            setAllPedidos(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...fresco } : item));
            setResults(prev => prev.map(item => String(item.pedido) === pedNum ? { ...item, ...fresco } : item));
          }
        }
      } catch (eReload) {
        console.error("Error recargando estado real del pedido:", eReload);
      }
      setLiveToast({
        titulo: '⚠️ No se pudo confirmar el rechazo',
        mensaje: recargado
          ? `Error de red en #${pedNum}. Se recargó el estado actual del servidor; verifica antes de reintentar.`
          : `Error de red en #${pedNum}. Recarga el pedido antes de reintentar.`
      });
      window.alert(
        recargado
          ? `⚠️ Error de red: no se pudo confirmar el rechazo del albarán #${pedNum}.\n\nSe consultó nuevamente el estado real del pedido en el servidor. Verifica su estado antes de reintentar.`
          : `⚠️ Error de red: no se pudo confirmar el rechazo del albarán #${pedNum}.\n\nRecarga el pedido antes de reintentar para comprobar si el cambio llegó al servidor.`
      );
    }
  };

  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');

  const handleLogout = async () => {
    try {
      const token = session?.access_token;
      if (token) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${token}` }
        });
      }
    } catch (e) {
      console.warn('Error en logout:', e);
    } finally {
      const currentTok = session?.access_token;
      sessionStorage.removeItem('orderflow_session');
      try {
        const shared = JSON.parse(localStorage.getItem('orderflow_session') || 'null');
        if (!currentTok || shared?.access_token === currentTok) {
          sessionStorage.removeItem('orderflow_session');
        }
      } catch (_) {}
      try { if (supabase) await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
      setSession(null);
      setRole('operador');
    }
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    setLoginLoading(true);
    setLoginError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailInput.trim(),
          password: passwordInput
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const sessionObj = {
          access_token: data.access_token,
          user: data.user
        };
        const serialized = JSON.stringify(sessionObj);
        sessionStorage.setItem('orderflow_session', serialized);
        localStorage.setItem('orderflow_session', serialized);
        setSession(sessionObj);
        setRole(data.user.rol || 'operador');
      } else {
        setLoginError(data.detail || 'Error al iniciar sesión. Verifique sus credenciales.');
      }
    } catch (err) {
      setLoginError('Error de red al conectar con el servidor.');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleForgotSubmit = async (e) => {
    e.preventDefault();
    if (!supabase) {
      setRecoveryError('El servicio de recuperación de contraseña no está configurado en el cliente.');
      return;
    }
    setRecoveryLoading(true);
    setRecoveryError('');
    setRecoveryMsg('');
    try {
      const { data, error } = await supabase.auth.resetPasswordForEmail(emailInput.trim(), {
        redirectTo: window.location.origin
      });
      if (error) {
        setRecoveryError(error.message || 'Error al solicitar recuperación.');
      } else {
        setRecoveryMsg(`Hemos enviado un enlace a ${emailInput.trim()}. Revisa tu correo electrónico para restablecer tu contraseña.`);
      }
    } catch (err) {
      setRecoveryError('Error de red al conectar con el servidor.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleResetPasswordSubmit = async (e) => {
    e.preventDefault();
    if (!supabase) {
      setRecoveryError('El servicio de recuperación de contraseña no está configurado en el cliente.');
      return;
    }
    if (newPassword.length < 6) {
      setRecoveryError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setRecoveryError('Las contraseñas no coinciden.');
      return;
    }
    setRecoveryLoading(true);
    setRecoveryError('');
    try {
      const { data, error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        setRecoveryError(error.message || 'Error al actualizar la contraseña.');
      } else {
        setLiveToast({
          titulo: 'Contraseña Establecida',
          mensaje: 'Tu nueva contraseña ha sido guardada exitosamente.'
        });
        setTimeout(() => setLiveToast(null), 4000);
        setAuthScreen('login');
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch (err) {
      setRecoveryError('Error de red al actualizar la contraseña.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  if (!session || authScreen === 'reset_password') {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center font-sans p-4">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-8 space-y-6 shadow-2xl relative overflow-hidden">
          <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-indigo-500 via-purple-500 to-indigo-500 animate-gradient-x"></div>
          
          <div className="text-center space-y-2">
            <h1 className="text-2xl font-bold text-white tracking-tight flex items-center justify-center">
              <span>🚚</span>
              <span className="ml-2 font-mono">ORDERFLOW CONTROL TOWER</span>
            </h1>
            <p className="text-xs text-slate-400">
              {authScreen === 'reset_password' 
                ? 'Establece tu Nueva Contraseña de Acceso'
                : authScreen === 'forgot'
                ? 'Recuperación de Contraseña de Usuario'
                : 'Automatización y Consulta de Pedidos en Tiempo Real'}
            </p>
          </div>

          {/* VISTA 1: RESTABLECER / ESTABLECER CONTRASEÑA (DESDE ENLACE DE CORREO) */}
          {authScreen === 'reset_password' ? (
            <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
              <div>
                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">Nueva Contraseña</label>
                <input 
                  type="password" 
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-850 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600 text-sm placeholder:text-slate-700"
                />
              </div>

              <div>
                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">Confirmar Contraseña</label>
                <input 
                  type="password" 
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repite tu nueva contraseña"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-850 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600 text-sm placeholder:text-slate-700"
                />
              </div>

              {recoveryError && (
                <p className="text-[11px] text-rose-400 font-semibold flex items-center bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">
                  <span>⚠️</span>
                  <span className="ml-1.5">{recoveryError}</span>
                </p>
              )}

              <button 
                type="submit" 
                disabled={recoveryLoading}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
              >
                {recoveryLoading ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>Guardando...</span>
                  </>
                ) : (
                  <span>Guardar Contraseña y Entrar</span>
                )}
              </button>
            </form>
          ) : authScreen === 'forgot' ? (
            /* VISTA 2: SOLICITAR RECUPERACIÓN DE CONTRASEÑA POR EMAIL */
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <div>
                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">Correo Electrónico Registrado</label>
                <input 
                  type="email" 
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="usuario@orderflow.demo"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-850 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600 text-sm placeholder:text-slate-700"
                />
              </div>

              {recoveryMsg && (
                <p className="text-[11px] text-emerald-400 font-semibold flex items-center bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-xl">
                  <span>✅</span>
                  <span className="ml-1.5">{recoveryMsg}</span>
                </p>
              )}

              {recoveryError && (
                <p className="text-[11px] text-rose-400 font-semibold flex items-center bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">
                  <span>⚠️</span>
                  <span className="ml-1.5">{recoveryError}</span>
                </p>
              )}

              <button 
                type="submit" 
                disabled={recoveryLoading}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
              >
                {recoveryLoading ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>Enviando...</span>
                  </>
                ) : (
                  <span>Enviar Enlace de Recuperación</span>
                )}
              </button>

              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuthScreen('login');
                    setRecoveryError('');
                    setRecoveryMsg('');
                  }}
                  className="text-xs text-indigo-400 hover:text-indigo-300 font-medium transition cursor-pointer"
                >
                  ← Volver al inicio de sesión
                </button>
              </div>
            </form>
          ) : (
            /* VISTA 3: INICIO DE SESIÓN CON CONTRASEÑA */
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-[10px] text-slate-500 font-bold uppercase mb-1">Correo Electrónico</label>
                <input 
                  type="email" 
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="usuario@orderflow.demo"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-850 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600 text-sm placeholder:text-slate-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[10px] text-slate-500 font-bold uppercase">Contraseña</label>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthScreen('forgot');
                      setLoginError('');
                    }}
                    className="text-[11px] text-indigo-400 hover:text-indigo-300 transition cursor-pointer"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                </div>
                <input 
                  type="password" 
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  className="w-full p-3 rounded-xl bg-slate-950 border border-slate-850 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600 text-sm placeholder:text-slate-700"
                />
              </div>

              {loginError && (
                <p className="text-[11px] text-rose-400 font-semibold flex items-center bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">
                  <span>⚠️</span>
                  <span className="ml-1.5">{loginError}</span>
                </p>
              )}

              <button 
                type="submit" 
                disabled={loginLoading}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
              >
                {loginLoading ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    <span>Verificando...</span>
                  </>
                ) : (
                  <span>Iniciar Sesión</span>
                )}
              </button>
            </form>
          )}
          
          <div className="text-center">
            <p className="text-[10px] text-slate-600">Herramienta interna protegida. Las conexiones y cambios son auditados.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-mist dark:bg-slate-950 text-navy dark:text-slate-100 font-body antialiased overflow-hidden select-text">
      
      {/* ── SIDEBAR IZQUIERDO AZUL REY (ICON RAIL CON AUTO-DESPLIEGUE AL ACERCAR EL CURSOR) ── */}
      <div
        className={`${sidebarOpen ? 'w-64' : 'w-16'} shrink-0 relative h-screen z-30 transition-[width] duration-200 ease-out`}
      >
        <aside
          onMouseEnter={() => setSidebarHovered(true)}
          onMouseLeave={() => setSidebarHovered(false)}
          className={`absolute inset-y-0 left-0 ${
            sidebarExpanded ? 'w-64 shadow-2xl' : 'w-16'
          } bg-royal dark:bg-[#0D1E4B] text-white border-r border-royal-border/40 dark:border-blue-900/60 flex flex-col justify-between h-screen transition-all duration-200 ease-out overflow-hidden`}
        >
          {/* Superior: Logo, Búsqueda y Navegación */}
          <div className={`${sidebarExpanded ? 'p-3.5' : 'px-2 py-3.5'} space-y-3.5 flex-1 overflow-y-auto min-h-0 scrollbar-none`}>

            {/* Brand Header */}
            <div className={`flex items-center ${sidebarExpanded ? 'justify-between gap-2' : 'justify-center'}`}>
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-9 h-9 rounded-lg bg-royal-soft flex items-center justify-center shrink-0 shadow-sm"
                  title="OrderFlow Control Tower · Control Logístico v2.4"
                >
                  <Truck className="w-4 h-4 text-blue-100" />
                </div>
                {sidebarExpanded && (
                  <div className="min-w-0">
                    <span className="font-display font-bold text-base leading-tight text-white block whitespace-nowrap">OrderFlow Control Tower</span>
                    <span className="text-xs text-blue-200 block leading-tight whitespace-nowrap">Control Logístico</span>
                  </div>
                )}
              </div>
              {sidebarExpanded && (
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-royal-soft text-blue-100">
                    v2.4
                  </span>
                  <button
                    type="button"
                    onClick={() => setSidebarOpen((prev) => !prev)}
                    className={`p-1 rounded-lg transition cursor-pointer ${
                      sidebarOpen
                        ? 'bg-royal-soft text-white'
                        : 'text-blue-200 hover:text-white hover:bg-royal-soft/70'
                    }`}
                    title={sidebarOpen ? 'Desfijar menú (se ocultará automáticamente a iconos)' : 'Fijar menú abierto'}
                  >
                    {sidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeft className="w-4 h-4" />}
                  </button>
                </div>
              )}
            </div>

            {/* Barra de Búsqueda Global (Solo icono cuando está colapsado, input al desplegar/clic) */}
            {sidebarExpanded ? (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-blue-200/80 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="Buscador global..."
                  value={query}
                  onFocus={() => setSidebarSearchFocused(true)}
                  onBlur={() => setSidebarSearchFocused(false)}
                  onChange={(e) => {
                    const nextQ = e.target.value;
                    if (fichaDrawerOpen && activeTab !== 'buscador') {
                      const tieneBorrador = tieneCambiosSinGuardarEnFicha();
                      const aviso = tieneBorrador
                        ? `El panel de ficha del pedido #${selectedPedido?.pedido || ''} está abierto con cambios sin guardar.\n\n¿Descartarlos y cambiar a la sección de Búsqueda / Ficha Detallada?`
                        : `El panel de ficha está abierto sobre la sección actual.\n\n¿Quieres salir de esta sección e ir al Buscador / Ficha Detallada?`;
                      const ok = window.confirm(aviso);
                      if (!ok) return;
                      if (tieneBorrador) limpiarBorradoresDePedido();
                      setFichaDrawerOpen(false);
                    }
                    setQuery(nextQ);
                    if (activeTab !== 'buscador') setActiveTab('buscador');
                  }}
                  title="Buscador global en todos los pedidos del sistema"
                  className="w-full pl-8 pr-16 py-1.5 text-xs bg-royal-soft/45 border border-royal-border/50 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-300 focus:border-blue-300 text-white placeholder-blue-200/75 transition"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-2 text-blue-200 hover:text-white transition cursor-pointer"
                    title="Limpiar búsqueda global"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <div className="absolute right-2 top-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono text-blue-100/90 border border-royal-border/60 bg-royal/60 pointer-events-none">
                    Global · ⌘K
                  </div>
                )}
              </div>
            ) : (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    setSidebarSearchFocused(true);
                    setTimeout(() => searchInputRef.current?.focus(), 30);
                  }}
                  title="Buscador global en todos los pedidos (Ctrl+K)"
                  className="w-10 h-9 rounded-lg bg-royal-soft/45 border border-royal-border/40 text-blue-100 hover:bg-royal-soft hover:text-white flex items-center justify-center transition cursor-pointer"
                >
                  <Search className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Menú de Navegación */}
            <nav aria-label="Menú" className="space-y-3">
              {/* BLOQUE 1: GESTIÓN EN VIVO */}
              <div className="flex flex-col gap-1">
                {sidebarExpanded && (
                  <span className="text-[10px] font-semibold text-blue-200/75 uppercase tracking-wider px-3 block mb-0.5 whitespace-nowrap">
                    Gestión en Vivo
                  </span>
                )}

                {/* 1. Pedidos del Día */}
                <button
                  onClick={() => setActiveTab('hoy')}
                  title={`Pedidos del Día (${sidebarCounts.hoy})`}
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'hoy'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CalendarDays className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Pedidos del Día</span>}
                  </div>
                  {sidebarExpanded && (
                    <span className={`text-xs font-mono tabular-nums shrink-0 ${
                      activeTab === 'hoy' ? 'text-blue-100 font-semibold' : 'text-blue-200'
                    } ${sidebarCounts.filtradoPorTab.hoy ? 'px-1.5 py-0.5 rounded bg-white/15 text-white' : ''}`}>
                      {sidebarCounts.hoy}
                    </span>
                  )}
                </button>

                {/* 2. Seguimiento (Excel) */}
                <button
                  onClick={() => setActiveTab('seguimiento')}
                  title={`Seguimiento (Excel) (${sidebarCounts.seguimiento})`}
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'seguimiento'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileSpreadsheet className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Seguimiento (Excel)</span>}
                  </div>
                  {sidebarExpanded && (
                    <span className={`text-xs font-mono tabular-nums shrink-0 ${
                      activeTab === 'seguimiento' ? 'text-blue-100 font-semibold' : 'text-blue-200'
                    } ${sidebarCounts.filtradoPorTab.seguimiento ? 'px-1.5 py-0.5 rounded bg-white/15 text-white' : ''}`}>
                      {sidebarCounts.seguimiento}
                    </span>
                  )}
                </button>

                {/* 3. Chat Conductores */}
                <button
                  onClick={() => setActiveTab('chat')}
                  title={
                    chatWaitingStats.totalEspera > 0
                      ? `Chat Conductores · ${chatWaitingStats.totalEspera} a la espera`
                      : 'Chat Conductores'
                  }
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'chat'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : chatWaitingStats.sinRespuesta > 0
                        ? 'bg-rose-600/30 border border-rose-400/50 text-white hover:bg-rose-600/45 font-semibold'
                        : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MessageSquare className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Chat Conductores</span>}
                  </div>
                  {chatWaitingStats.totalEspera > 0 && (
                    sidebarExpanded ? (
                      <span className={`text-[11px] px-1.5 py-0.5 rounded-md font-mono font-semibold tabular-nums shrink-0 ${
                        chatWaitingStats.sinRespuesta > 0 ? 'bg-rose-500 text-white' : 'bg-amber-400 text-navy'
                      }`}>
                        {chatWaitingStats.totalEspera}
                      </span>
                    ) : (
                      <span className={`absolute top-1.5 right-1.5 w-2 h-2 rounded-full ring-2 ring-royal ${
                        chatWaitingStats.sinRespuesta > 0 ? 'bg-rose-500' : 'bg-amber-400'
                      }`} />
                    )
                  )}
                </button>

                {/* 4. Ficha Detallada */}
                <button
                  onClick={() => setActiveTab('buscador')}
                  title="Ficha Detallada"
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'buscador'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileText className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Ficha Detallada</span>}
                  </div>
                </button>
              </div>

              {/* BLOQUE 2: CONTROL Y CIERRE */}
              <div className="flex flex-col gap-1 pt-2.5 border-t border-royal-border/40">
                {sidebarExpanded && (
                  <span className="text-[10px] font-semibold text-blue-200/75 uppercase tracking-wider px-3 block mb-0.5 whitespace-nowrap">
                    Control y Cierre
                  </span>
                )}

                {/* 5. Finalizados / POD */}
                <button
                  onClick={() => setActiveTab('finalizados')}
                  title={`Finalizados / POD (${sidebarCounts.finalizados})`}
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'finalizados'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CheckCircle className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Finalizados / POD</span>}
                  </div>
                  {sidebarExpanded && (
                    <span className={`text-xs font-mono tabular-nums shrink-0 ${
                      activeTab === 'finalizados' ? 'text-blue-100 font-semibold' : 'text-blue-200'
                    }`}>
                      {sidebarCounts.finalizados}
                    </span>
                  )}
                </button>

                {/* 6. Alertas / Faltantes */}
                <button
                  onClick={() => setActiveTab('alertas')}
                  title={`Alertas / Faltantes (${sidebarCounts.alertas})`}
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'alertas'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AlertTriangle className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Alertas / Faltantes</span>}
                  </div>
                  {sidebarCounts.alertas > 0 && (
                    sidebarExpanded ? (
                      <span className={`text-xs font-mono tabular-nums shrink-0 ${
                        activeTab === 'alertas' ? 'text-blue-100 font-semibold' : 'text-amber-300'
                      }`}>
                        {sidebarCounts.alertas}
                      </span>
                    ) : (
                      <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-royal" />
                    )
                  )}
                </button>

                {/* 7. Cambios Excel */}
                <button
                  type="button"
                  onClick={handleAbrirModalCambios}
                  title={`Cambios Excel (${totalCambiosSinRevisar > 0 ? `+${totalCambiosSinRevisar} sin revisar` : cambiosRecientes.length})`}
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    showCambiosModal
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : totalCambiosSinRevisar > 0
                        ? 'bg-amber-400/20 border border-amber-300/40 text-white hover:bg-amber-400/30 font-semibold'
                        : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {totalCambiosSinRevisar > 0 ? (
                      <Bell className="w-4 h-4 text-amber-300 shrink-0" />
                    ) : (
                      <History className="w-4 h-4 shrink-0 opacity-95" />
                    )}
                    {sidebarExpanded && <span className="whitespace-nowrap">Cambios Excel</span>}
                  </div>
                  {(totalCambiosSinRevisar > 0 || cambiosRecientes.length > 0) && (
                    sidebarExpanded ? (
                      <span className={`text-xs font-mono tabular-nums shrink-0 ${
                        totalCambiosSinRevisar > 0
                          ? 'px-1.5 py-0.5 rounded-md bg-amber-400 text-navy font-bold'
                          : 'text-blue-200'
                      }`}>
                        {totalCambiosSinRevisar > 0 ? `+${totalCambiosSinRevisar}` : cambiosRecientes.length}
                      </span>
                    ) : totalCambiosSinRevisar > 0 ? (
                      <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-royal" />
                    ) : null
                  )}
                </button>
              </div>

              {/* BLOQUE 3: SUPERVISIÓN Y REPORTES */}
              <div className="flex flex-col gap-1 pt-2.5 border-t border-royal-border/40">
                {sidebarExpanded && (
                  <span className="text-[10px] font-semibold text-blue-200/75 uppercase tracking-wider px-3 block mb-0.5 whitespace-nowrap">
                    Supervisión y Reportes
                  </span>
                )}

                {/* 8. Overview */}
                <button
                  onClick={() => setActiveTab('dashboard')}
                  title="Overview · Panel de Control"
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'dashboard'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <LayoutDashboard className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Overview</span>}
                  </div>
                </button>

                {/* 9. Reportes de Gestión */}
                <button
                  onClick={() => setActiveTab('consolidado')}
                  title="Reportes de Gestión"
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'consolidado'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Layers className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Reportes de Gestión</span>}
                  </div>
                </button>

                {/* 10. Mapa de Tráfico */}
                <button
                  onClick={() => setActiveTab('mapa')}
                  title="Mapa de Tráfico"
                  className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                    activeTab === 'mapa'
                      ? 'bg-royal-soft text-white font-semibold shadow-sm'
                      : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MapIcon className="w-4 h-4 shrink-0 opacity-95" />
                    {sidebarExpanded && <span className="whitespace-nowrap">Mapa de Tráfico</span>}
                  </div>
                </button>

                {/* 11. Administración */}
                {role === 'administrator' && (
                  <button
                    onClick={() => setActiveTab('admin')}
                    title="Administración (Admin)"
                    className={`relative w-full flex items-center ${sidebarExpanded ? 'justify-between px-3 py-2' : 'justify-center p-2.5'} rounded-lg text-sm transition cursor-pointer ${
                      activeTab === 'admin'
                        ? 'bg-royal-soft text-white font-semibold shadow-sm'
                        : 'text-blue-100 hover:bg-royal-soft/60 hover:text-white font-medium'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ShieldCheck className="w-4 h-4 shrink-0 opacity-95" />
                      {sidebarExpanded && <span className="whitespace-nowrap">Administración</span>}
                    </div>
                    {sidebarExpanded && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/15 text-blue-100 shrink-0">
                        Admin
                      </span>
                    )}
                  </button>
                )}
              </div>
            </nav>
          </div>

          {/* Inferior: Estado en vivo, Modo Oscuro, Bot Global y Perfil */}
          <div className={`${sidebarExpanded ? 'p-3.5 space-y-2.5' : 'px-2 py-3 flex flex-col items-center gap-2.5'} border-t border-royal-border/50 shrink-0 bg-royal dark:bg-[#0D1E4B]`}>
            {sidebarExpanded ? (
              <>
                {/* Indicador discreto de carga progresiva del histórico */}
                {historySyncProgress.loading && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-royal-soft/45 border border-royal-border/50 space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-semibold text-blue-100">
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        <span>Cargando histórico</span>
                      </span>
                      <span className="font-mono tabular-nums">
                        {historySyncProgress.total > 0
                          ? `${historySyncProgress.loaded.toLocaleString()}/${historySyncProgress.total.toLocaleString()}`
                          : `${historySyncProgress.loaded.toLocaleString()}...`}
                      </span>
                    </div>
                    <div className="w-full h-1 bg-royal/70 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-300 transition-all duration-300"
                        style={{
                          width: historySyncProgress.total > 0
                            ? `${Math.min(100, Math.round((historySyncProgress.loaded / historySyncProgress.total) * 100))}%`
                            : '25%'
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Modo Claro / Oscuro + Realtime */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={toggleTheme}
                    className="flex items-center gap-1.5 text-xs text-blue-100 hover:text-white font-medium transition cursor-pointer whitespace-nowrap"
                    title="Cambiar entre modo claro y modo nocturno"
                  >
                    {isDarkMode ? <Sun className="w-3.5 h-3.5 text-amber-300" /> : <Moon className="w-3.5 h-3.5 text-blue-200" />}
                    <span>{isDarkMode ? 'Modo Claro' : 'Modo Oscuro'}</span>
                  </button>

                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-blue-100 shrink-0">
                    <span className={`w-2 h-2 rounded-full ${rtStatus === 'conectado' ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} title={rtStatus === 'conectado' ? 'En línea' : 'Reconectando'} />
                    <span>{rtStatus === 'conectado' ? 'En vivo' : 'Reconect.'}</span>
                  </div>
                </div>

                {/* Interruptor Global del Bot + Botón Temporal Solo TEST */}
                <div className={`flex flex-col gap-1.5 px-2.5 py-1.5 rounded-lg border ${
                  !globalBotState.enabled
                    ? 'bg-rose-950/60 border-rose-400/50'
                    : globalBotState.test_only
                      ? 'bg-amber-950/60 border-amber-400/60'
                      : 'bg-royal-soft/40 border-royal-border/50'
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${
                          !globalBotState.enabled ? 'bg-rose-400' : globalBotState.test_only ? 'bg-amber-400' : 'bg-emerald-400'
                        }`} />
                        <span className="text-[11px] font-semibold text-white truncate">
                          {!globalBotState.enabled ? 'Bot: Apagado' : globalBotState.test_only ? 'Bot: Solo TEST' : 'Bot: Activo'}
                        </span>
                      </div>
                      {!globalBotState.enabled && globalBotState.updated_by && (
                        <p className="text-[10px] text-rose-200/80 truncate mt-0.5">
                          Por {globalBotState.updated_by.split('@')[0]}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={globalBotState.loading}
                      onClick={() => handleToggleGlobalBot(!globalBotState.enabled, false)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold transition shrink-0 cursor-pointer disabled:opacity-50 ${
                        globalBotState.enabled
                          ? 'bg-white/15 hover:bg-rose-500/90 text-white'
                          : 'bg-emerald-500 hover:bg-emerald-400 text-navy font-bold'
                      }`}
                    >
                      {globalBotState.loading ? '...' : (globalBotState.enabled ? 'Apagar' : 'Activar')}
                    </button>
                  </div>
                  {/* TEMPORAL: Botón Solo TEST */}
                  <button
                    type="button"
                    disabled={globalBotState.loading}
                    onClick={() => handleToggleGlobalBot(true, !globalBotState.test_only)}
                    title="Botón temporal: activa el bot únicamente en pedidos de prueba (TEST-*) sin responder a choferes reales"
                    className={`w-full px-2 py-1 rounded text-[10px] font-bold transition cursor-pointer disabled:opacity-50 ${
                      globalBotState.test_only
                        ? 'bg-amber-400 text-navy hover:bg-amber-300'
                        : 'bg-white/10 text-blue-100 hover:bg-amber-400/25'
                    }`}
                  >
                    {globalBotState.test_only ? '✓ Solo pedidos TEST (Temp)' : 'Modo Solo TEST (Temp)'}
                  </button>
                </div>

                {/* Perfil de Usuario, Siglas y Rol */}
                <div className="pt-2 border-t border-royal-border/50 space-y-2">
                  <div className="flex items-center justify-between gap-1.5 text-xs text-blue-100">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-white truncate max-w-[125px]" title={session?.user?.email || 'Usuario'}>
                        {session?.user?.email?.split('@')[0] || 'Usuario'}
                      </span>
                      <span className="text-blue-200/80">·</span>
                      <span className="text-blue-200 text-[11px] shrink-0">
                        {role === 'administrator' ? 'Admin' : 'Operador'}
                      </span>
                    </div>

                    <button
                      onClick={handleLogout}
                      className="text-blue-200 hover:text-white p-1 rounded-md hover:bg-royal-soft/70 transition cursor-pointer shrink-0"
                      title="Cerrar sesión"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 bg-royal-soft/35 px-2.5 py-1 rounded-lg border border-royal-border/40">
                    <span className="text-[10px] font-medium text-blue-200">
                      Siglas gestor
                    </span>
                    <input
                      type="text"
                      maxLength={4}
                      value={gestorIniciales}
                      onChange={(e) => handleChangeGestorIniciales(e.target.value)}
                      title="Siglas declaradas para trazabilidad automática de WhatsApp y Telefonía IP (ej: OM)"
                      className="w-12 text-center font-mono font-semibold text-[11px] uppercase bg-royal/80 border border-royal-border/60 rounded px-1 py-0.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-300"
                    />
                  </div>
                </div>
              </>
            ) : (
              /* Pie compacto solo iconos cuando el sidebar está colapsado */
              <>
                {historySyncProgress.loading && (
                  <Loader2 className="w-4 h-4 animate-spin text-blue-200" title="Cargando histórico en segundo plano" />
                )}
                <button
                  onClick={toggleTheme}
                  className="w-9 h-9 rounded-lg text-blue-100 hover:bg-royal-soft/70 hover:text-white flex items-center justify-center transition cursor-pointer"
                  title={isDarkMode ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro'}
                >
                  {isDarkMode ? <Sun className="w-4 h-4 text-amber-300" /> : <Moon className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  disabled={globalBotState.loading}
                  onClick={() => handleToggleGlobalBot(!globalBotState.enabled, false)}
                  className={`w-9 h-9 rounded-lg border flex items-center justify-center transition cursor-pointer ${
                    !globalBotState.enabled
                      ? 'bg-rose-950/70 border-rose-400/60 text-rose-300'
                      : globalBotState.test_only
                        ? 'bg-amber-950/70 border-amber-400/60 text-amber-300'
                        : 'bg-royal-soft/40 border-royal-border/50 text-emerald-300'
                  }`}
                  title={
                    !globalBotState.enabled
                      ? 'Bot global: Apagado (clic para activar)'
                      : globalBotState.test_only
                        ? 'Bot global: Solo TEST (Temp) — clic para apagar'
                        : 'Bot global: Activo (clic para apagar)'
                  }
                >
                  <span className={`w-2.5 h-2.5 rounded-full ${
                    !globalBotState.enabled ? 'bg-rose-400' : globalBotState.test_only ? 'bg-amber-400' : 'bg-emerald-400'
                  }`} />
                </button>
                <div
                  className="w-9 h-8 rounded-lg bg-royal-soft/50 border border-royal-border/40 flex items-center justify-center font-mono text-[11px] font-bold text-white relative"
                  title={`${session?.user?.email || 'Usuario'} · Siglas: ${gestorIniciales} · ${rtStatus === 'conectado' ? 'En vivo' : 'Reconectando'}`}
                >
                  <span>{gestorIniciales}</span>
                  <span className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-royal ${rtStatus === 'conectado' ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                </div>
              </>
            )}
          </div>
        </aside>
      </div>

      {/* ── ÁREA DE CONTENIDO PRINCIPAL (AZUL REY · MIST / PAPER) ── */}
      <div className="flex-1 flex flex-col h-screen overflow-hidden min-w-0">

        {/* ── CONTENIDO DINÁMICO SEGÚN PESTAÑA SELECCIONADA ── */}
        <main className="flex-1 overflow-y-auto overflow-x-auto p-4 md:p-6 space-y-4">
          {/* Viñeta Temporal Global de WhatsApp (Sobria Azul Rey) */}
          {chatVinetaGlobal && (
            <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    chatVinetaGlobal.tipo === 'sin_respuesta' ? 'bg-rose-dot' : 'bg-amber-dot'
                  }`}
                />
                <div className="text-xs leading-snug text-navy dark:text-slate-100">
                  <span className="font-semibold">{chatVinetaGlobal.texto}</span>
                  {chatVinetaGlobal.phone && (
                    <span className="ml-2 font-mono text-[11px] text-slate-muted dark:text-slate-400">
                      +{chatVinetaGlobal.phone}
                      {chatVinetaGlobal.pedido ? ` · #${chatVinetaGlobal.pedido}` : ''}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (chatVinetaGlobal.phone) {
                      const found = allPedidos.find(
                        (p) => (p.telefono || '').replace(/[+ \-()]/g, '') === chatVinetaGlobal.phone
                      );
                      if (found) setSelectedPedido(found);
                    }
                    setActiveTab('chat');
                    setChatVinetaGlobal(null);
                  }}
                  className="px-3 py-1 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition cursor-pointer"
                >
                  Ir al Chat
                </button>
                <button
                  type="button"
                  onClick={() => setChatVinetaGlobal(null)}
                  className="p-1 rounded-lg text-slate-muted hover:text-navy dark:hover:text-white hover:bg-mist dark:hover:bg-slate-800 transition cursor-pointer"
                  title="Cerrar aviso (el chat quedará marcado como Chat a la espera)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Banner Global de Cambios Sin Revisar (Sobrio en 1 sola línea) */}
          {cambiosNoLeidos.length > 0 && !cambiosBannerMinimizado && activeTab !== 'chat' && (
            <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 border-l-4 border-l-amber-dot px-4 py-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <span className="w-2 h-2 rounded-full bg-amber-dot shrink-0" />
                <span className="text-xs font-semibold text-navy dark:text-white whitespace-nowrap">
                  {cambiosNoLeidos.length} {cambiosNoLeidos.length === 1 ? 'cambio' : 'cambios'} Excel sin revisar
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleAbrirModalCambios}
                  className="px-2.5 py-1 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition cursor-pointer"
                >
                  Ver ({cambiosNoLeidos.length})
                </button>
                <button
                  type="button"
                  onClick={handleMarcarTodosCambiosVistos}
                  className="px-2.5 py-1 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium flex items-center gap-1 transition cursor-pointer"
                  title="Marcar todos los cambios actuales como revisados"
                >
                  <CheckCheck className="w-3.5 h-3.5 text-teal-dot" />
                  <span className="hidden sm:inline">Revisados</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCambiosBannerMinimizado(true)}
                  className="p-1 rounded-lg text-slate-muted hover:text-navy dark:hover:text-white hover:bg-mist dark:hover:bg-slate-800 transition cursor-pointer"
                  title="Ocultar aviso temporalmente"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          
          {/* VISTA 1: OVERVIEW · PANEL DE CONTROL (AZUL REY) */}
          {activeTab === 'dashboard' && (
            <div className="space-y-4">
              
              {/* Top Header */}
              <header className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight">
                      Overview · Estadísticas del Proyecto
                    </h1>
                    <span className="px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 text-xs font-semibold">
                      CLIENTE_A &amp; CLIENTE_B FTL
                    </span>
                  </div>
                  <p className="text-sm text-slate-muted dark:text-slate-400 tabular-nums mt-0.5">
                    {dashboardStats.total.toLocaleString()} pedidos analizados · {dashboardStats.en_seguimiento.toLocaleString()} en seguimiento · {dashboardStats.pendientes.toLocaleString()} sin seguimiento · {dashboardStats.finalizados.toLocaleString()} entregados
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Export Dropdown (Azul Rey) */}
                  <details className="relative">
                    <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
                      <Download className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
                      <span>Exportar consolidados</span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-muted" />
                    </summary>
                    <div className="absolute right-0 mt-1.5 w-60 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-lg py-1 z-20">
                      <button
                        type="button"
                        onClick={() => exportConsolidadoCLIENTE_A(filteredDashboardPedidos)}
                        className="w-full px-3 py-2 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                      >
                        <span>Consolidado CLIENTE_A</span>
                        <span className="font-mono text-[11px] text-slate-muted tabular-nums">{dashboardStats.cliente_a}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => exportConsolidadoCLIENTE_B(filteredDashboardPedidos)}
                        className="w-full px-3 py-2 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                      >
                        <span>Consolidado CLIENTE_B</span>
                        <span className="font-mono text-[11px] text-slate-muted tabular-nums">{dashboardStats.cliente_b}</span>
                      </button>
                      <div className="my-1 border-t border-slate-border dark:border-slate-800" />
                      <button
                        type="button"
                        onClick={() => exportOrdersToCSV(filteredDashboardPedidos, 'consolidado_general')}
                        className="w-full px-3 py-2 text-left text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                      >
                        <span>Exportar Todo (CSV)</span>
                        <span className="font-mono text-[11px] tabular-nums">{filteredDashboardPedidos.length}</span>
                      </button>
                    </div>
                  </details>

                  <button
                    type="button"
                    onClick={() => setShowUploadExcelModal(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition-colors whitespace-nowrap shadow-sm cursor-pointer"
                    title="Cargar y procesar directamente Excel de Zona u hoja FTL"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Cargar Excel / Consolidado</span>
                  </button>
                </div>
              </header>

              {/* Filter Bar */}
              <section aria-label="Filtros del panel" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                <div role="tablist" aria-label="Periodo" className="inline-flex p-0.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 flex-wrap">
                  {[
                    { key: 'HOY', label: 'Hoy', title: 'Pedidos de la jornada actual de trabajo' },
                    { key: 'MANANA', label: 'Mañana', title: `Pedidos de la jornada de mañana (${fechaManana})` },
                    { key: 'AYER', label: 'Ayer', title: `Pedidos de la jornada de ayer (${fechaAyer})` },
                    { key: 'ESTA_SEMANA', label: 'Semana', title: 'Pedidos de los últimos 7 días' },
                    { key: 'ESTE_MES', label: 'Mes', title: 'Pedidos del mes operativo en curso' },
                    { key: 'TODAS', label: 'Todo', title: 'Histórico total sin filtro de fecha' },
                  ].map((tab) => {
                    const active = filterFechaTipo === tab.key || (tab.key === 'MANANA' && filterFechaTipo === 'MAÑANA');
                    return (
                      <button
                        key={tab.key}
                        role="tab"
                        aria-selected={active}
                        type="button"
                        onClick={() => setFilterFechaTipo(tab.key)}
                        title={tab.title}
                        className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                          active
                            ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                            : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Zona"
                    value={filterZona}
                    onChange={(e) => setFilterZona(e.target.value)}
                    className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                  >
                    <option value="TODAS">Zona: Todas</option>
                    <option value="CENTRO">Centro</option>
                    <option value="SUR">Sur</option>
                    <option value="NORTE">Norte</option>
                    <option value="OESTE">Oeste</option>
                  </select>

                  <select
                    aria-label="Cliente"
                    value={filterCliente}
                    onChange={(e) => setFilterCliente(e.target.value)}
                    className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                  >
                    <option value="TODOS">Cliente: Todos</option>
                    <option value="CLIENTE_A">CLIENTE_A</option>
                    <option value="CLIENTE_B">CLIENTE_B</option>
                  </select>

                  <select
                    aria-label="Estado"
                    value={filterEstado}
                    onChange={(e) => setFilterEstado(e.target.value)}
                    className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                  >
                    <option value="TODOS">Estado: Todos</option>
                    <option value="PENDIENTE">Pendientes</option>
                    <option value="TRANSITO">En ruta</option>
                    <option value="FINALIZADO">Finalizados</option>
                    <option value="INCIDENCIA">Incidencias</option>
                  </select>

                  {(filterFechaTipo !== 'HOY' || filterZona !== 'TODAS' || filterCliente !== 'TODOS' || filterEstado !== 'TODOS') && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterFechaTipo('HOY');
                        setFilterZona('TODAS');
                        setFilterCliente('TODOS');
                        setFilterEstado('TODOS');
                      }}
                      className="px-2.5 py-1 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Limpiar
                    </button>
                  )}
                </div>
              </section>

              {/* Panel 100% Estadístico Estándar de Industria FTL (Proyecto CLIENTE_A & CLIENTE_B) */}
              <EstadisticasProyectoOverview
                pedidosFiltrados={filteredDashboardPedidos}
                allPedidos={allPedidos}
                onOpenIncidencias={() => setActiveTab('alertas')}
              />
            </div>
          )}

          {/* VISTA 2: PEDIDOS DEL DÍA (HOY - SOLO SIN ASIGNAR) */}
          {activeTab === 'hoy' && (
            <div className="space-y-4">
              <SeguimientoExcel 
                pedidos={allPedidosSinAsignar} 
                modoVista="hoy_sin_asignar"
                fechaOperativaHoyProp={fechaOperativaHoy}
                filterFechaModoProp={null}
                fechaEspecificaProp={null}
                onFilterFechaChange={null}
                onSelectPedido={(p) => {
                  seleccionarPedidoConProteccion(p, { abrirDrawer: true, motivo: 'abrir este pedido en el panel' });
                }} 
                role={role} 
                session={session}
                isDark={isDarkMode}
                onRefresh={fetchAllOrders}
                onSolicitarAlbaran={handleSolicitarAlbaran}
                onOpenWhatsApp={(p) => {
                  setSelectedPedido(p);
                  setWhatsappModalOpen(true);
                }}
                onQuickAction={handleQuickAction}
                onLogAction={handleLogCustomAction}
                transportistasAjenos={transportistasAjenos}
                onFilteredCountChange={handleHoyFilteredCount}
                cambiosNoLeidosPorPedido={mapaCambiosNoLeidos}
                pedidosModificadosPorPedido={mapaPedidosModificados}
                onMarcarCambioVisto={handleMarcarCambioPedidoVisto}
                gestorIniciales={gestorIniciales}
              />
            </div>
          )}

          {/* VISTA 3: SEGUIMIENTO (ÚNICAMENTE CON SEGUIMIENTO ACTIVO) */}
          {activeTab === 'seguimiento' && (
            <div className="space-y-4">
              <SeguimientoExcel 
                pedidos={pedidosConSeguimientoActivo} 
                modoVista="seguimiento_activo"
                fechaOperativaHoyProp={fechaOperativaHoy}
                filterFechaModoProp={null}
                fechaEspecificaProp={null}
                onFilterFechaChange={null}
                onSelectPedido={(p) => {
                  seleccionarPedidoConProteccion(p, { abrirDrawer: true, motivo: 'abrir este pedido en el panel' });
                }} 
                role={role} 
                session={session}
                isDark={isDarkMode}
                onRefresh={fetchAllOrders}
                onSolicitarAlbaran={handleSolicitarAlbaran}
                onOpenWhatsApp={(p) => {
                  setSelectedPedido(p);
                  setWhatsappModalOpen(true);
                }}
                onQuickAction={handleQuickAction}
                onLogAction={handleLogCustomAction}
                transportistasAjenos={transportistasAjenos}
                onFilteredCountChange={handleSeguimientoFilteredCount}
                cambiosNoLeidosPorPedido={mapaCambiosNoLeidos}
                pedidosModificadosPorPedido={mapaPedidosModificados}
                onMarcarCambioVisto={handleMarcarCambioPedidoVisto}
                gestorIniciales={gestorIniciales}
              />
            </div>
          )}

          {/* VISTA 4: MAPA INTERACTIVO */}
          {activeTab === 'mapa' && (
            <div className="w-full">
              <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-indigo-500" /> Cargando Mapa de Tráfico...</div>}>
                <MapaTrafico 
                  pedidos={allPedidos.length > 0 ? allPedidos : results} 
                  onSelectPedido={(p) => {
                    setSelectedPedido(p);
                    setActiveTab('buscador');
                  }}
                  isDark={isDarkMode}
                  initialFocusPedido={mapFocusPedido}
                  onClearFocus={() => setMapFocusPedido(null)}
                />
              </Suspense>
            </div>
          )}

          {/* VISTA 5: HISTÓRICO DE PEDIDOS FINALIZADOS */}
          {activeTab === 'finalizados' && (
            <div className="space-y-4">
              <SeguimientoExcel 
                pedidos={pedidosFinalizados} 
                modoVista="finalizados"
                fechaOperativaHoyProp={fechaOperativaHoy}
                filterFechaModoProp={null}
                fechaEspecificaProp={null}
                onFilterFechaChange={null}
                onSelectPedido={(p) => {
                  setSelectedPedido(p);
                  setActiveTab('buscador');
                }} 
                role={role} 
                session={session}
                isDark={isDarkMode}
                onRefresh={fetchAllOrders}
                onSolicitarAlbaran={handleSolicitarAlbaran}
                onOpenWhatsApp={(p) => {
                  setSelectedPedido(p);
                  setWhatsappModalOpen(true);
                }}
                onQuickAction={handleQuickAction}
                onLogAction={handleLogCustomAction}
                onOpenFullMap={(pedido) => {
                  setMapFocusPedido(pedido);
                  setActiveTab('mapa');
                }}
                transportistasAjenos={transportistasAjenos}
                onFilteredCountChange={handleFinalizadosFilteredCount}
                cambiosNoLeidosPorPedido={mapaCambiosNoLeidos}
                pedidosModificadosPorPedido={mapaPedidosModificados}
                onMarcarCambioVisto={handleMarcarCambioPedidoVisto}
                gestorIniciales={gestorIniciales}
              />
            </div>
          )}

          {/* VISTA 6: ALERTAS / FALTANTES (AZUL REY) */}
          {activeTab === 'alertas' && (() => {
            const clientesAlertas = Array.from(new Set(alertOrders.map(p => (p.cliente || 'CLIENTE_A').trim()).filter(Boolean))).sort();
            const qAlert = alertasBusqueda.trim().toLowerCase();
            const alertasFiltradas = alertOrders.filter((p) => {
              const mat = p.remolque || p.matricula_tms;
              const tel = p.telefono && p.telefono.toLowerCase() !== 'sin teléfono' && p.telefono.toLowerCase() !== 'sin datos' ? p.telefono : null;
              const tieneRevisar = Boolean((p.alerta && p.alerta !== 'CERRADO' && !p.alerta.startsWith('Faltan')) || p.alerta2);
              if (alertasTabFiltro === 'SIN_MATRICULA' && mat) return false;
              if (alertasTabFiltro === 'SIN_TELEFONO' && tel) return false;
              if (alertasTabFiltro === 'REVISAR' && !tieneRevisar) return false;
              if (alertasClienteFiltro !== 'TODOS' && (p.cliente || 'CLIENTE_A').trim() !== alertasClienteFiltro) return false;
              if (qAlert) {
                const hay = [p.pedido, p.referencia, p.nombre_destino, p.lugar_destino, p.cliente, p.ajeno]
                  .filter(Boolean)
                  .join(' ')
                  .toLowerCase();
                if (!hay.includes(qAlert)) return false;
              }
              return true;
            });

            return (
              <div className="space-y-4">
                {/* Top Header */}
                <header className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0">
                    <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight tabular-nums">
                      Alertas / Faltantes · {alertOrders.length.toLocaleString()}
                    </h1>
                    <p className="text-sm text-slate-muted dark:text-slate-400">
                      Pedidos activos pendientes de matrícula o teléfono de chofer para sincronizar con TMS.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input 
                      type="file" 
                      ref={fileInputRef} 
                      onChange={handleSubirPlantillaRellenada} 
                      acliente_at=".xlsx, .xls, .csv" 
                      className="hidden" 
                    />

                    <button 
                      onClick={handleExportarPlantillaFaltantes}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-sm font-semibold text-navy dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer transition"
                      title="Descargar Excel estructurado para enviar a Tráfico y rellenar matrículas/teléfonos"
                    >
                      <Download className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
                      <span>Plantilla ({alertOrders.length})</span>
                    </button>

                    <button 
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingFaltantes}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-sm font-semibold transition-colors whitespace-nowrap shadow-sm cursor-pointer disabled:opacity-60"
                      title="Subir el Excel completado por Tráfico para actualizar las matrículas y teléfonos en 1 clic"
                    >
                      {uploadingFaltantes ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Sincronizando...</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          <span>Subir Excel Rellenado</span>
                        </>
                      )}
                    </button>

                    <button 
                      onClick={fetchAlerts}
                      className="p-2 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                      title="Recargar lista"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  </div>
                </header>

                {/* Filter Bar */}
                <section aria-label="Filtros de faltantes" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div role="tablist" aria-label="Tipo de dato faltante" className="inline-flex p-0.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800">
                      {[
                        { key: 'TODOS', label: `Todos (${alertOrders.length})` },
                        { key: 'SIN_MATRICULA', label: 'Sin matrícula' },
                        { key: 'SIN_TELEFONO', label: 'Sin teléfono' },
                        { key: 'REVISAR', label: 'Revisar' },
                      ].map((t) => (
                        <button
                          key={t.key}
                          role="tab"
                          aria-selected={alertasTabFiltro === t.key}
                          type="button"
                          onClick={() => setAlertasTabFiltro(t.key)}
                          className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer tabular-nums ${
                            alertasTabFiltro === t.key
                              ? 'bg-paper dark:bg-slate-800 text-indigo-brand dark:text-blue-300 font-semibold shadow-sm'
                              : 'text-slate-muted dark:text-slate-400 font-medium hover:text-navy dark:hover:text-white'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>

                    {alertasSearchOpen || alertasBusqueda ? (
                      <label className="relative flex items-center w-64 transition-all duration-200">
                        <Search className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400 absolute left-2.5 pointer-events-none" />
                        <input
                          ref={alertasSearchRef}
                          type="text"
                          value={alertasBusqueda}
                          onChange={(e) => setAlertasBusqueda(e.target.value)}
                          onBlur={() => {
                            if (!alertasBusqueda.trim()) setAlertasSearchOpen(false);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setAlertasBusqueda('');
                              setAlertasSearchOpen(false);
                            }
                          }}
                          placeholder="Filtrar en Alertas..."
                          className="w-full pl-8 pr-24 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-indigo-brand/70 dark:border-blue-500 text-xs text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                        />
                        <span className="absolute right-7 px-1.5 py-0.5 rounded bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[10px] font-semibold text-slate-muted dark:text-slate-300 pointer-events-none">
                          Esta vista
                        </span>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setAlertasBusqueda('');
                            setAlertasSearchOpen(false);
                          }}
                          className="absolute right-2 text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                          title="Cerrar buscador"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </label>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setAlertasSearchOpen(true);
                          setTimeout(() => alertasSearchRef.current?.focus(), 20);
                        }}
                        aria-label="Buscar solo en Alertas / Faltantes"
                        title="Buscar solo en Alertas / Faltantes (vista actual)"
                        className="w-8 h-8 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-slate-muted hover:text-indigo-brand dark:hover:text-blue-400 hover:border-indigo-brand/60 flex items-center justify-center transition cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Cliente"
                      value={alertasClienteFiltro}
                      onChange={(e) => setAlertasClienteFiltro(e.target.value)}
                      className="pl-2.5 pr-7 py-1 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                    >
                      <option value="TODOS">Cliente: Todos</option>
                      {clientesAlertas.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    {(alertasTabFiltro !== 'TODOS' || alertasBusqueda || alertasClienteFiltro !== 'TODOS') && (
                      <button
                        type="button"
                        onClick={() => {
                          setAlertasTabFiltro('TODOS');
                          setAlertasBusqueda('');
                          setAlertasClienteFiltro('TODOS');
                        }}
                        className="text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline px-1.5 cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </section>

                {/* Mensaje de Feedback al Subir Archivo */}
                {uploadFeedback && (
                  <div className={`px-4 py-3 rounded-xl text-xs font-semibold flex items-center justify-between border ${
                    uploadFeedback.type === 'success' 
                      ? 'bg-paper dark:bg-slate-900 text-teal-dot dark:text-emerald-300 border-slate-border dark:border-emerald-800 border-l-4 border-l-teal-dot'
                      : 'bg-paper dark:bg-slate-900 text-rose-ink dark:text-rose-300 border-slate-border dark:border-rose-800 border-l-4 border-l-rose-dot'
                  }`}>
                    <div className="flex items-center gap-2">
                      {uploadFeedback.type === 'success' ? (
                        <CheckCircle className="w-4 h-4 text-teal-dot dark:text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-rose-dot dark:text-rose-400 shrink-0" />
                      )}
                      <span>{uploadFeedback.msg}</span>
                    </div>
                    <button 
                      onClick={() => setUploadFeedback(null)}
                      className="text-slate-muted hover:text-navy dark:hover:text-white p-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Flat Table Card */}
                <section aria-label="Bolsa de pedidos con datos faltantes" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 overflow-hidden">
                  <div className="px-4 py-2.5 bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-dot" />
                      <h2 className="font-display font-bold text-sm text-navy dark:text-white">Bolsa de Pedidos con Datos Faltantes</h2>
                    </div>
                    <span className="text-xs font-semibold text-slate-muted dark:text-slate-400 tabular-nums">
                      Mostrando {Math.min(alertasFiltradas.length, 150)} de {alertasFiltradas.length.toLocaleString()}
                    </span>
                  </div>

                  <div className="overflow-x-auto max-h-[calc(100vh-300px)] overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-paper dark:bg-slate-900 text-slate-muted dark:text-slate-400 font-semibold border-b border-slate-border dark:border-slate-800 sticky top-0 z-10 select-none text-[11px] uppercase tracking-wider">
                        <tr>
                          <th className="px-4 py-2.5 whitespace-nowrap">Pedido</th>
                          <th className="px-4 py-2.5 whitespace-nowrap">Lugar de descarga</th>
                          <th className="px-4 py-2.5 whitespace-nowrap">Cita / Ventana</th>
                          <th className="px-4 py-2.5 whitespace-nowrap">Transporte y faltantes</th>
                          <th className="px-4 py-2.5 text-right whitespace-nowrap">Alerta y acción</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-border dark:divide-slate-800/70">
                        {alertasFiltradas.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="p-10 text-center text-slate-muted">
                              <CheckCircle className="w-8 h-8 mx-auto text-teal-dot mb-2" />
                              <p className="font-semibold text-navy dark:text-slate-200">¡Todos los pedidos tienen sus datos completos!</p>
                              <p className="text-xs text-slate-muted mt-0.5">No hay viajes activos que coincidan con los filtros seleccionados.</p>
                            </td>
                          </tr>
                        ) : (
                          alertasFiltradas.slice(0, 150).map((p, idx) => {
                            const mat = p.remolque || p.matricula_tms;
                            const tel = p.telefono && p.telefono.toLowerCase() !== 'sin teléfono' && p.telefono.toLowerCase() !== 'sin datos' ? p.telefono : null;
                            const faltan = [];
                            if (!mat) faltan.push('matrícula');
                            if (!tel) faltan.push('teléfono');
                            const esRevisar = Boolean((p.alerta && p.alerta !== 'CERRADO' && !p.alerta.startsWith('Faltan')) || p.alerta2);
                            const textoAlerta = (p.alerta && p.alerta !== 'CERRADO' && !p.alerta.startsWith('Faltan'))
                              ? p.alerta
                              : (p.alerta2 ? 'Revisar' : 'Pendiente');

                            return (
                              <tr key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)} className="hover:bg-mist/60 dark:hover:bg-slate-800/40 transition">
                                <td className="px-4 py-2.5 align-middle">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedPedido(p);
                                      setActiveTab('buscador');
                                    }}
                                    className="font-mono text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline tabular-nums cursor-pointer"
                                  >
                                    #{p.pedido}
                                  </button>
                                  {p.referencia && (
                                    <span className="block text-[11px] text-slate-muted font-mono">
                                      Ref: {p.referencia}
                                    </span>
                                  )}
                                </td>

                                <td className="px-4 py-2.5 max-w-[260px]">
                                  <span className="text-sm font-semibold text-navy dark:text-white block truncate">
                                    {p.lugar_destino || p.nombre_destino || p.cliente || 'Sin destino'}
                                  </span>
                                  <span className="text-xs text-slate-muted dark:text-slate-400 block truncate">
                                    {p.nombre_destino || p.cliente || 'Sin destino asignado'}
                                  </span>
                                </td>

                                <td className="px-4 py-2.5 whitespace-nowrap">
                                  <span className="font-mono text-xs font-semibold text-navy dark:text-slate-200 block tabular-nums">
                                    {p.periodo_descarga_tms || p.ventana_descarga_texto || '—'}
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-muted tabular-nums">
                                    {p.fecha_descarga_tms || p.fecha_base || '—'}
                                  </span>
                                </td>

                                <td className="px-4 py-2.5">
                                  <span className="text-xs font-medium text-navy dark:text-slate-200 block">
                                    {p.ajeno || p.cargador || 'Sin Flota'}
                                    {mat ? ` · ${mat}` : ''}
                                  </span>
                                  {faltan.length > 0 ? (
                                    <span className="text-[11px] text-rose-ink dark:text-rose-400 font-medium block">
                                      Falta {faltan.join(' · ')}
                                    </span>
                                  ) : tel ? (
                                    <span className="font-mono text-[11px] text-teal-dot dark:text-emerald-400 font-medium block">
                                      {tel}
                                    </span>
                                  ) : null}
                                </td>

                                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center justify-end gap-2">
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 text-xs font-medium">
                                      <span className={`w-1.5 h-1.5 rounded-full ${esRevisar ? 'bg-amber-dot' : 'bg-rose-dot'}`} />
                                      <span>{textoAlerta}</span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedPedido(p);
                                        setActiveTab('buscador');
                                      }}
                                      className="px-2.5 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-700 transition cursor-pointer"
                                    >
                                      Ver / Rellenar
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            );
          })()}

          {/* VISTA 7: CHAT CONDUCTORES */}
          {activeTab === 'chat' && (
            <div className="w-full h-[calc(100vh-3.5rem)] min-h-[560px]">
              <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-indigo-500" /> Cargando Chat Conductores...</div>}>
                <ChatConductores 
                  session={session} 
                  role={role} 
                  selectedPedidoInitial={selectedPedido}
                  pendingChatPhone={pendingChatPhone}
                  onConsumePendingChatPhone={() => setPendingChatPhone(null)}
                  allPedidos={allPedidos}
                  onRefreshPedidos={fetchAllOrders}
                  isDark={isDarkMode}
                  gestorIniciales={gestorIniciales}
                  onWaitingCountChange={setChatWaitingStats}
                  globalBotState={globalBotState}
                  onToggleGlobalBot={handleToggleGlobalBot}
                  onSelectPedido={(p) => {
                    setSelectedPedido(p);
                    setActiveTab('buscador');
                  }} 
                />
              </Suspense>
            </div>
          )}

          {/* VISTA 8: ADMINISTRACIÓN (ADMIN ONLY) */}
          {activeTab === 'admin' && (
            <div className="w-full">
              <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-purple-500" /> Cargando Panel de Administración...</div>}>
                <PanelAdmin 
                  session={session} 
                  role={role} 
                  pedidos={allPedidos} 
                  fechaOperativaHoyProp={fechaOperativaHoy} 
                  onRefresh={fetchAllOrders}
                />
              </Suspense>
            </div>
          )}

          {/* VISTA 8b: CONSOLIDADO ACTUAL E HISTÓRICO */}
          {activeTab === 'consolidado' && (
            <div className="w-full">
              <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-emerald-500" /> Cargando Reportes de Gestión...</div>}>
                <PanelConsolidado
                  session={session}
                  role={role}
                  allPedidos={allPedidos}
                  jefesTrafico={jefesTrafico}
                  transportistasAjenos={transportistasAjenos}
                  gestorIniciales={gestorIniciales}
                  onSelectPedido={(pedidoNum) => {
                    const found = allPedidos.find((p) => String(p.pedido) === String(pedidoNum));
                    if (found) {
                      setSelectedPedido(found);
                      setActiveTab('buscador');
                    }
                  }}
                />
              </Suspense>
            </div>
          )}

          {/* VISTA 9: FICHA COMPLETA DEL PEDIDO (AZUL REY) */}
          {activeTab === 'buscador' && (
            <FichaDetalladaPedido
              selectedPedido={selectedPedido}
              setSelectedPedido={setSelectedPedido}
              setActiveTab={setActiveTab}
              query={query}
              results={results}
              allPedidos={allPedidos}
              session={session}
              role={role}
              isDarkMode={isDarkMode}
              fechaOperativaHoy={fechaOperativaHoy}
              gestorIniciales={gestorIniciales}
              setGestorIniciales={setGestorIniciales}
              jefesTrafico={jefesTrafico}
              transportistasAjenos={transportistasAjenos}
              pedidosConPrimerWhatsApp={pedidosConPrimerWhatsApp}
              cambiosRefreshKey={cambiosRefreshKey}
              gobernanzaPedido={gobernanzaPedido}
              resolviendoConflictoCampo={resolviendoConflictoCampo}
              uploadingAlbaran={uploadingAlbaran}
              fileInputRefAlbaran={fileInputRefAlbaran}
              copiadoFeedback={copiadoFeedback}
              sugiriendoObsIA={sugiriendoObsIA}
              setSugiriendoObsIA={setSugiriendoObsIA}
              categoriaChipSeleccionada={categoriaChipSeleccionada}
              setCategoriaChipSeleccionada={setCategoriaChipSeleccionada}
              nuevaObservacion={nuevaObservacion}
              setNuevaObservacion={setNuevaObservacion}
              guardandoObservacion={guardandoObservacion}
              ESTADOS_RAPIDOS={ESTADOS_RAPIDOS}
              CATEGORIAS_OBSERVACIONES={CATEGORIAS_OBSERVACIONES}
              CHIPS_OBSERVACIONES={CHIPS_OBSERVACIONES}
              claveEstadoActual={claveEstadoActual}
              limpiarEmojis={limpiarEmojis}
              extraerEntradasObservaciones={extraerEntradasObservaciones}
              formatearObservacionTMS={formatearObservacionTMS}
              authFetch={authFetch}
              fetchAllOrders={fetchAllOrders}
              setLiveToast={setLiveToast}
              setMapFocusPedido={setMapFocusPedido}
              setWhatsappModalOpen={setWhatsappModalOpen}
              setModalEditarPedidoOpen={setModalEditarPedidoOpen}
              setPedidoAprobarAlbaran={setPedidoAprobarAlbaran}
              setModalAprobarAlbaranOpen={setModalAprobarAlbaranOpen}
              handleLlamarTelefoniaFicha={handleLlamarTelefoniaFicha}
              handleAbrirModalAjeno={handleAbrirModalAjeno}
              handleLiberarPedidoFicha={handleLiberarPedidoFicha}
              handleTomarPedidoFicha={handleTomarPedidoFicha}
              handleCambiarEstadoRapido={handleCambiarEstadoRapido}
              handleToggleContrasteDescargaFicha={handleToggleContrasteDescargaFicha}
              handleConfirmarCargaFicha={handleConfirmarCargaFicha}
              handleResolverConflictoZona={handleResolverConflictoZona}
              handleUploadAlbaran={handleUploadAlbaran}
              handleSolicitarAlbaran={handleSolicitarAlbaran}
              handleCopiarParaTMS={handleCopiarParaTMS}
              handleCopiarFilaExcel={handleCopiarFilaExcel}
              handleGuardarObservacion={handleGuardarObservacion}
              handleGuardarYCopiarTMS={handleGuardarYCopiarTMS}
              onChildDirtyChange={handleFichaChildDirtyChange}
              onSelectPedidoSafe={seleccionarPedidoConProteccion}
            />
          )}

        </main>
      </div>

      {/* Panel Desplegable de Ficha Detallada sobre "Pedidos del día" y "Seguimiento" (z-40, debajo de modales z-50) */}
      <FichaDrawer
        isOpen={fichaDrawerOpen && (activeTab === 'hoy' || activeTab === 'seguimiento')}
        onRequestClose={cerrarFichaDrawerConProteccion}
        hasUnsavedDraft={Boolean(nuevaObservacion.trim() || Object.values(fichaChildDirtyMap).some(Boolean))}
        fichaProps={{
          selectedPedido,
          setSelectedPedido,
          setActiveTab,
          query,
          results,
          allPedidos,
          session,
          role,
          isDarkMode,
          fechaOperativaHoy,
          gestorIniciales,
          setGestorIniciales,
          jefesTrafico,
          transportistasAjenos,
          pedidosConPrimerWhatsApp,
          cambiosRefreshKey,
          gobernanzaPedido,
          resolviendoConflictoCampo,
          uploadingAlbaran,
          fileInputRefAlbaran,
          copiadoFeedback,
          sugiriendoObsIA,
          setSugiriendoObsIA,
          categoriaChipSeleccionada,
          setCategoriaChipSeleccionada,
          nuevaObservacion,
          setNuevaObservacion,
          guardandoObservacion,
          ESTADOS_RAPIDOS,
          CATEGORIAS_OBSERVACIONES,
          CHIPS_OBSERVACIONES,
          claveEstadoActual,
          limpiarEmojis,
          extraerEntradasObservaciones,
          formatearObservacionTMS,
          authFetch,
          fetchAllOrders,
          setLiveToast,
          setMapFocusPedido,
          setWhatsappModalOpen,
          setModalEditarPedidoOpen,
          setPedidoAprobarAlbaran,
          setModalAprobarAlbaranOpen,
          handleLlamarTelefoniaFicha,
          handleAbrirModalAjeno,
          handleLiberarPedidoFicha,
          handleTomarPedidoFicha,
          handleCambiarEstadoRapido,
          handleToggleContrasteDescargaFicha,
          handleConfirmarCargaFicha,
          handleResolverConflictoZona,
          handleUploadAlbaran,
          handleSolicitarAlbaran,
          handleCopiarParaTMS,
          handleCopiarFilaExcel,
          handleGuardarObservacion,
          handleGuardarYCopiarTMS,
          onChildDirtyChange: handleFichaChildDirtyChange,
          onSelectPedidoSafe: seleccionarPedidoConProteccion,
        }}
      />

      {/* Modal de Asistente WhatsApp */}
      <WhatsAppModal 
        isOpen={whatsappModalOpen}
        onClose={() => setWhatsappModalOpen(false)}
        pedido={selectedPedido}
        onLogAction={handleLogCustomAction}
        transportistasAjenos={transportistasAjenos}
        token={session?.access_token || ''}
        gestorIniciales={gestorIniciales}
      />

      {/* Modal de Edición Manual Integral de Pedido */}
      <ModalEditarPedido
        isOpen={modalEditarPedidoOpen}
        onClose={() => setModalEditarPedidoOpen(false)}
        pedido={selectedPedido}
        onSave={handleGuardarEdicionPedido}
        isDark={isDarkMode}
        transportistasAjenos={transportistasAjenos}
        onAjenoCreated={(nuevo) => setTransportistasAjenos(prev => [nuevo, ...(prev || [])])}
        token={session?.access_token || ''}
      />

      {/* Modal Visor y Validación de Albarán (POD) */}
      <ModalAprobarAlbaran
        isOpen={modalAprobarAlbaranOpen}
        onClose={() => {
          setModalAprobarAlbaranOpen(false);
          setPedidoAprobarAlbaran(null);
        }}
        pedido={pedidoAprobarAlbaran || selectedPedido}
        pedidosPorValidar={pedidosPorValidarTotal.length > 0 ? pedidosPorValidarTotal : (pedidoAprobarAlbaran ? [pedidoAprobarAlbaran] : (selectedPedido ? [selectedPedido] : []))}
        onAprobar={handleAprobarAlbaranFicha}
        onRechazar={handleRechazarAlbaranFicha}
        accessToken={session?.access_token || ''}
        onSelectPedido={(nuevoPed) => {
          setPedidoAprobarAlbaran(nuevoPed);
          setSelectedPedido(nuevoPed);
        }}
      />

      {/* Modal de Carga Directa de Excel de Zona */}
      {showUploadExcelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs animate-in fade-in duration-200">
          <div 
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-4 bg-gradient-to-r from-emerald-600 to-teal-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-white/15 rounded-xl">
                  <FileSpreadsheet className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-base font-bold">Cargar Excel / Consolidado</h3>
                  <p className="text-xs text-emerald-100">Zonas, TMS o Consolidado Histórico (CONSOLIDADO_OPERATIVO)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setShowUploadExcelModal(false); setUploadExcelMsg(''); }}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleUploadExcelZona} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  Tipo de Archivo / Zona
                </label>
                <select
                  value={uploadExcelZona}
                  onChange={(e) => setUploadExcelZona(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="consolidado">📊 Consolidado (CONSOLIDADO_OPERATIVO / CLIENTE_B — Hoy y Nuevos)</option>
                  <option value="tms">🚚 TMS (Transportes-asignados.xlsx)</option>
                  <option value="Centro">Zona Centro (Z. CENTRO.xlsx)</option>
                  <option value="Sur">Zona Sur (ZONA SUR.xlsx)</option>
                  <option value="Norte">Zona Norte (Z. NORTE.xlsx)</option>
                  <option value="Levante">Zona Levante (ZONA LEVANTE.xlsx)</option>
                  <option value="Cataluña">Zona Cataluña (ZONA CATALUÑA.xlsx)</option>
                  <option value="Oeste">Oeste (OESTE.xlsx)</option>
                </select>
              </div>

              {uploadExcelZona === 'consolidado' && (
                <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70 space-y-2">
                  <label className="block text-[11px] font-bold text-indigo-900 dark:text-indigo-200">
                    ¿Qué hacer con pedidos que ya existen en la app?
                  </label>
                  <select
                    value={uploadConsolidadoModo}
                    onChange={(e) => setUploadConsolidadoModo(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 rounded-lg text-[11px] font-semibold text-slate-800 dark:text-slate-100"
                  >
                    <option value="solo_huecos">Seguro (recomendado): crear hoy y nuevos, rellenar vacíos e importar historial sin pisar datos actuales</option>
                    <option value="completo">Completo: crear nuevos y actualizar también los pedidos existentes con la última fila del Consolidado</option>
                  </select>
                  <button
                    type="button"
                    disabled={syncingConsolidado || uploadingExcel}
                    onClick={handleSyncConsolidadoServidor}
                    className="w-full px-3 py-2 rounded-lg text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center justify-center gap-1.5 shadow-2xs transition cursor-pointer"
                    title="Ejecuta la lectura inmediata del CONSOLIDADO_OPERATIVO ya sincronizado en el servidor"
                  >
                    {syncingConsolidado ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Sincronizando Consolidado del servidor...</span>
                      </>
                    ) : (
                      <span>⚡ Sincronizar Consolidado desde Carpeta del Servidor</span>
                    )}
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  Archivo ({uploadExcelZona === 'consolidado' ? '.xlsx / .xlsb / .xlsm / .csv' : '.xlsx / .xlsb / .xlsm'})
                </label>
                <div className="border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-4 text-center hover:border-emerald-500 transition bg-slate-50/50 dark:bg-slate-800/30">
                  <input
                    type="file"
                    id="excel-zona-file-input"
                    acliente_at=".xlsx,.xlsb,.xlsm,.xls,.csv"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files[0]) {
                        const f = e.target.files[0];
                        setUploadExcelFile(f);
                        setUploadExcelMsg('');
                        const up = f.name.toUpperCase();
                        if (up.includes('CONSOLIDADO') || up.includes('CONTRASTAC')) {
                          setUploadExcelZona('consolidado');
                        } else if (up.includes('TRANSPOR') || up.includes('ASIGNADO')) {
                          setUploadExcelZona('tms');
                        } else if (up.includes('NORTE')) {
                          setUploadExcelZona('Norte');
                        } else if (up.includes('SUR')) {
                          setUploadExcelZona('Sur');
                        } else if (up.includes('CENTRO')) {
                          setUploadExcelZona('Centro');
                        } else if (up.includes('LEVANTE')) {
                          setUploadExcelZona('Levante');
                        } else if (up.includes('CATALU')) {
                          setUploadExcelZona('Cataluña');
                        } else if (up.includes('OESTE')) {
                          setUploadExcelZona('Oeste');
                        }
                      }
                    }}
                  />
                  <label htmlFor="excel-zona-file-input" className="cursor-pointer flex flex-col items-center gap-2">
                    <FileSpreadsheet className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                      {uploadExcelFile ? uploadExcelFile.name : 'Haz clic o arrastra aquí tu archivo Excel'}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {uploadExcelZona === 'consolidado' ? 'Formatos soportados: .xlsx, .xlsb, .xlsm, .csv' : 'Formatos soportados: .xlsx, .xlsb, .xlsm'}
                    </span>
                  </label>
                </div>
              </div>

              {uploadExcelMsg && (
                <div className={`p-3 rounded-xl text-xs font-medium ${
                  uploadExcelMsg.includes('✅') 
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-amber-50 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200 border border-amber-200 dark:border-amber-800'
                }`}>
                  {uploadExcelMsg}
                </div>
              )}

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => { setShowUploadExcelModal(false); setUploadExcelMsg(''); }}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={uploadingExcel || !uploadExcelFile}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1.5 shadow-md shadow-emerald-600/20 transition cursor-pointer"
                >
                  {uploadingExcel ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Procesando...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>Ingestar en Plataforma</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal para Asignar / Editar Transportista Ajeno */}
      {/* Modal para Asignar / Editar Transportista Ajeno y Conductor */}
      {showAjenoModal && selectedPedido && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs animate-in fade-in duration-200">
          <div 
            className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-4 bg-gradient-to-r from-indigo-600 to-indigo-700 dark:from-indigo-800 dark:to-indigo-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-white/15 rounded-xl">
                  <Truck className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-base font-bold flex items-center gap-2">
                    <span>Asignar / Editar Transporte y Chofer</span>
                    <span className="text-xs bg-white/20 px-2 py-0.5 rounded-md font-mono">#{selectedPedido.pedido}</span>
                  </h3>
                  <p className="text-xs text-indigo-100 mt-0.5">
                    Diferencia con claridad la Empresa Colaboradora de la persona física al volante.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAjenoModal(false)}
                className="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleGuardarAjeno();
              }}
              className="p-6 space-y-4 overflow-y-auto"
            >
              {/* Sugerencias Rápidas de Empresas Frecuentes */}
              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2">
                  Transportistas Frecuentes (Clic para autocompletar empresa)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {DIRECTORIO_AJENOS.slice(0, 10).map((aj) => (
                    <button
                      key={aj.id}
                      type="button"
                      onClick={() => {
                        setAjenoInput(aj.nombreEmpresa);
                        if (aj.telefonoCentral || aj.telefonoFlota) {
                          setAjenoTelefonoEmpresaInput(aj.telefonoCentral || aj.telefonoFlota);
                        }
                      }}
                      className={`text-xs px-2.5 py-1 rounded-lg font-medium transition cursor-pointer border ${
                        ajenoInput.toLowerCase() === aj.nombreEmpresa.toLowerCase()
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:border-indigo-300'
                      }`}
                    >
                      {aj.nombreEmpresa}
                    </button>
                  ))}
                </div>
              </div>

              {/* BLOQUE 1: Empresa Transportista Ajena */}
              <div className="p-3.5 bg-slate-50 dark:bg-slate-950/60 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300">
                  <Building2 className="w-4 h-4 text-indigo-500" />
                  <span>EMPRESA TRANSPORTISTA EXTERNA (SUBCONTRATA)</span>
                </div>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Nombre Empresa <span className="text-rose-500">*</span>
                    </label>
                    <div className="relative">
                      <Truck className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={ajenoInput}
                        onChange={(e) => setAjenoInput(e.target.value)}
                        placeholder="Ej. Transportes Aurora, Logística Horizonte..."
                        className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Teléfono Central / Tráfico Empresa
                    </label>
                    <div className="relative">
                      <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="tel"
                        value={ajenoTelefonoEmpresaInput}
                        onChange={(e) => setAjenoTelefonoEmpresaInput(e.target.value)}
                        placeholder="Ej. 961 40 02 00 (Oficina / Tráfico)"
                        className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-mono font-semibold text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* BLOQUE 2: Conductor al Volante */}
              <div className="p-3.5 bg-indigo-50/40 dark:bg-indigo-950/20 rounded-xl border border-indigo-200/60 dark:border-indigo-800/40 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-indigo-950 dark:text-indigo-200">
                    <User className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span>CONDUCTOR / CHOFER AL VOLANTE</span>
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ajenoEsMismoConductor}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAjenoEsMismoConductor(checked);
                        if (checked && !ajenoChoferInput.trim() && ajenoInput.trim()) {
                          setAjenoChoferInput(ajenoInput.trim());
                        }
                      }}
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Autónomo / mismo titular</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Nombre del Conductor
                    </label>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={ajenoChoferInput}
                        onChange={(e) => setAjenoChoferInput(e.target.value)}
                        placeholder="Ej. Ángel Boluda, Carlos Sierra..."
                        className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Teléfono Móvil Conductor (Ruta / WhatsApp)
                    </label>
                    <div className="relative">
                      <Phone className="w-3.5 h-3.5 text-indigo-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="tel"
                        value={ajenoTelefonoChoferInput}
                        onChange={(e) => setAjenoTelefonoChoferInput(e.target.value)}
                        placeholder="Ej. 606 24 34 65"
                        className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-700 rounded-xl text-sm font-mono font-bold text-indigo-900 dark:text-indigo-200 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 shadow-2xs"
                      />
                    </div>
                  </div>
                </div>
                <CheckboxExcluirTelefono
                  phone={ajenoTelefonoChoferInput}
                  nombre={ajenoChoferInput || ajenoInput}
                  token={session?.access_token || ''}
                />
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  💡 Este móvil se usará para realizar llamadas de seguimiento en ruta y enviar mensajes por WhatsApp.
                </p>
              </div>

              {/* BLOQUE 3: Matrícula / Remolque Asignado */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Remolque / Matrícula Específica (Opcional)
                </label>
                <input
                  type="text"
                  value={ajenoRemolqueInput}
                  onChange={(e) => setAjenoRemolqueInput(e.target.value)}
                  placeholder="Ej. R-1234-BC o 9876-LMN"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 font-mono"
                />
              </div>

              {/* Modal Footer */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAjenoModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={guardandoAjeno || (!ajenoInput.trim() && !ajenoChoferInput.trim())}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center gap-1.5 shadow-md shadow-indigo-600/20 transition cursor-pointer"
                >
                  {guardandoAjeno ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Guardar y Actualizar</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Cambios Recientes en Excel / Datos (Azul Rey) */}
      {showCambiosModal && (() => {
        const listaModal =
          cambiosModalFiltro === 'no_leidos'
            ? cambiosNoLeidos
            : cambiosModalFiltro === 'ultimas_24h'
              ? cambiosUltimas24h
              : cambiosConEstado;

        return (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-navy/45 backdrop-blur-xs p-4 md:p-6">
          <div className="w-full max-w-3xl max-h-[85vh] rounded-2xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-border dark:border-slate-800 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400 flex items-center justify-center shrink-0 mt-0.5">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-lg text-navy dark:text-white leading-tight flex items-center gap-2">
                    <span>Registro Global de Cambios de Datos</span>
                    {cambiosNoLeidos.length > 0 && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-amber-950 text-amber-dot dark:text-amber-300 font-mono font-semibold tabular-nums">
                        {cambiosNoLeidos.length} sin revisar
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-slate-muted dark:text-slate-400 mt-0.5">
                    Ventana activa de 48h · Lo antiguo sale de esta bandeja, pero cada pedido conserva su historial.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={fetchCambiosRecientes}
                  disabled={loadingCambiosRecientes}
                  aria-label="Actualizar cambios"
                  className="p-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
                  title="Actualizar"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingCambiosRecientes ? 'animate-spin text-indigo-brand' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCambiosModal(false)}
                  aria-label="Cerrar modal"
                  className="p-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="px-6 py-3 bg-mist/60 dark:bg-slate-950/60 border-b border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div role="tablist" aria-label="Filtro de cambios" className="flex items-center gap-2 flex-wrap">
                <button
                  role="tab"
                  aria-selected={cambiosModalFiltro === 'no_leidos'}
                  type="button"
                  onClick={() => setCambiosModalFiltro('no_leidos')}
                  className={`px-3 py-1 rounded-lg text-xs transition cursor-pointer tabular-nums ${
                    cambiosModalFiltro === 'no_leidos'
                      ? 'bg-indigo-brand text-white font-semibold shadow-sm'
                      : 'bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 font-medium text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                  }`}
                >
                  Sin revisar ({cambiosNoLeidos.length})
                </button>
                <button
                  role="tab"
                  aria-selected={cambiosModalFiltro === 'ultimas_24h'}
                  type="button"
                  onClick={() => setCambiosModalFiltro('ultimas_24h')}
                  className={`px-3 py-1 rounded-lg text-xs transition cursor-pointer tabular-nums ${
                    cambiosModalFiltro === 'ultimas_24h'
                      ? 'bg-indigo-brand text-white font-semibold shadow-sm'
                      : 'bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 font-medium text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                  }`}
                >
                  Últimas 24h ({cambiosUltimas24h.length})
                </button>
                <button
                  role="tab"
                  aria-selected={cambiosModalFiltro === 'todos'}
                  type="button"
                  onClick={() => setCambiosModalFiltro('todos')}
                  className={`px-3 py-1 rounded-lg text-xs transition cursor-pointer tabular-nums ${
                    cambiosModalFiltro === 'todos'
                      ? 'bg-indigo-brand text-white font-semibold shadow-sm'
                      : 'bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 font-medium text-slate-muted dark:text-slate-400 hover:text-navy dark:hover:text-white'
                  }`}
                >
                  Activos 48h ({cambiosConEstado.length})
                </button>
              </div>
              <span className="text-xs text-slate-muted dark:text-slate-400 tabular-nums">
                Mostrando {listaModal.length} de {cambiosConEstado.length} cambios
              </span>
            </div>

            {/* Change Items List */}
            <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-3 bg-mist/30 dark:bg-slate-950/40">
              {loadingCambiosRecientes && cambiosRecientes.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-muted">Cargando registro de cambios...</div>
              ) : listaModal.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-muted">
                  {cambiosModalFiltro === 'no_leidos'
                    ? 'No tienes cambios pendientes de revisar. Usa "Últimas 24h" o "Activos 48h" para consultar el historial.'
                    : cambiosModalFiltro === 'ultimas_24h'
                      ? 'No se han registrado cambios de datos en las últimas 24 horas.'
                      : 'Todavía no hay cambios registrados. Cada modificación futura desde Zonas, TMS o App quedará guardada aquí.'}
                </div>
              ) : (
                listaModal.map((item, idx) => (
                  <div
                    key={item.pedido || item.id || idx}
                    className={`rounded-xl bg-paper dark:bg-slate-900 border p-4 flex items-center justify-between gap-4 transition hover:border-indigo-brand/40 ${
                      item.es_no_leido
                        ? 'border-slate-border dark:border-slate-700 border-l-4 border-l-amber-dot'
                        : 'border-slate-border dark:border-slate-800'
                    }`}
                  >
                    <div className="flex flex-col gap-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.es_no_leido && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-dot text-white uppercase tracking-wide">
                            Nuevo
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            handleMarcarCambioPedidoVisto(item.pedido, item.creado_en);
                            const found = allPedidos.find(p => String(p.pedido) === String(item.pedido));
                            const ok = abrirFichaDesdeAlertaRef.current?.(found || { pedido: item.pedido, zona: item.zona }, 'abrir el pedido desde cambios recientes');
                            if (ok !== false) setShowCambiosModal(false);
                          }}
                          className="font-mono text-xs font-bold text-indigo-brand dark:text-blue-400 hover:underline tabular-nums cursor-pointer"
                        >
                          #{item.pedido}
                        </button>
                        <span className="px-2 py-0.5 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[11px] font-medium text-navy dark:text-slate-200">
                          {item.origen_label}
                        </span>
                        {(item.total_eventos || 1) > 1 && (
                          <span className="px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-[11px] font-semibold text-indigo-brand dark:text-blue-300 tabular-nums">
                            {item.total_eventos} actualizaciones
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-navy dark:text-slate-200 leading-snug">
                        {item.autor && (
                          <span className="text-slate-muted dark:text-slate-400">por {item.autor} · </span>
                        )}
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <span className={`w-1.5 h-1.5 rounded-full inline-block shrink-0 ${
                            item.tipo_evento === 'SOLICITUD_CORRECCION' ? 'bg-indigo-brand' : 'bg-amber-dot'
                          }`} />
                          <span>{item.alerta_resumen || 'Alerta de cambio · Abre la ficha para ver todo lo que cambió'}</span>
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-muted dark:text-slate-400 tabular-nums">
                        {item.creado_en ? new Date(item.creado_en).toLocaleString('es-ES') : ''}
                        {item.creado_en && (
                          <> · <span className="text-amber-dot dark:text-amber-400 font-sans font-semibold">{formatearTiempoRelativoCambio(item.creado_en)}</span></>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        handleMarcarCambioPedidoVisto(item.pedido, item.creado_en);
                        const found = allPedidos.find(p => String(p.pedido) === String(item.pedido));
                        const ok = abrirFichaDesdeAlertaRef.current?.(found || { pedido: item.pedido, zona: item.zona }, 'abrir el pedido desde cambios recientes');
                        if (ok !== false) setShowCambiosModal(false);
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold shrink-0 whitespace-nowrap cursor-pointer transition"
                    >
                      Ver Ficha
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-3 bg-paper dark:bg-slate-900 border-t border-slate-border dark:border-slate-800 flex items-center justify-between gap-3">
              {cambiosNoLeidos.length > 0 ? (
                <button
                  type="button"
                  onClick={handleMarcarTodosCambiosVistos}
                  className="text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Marcar todos como revisados
                </button>
              ) : (
                <span className="text-xs text-slate-muted">Todos los cambios están revisados</span>
              )}
              <button
                type="button"
                onClick={() => setShowCambiosModal(false)}
                className="px-4 py-1.5 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Toast Flotante de Alertas en Tiempo Real */}
      {liveToast && (
        <div className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in slide-in-from-bottom-5 duration-300">
          <div className={`p-4 rounded-2xl shadow-2xl border flex items-start gap-3 backdrop-blur-md ${
            liveToast.tipo === 'incidencia'
              ? 'bg-rose-950/95 border-rose-500/50 text-rose-100 shadow-rose-950/60'
              : liveToast.tipo === 'albaran'
                ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-100 shadow-emerald-950/60'
                : liveToast.tipo === 'cambio_transporte'
                  ? 'bg-amber-950/95 border-amber-500/60 text-amber-100 shadow-amber-950/70 ring-1 ring-amber-400/30'
                  : liveToast.tipo === 'dato_modificado'
                    ? 'bg-indigo-950/95 border-amber-400/60 text-amber-50 shadow-indigo-950/70 ring-1 ring-amber-400/40'
                    : 'bg-slate-900/95 border-slate-700 text-white shadow-black/60'
          }`}>
            <div className="p-2 rounded-xl bg-white/10 shrink-0 mt-0.5">
              {liveToast.tipo === 'incidencia' ? (
                <AlertTriangle className="w-5 h-5 text-rose-400" />
              ) : liveToast.tipo === 'albaran' ? (
                <FileText className="w-5 h-5 text-emerald-400" />
              ) : liveToast.tipo === 'cambio_transporte' ? (
                <Truck className="w-5 h-5 text-amber-400 animate-pulse" />
              ) : liveToast.tipo === 'dato_modificado' ? (
                <History className="w-5 h-5 text-amber-400" />
              ) : (
                <CheckCircle className="w-5 h-5 text-indigo-400" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider">{liveToast.titulo}</h4>
                {liveToast.tipo === 'cambio_transporte' && (
                  <span className="text-[10px] bg-amber-400 text-black font-extrabold px-1.5 py-0.2 rounded uppercase">
                    TMS
                  </span>
                )}
              </div>
              <p className="text-xs mt-1 leading-snug opacity-90">{liveToast.mensaje}</p>

              {/* Bloque especial para sincronización atómica a TMS */}
              {liveToast.tipo === 'cambio_transporte' && liveToast.valor_nuevo && (
                <div className="mt-2.5 p-2 rounded-xl bg-black/40 border border-amber-500/30">
                  <div className="flex items-center justify-between text-[11px] text-amber-300/80 mb-1.5">
                    <span>Dato a sincronizar:</span>
                    <span className="text-[10px] opacity-75">
                      {liveToast.valor_anterior && liveToast.valor_anterior !== 'S/D' ? `Antes: ${liveToast.valor_anterior}` : 'Nuevo registro'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(String(liveToast.valor_nuevo).trim());
                        setCopiedToastVal(true);
                        setTimeout(() => setCopiedToastVal(false), 2500);
                      }}
                      className="flex-1 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 active:scale-95 text-black font-mono font-black text-xs flex items-center justify-center gap-1.5 transition shadow cursor-pointer"
                      title="Copiar únicamente este valor exacto para pegar en TMS"
                    >
                      {copiedToastVal ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-black" />
                          <span>¡Copiado "{liveToast.valor_nuevo}"!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-black" />
                          <span>Copiar {liveToast.valor_nuevo}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setLiveToast(null)}
                      className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-emerald-600 hover:text-white text-emerald-300 text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
                      title="Marcar como actualizado en TMS y cerrar alerta"
                    >
                      <CheckCircle className="w-3.5 h-3.5" />
                      <span>Listo en TMS</span>
                    </button>
                  </div>
                </div>
              )}

              {liveToast.action && liveToast.tipo !== 'cambio_transporte' && (
                <button
                  type="button"
                  onClick={liveToast.action.onClick}
                  className="mt-2 text-xs font-bold px-3 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-white transition flex items-center gap-1 cursor-pointer"
                >
                  {liveToast.action.label}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLiveToast(null)}
              className="text-white/60 hover:text-white p-1 rounded-lg hover:bg-white/10 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
