import React, { Suspense, lazy, useState, useEffect, useMemo } from 'react';
import { User, MessageSquare, Truck, AlertTriangle, Clock, RefreshCw, Layers, FileText, Copy, Sparkles, FileSpreadsheet, AlertCircle, PhoneCall, UserCheck, CheckCheck, Loader2, ClipboardCopy, Edit3, UploadCloud, Eye, CheckCircle2, CalendarClock, ArrowRight, ArrowLeft, ChevronDown } from 'lucide-react';
import CheckboxExcluirTelefono from './CheckboxExcluirTelefono';
import TimelineHistorial from './TimelineHistorial';
import PanelAlertasConductorBot from './PanelAlertasConductorBot';
import PanelControlHorarioObservaciones from './PanelControlHorarioObservaciones';
import HistorialCambiosDatos from './HistorialCambiosDatos';
const MiniMapaRuta = lazy(() => import('./MiniMapaRuta'));
import { buildWhatsAppLink, esPedidoFinalizado, MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO } from '../utils/whatsappTemplates';
import { evaluarDiscrepanciaHoraria, generarPlantillaAvisoDemora } from '../utils/discrepanciaHoraria';
import { getVisualContrasteDescarga, resolverEstadoDescargaVisual, evaluarContrasteCarga, haCargadoPedido } from '../utils/contrasteTurnos';
import { formatearTelefonoVisual } from '../utils/directorioFijos';
import { buscarContactoAjeno } from '../utils/directorioAjenos';
import { resolverTransporteYConductor } from '../utils/transporteHelper';
import { resolverZonaPedido, buscarJefeTrafico } from '../utils/zonas';
import { copyToClipboard } from '../utils/clipboard';
import { normalizarTelefonoTelefonia } from '../utils/trazabilidadComunicaciones';
import { dividirParadasDestino, dividirVentanasHorarias, formatearVentanaHoraria } from '../utils/formatoOperativo';
import { indexarCambiosPorCampo, resolverCambiosDeBloque } from '../utils/cambiosFichaHelper';

