import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Clock, Bell, CheckCircle2, Phone, MessageSquare, Send, Plus,
  RefreshCw, AlertTriangle, FileText, Truck, Sparkles, PhoneOff, Check
} from 'lucide-react';
import {
  evaluarAlertaHorariaPedido,
  extraerHorarioCarga,
  extraerHorarioDescarga,
  esPedidoYaCargado,
  esPedidoYaDescargadoOCerrado,
} from '../utils/alertasHorario';

const CATEGORIAS_OBS = ['Carga', 'Ruta', 'Descarga', 'Incidencia', 'General'];

export default function PanelControlHorarioObservaciones({
  pedido,
  session,
  gestorIniciales = 'OP',
  onRefreshPedidos,
  onOpenChat,
  onDirtyChange,
}) {
  const [nowTick, setNowTick] = useState(() => new Date());
  const [observaciones, setObservaciones] = useState([]);
  const [alertasRegistradas, setAlertasRegistradas] = useState(0);
  const [loadingObs, setLoadingObs] = useState(false);

  // Formulario de observación manual
  const [obsTexto, setObsTexto] = useState('');
  const [obsCategoria, setObsCategoria] = useState('General');
  const [obsFijarFinal, setObsFijarFinal] = useState(false);
  const [savingObs, setSavingObs] = useState(false);

  // Flujo guiado de validación en TMS / WhatsApp / Llamada
  const [workingAction, setWorkingAction] = useState(null);
  const [feedback, setFeedback] = useState(null); // { tipo: 'ok' | 'err', texto }
  const [showWaEditor, setShowWaEditor] = useState(false);
  const [waDraft, setWaDraft] = useState('');
  const [pedirAlbaranAlConfirmar, setPedirAlbaranAlConfirmar] = useState(true);
  const [showCallOutcome, setShowCallOutcome] = useState(false);

  // Reportar cambios sin guardar (bitácora manual o borrador de WhatsApp horario)
  useEffect(() => {
    if (!onDirtyChange) return undefined;
    const isDirty = Boolean(obsTexto.trim() || (showWaEditor && waDraft.trim()));
    onDirtyChange('control_horario', isDirty);
    return undefined;
  }, [obsTexto, showWaEditor, waDraft, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.('control_horario', false);
    };
  }, [onDirtyChange]);

  // Actualizar reloj cada 60s para que las alertas de -30m / 0m / +15m / +30m avancen en vivo
  useEffect(() => {
    const t = setInterval(() => setNowTick(new Date()), 60000);
    return () => clearInterval(t);
  }, []);

  const getHeaders = useCallback(() => {
    const h = { 'Content-Type': 'application/json' };
    if (session?.access_token) h['Authorization'] = `Bearer ${session.access_token}`;
    return h;
  }, [session?.access_token]);

  const fetchObservaciones = useCallback(async () => {
    if (!pedido?.pedido || !session?.access_token) return;
    setLoadingObs(true);
    try {
      const res = await fetch(`/api/pedidos/${encodeURIComponent(pedido.pedido)}/observaciones`, {
        headers: getHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setObservaciones(data.items || []);
        setAlertasRegistradas(Number(data.alertas_registradas || 0));
      }
    } catch (_) {
    } finally {
      setLoadingObs(false);
    }
  }, [pedido?.pedido, session?.access_token, getHeaders]);

  useEffect(() => {
    setFeedback(null);
    setShowWaEditor(false);
    setShowCallOutcome(false);
    setObsTexto('');
    fetchObservaciones();
  }, [pedido?.pedido, fetchObservaciones]);

  const horarioCarga = useMemo(() => extraerHorarioCarga(pedido), [pedido]);
  const horarioDescarga = useMemo(() => extraerHorarioDescarga(pedido), [pedido]);
  const yaCargado = useMemo(() => esPedidoYaCargado(pedido), [pedido]);
  const yaDescargado = useMemo(() => esPedidoYaDescargadoOCerrado(pedido), [pedido]);
  const enMuelleDestino = useMemo(() => {
    if (!pedido || yaDescargado) return false;
    const txt = [pedido.estado, pedido.estado_pedido, pedido.estado_transporte, pedido.estado_event_management]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return txt.includes('muelle');
  }, [pedido, yaDescargado]);
  const alerta = useMemo(() => evaluarAlertaHorariaPedido(pedido, nowTick), [pedido, nowTick]);

  const telefonoLimpio = useMemo(() => {
    const raw = String(pedido?.telefono || pedido?.telefono_tms || '').trim();
    if (!raw || raw.toLowerCase() === 'sin datos' || raw.toLowerCase() === 'sin teléfono') return '';
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 8) return '';
    if (digits.length === 9 && /^[6789]/.test(digits)) return `34${digits}`;
    return digits;
  }, [pedido?.telefono, pedido?.telefono_tms]);

  const abrirEditorWhatsApp = (textoInicial) => {
    setWaDraft(textoInicial || alerta.mensajeSugeridoWhatsApp || `Hola, te contactamos de OrderFlow Tráfico por el pedido #${pedido?.pedido}. ¿Cómo vas con el viaje?`);
    setShowWaEditor(true);
  };

  const ejecutarValidacionHito = async (payload) => {
    if (!pedido?.pedido || workingAction) return;
    setWorkingAction(payload.accion);
    setFeedback(null);
    try {
      const res = await fetch(`/api/pedidos/${encodeURIComponent(pedido.pedido)}/validar-hito`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          hito: alerta.hito || (yaCargado ? 'DESCARGA' : 'CARGA'),
          numero_alerta: alerta.numeroAlerta || 0,
          siglas: gestorIniciales,
          ...payload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ tipo: 'err', texto: data?.detail || 'No se pudo registrar la acción.' });
        return;
      }
      setFeedback({
        tipo: 'ok',
        texto: data.whatsapp_error
          ? `${data.detalle} (Aviso WhatsApp: ${data.whatsapp_error})`
          : (data.detalle || 'Estado actualizado correctamente.'),
      });
      if (payload.accion === 'enviar_seguimiento_whatsapp') {
        setShowWaEditor(false);
      }
      if (payload.accion === 'registrar_llamada') {
        setShowCallOutcome(false);
        if (payload.resultado_llamada === 'no_contesto' || payload.resultado_llamada === 'no_disponible') {
          abrirEditorWhatsApp(alerta.mensajeSugeridoWhatsApp);
        }
      }
      await fetchObservaciones();
      if (onRefreshPedidos) onRefreshPedidos();
    } catch (e) {
      setFeedback({ tipo: 'err', texto: 'Error de conexión con el servidor.' });
    } finally {
      setWorkingAction(null);
    }
  };

  const handleGuardarObservacion = async (e) => {
    e.preventDefault();
    if (!obsTexto.trim() || savingObs || !pedido?.pedido) return;
    setSavingObs(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/pedidos/${encodeURIComponent(pedido.pedido)}/observacion`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          texto: obsTexto.trim(),
          categoria: obsCategoria,
          siglas: gestorIniciales,
          fijar_comentario_final: obsFijarFinal,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({ tipo: 'err', texto: data?.detail || 'No se pudo guardar la observación.' });
        return;
      }
      setObsTexto('');
      setObsFijarFinal(false);
      if (data.observacion) {
        setObservaciones((prev) => [data.observacion, ...prev]);
      } else {
        await fetchObservaciones();
      }
      if (onRefreshPedidos) onRefreshPedidos();
    } catch (_) {
      setFeedback({ tipo: 'err', texto: 'Error de red guardando la observación.' });
    } finally {
      setSavingObs(false);
    }
  };

  if (!pedido) return null;

  return (
    <div className="space-y-3">
      {/* 1. CONTROL ACTIVO DE HORARIOS DE CARGA Y DESCARGA + FLUJO GUIADO IA */}
      <section className={`rounded-xl border p-4 space-y-3 ${
        alerta.tieneAlerta
          ? alerta.esPreventiva
            ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-300 dark:border-amber-800/70'
            : 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-300 dark:border-rose-800/70'
          : 'bg-paper dark:bg-slate-900 border-slate-border dark:border-slate-800'
      }`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <div className={`p-1.5 rounded-lg ${
              alerta.tieneAlerta
                ? alerta.esPreventiva
                  ? 'bg-amber-dot/15 text-amber-dot'
                  : 'bg-rose-dot/15 text-rose-dot'
                : 'bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400'
            }`}>
              {alerta.tieneAlerta ? <Bell className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-display font-bold text-xs text-navy dark:text-white">
                  Control de Horarios · Carga y Descarga
                </h3>
                {enMuelleDestino && (
                  <span className="px-2 py-0.5 rounded-md bg-violet-100 dark:bg-violet-950 text-violet-800 dark:text-violet-200 border border-violet-300 dark:border-violet-700 text-[10px] font-bold uppercase">
                    En muelle · Solo falta descargar
                  </span>
                )}
                {alerta.tieneAlerta && (
                  <span className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold uppercase tabular-nums ${
                    alerta.esPreventiva
                      ? 'bg-amber-200/80 text-amber-950 dark:bg-amber-900 dark:text-amber-100'
                      : 'bg-rose-200/90 text-rose-950 dark:bg-rose-900 dark:text-rose-100'
                  }`}>
                    {alerta.hito} · {alerta.etiquetaNivel}
                  </span>
                )}
                {(alerta.totalAlertasEmitidas > 0 || alertasRegistradas > 0) && (
                  <span className="px-2 py-0.5 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-mono text-[10px] font-semibold text-navy dark:text-slate-200 tabular-nums" title="Alertas escaladas cada 15 min / gestiones registradas">
                    Alertas: {Math.max(alerta.totalAlertasEmitidas, alertasRegistradas)}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-muted dark:text-slate-300 mt-0.5">
                {enMuelleDestino
                  ? 'Camión ya cargado y posicionado en la entrada / muelle de destino. Solo falta confirmar la descarga y solicitar el albarán.'
                  : alerta.tieneAlerta
                    ? alerta.resumen
                    : yaDescargado
                      ? 'Viaje descargado / cerrado sin alertas horarias pendientes.'
                      : 'En horario. La pre-alerta se activa 30 min antes y escala cada 15 min tras vencer.'}
              </p>
            </div>
          </div>

          {/* Resumen compacto de ambos horarios (Carga y Descarga) */}
          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
            <div className="px-2.5 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${yaCargado ? 'bg-teal-dot' : 'bg-amber-dot'}`} />
              <span className="text-slate-muted">Carga:</span>
              <strong className="text-navy dark:text-white">{horarioCarga?.texto || 'Sin hora'}</strong>
            </div>
            <div className="px-2.5 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${yaDescargado ? 'bg-teal-dot' : 'bg-indigo-brand'}`} />
              <span className="text-slate-muted">Descarga:</span>
              <strong className="text-navy dark:text-white">{horarioDescarga?.texto || 'Sin hora'}</strong>
            </div>
          </div>
        </div>

        {/* Acciones Guiadas: Validar en TMS (IA actualiza) · Llamar · Validar y enviar WhatsApp */}
        {!yaDescargado && (
          <div className="pt-2 border-t border-slate-border/70 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-muted inline-flex items-center gap-1 mr-1">
                <Sparkles className="w-3 h-3 text-indigo-brand dark:text-blue-400" />
                Validar en TMS:
              </span>

              {!yaCargado && (
                <button
                  type="button"
                  disabled={Boolean(workingAction)}
                  onClick={() => ejecutarValidacionHito({ accion: 'confirmar_carga_tms', hito: 'CARGA' })}
                  className="px-2.5 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>{workingAction === 'confirmar_carga_tms' ? 'Actualizando...' : 'Sí cargó (IA actualiza)'}</span>
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(workingAction)}
                onClick={() => ejecutarValidacionHito({
                  accion: 'confirmar_descarga_tms',
                  hito: 'DESCARGA',
                  enviar_whatsapp: pedirAlbaranAlConfirmar,
                  mensaje_whatsapp: alerta.mensajeSolicitarAlbaran,
                })}
                className="px-2.5 py-1.5 rounded-lg bg-teal-dot hover:opacity-90 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                title="Actualiza a Descargado y opcionalmente pide el albarán por WhatsApp"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {workingAction === 'confirmar_descarga_tms'
                    ? 'Actualizando...'
                    : pedirAlbaranAlConfirmar
                      ? 'Sí descargó · Pedir albarán'
                      : 'Sí descargó (solo estado)'}
                </span>
              </button>

              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-muted cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={pedirAlbaranAlConfirmar}
                  onChange={(e) => setPedirAlbaranAlConfirmar(e.target.checked)}
                  className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                />
                <span>Pedir albarán al marcar descargado</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-muted mr-1">
                Si aún no cargó / descargó:
              </span>

              {telefonoLimpio ? (
                <>
                  <a
                    href={`tel:+${telefonoLimpio}`}
                    onClick={() => setShowCallOutcome(true)}
                    className="px-2.5 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 hover:border-indigo-brand text-xs font-semibold text-navy dark:text-slate-100 inline-flex items-center gap-1.5 transition"
                  >
                    <Phone className="w-3.5 h-3.5 text-teal-dot" />
                    <span>Llamar (+{telefonoLimpio})</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => abrirEditorWhatsApp(alerta.mensajeSugeridoWhatsApp)}
                    className="px-2.5 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-indigo-brand/40 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-indigo-soft dark:hover:bg-blue-950/60 inline-flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Validar y enviar WhatsApp</span>
                  </button>
                  {onOpenChat && (
                    <button
                      type="button"
                      onClick={() => onOpenChat(pedido)}
                      className="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-slate-muted hover:text-indigo-brand dark:hover:text-blue-400 cursor-pointer"
                    >
                      Abrir chat →
                    </button>
                  )}
                </>
              ) : (
                <span className="text-[11px] text-amber-dot font-medium inline-flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Sin teléfono asignado — completar contacto del transportista.
                </span>
              )}
            </div>

            {/* Resultado rápido tras pulsar Llamar */}
            {showCallOutcome && (
              <div className="p-2.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-navy dark:text-slate-200">¿Resultado de la llamada al conductor?</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={Boolean(workingAction)}
                    onClick={() => ejecutarValidacionHito({ accion: 'registrar_llamada', resultado_llamada: 'contesto' })}
                    className="px-2.5 py-1 rounded-md bg-teal-dot text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3 h-3" /> Contestó
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(workingAction)}
                    onClick={() => ejecutarValidacionHito({ accion: 'registrar_llamada', resultado_llamada: 'no_contesto' })}
                    className="px-2.5 py-1 rounded-md bg-amber-dot text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <PhoneOff className="w-3 h-3" /> No contestó → Enviar WhatsApp
                  </button>
                </div>
              </div>
            )}

            {/* Editor validado por el gestor antes de enviar WhatsApp */}
            {showWaEditor && (
              <div className="p-3 rounded-lg bg-paper dark:bg-slate-900 border border-indigo-brand/40 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-indigo-brand dark:text-blue-400">
                    Revisar y aprobar mensaje WhatsApp (+{telefonoLimpio})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowWaEditor(false)}
                    className="text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={waDraft}
                  onChange={(e) => setWaDraft(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={Boolean(workingAction) || !waDraft.trim()}
                    onClick={() => ejecutarValidacionHito({
                      accion: 'enviar_seguimiento_whatsapp',
                      mensaje_whatsapp: waDraft.trim(),
                    })}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{workingAction === 'enviar_seguimiento_whatsapp' ? 'Enviando...' : 'Confirmar y enviar WhatsApp'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {feedback && (
          <div className={`px-3 py-2 rounded-lg text-xs font-medium border ${
            feedback.tipo === 'err'
              ? 'bg-rose-soft dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-ink dark:text-rose-300'
              : 'bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300'
          }`}>
            {feedback.texto}
          </div>
        )}
      </section>

      {/* 2. BITÁCORA MANUAL DE OBSERVACIONES DE SEGUIMIENTO */}
      <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
            <h3 className="font-display font-bold text-xs text-navy dark:text-white">
              Seguimiento Manual de Observaciones
            </h3>
            <span className="px-1.5 py-0.5 rounded bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-mono text-[10px] font-semibold text-slate-muted tabular-nums">
              {observaciones.length}
            </span>
          </div>
          <button
            type="button"
            onClick={fetchObservaciones}
            disabled={loadingObs}
            className="p-1 rounded-md text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
            title="Refrescar bitácora"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingObs ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <form onSubmit={handleGuardarObservacion} className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIAS_OBS.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setObsCategoria(cat)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                  obsCategoria === cat
                    ? 'bg-indigo-brand text-white'
                    : 'bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={obsTexto}
              onChange={(e) => setObsTexto(e.target.value)}
              placeholder={`Añadir observación manual de ${obsCategoria.toLowerCase()}...`}
              className="flex-1 px-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white placeholder:text-slate-muted focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingObs || !obsTexto.trim()}
              className="px-3 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{savingObs ? 'Guardando...' : 'Guardar'}</span>
            </button>
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={obsFijarFinal}
              onChange={(e) => setObsFijarFinal(e.target.checked)}
              className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
            />
            <span>Fijar también como Comentario Final del pedido</span>
          </label>
        </form>

        {/* Lista cronológica de observaciones y gestiones */}
        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
          {loadingObs && observaciones.length === 0 ? (
            <div className="text-[11px] text-slate-muted py-3 text-center">Cargando observaciones...</div>
          ) : observaciones.length > 0 ? (
            observaciones.map((item) => {
              const cat = item.meta?.categoria || (
                item.tipo_evento.includes('CARGA') ? 'Carga' :
                item.tipo_evento.includes('DESCARGA') ? 'Descarga' :
                item.tipo_evento.includes('LLAMADA') ? 'Llamada' :
                item.tipo_evento.includes('ALERTA') ? 'WhatsApp' : 'Evento'
              );
              const siglas = item.meta?.siglas || (item.usuario_email ? item.usuario_email.split('@')[0].slice(0, 4).toUpperCase() : 'SYS');
              const fechaFmt = item.creado_en
                ? new Date(item.creado_en).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                : '';

              return (
                <div
                  key={item.id}
                  className="px-3 py-2 rounded-lg bg-mist/70 dark:bg-slate-950/70 border border-slate-border/70 dark:border-slate-800 text-xs flex flex-col gap-0.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <div className="flex items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-semibold text-indigo-brand dark:text-blue-400">
                        {cat}
                      </span>
                      <span className="font-mono font-bold text-navy dark:text-slate-200">{siglas}</span>
                    </div>
                    <span className="font-mono text-slate-muted tabular-nums">{fechaFmt}</span>
                  </div>
                  <p className="text-xs text-navy dark:text-slate-200 leading-snug">{item.detalle}</p>
                </div>
              );
            })
          ) : (
            <div className="text-[11px] text-slate-muted py-2">
              Aún no hay observaciones manuales registradas para este pedido.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
