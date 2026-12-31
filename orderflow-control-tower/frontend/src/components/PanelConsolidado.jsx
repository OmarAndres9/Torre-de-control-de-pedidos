import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { subscribeSSE } from '../utils/sseBus';
import {
  FileSpreadsheet,
  Download,
  Calendar,
  Archive,
  Clock,
  RefreshCw,
  CheckCircle,
  Search,
  History,
  AlertCircle,
  ShieldAlert,
  FileCheck2,
} from 'lucide-react';
import ReporteEscaladosJefeTrafico, { esPedidoCandidatoEscaladoJefe } from './ReporteEscaladosJefeTrafico';
import ReportePendientesAlbaran, { esPedidoPendienteAlbaran } from './ReportePendientesAlbaran';

const DIAS_SEMANA = [
  { value: 0, label: 'Lunes' },
  { value: 1, label: 'Martes' },
  { value: 2, label: 'Miércoles' },
  { value: 3, label: 'Jueves' },
  { value: 4, label: 'Viernes' },
  { value: 5, label: 'Sábado' },
  { value: 6, label: 'Domingo' },
];

export default function PanelConsolidado({
  session,
  role = 'operador',
  onSelectPedido = null,
  allPedidos = [],
  jefesTrafico = [],
  transportistasAjenos = [],
  gestorIniciales = 'OP',
}) {
  const token = session?.access_token || '';
  const isLeader = role === 'administrator';

  // Sub-módulo activo dentro de Reportes de Gestión: 'escalados_jefe' | 'pendientes_albaran' | 'consolidado'
  const [moduloReporte, setModuloReporte] = useState('escalados_jefe');

  const escaladosDetectadosCount = useMemo(
    () => (allPedidos || []).filter(esPedidoCandidatoEscaladoJefe).length,
    [allPedidos]
  );

  const pendientesAlbaranCount = useMemo(
    () => (allPedidos || []).filter(esPedidoPendienteAlbaran).length,
    [allPedidos]
  );

  const [loading, setLoading] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [executingCut, setExecutingCut] = useState(false);
  const [downloadingScope, setDownloadingScope] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [activeSheetTab, setActiveSheetTab] = useState('actual'); // 'actual' | 'historico' | 'cortes'
  const [clienteFiltro, setClienteFiltro] = useState('TODOS');
  const [searchTerm, setSearchTerm] = useState('');

  const [estadoData, setEstadoData] = useState({
    config: {
      modo_programacion: 'manual',
      fecha_corte_programada: null,
      hora_corte: '23:59',
      dia_semana: 6,
      dia_mes: 'ultimo',
      solo_finalizados: false,
      ciclo_actual_nombre: 'Ciclo Actual',
      ciclo_actual_inicio: '',
      actualizado_por: null,
      actualizado_en: null,
    },
    conteo_actual: 0,
    conteo_actual_total: 0,
    conteo_historico: 0,
    conteo_historico_total: 0,
    actual_rows: [],
    historico_rows: [],
    historial_cortes: [],
  });

  // Formulario de programación del líder
  const [modoProg, setModoProg] = useState('manual');
  const [fechaExacta, setFechaExacta] = useState('');
  const [horaCorte, setHoraCorte] = useState('23:59');
  const [diaSemana, setDiaSemana] = useState(6);
  const [diaMes, setDiaMes] = useState('ultimo');
  const [soloFinalizados, setSoloFinalizados] = useState(false);
  const [cicloNombreInput, setCicloNombreInput] = useState('');
  const [nombreCorteManual, setNombreCorteManual] = useState('');
  const [fechaInitHistorico, setFechaInitHistorico] = useState('');

  const cargarEstado = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        cliente: clienteFiltro,
        q: searchTerm.trim(),
        limit: '400',
      });
      const res = await fetch(`/api/consolidado/estado?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setEstadoData(data);
        const cfg = data.config || {};
        setModoProg(cfg.modo_programacion || 'manual');
        setFechaExacta(cfg.fecha_corte_programada ? String(cfg.fecha_corte_programada).slice(0, 16) : '');
        setHoraCorte(cfg.hora_corte || '23:59');
        setDiaSemana(cfg.dia_semana ?? 6);
        setDiaMes(cfg.dia_mes ?? 'ultimo');
        setSoloFinalizados(Boolean(cfg.solo_finalizados));
        setCicloNombreInput(cfg.ciclo_actual_nombre || 'Ciclo Actual');
      }
    } catch (err) {
      console.error('Error cargando estado del Consolidado:', err);
    } finally {
      setLoading(false);
    }
  }, [token, clienteFiltro, searchTerm]);

  useEffect(() => {
    if (moduloReporte !== 'consolidado') return undefined;
    const timer = setTimeout(() => {
      cargarEstado();
    }, 200);
    return () => clearTimeout(timer);
  }, [cargarEstado, moduloReporte]);

  // Refresco en vivo vía Bus SSE único (solo cuando el tab Consolidado Operativo está activo)
  const cargarEstadoRef = useRef(cargarEstado);
  cargarEstadoRef.current = cargarEstado;
  const moduloReporteRef = useRef(moduloReporte);
  moduloReporteRef.current = moduloReporte;

  useEffect(() => {
    if (!token) return;
    const unsubCons = subscribeSSE('consolidado_updated', () => {
      if (moduloReporteRef.current === 'consolidado') {
        cargarEstadoRef.current?.();
      }
    });
    const unsubPed = subscribeSSE('pedido_updated', () => {
      if (moduloReporteRef.current === 'consolidado') {
        cargarEstadoRef.current?.();
      }
    });
    return () => {
      unsubCons();
      unsubPed();
    };
  }, [token]);

  const handleGuardarProgramacion = async (e) => {
    e.preventDefault();
    if (!isLeader || savingConfig) return;
    if (modoProg === 'fecha_exacta' && !fechaExacta) {
      setFeedback({ tipo: 'error', texto: 'Selecciona la fecha y hora exacta para el envío automático a Histórico.' });
      return;
    }

    setSavingConfig(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/consolidado/programacion', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          modo_programacion: modoProg,
          fecha_corte_programada: modoProg === 'fecha_exacta' ? fechaExacta : null,
          hora_corte: horaCorte || '23:59',
          dia_semana: Number(diaSemana),
          dia_mes: diaMes,
          solo_finalizados: Boolean(soloFinalizados),
          ciclo_actual_nombre: cicloNombreInput.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFeedback({
          tipo: 'ok',
          texto: data.config?.fecha_corte_programada
            ? `Programación guardada. Próximo envío a Histórico: ${String(data.config.fecha_corte_programada).replace('T', ' ')}`
            : 'Programación guardada en modo manual.',
        });
        await cargarEstado();
      } else {
        setFeedback({ tipo: 'error', texto: data.detail || 'No se pudo guardar la programación.' });
      }
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de conexión al guardar programación.' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleEnviarHistoricoAhora = async () => {
    if (!isLeader || executingCut) return;
    const msgConfirm = soloFinalizados
      ? '¿Enviar los pedidos finalizados de Consolidado Actual hacia Consolidado Histórico?'
      : '¿Enviar TODOS los pedidos de Consolidado Actual hacia Consolidado Histórico? La hoja Actual quedará vacía y lista para el nuevo ciclo.';
    if (!window.confirm(msgConfirm)) return;

    setExecutingCut(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/consolidado/enviar-historico', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          nombre_ciclo: nombreCorteManual.trim() || null,
          solo_finalizados: soloFinalizados,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNombreCorteManual('');
        setFeedback({
          tipo: 'ok',
          texto: `Cierre completado: ${data.archivados || 0} pedidos enviados a Consolidado Histórico. Total acumulado en Histórico: ${data.total_historico || 0}.`,
        });
        await cargarEstado();
      } else {
        setFeedback({ tipo: 'error', texto: data.detail || 'No se pudo completar el envío a Histórico.' });
      }
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de conexión al enviar Actual a Histórico.' });
    } finally {
      setExecutingCut(false);
    }
  };

  const handleInicializarPorFecha = async () => {
    if (!isLeader || executingCut || !fechaInitHistorico) return;
    const ok = window.confirm(
      `¿Enviar a Consolidado Histórico todos los pedidos de Actual con fecha anterior a ${fechaInitHistorico}?`
    );
    if (!ok) return;

    setExecutingCut(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/consolidado/inicializar-historico', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ fecha_limite: fechaInitHistorico }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFeedback({
          tipo: 'ok',
          texto: `Histórico inicializado: ${data.archivados || 0} pedidos anteriores a ${fechaInitHistorico} fueron movidos a Consolidado Histórico.`,
        });
        await cargarEstado();
      } else {
        setFeedback({ tipo: 'error', texto: data.detail || 'No se pudo inicializar el Histórico.' });
      }
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de conexión al inicializar Histórico.' });
    } finally {
      setExecutingCut(false);
    }
  };

  const handleDescargarExcel = async (alcance) => {
    if (!token || downloadingScope) return;
    setDownloadingScope(alcance);
    setFeedback(null);
    try {
      const params = new URLSearchParams({ alcance, cliente: clienteFiltro });
      const res = await fetch(`/api/consolidado/descargar?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setFeedback({ tipo: 'error', texto: err.detail || 'No se pudo generar el archivo Excel.' });
        return;
      }
      const blob = await res.blob();
      const customName = res.headers.get('X-Filename');
      const fechaHoy = new Date().toISOString().slice(0, 10);
      const fallbackName = `Consolidado_OrderFlow_${alcance}_${fechaHoy}.xlsx`;
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = customName || fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (_) {
      setFeedback({ tipo: 'error', texto: 'Error de red descargando el archivo Excel.' });
    } finally {
      setDownloadingScope(null);
    }
  };

  const rowsVisibles = activeSheetTab === 'actual' ? (estadoData.actual_rows || []) : (estadoData.historico_rows || []);
  const cfgActual = estadoData.config || {};

  return (
    <div className="space-y-4 text-navy dark:text-slate-100 font-body">
      {/* Cabecera Reportes de Gestión */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight">
            Reportes de Gestión
          </h1>
          <p className="text-sm text-slate-muted dark:text-slate-400">
            Generador de informes ejecutivos de escalamiento a Jefatura de Tráfico y consolidado operativo oficial (.xlsx).
          </p>
        </div>

        {moduloReporte === 'consolidado' && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={clienteFiltro}
              onChange={(e) => setClienteFiltro(e.target.value)}
              className="pl-2.5 pr-7 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
            >
              <option value="TODOS">Cliente: Todos</option>
              <option value="CLIENTE_A">CLIENTE_A</option>
              <option value="CLIENTE_B">CLIENTE_B</option>
            </select>

            <button
              type="button"
              disabled={Boolean(downloadingScope)}
              onClick={() => handleDescargarExcel('completo')}
              className="px-3.5 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Descarga libro Excel (.xlsx) con las hojas Consolidado_Actual, Consolidado_Historico y Resumen_Ciclos"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingScope === 'completo' ? 'Generando...' : 'Descargar Excel Completo'}</span>
            </button>

            <button
              type="button"
              disabled={Boolean(downloadingScope)}
              onClick={() => handleDescargarExcel('actual')}
              className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
              <span>Actual</span>
            </button>

            <button
              type="button"
              disabled={Boolean(downloadingScope)}
              onClick={() => handleDescargarExcel('historico')}
              className="px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-slate-muted" />
              <span>Histórico</span>
            </button>

            <button
              type="button"
              onClick={cargarEstado}
              disabled={loading}
              className="p-1.5 rounded-lg bg-paper dark:bg-slate-900 hover:bg-mist dark:hover:bg-slate-800 text-slate-muted hover:text-navy dark:hover:text-white border border-slate-border dark:border-slate-700 transition cursor-pointer"
              title="Actualizar Consolidado"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        )}
      </header>

      {/* Selector de tipo de Reporte de Gestión */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-border dark:border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setModuloReporte('escalados_jefe')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer ${
            moduloReporte === 'escalados_jefe'
              ? 'bg-royal text-white shadow-sm'
              : 'bg-paper dark:bg-slate-900 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 hover:bg-mist dark:hover:bg-slate-800'
          }`}
        >
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>Informe: Escalados a Jefe de Tráfico sin Respuesta</span>
          {escaladosDetectadosCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold tabular-nums ${
                moduloReporte === 'escalados_jefe'
                  ? 'bg-white/20 text-white'
                  : 'bg-rose-soft dark:bg-rose-950 text-rose-ink dark:text-rose-300'
              }`}
            >
              {escaladosDetectadosCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setModuloReporte('pendientes_albaran')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer ${
            moduloReporte === 'pendientes_albaran'
              ? 'bg-[#135D7A] text-white shadow-sm'
              : 'bg-paper dark:bg-slate-900 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 hover:bg-mist dark:hover:bg-slate-800'
          }`}
        >
          <FileCheck2 className="w-4 h-4 shrink-0" />
          <span>Pendientes por Albarán</span>
          {pendientesAlbaranCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold tabular-nums ${
                moduloReporte === 'pendientes_albaran'
                  ? 'bg-white/20 text-white'
                  : 'bg-[#135D7A]/15 text-[#135D7A] dark:text-cyan-300'
              }`}
            >
              {pendientesAlbaranCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setModuloReporte('consolidado')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition cursor-pointer ${
            moduloReporte === 'consolidado'
              ? 'bg-royal text-white shadow-sm'
              : 'bg-paper dark:bg-slate-900 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 hover:bg-mist dark:hover:bg-slate-800'
          }`}
        >
          <FileSpreadsheet className="w-4 h-4 shrink-0" />
          <span>Consolidado Operativo (Actual e Histórico)</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold tabular-nums ${
              moduloReporte === 'consolidado'
                ? 'bg-white/20 text-white'
                : 'bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300'
            }`}
          >
            {estadoData.conteo_actual_total}
          </span>
        </button>
      </div>

      {moduloReporte === 'escalados_jefe' ? (
        <ReporteEscaladosJefeTrafico
          allPedidos={allPedidos}
          jefesTrafico={jefesTrafico}
          transportistasAjenos={transportistasAjenos}
          session={session}
          gestorIniciales={gestorIniciales}
          onSelectPedido={onSelectPedido}
        />
      ) : moduloReporte === 'pendientes_albaran' ? (
        <ReportePendientesAlbaran
          allPedidos={allPedidos}
          transportistasAjenos={transportistasAjenos}
          session={session}
          onSelectPedido={onSelectPedido}
        />
      ) : (
        <>

      {/* Feedback de operación */}
      {feedback && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3 ${
            feedback.tipo === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.tipo === 'ok' ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{feedback.texto}</span>
          </div>
          <button type="button" onClick={() => setFeedback(null)} className="text-xs font-bold opacity-70 hover:opacity-100 cursor-pointer">
            Cerrar
          </button>
        </div>
      )}

      {/* 3 Tarjetas KPI */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Consolidado Actual
            </span>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold">
              {cfgActual.ciclo_actual_nombre || 'Ciclo Actual'}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black font-mono text-slate-900 dark:text-white">
              {estadoData.conteo_actual_total}
            </span>
            <span className="text-xs text-slate-500">pedidos en curso</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            {estadoData.conteo_actual_total === 0
              ? 'Hoja Actual vacía y lista para recibir pedidos del nuevo ciclo.'
              : `Mostrando ${estadoData.conteo_actual} con los filtros activos.`}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Consolidado Histórico
            </span>
            <History className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black font-mono text-slate-900 dark:text-white">
              {estadoData.conteo_historico_total}
            </span>
            <span className="text-xs text-slate-500">pedidos archivados</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            {(estadoData.historial_cortes || []).length} cierres de ciclo registrados con integridad histórica.
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Programación de Cierre
            </span>
            <Calendar className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-sm font-black text-slate-900 dark:text-white uppercase">
            {cfgActual.modo_programacion === 'manual' && 'Solo manual por el líder'}
            {cfgActual.modo_programacion === 'fecha_exacta' && 'Fecha y hora exacta'}
            {cfgActual.modo_programacion === 'diario' && `Diario (${cfgActual.hora_corte || '23:59'})`}
            {cfgActual.modo_programacion === 'semanal' && `Semanal (${DIAS_SEMANA.find((d) => d.value === Number(cfgActual.dia_semana))?.label || 'Domingo'} ${cfgActual.hora_corte || '23:59'})`}
            {cfgActual.modo_programacion === 'mensual' && `Mensual (día ${cfgActual.dia_mes || 'ultimo'} ${cfgActual.hora_corte || '23:59'})`}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono">
            {cfgActual.fecha_corte_programada
              ? `Próximo envío: ${String(cfgActual.fecha_corte_programada).replace('T', ' ')}`
              : 'Sin envío automático programado'}
          </p>
        </div>
      </div>

      {/* Controles del Líder / Administrador */}
      {isLeader && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Programar fecha de envío a Histórico */}
          <form
            onSubmit={handleGuardarProgramacion}
            className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-indigo-500" />
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                  Programar envío automático a Consolidado Histórico
                </h3>
              </div>
              <span className="text-[10px] text-slate-400">Huso horario España (Europe/Madrid)</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Modalidad</label>
                <select
                  value={modoProg}
                  onChange={(e) => setModoProg(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  <option value="manual">Manual (sin cierre automático)</option>
                  <option value="fecha_exacta">Fecha y hora exacta</option>
                  <option value="diario">Todos los días</option>
                  <option value="semanal">Cada semana</option>
                  <option value="mensual">Cada mes</option>
                </select>
              </div>

              {modoProg === 'fecha_exacta' && (
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Fecha y hora de corte</label>
                  <input
                    type="datetime-local"
                    value={fechaExacta}
                    onChange={(e) => setFechaExacta(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
              )}

              {(modoProg === 'diario' || modoProg === 'semanal' || modoProg === 'mensual') && (
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Hora de cierre</label>
                  <input
                    type="time"
                    value={horaCorte}
                    onChange={(e) => setHoraCorte(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-mono"
                  />
                </div>
              )}

              {modoProg === 'semanal' && (
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Día de la semana</label>
                  <select
                    value={diaSemana}
                    onChange={(e) => setDiaSemana(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                  >
                    {DIAS_SEMANA.map((d) => (
                      <option key={d.value} value={d.value}>{d.label}</option>
                    ))}
                  </select>
                </div>
              )}

              {modoProg === 'mensual' && (
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Día del mes</label>
                  <select
                    value={String(diaMes)}
                    onChange={(e) => setDiaMes(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                  >
                    <option value="ultimo">Último día del mes</option>
                    <option value="1">Día 1 de cada mes</option>
                    <option value="15">Día 15 de cada mes</option>
                    <option value="28">Día 28 de cada mes</option>
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={soloFinalizados}
                    onChange={(e) => setSoloFinalizados(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Archivar solo pedidos finalizados (dejar pendientes en Actual)</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={savingConfig}
                className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                {savingConfig ? 'Guardando...' : 'Guardar programación'}
              </button>
            </div>
          </form>

          {/* Acción inmediata del líder + Separación inicial por fecha */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3 flex flex-col justify-between">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                <Archive className="w-4 h-4 text-amber-600" />
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                  Ejecución manual de cierre de ciclo
                </h3>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={nombreCorteManual}
                  onChange={(e) => setNombreCorteManual(e.target.value)}
                  placeholder="Etiqueta del ciclo (ej: Noviembre 2026)"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs"
                />
                <button
                  type="button"
                  disabled={executingCut || estadoData.conteo_actual_total === 0}
                  onClick={handleEnviarHistoricoAhora}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {executingCut ? 'Procesando...' : 'Enviar Actual a Histórico'}
                </button>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Pasa los pedidos actuales a la hoja Consolidado Histórico y deja la hoja Consolidado Actual vacía para iniciar el nuevo mes o jornada.
              </p>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase text-slate-500">Corte inicial anterior a:</span>
              <input
                type="date"
                value={fechaInitHistorico}
                onChange={(e) => setFechaInitHistorico(e.target.value)}
                className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs font-mono"
              />
              <button
                type="button"
                disabled={executingCut || !fechaInitHistorico}
                onClick={handleInicializarPorFecha}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
              >
                Archivar previos a fecha
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Visor web de Actual / Histórico / Bitácora de Cierres */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveSheetTab('actual')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                activeSheetTab === 'actual'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Hoja Actual ({estadoData.conteo_actual})
            </button>
            <button
              type="button"
              onClick={() => setActiveSheetTab('historico')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                activeSheetTab === 'historico'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Hoja Histórico ({estadoData.conteo_historico})
            </button>
            <button
              type="button"
              onClick={() => setActiveSheetTab('cortes')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                activeSheetTab === 'cortes'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Bitácora de Cierres ({(estadoData.historial_cortes || []).length})
            </button>
          </div>

          {activeSheetTab !== 'cortes' && (
            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar pedido, ciclo, destino, chofer, gestor..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          )}
        </div>

        {activeSheetTab === 'cortes' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="p-3">Ciclo Archivado</th>
                  <th className="p-3">Fecha Ejecución</th>
                  <th className="p-3">Ejecutado Por</th>
                  <th className="p-3">Tipo</th>
                  <th className="p-3 text-right">Pedidos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {(estadoData.historial_cortes || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">
                      Aún no se ha ejecutado ningún traspaso de Actual a Histórico.
                    </td>
                  </tr>
                ) : (
                  (estadoData.historial_cortes || []).map((c) => (
                    <tr key={c.id_corte} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="p-3 font-bold text-slate-800 dark:text-slate-200">{c.ciclo}</td>
                      <td className="p-3 font-mono text-slate-600 dark:text-slate-400">{c.ejecutado_en}</td>
                      <td className="p-3">{c.ejecutado_por}</td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {c.tipo}
                        </span>
                      </td>
                      <td className="p-3 text-right font-mono font-bold">{c.cantidad_pedidos}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10 text-[11px] font-bold text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="p-2.5 whitespace-nowrap">Fecha Gestión</th>
                  <th className="p-2.5 whitespace-nowrap">Estado</th>
                  <th className="p-2.5 whitespace-nowrap">Gestor</th>
                  <th className="p-2.5 whitespace-nowrap">N° Adicional (Pedido)</th>
                  <th className="p-2.5 whitespace-nowrap">Destino</th>
                  <th className="p-2.5 whitespace-nowrap">Fecha / Periodo Descarga</th>
                  <th className="p-2.5 whitespace-nowrap">Comentarios / Observaciones</th>
                  <th className="p-2.5 whitespace-nowrap">Transporte / Teléfono</th>
                  <th className="p-2.5 whitespace-nowrap">Ciclo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-[11px]">
                {rowsVisibles.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-10 text-center text-slate-400">
                      {activeSheetTab === 'actual'
                        ? 'La hoja Consolidado Actual está vacía y lista para recibir los pedidos del nuevo ciclo.'
                        : 'La hoja Consolidado Histórico aún no tiene registros archivados.'}
                    </td>
                  </tr>
                ) : (
                  rowsVisibles.map((r, idx) => (
                    <tr
                      key={`${r.CICLO}-${r.PEDIDO}-${idx}`}
                      onClick={() => onSelectPedido && onSelectPedido(r.PEDIDO)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${onSelectPedido ? 'cursor-pointer' : ''}`}
                    >
                      <td className="p-2.5 font-mono whitespace-nowrap">
                        <div>{r.FECHA_GESTION || r.FECHA_BASE || '-'}</div>
                        <div className="text-[10px] text-slate-400">{r.CANAL_GESTION || '-'}</div>
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        <div className="font-semibold">{r.ESTADO || 'Pendiente'}</div>
                        {r.ESTADO_EVENT_MANAGEMENT && (
                          <div className="text-[10px] text-slate-500">{r.ESTADO_EVENT_MANAGEMENT}</div>
                        )}
                      </td>
                      <td className="p-2.5 whitespace-nowrap font-mono text-[10px]">
                        {r.GESTOR || 'Sin asignar'}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        <div className="font-mono font-bold text-indigo-600 dark:text-indigo-400">#{r.PEDIDO}</div>
                        <div className="text-[10px] text-slate-500">{r.CLIENTE} · {r.ZONA || r.ORIGEN_HOJA}</div>
                      </td>
                      <td className="p-2.5 max-w-[200px] truncate" title={`${r.NOMBRE_DESTINO} - ${r.LUGAR_DESTINO}`}>
                        <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">{r.NOMBRE_DESTINO || '-'}</div>
                        <div className="text-[10px] text-slate-500 truncate">{r.LUGAR_DESTINO || ''}</div>
                      </td>
                      <td className="p-2.5 font-mono whitespace-nowrap">
                        <div>{r.FECHA_DESCARGA || r.FECHA_BASE || '-'}</div>
                        <div className="text-[10px] text-slate-400">{r.PERIODO_DESCARGA}</div>
                      </td>
                      <td className="p-2.5 max-w-[260px] truncate font-mono text-[10px] text-slate-600 dark:text-slate-300" title={r.OBSERVACIONES || r.COMENTARIO_FINAL || r.COMENTARIO || ''}>
                        {r.OBSERVACIONES || r.COMENTARIO_FINAL || r.COMENTARIO || '-'}
                      </td>
                      <td className="p-2.5 whitespace-nowrap">
                        <div className="font-mono font-bold">{r.REMOLQUE || r.MATRICULA || '-'}</div>
                        <div className="text-[10px] text-slate-500 font-mono">{r.TELEFONO || 'Sin teléfono'}</div>
                      </td>
                      <td className="p-2.5 whitespace-nowrap text-[10px] text-slate-500">
                        <div>{r.CICLO}</div>
                        {r.ARCHIVADO_EN && <div className="font-mono text-[9px]">{r.ARCHIVADO_EN}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}