export default function FichaDetalladaPedido({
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
  isDrawerMode = false,
  onCloseDrawer = null,
  onChildDirtyChange = null,
  onSelectPedidoSafe = null,
}) {
  const [cambiosPedidoData, setCambiosPedidoData] = useState(null);

  useEffect(() => {
    setCambiosPedidoData(null);
  }, [selectedPedido?.pedido]);

  const cambiosMapa = useMemo(
    () => indexarCambiosPorCampo(cambiosPedidoData),
    [cambiosPedidoData]
  );

  const renderCambioBadge = (bloque) => {
    if (!bloque?.changed) return null;
    return (
      <span
        title={bloque.summaryTooltip}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-300/95 dark:bg-amber-500 text-amber-950 font-black uppercase tracking-wider text-[9px] leading-none border border-amber-400 dark:border-amber-300 shadow-2xs shrink-0"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-900/80" aria-hidden="true" />
        <span>Cambió</span>
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Contextual Order Header (Full Width) */}
      {selectedPedido && (
        <header className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col gap-3.5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex flex-col gap-1 min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-muted dark:text-slate-400 flex-wrap">
                <button
                  type="button"
                  onClick={() => (isDrawerMode && onCloseDrawer ? onCloseDrawer() : setActiveTab('hoy'))}
                  className="inline-flex items-center gap-1 font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>{isDrawerMode ? 'Cerrar Ficha' : 'Volver a Pedidos'}</span>
                </button>
                <span>·</span>
                <span className="font-mono truncate">
                  {selectedPedido.archivo_origen || 'CLIENTE_A Drive'}
                  {selectedPedido.origen_hoja ? ` · Hoja ${selectedPedido.origen_hoja}` : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 mt-0.5">
                <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight font-mono tabular-nums">
                  Pedido #{selectedPedido.pedido}
                </h1>
                <span className="px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 text-xs font-semibold">
                  {selectedPedido.cliente || 'CLIENTE_A'} · Zona {resolverZonaPedido(selectedPedido)}
                </span>
                {/* Badge sobrio de 2 Contactos Mínimos */}
                {(() => {
                  const c = parseInt(selectedPedido.conteo || 0, 10);
                  const esCerrado = (selectedPedido.estado || '').toLowerCase().includes('cerrad') || (selectedPedido.estado || '').toLowerCase().includes('finaliz');
                  const dotCls = esCerrado || c >= 2 ? 'bg-teal-dot' : c === 1 ? 'bg-amber-dot' : 'bg-rose-dot';
                  const txt = esCerrado
                    ? '2/2 Cerrado'
                    : c >= 2
                      ? `${c}/2 Cumplido`
                      : c === 1
                        ? '1/2 En curso · Falta 1'
                        : '0/2 Sin contacto';
                  return (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200">
                      <span className={`w-1.5 h-1.5 rounded-full ${dotCls}`} />
                      <span>{txt}</span>
                    </span>
                  );
                })()}
              </div>
            </div>

            {/* Sober Action Group */}
            <div className="flex flex-wrap items-center gap-2">
              {selectedPedido.telefono && selectedPedido.telefono !== 'SIN DATOS' && (() => {
                const infoTelefonia = normalizarTelefonoTelefonia(selectedPedido.telefono);
                if (!infoTelefonia.valido) return null;
                return (
                  <button
                    type="button"
                    onClick={() => handleLlamarTelefoniaFicha(selectedPedido)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-100 hover:bg-mist dark:hover:bg-slate-700 transition cursor-pointer"
                    title={`Llamar al conductor en Telefonía IP (${formatearTelefonoVisual(selectedPedido.telefono)}) y guardar trazabilidad automática`}
                  >
                    <PhoneCall className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
                    <span className="font-mono tabular-nums">{formatearTelefonoVisual(selectedPedido.telefono)}</span>
                  </button>
                );
              })()}

              {(() => {
                const pedIdStr = String(selectedPedido.pedido || '').trim();
                const telDigits = String(selectedPedido.telefono || '').replace(/\D/g, '');
                const tieneTelefonoValido = Boolean(
                  selectedPedido.telefono &&
                  selectedPedido.telefono !== 'SIN DATOS' &&
                  telDigits.length >= 7
                );
                const waKey = tieneTelefonoValido && pedIdStr ? `${pedIdStr}::${telDigits.slice(-9)}` : '';
                const estadoPrimerWA = waKey ? pedidosConPrimerWhatsApp[waKey] : undefined;
                const obsYComLow = `${selectedPedido.observaciones || ''} ${selectedPedido.comentario || ''}`.toLowerCase();
                const trazaWAEnFicha = (
                  obsYComLow.includes('via whatsapp') ||
                  obsYComLow.includes('vía whatsapp') ||
                  obsYComLow.includes('envío directo de whatsapp') ||
                  obsYComLow.includes('envio directo de whatsapp')
                );
                const yaSeMandoPrimerMensaje =
                  estadoPrimerWA === true || (estadoPrimerWA !== false && trazaWAEnFicha);
                const redirigirAChatWA = tieneTelefonoValido && yaSeMandoPrimerMensaje;

                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (redirigirAChatWA) {
                        if (onSelectPedidoSafe) {
                          onSelectPedidoSafe(selectedPedido, { cambiarATab: 'chat', motivo: 'ir al chat de WhatsApp' });
                        } else {
                          setActiveTab('chat');
                        }
                        return;
                      }
                      if (esPedidoFinalizado(selectedPedido)) {
                        const ok = window.confirm(MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO);
                        if (!ok) return;
                      }
                      setWhatsappModalOpen(true);
                    }}
                    title={
                      redirigirAChatWA
                        ? 'Primer mensaje ya enviado · Click para ir directo al chat de WhatsApp de este conductor'
                        : 'Enviar primer mensaje de WhatsApp con plantilla'
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-100 hover:bg-mist dark:hover:bg-slate-700 transition cursor-pointer"
                  >
                    <span className="w-2 h-2 rounded-full bg-teal-dot" />
                    <span>{redirigirAChatWA ? 'Ir a WhatsApp' : 'WhatsApp'}</span>
                  </button>
                );
              })()}

              <details className="relative">
                <summary className="list-none cursor-pointer inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-100 hover:bg-mist dark:hover:bg-slate-700">
                  <span>Editar</span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-muted" />
                </summary>
                <div className="absolute right-0 mt-1 w-48 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl py-1 z-30">
                  <button
                    type="button"
                    onClick={() => handleAbrirModalAjeno(selectedPedido)}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {(!selectedPedido.ajeno || ['sin asignar', 'sin datos', 'n/a', 'sin transportista', 'sin conductor'].includes(selectedPedido.ajeno.toLowerCase().trim()))
                      ? 'Asignar Transporte'
                      : 'Editar Transporte'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalEditarPedidoOpen(true)}
                    className="w-full px-3 py-1.5 text-left text-xs font-medium text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Editar Pedido
                  </button>
                </div>
              </details>

              {(selectedPedido.responsable || selectedPedido.gestor) ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs">
                  <User className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
                  <span className="font-semibold text-navy dark:text-slate-100">
                    {(selectedPedido.responsable || selectedPedido.gestor).split('@')[0]}
                  </span>
                  {(role === 'administrator' || selectedPedido.responsable === session?.user?.email) && (
                    <button
                      type="button"
                      onClick={() => handleLiberarPedidoFicha(selectedPedido)}
                      className="ml-1 px-2 py-0.5 rounded bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-rose-ink dark:text-rose-400 hover:bg-rose-soft cursor-pointer transition"
                      title="Liberar seguimiento de este pedido y devolverlo a la bolsa sin asignar"
                    >
                      Liberar
                    </button>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => handleTomarPedidoFicha(selectedPedido)}
                  className="px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition-colors shadow-sm whitespace-nowrap cursor-pointer"
                  title="Asignar este pedido a mi seguimiento activo en 1 clic"
                >
                  + Tomar Pedido
                </button>
              )}
            </div>
          </div>

          {/* Status Progression Strip */}
          <div className="pt-3 border-t border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Cambiar estado del pedido">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted dark:text-slate-400 mr-1">Estado:</span>
              {ESTADOS_RAPIDOS.map((op) => {
                const activo = claveEstadoActual(selectedPedido) === op.key;
                return (
                  <button
                    key={op.key}
                    type="button"
                    onClick={() => handleCambiarEstadoRapido(selectedPedido, op)}
                    aria-pressed={activo}
                    className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                      activo
                        ? 'bg-indigo-brand text-white font-semibold shadow-sm'
                        : 'bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-medium text-slate-muted dark:text-slate-300 hover:text-navy dark:hover:text-white'
                    }`}
                    title={`Marcar como ${op.label}`}
                  >
                    {op.label}
                  </button>
                );
              })}
            </div>
          </div>
        </header>
      )}

      {/* Two-Column Detail Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      
      {/* Columna Izquierda (4 cols): Resultados, Minimapa, Paradas, Bot y Cambios */}
      <div className="lg:col-span-4 flex flex-col gap-4">
        {/* Lista de Resultados (oculta dentro del panel lateral porque la tabla está detrás) */}
        {!isDrawerMode && (query.trim() !== '' || !selectedPedido || results.length > 1) && (
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 flex flex-col overflow-hidden">
          <div className="px-4 py-2.5 bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex justify-between items-center text-xs">
            <span className="font-display font-bold text-navy dark:text-white">Resultados</span>
            <span className="font-mono text-[11px] text-slate-muted tabular-nums">{results.length} encontrados</span>
          </div>
          <div className="overflow-y-auto divide-y divide-slate-border dark:divide-slate-800/70 max-h-[240px]">
            {results.length === 0 ? (
              <div className="p-4 text-center text-slate-muted text-xs">
                No se encontraron resultados
              </div>
            ) : (
              results.map((p, idx) => {
                const infoTte = resolverTransporteYConductor(p);
                const displayTel = p.telefono || infoTte.telefono || '';
                const displayChofer = p.conductor || p.chofer || infoTte.chofer || infoTte.nombre || '';
                return (
                  <div 
                    key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)}
                    onClick={() => (onSelectPedidoSafe ? onSelectPedidoSafe(p) : setSelectedPedido(p))}
                    className={`px-4 py-2.5 cursor-pointer transition text-xs ${
                      selectedPedido?.pedido === p.pedido 
                        ? 'bg-indigo-soft/70 dark:bg-blue-950/50 border-l-2 border-l-indigo-brand' 
                        : 'hover:bg-mist/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex justify-between items-center font-semibold">
                      <span className="font-mono text-indigo-brand dark:text-blue-400">#{p.pedido}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted dark:text-slate-300">
                        {p.cliente || 'CLIENTE_A'}
                      </span>
                    </div>
                    <div className="text-xs text-navy dark:text-slate-200 mt-1 truncate">
                      {p.lugar_origen || 'Origen'} → {p.lugar_destino || p.nombre_destino || 'Destino'}
                    </div>
                    {(displayChofer || displayTel) && (
                      <div className="flex items-center justify-between text-[11px] text-slate-muted dark:text-slate-400 mt-1">
                        <span className="truncate max-w-[150px]">{displayChofer || 'Chofer'}</span>
                        {displayTel && <span className="font-mono text-indigo-brand dark:text-blue-400 font-semibold">{displayTel}</span>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
        )}

        {/* Apartado 1: Minimapa de Ruta con Km, Tiempo Estimado y Hora de Llegada Aproximada */}
        {selectedPedido && (
          <Suspense fallback={<div className="p-4 rounded-xl bg-paper border border-slate-border dark:border-slate-800 text-center text-xs text-slate-muted">Cargando mapa de ruta...</div>}>
            <MiniMapaRuta 
              pedido={selectedPedido} 
              onOpenFullMap={(p) => {
                const target = p || selectedPedido;
                if (onSelectPedidoSafe) {
                  const ok = onSelectPedidoSafe(target, { cambiarATab: 'mapa', motivo: 'abrir el mapa completo' });
                  if (ok === false) return;
                } else {
                  setActiveTab('mapa');
                }
                setMapFocusPedido(target);
              }}
              isDark={isDarkMode}
            />
          </Suspense>
        )}

        {/* Apartado 2 (Punto A): Lugares y Referencias de Descarga */}
        {selectedPedido && (() => {
          const refList = (selectedPedido.referencia || '').split(/[,/]+/).map(r => r.trim()).filter(Boolean);
          const destArray = dividirParadasDestino(selectedPedido.lugar_destino || selectedPedido.nombre_destino || '');
          const horaDescargaPactada = formatearVentanaHoraria(selectedPedido.ventana_descarga_texto || selectedPedido.periodo_descarga_tms, '00:00 - 23:59');
          const horaArray = dividirVentanasHorarias(selectedPedido.hora_entrega_drive || selectedPedido.ventana_descarga_texto || selectedPedido.periodo_descarga_tms || '');

          if (refList.length === 0 && !selectedPedido.referencia) return null;

          return (
            <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-display font-bold text-sm text-navy dark:text-white">
                  Lugares y Referencias ({refList.length || 1})
                </h2>
                {refList.length > 1 && (
                  <span className="text-[11px] px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 font-semibold">
                    Multiparada
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {(refList.length > 0 ? refList : [selectedPedido.referencia || 'S/R']).map((cRef, rIdx) => {
                  const destForRef = destArray[rIdx] ? destArray[rIdx].trim() : (destArray[0] || selectedPedido.lugar_destino || selectedPedido.nombre_destino || 'Destino').trim();
                  const horaForRef = horaArray[rIdx] ? horaArray[rIdx].trim() : (horaArray[0] || horaDescargaPactada).trim();

                  return (
                    <div key={rIdx} className="p-3 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-navy dark:text-white truncate" title={destForRef}>
                          #{rIdx + 1} {destForRef || 'Destino'}
                        </div>
                        <div className="font-mono text-[11px] text-slate-muted dark:text-slate-400 tabular-nums mt-0.5">
                          {horaForRef}
                        </div>
                      </div>
                      <span className="font-mono text-xs font-semibold px-2 py-1 rounded bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-indigo-brand dark:text-blue-400 tabular-nums shrink-0">
                        Ref: {cRef}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })()}

        {/* Apartado 3: Alertas, Incidencias y Mensajes del Conductor (WhatsApp / Bot) */}
        <PanelAlertasConductorBot
          key={`alertas-${selectedPedido?.pedido || 'none'}`}
          pedido={selectedPedido}
          allPedidos={allPedidos}
          onSelectPedido={(p) => (onSelectPedidoSafe ? onSelectPedidoSafe(p) : setSelectedPedido(p))}
          onOpenChat={(p) => {
            if (onSelectPedidoSafe) {
              const ok = onSelectPedidoSafe(p, { cambiarATab: 'chat', motivo: 'abrir el chat de WhatsApp' });
              if (ok === false) return;
            } else {
              setSelectedPedido(p);
              setActiveTab('chat');
            }
          }}
          session={session}
          isDark={isDarkMode}
          onDirtyChange={onChildDirtyChange}
        />

        {/* Apartado 4: Historial de Cambios de Datos (Excel Zonas, TMS y App) */}
        <HistorialCambiosDatos
          key={`cambios-${selectedPedido?.pedido || 'none'}`}
          pedido={selectedPedido}
          session={session}
          role={role}
          refreshKey={cambiosRefreshKey}
          onDirtyChange={onChildDirtyChange}
          onCambiosLoaded={setCambiosPedidoData}
        />
      </div>

      {/* Columna Derecha (8 cols): Ficha Detallada con TODA la información */}
      <div className="lg:col-span-8 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 flex flex-col overflow-hidden">
        {selectedPedido ? (
          <div className="flex flex-col h-full">
            <div className="flex-1 p-5 overflow-y-auto space-y-4 text-xs">
              {/* Control Activo de Carga/Descarga (-30m y cada 15m) + Flujo Guiado IA + Bitácora Manual */}
              <PanelControlHorarioObservaciones
                key={`control-${selectedPedido?.pedido || 'none'}`}
                pedido={selectedPedido}
                session={session}
                gestorIniciales={gestorIniciales}
                onRefreshPedidos={fetchAllOrders}
                onOpenChat={(p) => {
                  if (onSelectPedidoSafe) {
                    const ok = onSelectPedidoSafe(p, { cambiarATab: 'chat', motivo: 'abrir el chat de WhatsApp' });
                    if (ok === false) return;
                  } else {
                    setSelectedPedido(p);
                    setActiveTab('chat');
                  }
                }}
                onDirtyChange={onChildDirtyChange}
              />

              {/* Alerta de Discrepancia Horaria: TMS vs Drive (Punto 3 OrderFlow / Operador) */}
              {(() => {
                const disc = evaluarDiscrepanciaHoraria(selectedPedido);
                if (!disc.esDemora) return null;

                return (
                  <div className="p-3.5 rounded-xl bg-gradient-to-r from-rose-50 to-orange-50 dark:from-rose-950/50 dark:to-orange-950/40 border border-rose-300 dark:border-rose-800/80 flex flex-wrap items-center justify-between gap-3 shadow-xs">
                    <div className="flex items-center space-x-3">
                      <div className="p-2 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 shrink-0">
                        <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 animate-bounce" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] px-2 py-0.5 rounded-md font-bold uppercase tracking-wider bg-rose-200/80 text-rose-900 dark:bg-rose-900 dark:text-rose-100 font-mono">
                            Demora: +{disc.minutosDemora} min
                          </span>
                          <span className="text-xs font-black text-rose-800 dark:text-rose-200">
                            Desfase Horario Contractual
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                          Pactado TMS: <strong>{disc.horaTMSStr}</strong> · Previsto en Drive: <strong>{disc.horaDriveStr}</strong>. Requiere aviso al cliente.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={async () => {
                        const plantilla = generarPlantillaAvisoDemora(selectedPedido);
                        await copyToClipboard(plantilla);
                        setLiveToast({
                          titulo: 'Plantilla de Demora Copiada',
                          mensaje: `Aviso estructurado copiado (+${disc.minutosDemora} min). Listo para enviar al cliente.`
                        });
                        setTimeout(() => setLiveToast(null), 3500);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition cursor-pointer active:scale-95 ml-auto"
                      title="Copiar texto formal estructurado de retraso para el cliente receptor"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copiar Aviso de Demora</span>
                    </button>
                  </div>
                );
              })()}

              {/* Contacto Directo: Jefe de Tráfico y Colaborador Ajeno / Transportista Responsable */}
              {(() => {
                const zonaResuelta = resolverZonaPedido(selectedPedido);
                const jefeZona = buscarJefeTrafico(zonaResuelta, jefesTrafico);

                let ajenoInfo = buscarContactoAjeno(selectedPedido.ajeno, transportistasAjenos);
                const tieneAjenoTexto = selectedPedido.ajeno && 
                  selectedPedido.ajeno.trim() !== '' && 
                  !['sin asignar', 'sin datos', 'n/a', 'sin transportista', 'sin conductor', 'none', 'null'].includes(selectedPedido.ajeno.toLowerCase().trim());

                if (!ajenoInfo && tieneAjenoTexto) {
                  ajenoInfo = {
                    nombreEmpresa: selectedPedido.ajeno,
                    telefono: (selectedPedido.telefono && selectedPedido.telefono !== 'SIN DATOS') ? selectedPedido.telefono : '',
                    contacto: selectedPedido.conductor || 'Responsable / Conductor',
                    horario: 'Flota Externa Asignada',
                    esDinamico: true
                  };
                }

                if (!jefeZona && !ajenoInfo) return null;

                return (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    {/* Tarjeta Jefe de Tráfico */}
                    {jefeZona && (
                      <div className="rounded-xl bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-3">
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted dark:text-slate-400">
                            Jefe de Tráfico · Zona {zonaResuelta || jefeZona.zona}
                          </div>
                          <div className="text-sm font-bold text-navy dark:text-white mt-0.5">
                            {jefeZona.nombre}
                          </div>
                          <div className="text-xs text-slate-muted dark:text-slate-400 font-mono mt-0.5 tabular-nums">
                            {jefeZona.telefono}
                            {jefeZona.horario_guardia ? ` · Turno ${jefeZona.horario_guardia}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <a
                            href={`tel:${jefeZona.telefono}`}
                            className="px-3 py-1 rounded-md text-xs font-semibold bg-indigo-brand hover:bg-royal text-white transition"
                          >
                            Llamar
                          </a>
                          {jefeZona.telefono && (
                            <a
                              href={buildWhatsAppLink(jefeZona.telefono)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-3 py-1 rounded-md text-xs font-semibold bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                            >
                              WhatsApp
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              await copyToClipboard(`${jefeZona.nombre} (Jefe Tráfico Zona ${zonaResuelta || jefeZona.zona}): ${jefeZona.telefono}`);
                              setLiveToast({
                                titulo: 'Contacto Copiado',
                                mensaje: `${jefeZona.nombre}: ${jefeZona.telefono}`
                              });
                              setTimeout(() => setLiveToast(null), 3000);
                            }}
                            className="p-1.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white transition cursor-pointer ml-auto"
                            title="Copiar contacto al portapapeles"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Tarjeta Colaborador Ajeno / Transportista Responsable */}
                    {ajenoInfo && (() => {
                      const cambioAjenoCard = resolverCambiosDeBloque(cambiosMapa, ['ajeno', 'conductor', 'chofer', 'telefono']);
                      return (
                      <div
                        className={`rounded-xl border p-4 flex flex-col justify-between gap-3 transition-colors ${
                          cambioAjenoCard.changed
                            ? 'bg-amber-50/85 dark:bg-amber-950/30 border-amber-400 dark:border-amber-600/80 ring-1 ring-amber-300/60 dark:ring-amber-700/40'
                            : 'bg-mist dark:bg-slate-950 border-slate-border dark:border-slate-800'
                        }`}
                        title={cambioAjenoCard.changed ? cambioAjenoCard.summaryTooltip : undefined}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted dark:text-slate-400 truncate">
                              Transportista Ajeno · {ajenoInfo.nombreEmpresa}
                            </div>
                            {renderCambioBadge(cambioAjenoCard)}
                          </div>
                          <div className="text-sm font-bold text-navy dark:text-white mt-0.5">
                            {ajenoInfo.contacto}
                          </div>
                          <div className="text-xs text-slate-muted dark:text-slate-400 font-mono mt-0.5 tabular-nums">
                            {ajenoInfo.telefono || 'Sin teléfono registrado'}
                            {ajenoInfo.telefonoFijo && ajenoInfo.telefonoFijo !== ajenoInfo.telefono ? ` · Fijo ${ajenoInfo.telefonoFijo}` : ''}
                            {ajenoInfo.horario ? ` · ${ajenoInfo.horario}` : ''}
                          </div>
                          {cambioAjenoCard.changed && cambioAjenoCard.previewText && (
                            <div className="mt-1.5 px-2 py-0.5 rounded bg-amber-200/70 dark:bg-amber-900/50 text-[10px] font-semibold text-amber-950 dark:text-amber-200 truncate">
                              {cambioAjenoCard.previewText}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          {ajenoInfo.telefono ? (
                            <>
                              <a
                                href={`tel:${ajenoInfo.telefono}`}
                                className="px-3 py-1 rounded-md text-xs font-semibold bg-indigo-brand hover:bg-royal text-white transition"
                              >
                                Llamar
                              </a>
                              <a
                                href={buildWhatsAppLink(ajenoInfo.telefono)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-3 py-1 rounded-md text-xs font-semibold bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                              >
                                WhatsApp
                              </a>
                              <button
                                type="button"
                                onClick={async () => {
                                  await copyToClipboard(`${ajenoInfo.nombreEmpresa} (${ajenoInfo.contacto}): ${ajenoInfo.telefono}`);
                                  setLiveToast({
                                    titulo: 'Transportista Ajeno Copiado',
                                    mensaje: `${ajenoInfo.nombreEmpresa}: ${ajenoInfo.telefono}`
                                  });
                                  setTimeout(() => setLiveToast(null), 3000);
                                }}
                                className="p-1.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white transition cursor-pointer"
                                title="Copiar contacto del transportista ajeno"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => handleAbrirModalAjeno(selectedPedido)}
                            className="p-1.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-indigo-brand dark:hover:text-blue-400 transition cursor-pointer ml-auto"
                            title="Editar datos del transportista ajeno o conductor"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      );
                    })()}
                  </div>
                );
              })()}

              {/* 1. Métricas Clave Principales (4 Tarjetas) */}
              {(() => {
                const infoTte = resolverTransporteYConductor(selectedPedido, transportistasAjenos);
                const cambioEmpresa = resolverCambiosDeBloque(cambiosMapa, ['ajeno', 'matricula', 'matricula_tms', 'remolque']);
                const cambioConductor = resolverCambiosDeBloque(cambiosMapa, ['conductor', 'chofer', 'telefono']);
                const cambioVentana = resolverCambiosDeBloque(cambiosMapa, ['ventana_descarga_texto', 'hora_entrega_drive', 'periodo_descarga_tms', 'fecha_descarga_tms', 'fecha_entrega_drive', 'fecha_descarga']);
                const cambioAlbaran = resolverCambiosDeBloque(cambiosMapa, ['estado_albaran', 'numero_albaran', 'albaran_documento_url']);
                const cardHighlightCls = 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-400 dark:border-amber-600/80 ring-1 ring-amber-300/60 dark:ring-amber-700/40';
                const cardNormalCls = 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800';
                return (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {/* Tarjeta 1: Empresa Transportista (Ajeno) */}
                    <div
                      className={`p-3 rounded-xl border transition-colors ${cambioEmpresa.changed ? cardHighlightCls : cardNormalCls}`}
                      title={cambioEmpresa.changed ? cambioEmpresa.summaryTooltip : undefined}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block truncate">Empresa / Ajeno</span>
                        {renderCambioBadge(cambioEmpresa)}
                      </div>
                      <span className="font-bold text-slate-800 dark:text-slate-200 text-xs block truncate mt-0.5" title={infoTte.empresa}>
                        {infoTte.empresa}
                      </span>
                      <div className="flex items-center gap-1 font-mono text-[11px] text-slate-600 dark:text-slate-300 font-semibold mt-0.5 truncate">
                        <span>🚛 {infoTte.matricula}</span>
                        {infoTte.remolque && infoTte.remolque !== infoTte.matricula && (
                          <span className="text-[10px] text-slate-400 font-normal">({infoTte.remolque})</span>
                        )}
                      </div>
                      {cambioEmpresa.changed && cambioEmpresa.previewText && (
                        <div className="mt-1.5 px-1.5 py-0.5 rounded bg-amber-200/75 dark:bg-amber-900/50 text-[10px] font-semibold text-amber-950 dark:text-amber-200 truncate">
                          {cambioEmpresa.previewText}
                        </div>
                      )}
                    </div>

                    {/* Tarjeta 2: Conductor & Teléfono Móvil (Grande y destacado) */}
                    <div
                      className={`p-3 rounded-xl border flex flex-col justify-between transition-colors ${cambioConductor.changed ? cardHighlightCls : cardNormalCls}`}
                      title={cambioConductor.changed ? cambioConductor.summaryTooltip : undefined}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1 flex-wrap">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Conductor / Chofer</span>
                          <div className="flex items-center gap-1">
                            {renderCambioBadge(cambioConductor)}
                            {infoTte.esMismoConductor && (
                              <span className="text-[9px] px-1.5 py-0.2 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold">
                                Autónomo
                              </span>
                            )}
                          </div>
                        </div>
                        {infoTte.conductor ? (
                          <span className="font-bold text-slate-800 dark:text-slate-200 text-xs truncate block mt-0.5" title={infoTte.conductor}>
                            {infoTte.conductor}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500 text-xs italic block mt-0.5">
                            {infoTte.esFlotaPropia ? 'Conductor OrderFlow (Sin Asignar)' : 'Sin Conductor Asignado'}
                          </span>
                        )}
                      </div>
                      <div className="mt-1">
                        {infoTte.telefono ? (
                          <span className="font-mono font-black text-sm text-indigo-600 dark:text-indigo-400 flex items-center gap-1 tracking-wide">
                            <span className="text-xs">📞</span>
                            <span>{formatearTelefonoVisual(infoTte.telefono)}</span>
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500 flex items-center gap-1">
                            <span>⚠️</span>
                            <span>Sin móvil de chofer</span>
                          </span>
                        )}
                        {cambioConductor.changed && cambioConductor.previewText && (
                          <div className="mt-1.5 px-1.5 py-0.5 rounded bg-amber-200/75 dark:bg-amber-900/50 text-[10px] font-semibold text-amber-950 dark:text-amber-200 truncate">
                            {cambioConductor.previewText}
                          </div>
                        )}
                      </div>
                    </div>

                <div
                  className={`p-3 rounded-xl border transition-colors ${cambioVentana.changed ? cardHighlightCls : cardNormalCls}`}
                  title={cambioVentana.changed ? cambioVentana.summaryTooltip : undefined}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block truncate">Ventana Descarga</span>
                    {renderCambioBadge(cambioVentana)}
                  </div>
                  <span className="font-bold text-slate-800 dark:text-slate-200 text-xs block mt-0.5 tabular-nums">
                    {formatearVentanaHoraria(selectedPedido.ventana_descarga_texto || selectedPedido.hora_entrega_drive || selectedPedido.periodo_descarga_tms, '00:00 - 23:59')}
                  </span>
                  <span className="text-[10px] text-slate-500 block mt-0.5 tabular-nums">
                    {selectedPedido.fecha_descarga_tms || selectedPedido.fecha_entrega_drive || selectedPedido.fecha_base || 'Fecha Hoy'}
                  </span>
                  {cambioVentana.changed && cambioVentana.previewText && (
                    <div className="mt-1.5 px-1.5 py-0.5 rounded bg-amber-200/75 dark:bg-amber-900/50 text-[10px] font-semibold text-amber-950 dark:text-amber-200 truncate">
                      {cambioVentana.previewText}
                    </div>
                  )}
                </div>

                {/* 4. Tarjeta ALBARÁN / POD interactiva con subida y validación directa */}
                {(() => {
                  const estAlb = (selectedPedido.estado_albaran || '').toLowerCase();
                  const yaAprobado = estAlb === 'aprobado' || estAlb === 'validado';
                  const esRechazado = estAlb === 'rechazado' || estAlb.includes('requiere');
                  const tieneDoc = Boolean(
                    selectedPedido.albaran_documento_url || 
                    selectedPedido.foto_albaran || 
                    selectedPedido.url_albaran || 
                    selectedPedido.tiene_albaran
                  );
                  const esPorValidar = estAlb === 'recibido' || (tieneDoc && !yaAprobado && !esRechazado);

                  return (
                    <div
                      className={`p-3 rounded-xl border flex flex-col justify-between transition-colors ${cambioAlbaran.changed ? cardHighlightCls : cardNormalCls}`}
                      title={cambioAlbaran.changed ? cambioAlbaran.summaryTooltip : undefined}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Albarán / POD</span>
                          <div className="flex items-center gap-1">
                            {renderCambioBadge(cambioAlbaran)}
                            {tieneDoc && (
                              <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 font-bold">
                                Foto OK
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-1 flex items-center gap-1.5">
                          {yaAprobado ? (
                            <span className="font-bold text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                              ✓ Validado
                            </span>
                          ) : esPorValidar ? (
                            <span className="font-bold text-xs text-purple-600 dark:text-purple-400 flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-purple-500" />
                              Por Validar
                            </span>
                          ) : esRechazado ? (
                            <span className="font-bold text-xs text-rose-600 dark:text-rose-400 flex items-center gap-1">
                              <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                              Requiere Foto
                            </span>
                          ) : selectedPedido.estado_albaran === 'Solicitado' ? (
                            <span className="font-bold text-xs text-amber-500 flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-amber-500" />
                              ⏱ Solicitado
                            </span>
                          ) : (
                            <span className="font-bold text-xs text-rose-600 dark:text-rose-400 flex items-center gap-1">
                              <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                              ⚠️ Pendiente
                            </span>
                          )}
                        </div>

                        {selectedPedido.numero_albaran && (
                          <span className="font-mono text-[10px] text-slate-500 block mt-0.5">
                            Nº {selectedPedido.numero_albaran}
                          </span>
                        )}
                      </div>

                      {/* Input nativo oculto para subida de imagen o PDF */}
                      <input 
                        type="file" 
                        ref={fileInputRefAlbaran}
                        acliente_at="image/jpeg,image/png,image/webp,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleUploadAlbaran(file, selectedPedido);
                        }}
                      />

                      {/* Acciones del Albarán */}
                      <div className="mt-2.5 space-y-1.5">
                        {tieneDoc ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setPedidoAprobarAlbaran(selectedPedido);
                                setModalAprobarAlbaranOpen(true);
                              }}
                              className={`w-full py-1.5 px-2 rounded-lg text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs active:scale-95 ${
                                yaAprobado
                                  ? 'bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600'
                                  : 'bg-purple-600 hover:bg-purple-700'
                              }`}
                              title="Abrir imagen en el visor para examinar y validar albarán"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>{yaAprobado ? 'Mirar Albarán' : 'Validar / Mirar Albarán'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={uploadingAlbaran}
                              onClick={() => fileInputRefAlbaran.current?.click()}
                              className="w-full py-1 text-[10px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 flex items-center justify-center gap-1 transition cursor-pointer"
                              title="Reemplazar archivo de albarán por otro"
                            >
                              {uploadingAlbaran ? (
                                <>
                                  <RefreshCw className="w-3 h-3 animate-spin text-purple-600" />
                                  <span>Subiendo...</span>
                                </>
                              ) : (
                                <>
                                  <UploadCloud className="w-3 h-3 text-slate-400" />
                                  <span>Cambiar / Re-subir</span>
                                </>
                              )}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={uploadingAlbaran}
                              onClick={() => fileInputRefAlbaran.current?.click()}
                              className="w-full py-1.5 px-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs active:scale-95 disabled:opacity-50"
                              title="Subir foto o documento PDF del albarán sellado"
                            >
                              {uploadingAlbaran ? (
                                <>
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  <span>Subiendo albarán...</span>
                                </>
                              ) : (
                                <>
                                  <UploadCloud className="w-3.5 h-3.5" />
                                  <span>Subir Albarán</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleSolicitarAlbaran(selectedPedido)}
                              className="w-full py-1 px-2 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-[10px] font-bold flex items-center justify-center gap-1 transition cursor-pointer"
                              title="Enviar WhatsApp al chofer solicitando foto del albarán"
                            >
                              <FileText className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                              <span>Pedir por WhatsApp</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

              {/* 2. Sección: Datos Completos de Flota, Carga y Logística */}
              {(() => {
                const infoSec = resolverTransporteYConductor(selectedPedido, transportistasAjenos);
                const cellHighlightCls = 'rounded-lg p-1.5 -m-1.5 bg-amber-100/80 dark:bg-amber-950/45 ring-1 ring-amber-300/80 dark:ring-amber-700/60';
                const cAjeno = resolverCambiosDeBloque(cambiosMapa, ['ajeno']);
                const cCond = resolverCambiosDeBloque(cambiosMapa, ['conductor', 'chofer']);
                const cTel = resolverCambiosDeBloque(cambiosMapa, ['telefono']);
                const cPeso = resolverCambiosDeBloque(cambiosMapa, ['peso']);
                const cAlias = resolverCambiosDeBloque(cambiosMapa, ['alias']);
                const cEm = resolverCambiosDeBloque(cambiosMapa, ['estado_event_management', 'estado_transporte']);
                const cResp = resolverCambiosDeBloque(cambiosMapa, ['responsable', 'gestor']);
                const cOrig = resolverCambiosDeBloque(cambiosMapa, ['lugar_origen', 'nombre_origen']);
                return (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block border-b border-slate-200/80 dark:border-slate-800 pb-1.5">
                      📋 Información Operativa & Logística Completa
                    </span>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[11px]">
                      <div className={cAjeno.changed ? cellHighlightCls : ''} title={cAjeno.changed ? cAjeno.summaryTooltip : undefined}>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-400 text-[10px] font-bold uppercase block truncate">Empresa Transportista (Ajeno)</span>
                          {renderCambioBadge(cAjeno)}
                        </div>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 block truncate" title={infoSec.empresa}>
                          {infoSec.empresa}
                        </span>
                      </div>
                      <div className={cCond.changed ? cellHighlightCls : ''} title={cCond.changed ? cCond.summaryTooltip : undefined}>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-400 text-[10px] font-bold uppercase block truncate">Conductor Asignado</span>
                          {renderCambioBadge(cCond)}
                        </div>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 block truncate">
                          {infoSec.conductor || (infoSec.esFlotaPropia ? 'Conductor Flota Propia' : 'Sin Conductor Asignado')}
                        </span>
                      </div>
                      <div className={cTel.changed ? cellHighlightCls : ''} title={cTel.changed ? cTel.summaryTooltip : undefined}>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-400 text-[10px] font-bold uppercase block truncate">Teléfono Móvil Conductor</span>
                          {renderCambioBadge(cTel)}
                        </div>
                        <span className="font-mono font-bold text-xs text-indigo-600 dark:text-indigo-400">
                          {infoSec.telefonoFormateado}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 text-[10px] font-bold uppercase block">Cargador / Cliente</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {selectedPedido.cargador || selectedPedido.cliente || 'CLIENTE_A'}
                        </span>
                      </div>
                  <div className={cPeso.changed ? cellHighlightCls : ''} title={cPeso.changed ? cPeso.summaryTooltip : undefined}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-400 text-[10px] font-bold uppercase block">Peso Bruto</span>
                      {renderCambioBadge(cPeso)}
                    </div>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 font-mono">
                      {selectedPedido.peso ? `${Number(selectedPedido.peso).toLocaleString()} kg` : 'Carga Completa FTL'}
                    </span>
                  </div>
                  <div className={cAlias.changed ? cellHighlightCls : ''} title={cAlias.changed ? cAlias.summaryTooltip : undefined}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-400 text-[10px] font-bold uppercase block">Alias / Código</span>
                      {renderCambioBadge(cAlias)}
                    </div>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 font-mono">
                      {selectedPedido.alias || 'N/A'}
                    </span>
                  </div>
                  <div className={cEm.changed ? cellHighlightCls : ''} title={cEm.changed ? cEm.summaryTooltip : undefined}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-400 text-[10px] font-bold uppercase block truncate">Estado EM (TMS)</span>
                      {renderCambioBadge(cEm)}
                    </div>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {selectedPedido.estado_event_management || selectedPedido.estado_transporte || 'No reportado'}
                    </span>
                  </div>
                  <div className={cResp.changed ? cellHighlightCls : ''} title={cResp.changed ? cResp.summaryTooltip : undefined}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-400 text-[10px] font-bold uppercase block truncate">Responsable / Gestor</span>
                      {renderCambioBadge(cResp)}
                    </div>
                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                      {selectedPedido.responsable || selectedPedido.gestor || 'Sin Asignar'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[10px] font-bold uppercase block">Cumplimiento Horario</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {selectedPedido.cumplimiento_horario || 'En tiempo programado'}
                    </span>
                  </div>
                  <div className={cOrig.changed ? cellHighlightCls : ''} title={cOrig.changed ? cOrig.summaryTooltip : undefined}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-400 text-[10px] font-bold uppercase block">Origen Carga</span>
                      {renderCambioBadge(cOrig)}
                    </div>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 truncate block">
                      {selectedPedido.lugar_origen || 'Planta CLIENTE_A'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

              {/* 3. Tarjeta Destacada: Programación y Horarios de Ruta (Carga & Descargas) */}
              {(() => {
                const disc = evaluarDiscrepanciaHoraria(selectedPedido);
                const visualDescarga = getVisualContrasteDescarga(resolverEstadoDescargaVisual(selectedPedido));
                const refList = (selectedPedido.referencia || '').split(/[,/]+/).map(r => r.trim()).filter(Boolean);
                const destArray = dividirParadasDestino(selectedPedido.lugar_destino || selectedPedido.nombre_destino || '');
                const horaArray = dividirVentanasHorarias(selectedPedido.hora_entrega_drive || selectedPedido.ventana_descarga_texto || selectedPedido.periodo_descarga_tms || '');

                const fechaCarga = selectedPedido.fecha_carga_tms || selectedPedido.fecha_base || 'Hoy';
                const horaCarga = selectedPedido.hora_comentario || '06:00 - 14:00';
                const fechaDescarga = selectedPedido.fecha_descarga_tms || selectedPedido.fecha_entrega_drive || selectedPedido.fecha_base || 'Hoy';
                const horaDescargaPactada = formatearVentanaHoraria(selectedPedido.ventana_descarga_texto || selectedPedido.periodo_descarga_tms, '00:00 - 23:59');
                const horaDescargaDrive = formatearVentanaHoraria(selectedPedido.hora_entrega_drive, '');

                const claveEstRuta = claveEstadoActual(selectedPedido);
                const yaCargo = haCargadoPedido(selectedPedido) || ['ruta', 'muelle', 'finalizado'].includes(claveEstRuta);
                const estaEnMuelle = claveEstRuta === 'muelle';
                const estaFinalizado = claveEstRuta === 'finalizado';

                return (
                  <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-indigo-100 dark:border-indigo-950/80 shadow-xs space-y-3.5">
                    {/* Cabecera */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                      <div className="flex items-center space-x-2">
                        <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400">
                          <CalendarClock className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider">
                              Programación y Horarios de Ruta
                            </h4>
                            {refList.length > 1 && (
                              <span className="text-[10px] px-2 py-0.2 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold border border-amber-300 dark:border-amber-800">
                                Multiparada ({refList.length} entregas)
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] text-slate-400">
                            Control contractual de carga en origen, tránsito y ventanas de descarga
                          </p>
                        </div>
                      </div>

                      {/* Switch de Contraste de Descarga interactivo 1-clic */}
                      <div className="flex items-center gap-2">
                        {esPedidoFinalizado(selectedPedido) ? (
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold border opacity-90 select-none cursor-default shadow-2xs ${visualDescarga.badgeClass}`}
                            title="Pedido finalizado: el estado de descarga queda fijado y protegido contra modificaciones."
                          >
                            <span className={`w-2 h-2 rounded-full ${visualDescarga.dotColor}`} />
                            <span>Descarga: {visualDescarga.label}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleContrasteDescargaFicha(selectedPedido)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold border transition cursor-pointer select-none active:scale-95 shadow-2xs ${visualDescarga.badgeClass}`}
                            title={`Estado de Descarga: ${visualDescarga.tooltip}. Clic para alternar (Pendiente ➔ Contrastada ➔ Descargada).`}
                          >
                            <span className={`w-2 h-2 rounded-full ${visualDescarga.dotColor}`} />
                            <span>Descarga: {visualDescarga.label}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Línea de Vida Operativa: Carga (Origen) ➔ Tránsito ➔ Descarga (Destino) */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-stretch">
                      {/* 1. Hito de Carga en Origen (5 cols) */}
                      <div className="md:col-span-5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-col justify-between space-y-2">
                        <div>
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1 font-mono">
                              <span>🏭 Origen / Carga</span>
                            </span>
                            {yaCargo ? (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                <span>Ya Cargó</span>
                              </span>
                            ) : (() => {
                              const evalC = evaluarContrasteCarga(selectedPedido, null, fechaOperativaHoy);
                              return (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleConfirmarCargaFicha(selectedPedido)}
                                    className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white shadow-2xs animate-pulse transition cursor-pointer flex items-center gap-1"
                                    title={`${evalC.motivo || 'Pendiente de carga'}. Hacer clic para confirmar que el camión ya cargó en la planta.`}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-white" />
                                    <span>CONTRASTAR CARGA</span>
                                  </button>
                                  {evalC.esTop && (
                                    <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700" title="Regla Crítica 1: Gran Superficie TOP (SuperCadena Central, HiperMercado Norte, Distribuidora Sur, Mercados Ibéricos, ECI, DIA)">
                                      ⭐ TOP
                                    </span>
                                  )}
                                  {evalC.turno && !evalC.esTop && (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700" title={`Turno: ${evalC.turno}`}>
                                      🕒 {evalC.turno}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                          </div>

                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100 mt-1 truncate" title={selectedPedido.lugar_origen || 'Planta CLIENTE_A'}>
                            {selectedPedido.lugar_origen || 'Planta Embotelladora CLIENTE_A'}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-[11px]">
                          <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase block">Fecha Carga</span>
                            <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{fechaCarga}</span>
                          </div>
                          <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase block">Ventana Carga</span>
                            <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">{horaCarga}</span>
                          </div>
                        </div>
                      </div>

                      {/* 2. Conector / Fase Operativa Activa (2 cols) */}
                      <div className={`md:col-span-2 flex md:flex-col items-center justify-center py-2 px-1.5 text-center rounded-xl border gap-1 ${
                        estaFinalizado
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                          : estaEnMuelle
                            ? 'bg-violet-50/80 dark:bg-violet-950/35 border-violet-200 dark:border-violet-800/60'
                            : 'bg-indigo-50/40 dark:bg-indigo-950/20 border-indigo-100/60 dark:border-indigo-900/30'
                      }`}>
                        {estaFinalizado ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Truck className={`w-4 h-4 ${estaEnMuelle ? 'text-violet-600 dark:text-violet-400' : 'text-indigo-600 dark:text-indigo-400'}`} />
                        )}
                        <span className={`text-[10px] font-bold uppercase leading-tight ${
                          estaFinalizado
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : estaEnMuelle
                              ? 'text-violet-700 dark:text-violet-300'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}>
                          {estaFinalizado
                            ? 'Entregado'
                            : estaEnMuelle
                              ? 'En muelle'
                              : selectedPedido.distancia_km
                                ? `${selectedPedido.distancia_km} km`
                                : claveEstRuta === 'ruta'
                                  ? 'En ruta'
                                  : claveEstRuta === 'seguimiento'
                                    ? 'En gestión'
                                    : 'Por cargar'}
                        </span>
                        {estaEnMuelle ? (
                          <span className="text-[9px] font-semibold text-violet-600 dark:text-violet-300 leading-tight">
                            Solo falta descargar
                          </span>
                        ) : !estaFinalizado && selectedPedido.tiempo_estimado_minutos ? (
                          <span className="text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400">
                            ~{Math.round(selectedPedido.tiempo_estimado_minutos / 60)}h {selectedPedido.tiempo_estimado_minutos % 60}m
                          </span>
                        ) : !estaFinalizado ? (
                          <ArrowRight className="w-3.5 h-3.5 text-indigo-400" />
                        ) : null}
                      </div>

                      {/* 3. Hito de Descarga en Destino (5 cols) */}
                      <div className={`md:col-span-5 p-3 rounded-xl border flex flex-col justify-between space-y-2 ${
                        estaEnMuelle
                          ? 'bg-violet-50/40 dark:bg-violet-950/20 border-violet-200 dark:border-violet-800/70'
                          : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800'
                      }`}>
                        <div>
                          <div className="flex items-center justify-between gap-1.5 flex-wrap">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400 flex items-center gap-1 font-mono">
                              <span>🏁 Destino / Descarga</span>
                            </span>
                            {estaFinalizado ? (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                <span>Descargado</span>
                              </span>
                            ) : estaEnMuelle ? (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 dark:bg-violet-950 text-violet-800 dark:text-violet-200 border border-violet-300 dark:border-violet-700 flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-violet-600 animate-pulse" />
                                <span>En entrada · Descargando</span>
                              </span>
                            ) : disc.esDemora ? (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200 border border-rose-300 dark:border-rose-800 flex items-center gap-1 font-mono animate-pulse">
                                <AlertTriangle className="w-3 h-3 text-rose-600" />
                                <span>Demora: +{disc.minutosDemora}m</span>
                              </span>
                            ) : (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono">
                                En Tiempo
                              </span>
                            )}
                          </div>

                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100 mt-1 truncate" title={selectedPedido.nombre_destino || selectedPedido.lugar_destino || 'Destino'}>
                            {selectedPedido.nombre_destino || selectedPedido.lugar_destino || 'Destino de Entrega'}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-[11px]">
                          <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase block">Fecha Descarga</span>
                            <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{fechaDescarga}</span>
                          </div>
                          <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase block">Pactado (TMS)</span>
                            <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">{horaDescargaPactada}</span>
                            {horaDescargaDrive && horaDescargaDrive !== horaDescargaPactada && (
                              <span className="text-[9px] text-slate-500 block">
                                Drive: <strong className="font-mono text-slate-700 dark:text-slate-300">{horaDescargaDrive}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 4. Gestor de Comentarios y Observaciones de Operación (TMS) */}
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-indigo-500" />
                      Comentarios & Observaciones de Operación
                    </span>

                    {/* Selector de Iniciales de Gestor */}
                    <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px]" title="Iniciales de 2 letras que identifican al gestor en TMS (ej: YO, JB, OM, SA)">
                      <UserCheck className="w-3.5 h-3.5 text-indigo-500" />
                      <span className="text-[10px] font-bold text-slate-500">Iniciales:</span>
                      <input 
                        type="text"
                        maxLength={4}
                        value={gestorIniciales}
                        onChange={(e) => {
                          const v = e.target.value.toUpperCase().trim();
                          setGestorIniciales(v);
                          localStorage.setItem('gestor_iniciales_tms', v);
                        }}
                        className="w-10 text-center font-mono font-black text-[11px] bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-1 py-0.5 text-indigo-600 dark:text-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  {/* Botones de Copiado para TMS */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopiarParaTMS('text')}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition flex items-center gap-1 shadow-2xs cursor-pointer"
                      title="Copiar todas las observaciones unificadas (nueva nota + nota TMS + historial) para pegar directamente en TMS"
                    >
                      {copiadoFeedback === 'text' ? (
                        <>
                          <CheckCheck className="w-3.5 h-3.5 text-emerald-500" />
                          <span className="text-emerald-600 font-bold">¡Todo Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-slate-400" />
                          <span>Copiar Todo el Texto</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleCopiarFilaExcel}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition flex items-center gap-1 shadow-xs cursor-pointer"
                      title="Copiar los datos de este pedido en tabla con estilos de Excel (Ctrl+V directo en Excel, Outlook o Teams)"
                    >
                      {copiadoFeedback === 'excel' ? (
                        <>
                          <CheckCheck className="w-3.5 h-3.5 text-emerald-100" />
                          <span>¡Excel Copiado!</span>
                        </>
                      ) : (
                        <>
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          <span>Copiar Excel</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopiarParaTMS('full')}
                      className="px-3 py-1 rounded-lg text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition flex items-center gap-1.5 shadow-xs cursor-pointer"
                      title="Copiar reporte completo estructurado con transporte, placas, conductor y todas las observaciones unificadas"
                    >
                      {copiadoFeedback === 'full' ? (
                        <>
                          <CheckCheck className="w-3.5 h-3.5 text-emerald-300" />
                          <span className="text-emerald-200 font-bold">¡Ficha Copiada!</span>
                        </>
                      ) : (
                        <>
                          <ClipboardCopy className="w-3.5 h-3.5" />
                          <span>Copiar Ficha Completa</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Comentario importado desde TMS */}
                {selectedPedido.comentario_transporte_interno && (
                  <div className="p-2.5 rounded-lg bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200/60 dark:border-blue-900/40 text-[11px] text-blue-950 dark:text-blue-200 flex items-start justify-between gap-2">
                    <div>
                      <strong className="block text-[10px] uppercase font-bold text-blue-600 dark:text-blue-400 mb-0.5">
                        Nota Interna Registrada en TMS:
                      </strong>
                      <span className="font-mono text-[11px]">{limpiarEmojis(selectedPedido.comentario_transporte_interno)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const notaLimpia = limpiarEmojis(selectedPedido.comentario_transporte_interno);
                        await copyToClipboard(notaLimpia);
                        setLiveToast({
                          titulo: 'Nota TMS Copiada',
                          mensaje: 'Se copió la nota interna de TMS.'
                        });
                        setTimeout(() => setLiveToast(null), 2500);
                      }}
                      className="p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-900 text-blue-600 dark:text-blue-300 shrink-0 cursor-pointer"
                      title="Copiar solo esta nota interna"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* Listado de Observaciones Registradas */}
                {(() => {
                  const entradas = extraerEntradasObservaciones(selectedPedido.observaciones);
                  if (entradas.length === 0) {
                    return (
                      <p className="text-[11px] text-slate-400 italic py-1">
                        Sin observaciones previas. Agrega una nueva observación abajo para registrar el seguimiento.
                      </p>
                    );
                  }
                  return (
                    <div className="space-y-1.5 max-h-[160px] overflow-y-auto pr-1">
                      {entradas.map((line, lIdx) => {
                        const lineaLimpia = limpiarEmojis(line);
                        if (!lineaLimpia) return null;
                        return (
                          <div key={lIdx} className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-800 dark:text-slate-200 flex items-start space-x-2">
                            <span className="text-indigo-500 font-bold mt-0.5">•</span>
                            <span className="flex-1 font-mono text-[11px] leading-relaxed">{lineaLimpia}</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {/* Banner Híbrido A+B: Propuestas de cambio de Excel de Zona sobre campos protegidos por gestor */}
                {gobernanzaPedido.conflictos.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-50/95 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-100 space-y-2 shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-[10px] uppercase font-bold text-amber-700 dark:text-amber-300 tracking-wider flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Propuesta de cambio desde Excel de Zona ({gobernanzaPedido.conflictos.length})</span>
                      </strong>
                    </div>
                    <div className="space-y-2">
                      {gobernanzaPedido.conflictos.map((cf) => {
                        const busy = resolviendoConflictoCampo?.startsWith(`${cf.campo}:`);
                        return (
                          <div
                            key={cf.campo}
                            className="p-2.5 rounded-lg bg-white/90 dark:bg-slate-900/70 border border-amber-200 dark:border-amber-900/60 flex flex-col gap-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                              <span className="font-bold text-slate-800 dark:text-slate-100">
                                {cf.label || cf.campo}
                                {cf.zona ? <span className="ml-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">· Zona {cf.zona}</span> : null}
                              </span>
                              {cf.archivo && (
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[200px]" title={cf.archivo}>
                                  {cf.archivo}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                              <div className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                                <span className="text-[9px] uppercase font-bold text-slate-500 block">Actual (protegido)</span>
                                <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{cf.valor_actual || '—'}</span>
                              </div>
                              <div className="px-2 py-1 rounded bg-amber-100/70 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-700">
                                <span className="text-[9px] uppercase font-bold text-amber-700 dark:text-amber-300 block">Nuevo en Excel de Zona</span>
                                <span className="font-mono font-bold text-amber-950 dark:text-amber-100">{cf.valor_zona || '—'}</span>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleResolverConflictoZona(cf.campo, 'aceptar')}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
                              >
                                {resolviendoConflictoCampo === `${cf.campo}:aceptar` ? 'Aplicando...' : 'Aceptar dato de Zona'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleResolverConflictoZona(cf.campo, 'mantener')}
                                className="px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50"
                              >
                                {resolviendoConflictoCampo === `${cf.campo}:mantener` ? 'Guardando...' : 'Mantener actual'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {Object.keys(gobernanzaPedido.campos_protegidos || {}).length > 0 && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-700 dark:text-slate-200">🔒 Campos protegidos por gestor:</span>
                    <span>
                      {Object.keys(gobernanzaPedido.campos_protegidos)
                        .map((c) => ({ telefono: 'Teléfono', remolque: 'Remolque', ajeno: 'Ajeno', conductor: 'Conductor' }[c] || c))
                        .join(', ')}
                    </span>
                  </div>
                )}

                {(selectedPedido.alerta || selectedPedido.alerta2 || (selectedPedido.comentario && selectedPedido.comentario.includes('Chofer reportó'))) && (
                  <div className="p-3 rounded-xl bg-rose-50/90 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900/70 text-xs text-rose-950 dark:text-rose-200 space-y-1.5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <strong className="text-[10px] uppercase font-bold text-rose-600 dark:text-rose-400 tracking-wider flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Alertas Registradas:</span>
                      </strong>
                      {selectedPedido.alerta2 && (
                        <span className="text-[9px] px-2 py-0.5 rounded-full bg-rose-200/80 dark:bg-rose-900/80 text-rose-800 dark:text-rose-200 font-bold uppercase tracking-wider">
                          Activa
                        </span>
                      )}
                    </div>

                    <div className="font-semibold text-rose-900 dark:text-rose-100 text-xs">
                      {selectedPedido.alerta || 'Incidencia de transporte registrada'}
                      {typeof selectedPedido.alerta2 === 'string' && selectedPedido.alerta2 !== 'true' && (
                        <span className="opacity-90"> • {selectedPedido.alerta2}</span>
                      )}
                    </div>

                    {/* Mostrar el mensaje textual o motivo reportado por el chofer */}
                    {(() => {
                      // Si la alerta ya incluye el texto del chofer (después de dos puntos), no duplicar
                      if (selectedPedido.alerta && selectedPedido.alerta.includes(':')) {
                        return null;
                      }
                      // Extraer del comentario del chatbot (ej: "... 'RETRASO MENTAL'")
                      const c = selectedPedido.comentario || '';
                      let msgChofer = null;
                      const match = c.match(/'([^']+)'/);
                      if (match && match[1]) {
                        msgChofer = match[1];
                      } else if (c.includes('[Chatbot]')) {
                        msgChofer = c.replace(/\[Chatbot\]\s*/i, '').trim();
                      }

                      if (msgChofer) {
                        return (
                          <div className="mt-1 p-2 rounded-lg bg-white/80 dark:bg-black/40 border border-rose-200/70 dark:border-rose-900/60 text-[11px] font-mono text-rose-950 dark:text-rose-100 flex items-start gap-1.5">
                            <span className="font-bold text-rose-600 dark:text-rose-400 uppercase text-[10px] shrink-0">💬 Mensaje Chofer:</span>
                            <span className="italic font-bold">"{msgChofer}"</span>
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>
                )}

                {/* Editor para Crear / Agregar Nueva Observación */}
                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">
                      Agregar Nueva Observación Operativa:
                    </span>
                    <button
                      type="button"
                      disabled={sugiriendoObsIA || !selectedPedido?.pedido}
                      onClick={async () => {
                        if (!selectedPedido?.pedido || sugiriendoObsIA) return;
                        setSugiriendoObsIA(true);
                        try {
                          const res = await authFetch(`/api/pedidos/${encodeURIComponent(selectedPedido.pedido)}/sugerir-observacion-ia`, {
                            method: 'POST',
                          });
                          const data = await res.json().catch(() => ({}));
                          if (res.ok && data?.sugerencia) {
                            setNuevaObservacion(data.sugerencia);
                            setLiveToast({
                              tipo: 'info',
                              titulo: 'Observación redactada con IA',
                              mensaje: data.mensajes_analizados > 0
                                ? `Se resumieron ${data.mensajes_analizados} mensajes de WhatsApp de este viaje.`
                                : 'Sin mensajes previos de WhatsApp; se sugirió plantilla según estado actual.',
                            });
                            setTimeout(() => setLiveToast(null), 3500);
                          } else {
                            setLiveToast({
                              tipo: 'warning',
                              titulo: 'No se pudo sugerir con IA',
                              mensaje: data?.detail || 'Intenta nuevamente.',
                            });
                            setTimeout(() => setLiveToast(null), 3000);
                          }
                        } catch (_) {
                          setLiveToast({
                            tipo: 'warning',
                            titulo: 'Error de conexión',
                            mensaje: 'No se pudo consultar el resumen IA desde WhatsApp.',
                          });
                          setTimeout(() => setLiveToast(null), 3000);
                        } finally {
                          setSugiriendoObsIA(false);
                        }
                      }}
                      title="La IA lee la conversación de WhatsApp de este pedido y redacta automáticamente la observación lista para TMS"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gradient-to-r from-indigo-50 to-violet-50 dark:from-indigo-950/60 dark:to-violet-950/60 border border-indigo-200 dark:border-indigo-800 text-[10px] font-bold text-indigo-700 dark:text-indigo-300 hover:border-indigo-400 transition cursor-pointer disabled:opacity-50"
                    >
                      {sugiriendoObsIA ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3 text-amber-500" />
                      )}
                      <span>{sugiriendoObsIA ? 'Leyendo WhatsApp...' : 'Redactar con IA (WhatsApp)'}</span>
                    </button>
                  </div>

                  {/* Filtro por categoría de observación */}
                  <div className="flex items-center gap-1 overflow-x-auto pb-1 no-scrollbar">
                    {CATEGORIAS_OBSERVACIONES.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCategoriaChipSeleccionada(cat.id)}
                        className={`text-[9px] px-2 py-0.5 rounded-full font-bold whitespace-nowrap transition cursor-pointer ${
                          categoriaChipSeleccionada === cat.id
                            ? 'bg-indigo-600 text-white shadow-2xs'
                            : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-300 dark:hover:bg-slate-700'
                        }`}
                      >
                        {cat.nombre}
                      </button>
                    ))}
                  </div>

                  {/* Chips de acción rápida filtrados por categoría */}
                  <div className="flex flex-wrap gap-1.5 max-h-[120px] overflow-y-auto pr-1">
                    {(CATEGORIAS_OBSERVACIONES.find(c => c.id === categoriaChipSeleccionada)?.items || CHIPS_OBSERVACIONES).map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => setNuevaObservacion(chip)}
                        onDoubleClick={() => handleGuardarYCopiarTMS(chip)}
                        title={`Un clic para redactar • Doble clic para Guardar y Copiar de inmediato "${chip}"`}
                        className={`text-[10px] px-2.5 py-1 rounded-lg border font-medium transition cursor-pointer active:scale-95 ${
                          nuevaObservacion === chip
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs font-bold'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-600 hover:border-indigo-300'
                        }`}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>

                  {/* Vista previa en tiempo real de la línea exacta para TMS */}
                  {nuevaObservacion.trim() && (
                    <div className="p-2 rounded-lg bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-[10px] text-indigo-950 dark:text-indigo-200 flex items-center justify-between gap-2">
                      <div className="truncate font-mono">
                        <span className="font-bold text-indigo-600 dark:text-indigo-400 mr-1.5 uppercase">Línea TMS:</span>
                        {formatearObservacionTMS(nuevaObservacion)}
                      </div>
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-200/70 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-300 font-bold shrink-0">
                        Siguiente cuota: {selectedPedido.conteo ? parseInt(selectedPedido.conteo, 10) + 1 : 1}/2
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2">
                    <textarea
                      rows={2}
                      value={nuevaObservacion}
                      onChange={(e) => setNuevaObservacion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          handleGuardarYCopiarTMS();
                        }
                      }}
                      placeholder="Escribe la observación del despacho (Ctrl + Enter para Guardar y Copiar para TMS)..."
                      className="flex-1 p-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-100 placeholder-slate-400 resize-none font-sans"
                    />
                    
                    <div className="flex sm:flex-col gap-2 shrink-0">
                      {/* Botón Principal: Guardar y Copiar TODO en 1 clic */}
                      <button
                        type="button"
                        onClick={() => {
                          if (!nuevaObservacion.trim()) {
                            setLiveToast({
                              tipo: 'warning',
                              titulo: 'Observación requerida',
                              mensaje: 'Selecciona un botón atajo (ej: "Cargado y en ruta") o escribe la nota antes de guardar.'
                            });
                            setTimeout(() => setLiveToast(null), 3000);
                            return;
                          }
                          handleGuardarYCopiarTMS();
                        }}
                        disabled={guardandoObservacion}
                        className="flex-1 sm:flex-initial px-4 py-2 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold rounded-xl text-xs flex flex-col items-center justify-center gap-0.5 transition shadow-sm cursor-pointer min-w-[140px] active:scale-95"
                        title="Guarda la observación, incrementa el contador a 2/2 y copia TODO el historial unificado al portapapeles listo para TMS (Ctrl + Enter)"
                      >
                        {guardandoObservacion ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <>
                            <div className="flex items-center gap-1 text-[11px] font-black">
                              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                              <span>Guardar y Copiar Todo</span>
                            </div>
                            <span className="text-[9px] text-indigo-200 font-mono">TMS + Historial (Ctrl+↵)</span>
                          </>
                        )}
                      </button>

                      {/* Botón Secundario: Guardar solo en sistema */}
                      <button
                        type="button"
                        onClick={() => {
                          if (!nuevaObservacion.trim()) {
                            setLiveToast({
                              tipo: 'warning',
                              titulo: 'Observación requerida',
                              mensaje: 'Escribe una observación o haz clic en un atajo para registrar en el sistema.'
                            });
                            setTimeout(() => setLiveToast(null), 3000);
                            return;
                          }
                          handleGuardarObservacion();
                        }}
                        disabled={guardandoObservacion}
                        className="px-3 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-medium rounded-lg text-[10px] transition cursor-pointer text-center active:scale-95"
                        title="Guardar únicamente en el sistema sin copiar al portapapeles"
                      >
                        Solo Guardar
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* 5. Historial de Auditoría */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <TimelineHistorial pedido={selectedPedido} session={session} role={role} />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-muted p-8 text-center space-y-2 min-h-[320px]">
            <Layers className="w-10 h-10 text-slate-300 dark:text-slate-700" />
            <p className="font-display font-bold text-navy dark:text-slate-200">Selecciona un pedido</p>
            <p className="text-xs max-w-xs text-slate-muted">Selecciona un pedido de la lista izquierda para ver su trazabilidad completa.</p>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
