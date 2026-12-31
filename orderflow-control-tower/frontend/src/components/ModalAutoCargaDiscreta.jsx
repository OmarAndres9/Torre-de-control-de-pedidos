import React, { useState, useEffect, useCallback } from 'react';
import {
  X, ShieldCheck, Clock, Play, Pause, RefreshCw, FlaskConical,
  CheckCircle2, AlertTriangle, RotateCcw, Send, Loader2, Phone,
  PhoneOff, Truck, BellRing, Copy, Check, SkipForward, MessageSquare
} from 'lucide-react';

const STATUS_LABELS = {
  disabled: { label: 'Desactivado', color: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  idle: { label: 'Vigilando cargas sin hora', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' },
  waiting_delay: { label: 'Pausa irregular entre envíos', color: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' },
  batch_cooldown: { label: 'Descanso de lote anti-spam', color: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
  sending: { label: 'Escribiendo y enviando...', color: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300' },
  rate_limited: { label: 'Tope horario/diario alcanzado', color: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' },
  error: { label: 'Error temporal', color: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' },
};

function formatCountdown(sec) {
  if (sec === null || sec === undefined) return '—';
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}

function formatMinutosRestantes(min) {
  if (min === null || min === undefined) return '—';
  const n = Number(min);
  if (n > 60) {
    const h = Math.floor(n / 60);
    const m = n % 60;
    return `en ${h}h ${m}m`;
  }
  if (n > 0) return `en ${n} min`;
  if (n === 0) return 'ahora';
  return `hace ${Math.abs(n)} min`;
}

export default function ModalAutoCargaDiscreta({
  isOpen,
  onClose,
  session,
  gestorIniciales = 'OP',
  initialTab = 'carga_llamadas',
  onRefreshPedidos,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [workingAction, setWorkingAction] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null); // { tipo: 'ok'|'warn'|'err', texto }
  const [notaLlamada, setNotaLlamada] = useState('');
  const [waPreviewOpen, setWaPreviewOpen] = useState(false);
  const [waDraft, setWaDraft] = useState('');
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [selectedIndexByTab, setSelectedIndexByTab] = useState({ carga_llamadas: 0, descarga_llamadas: 0 });

  const [form, setForm] = useState({
    minutos_antes: 90,
    minutos_despues: 45,
    minutos_antes_descarga: 90,
    minutos_despues_descarga: 60,
    horas_antes_sin_hora: 12,
    delay_min_seg: 45,
    delay_max_seg: 165,
    pausa_lote_cada: 7,
    pausa_lote_min_seg: 180,
    pausa_lote_max_seg: 360,
    max_por_hora: 22,
    max_por_dia: 120,
    simular_escribiendo: true,
  });
  const [formDirty, setFormDirty] = useState(false);

  useEffect(() => {
    if (isOpen && initialTab) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  const authHeaders = useCallback(() => {
    const h = { 'Content-Type': 'application/json' };
    if (session?.access_token) h['Authorization'] = `Bearer ${session.access_token}`;
    return h;
  }, [session?.access_token]);

  const syncFormFromConfig = useCallback((cfg) => {
    if (!cfg) return;
    setForm({
      minutos_antes: cfg.minutos_antes ?? 90,
      minutos_despues: cfg.minutos_despues ?? 45,
      minutos_antes_descarga: cfg.minutos_antes_descarga ?? 90,
      minutos_despues_descarga: cfg.minutos_despues_descarga ?? 60,
      horas_antes_sin_hora: cfg.horas_antes_sin_hora ?? 12,
      delay_min_seg: cfg.delay_min_seg ?? 45,
      delay_max_seg: cfg.delay_max_seg ?? 165,
      pausa_lote_cada: cfg.pausa_lote_cada ?? 7,
      pausa_lote_min_seg: cfg.pausa_lote_min_seg ?? 180,
      pausa_lote_max_seg: cfg.pausa_lote_max_seg ?? 360,
      max_por_hora: cfg.max_por_hora ?? 22,
      max_por_dia: cfg.max_por_dia ?? 120,
      simular_escribiendo: cfg.simular_escribiendo !== false,
    });
    setFormDirty(false);
  }, []);

  const fetchStatus = useCallback(async (syncForm = false) => {
    try {
      const res = await fetch('/api/whatsapp/colas-operativas/status', {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
      setError('');
      if (syncForm && json?.config) {
        syncFormFromConfig(json.config);
      }
    } catch (err) {
      setError(`No se pudo consultar el estado de las colas: ${err.message}`);
    }
  }, [authHeaders, syncFormFromConfig]);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setFeedback(null);
    fetchStatus(true).finally(() => setLoading(false));
    const timer = setInterval(() => {
      fetchStatus(false);
    }, 8000);
    return () => clearInterval(timer);
  }, [isOpen, fetchStatus]);

  const colaCargaLlamadas = data?.cola_llamadas_carga || [];
  const colaDescargaLlamadas = data?.cola_llamadas_descarga || [];
  const activeCallQueue = activeTab === 'descarga_llamadas' ? colaDescargaLlamadas : colaCargaLlamadas;
  const activeIdxRaw = selectedIndexByTab[activeTab] || 0;
  const activeIdx = activeIdxRaw < activeCallQueue.length ? activeIdxRaw : 0;
  const currentCallItem = activeCallQueue[activeIdx] || null;

  useEffect(() => {
    if (currentCallItem) {
      setWaDraft(currentCallItem.mensaje_wa_sugerido || '');
      setNotaLlamada('');
      setWaPreviewOpen(false);
    }
  }, [currentCallItem?.pedido_id, activeTab]);

  const updateConfig = async (patch) => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/whatsapp/auto-carga/config', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.detail || `HTTP ${res.status}`);
      }
      const json = await res.json();
      setData(json);
      syncFormFromConfig(json?.config);
      setFeedback({ tipo: 'ok', texto: 'Configuración actualizada correctamente.' });
    } catch (err) {
      setError(`Error guardando configuración: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleResetSent = async (onlyTest = true) => {
    setSaving(true);
    try {
      const res = await fetch('/api/whatsapp/auto-carga/reset-sent', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ only_test: onlyTest }),
      });
      if (res.ok) {
        const json = await res.json();
        setData(json);
        setFeedback({ tipo: 'ok', texto: `Reiniciados ${json?.reset_result?.removed ?? 0} registros.` });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPhone = (phone) => {
    if (!phone) return;
    navigator.clipboard?.writeText(`+${phone}`).catch(() => {});
    setCopiedPhone(true);
    setTimeout(() => setCopiedPhone(false), 1800);
  };

  const ejecutarAccionCola = async (tipo, pedidoId, accion, customWa = null) => {
    if (!pedidoId || workingAction) return;
    setWorkingAction(accion);
    setError('');
    setFeedback(null);
    try {
      const res = await fetch('/api/whatsapp/colas-operativas/accion', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          tipo,
          pedido_id: pedidoId,
          accion,
          siglas: gestorIniciales,
          nota: notaLlamada.trim() || null,
          mensaje_whatsapp: accion === 'no_contesto_skip_wa' ? (customWa || waDraft || null) : null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.detail || `HTTP ${res.status}`);
      }
      setData(json);
      setNotaLlamada('');
      setWaPreviewOpen(false);
      setSelectedIndexByTab((prev) => ({ ...prev, [activeTab]: 0 }));

      const r = json.action_result || {};
      if (accion === 'contesto') {
        setFeedback({
          tipo: 'ok',
          texto: `✅ Llamada registrada con trazabilidad para #${pedidoId}. Pasando al siguiente conductor.`,
        });
      } else if (accion === 'no_contesto_skip_wa') {
        setFeedback({
          tipo: r.whatsapp_error ? 'warn' : 'ok',
          texto: r.whatsapp_error
            ? `⏭️ Skip realizado en #${pedidoId}, pero hubo aviso con WhatsApp: ${r.whatsapp_error}`
            : `📵 No contestó #${pedidoId} → Skip + WhatsApp enviado con trazabilidad. Pasando al siguiente.`,
        });
      } else if (accion === 'posponer') {
        setFeedback({
          tipo: 'ok',
          texto: `⏭️ Pedido #${pedidoId} pospuesto 15 min. Pasando al siguiente.`,
        });
      } else if (accion === 'reabrir') {
        setFeedback({
          tipo: 'ok',
          texto: `🔄 Pedido #${pedidoId} devuelto a la cola pendiente.`,
        });
      }
      if (onRefreshPedidos) onRefreshPedidos();
    } catch (err) {
      setError(`No se pudo completar la acción: ${err.message}`);
    } finally {
      setWorkingAction('');
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const cfg = data?.config || {};
  const rt = data?.runtime || {};
  const metrics = data?.metrics || {};
  const queueSinHora = data?.queue_preview || [];
  const sentToday = data?.sent_today || [];
  const gestionadosCarga = data?.gestionados_carga || [];
  const gestionadosDescarga = data?.gestionados_descarga || [];
  const statusInfo = STATUS_LABELS[rt.status || 'disabled'] || STATUS_LABELS.disabled;

  const renderCallQueuePanel = (tipo) => {
    const isDescarga = tipo === 'descarga';
    const lista = isDescarga ? colaDescargaLlamadas : colaCargaLlamadas;
    const gestionados = isDescarga ? gestionadosDescarga : gestionadosCarga;
    const item = lista[activeIdx] || null;
    const minAntesLabel = isDescarga ? (cfg.minutos_antes_descarga ?? 90) : (cfg.minutos_antes ?? 90);

    return (
      <div className="space-y-4">
        {/* Banner explicativo */}
        <div className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
          isDescarga
            ? 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/70 text-indigo-900 dark:text-indigo-200'
            : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-200'
        }`}>
          <div className="flex items-center gap-2">
            <BellRing className="w-4 h-4 shrink-0" />
            <span>
              {isDescarga
                ? `Cola de Descarga (${minAntesLabel} min antes, hora España): llama al conductor en turno. Si no contesta, haz Skip + WhatsApp y sigue con el siguiente.`
                : `Cola de Carga CON hora (${minAntesLabel} min antes, hora España): llama al conductor en turno. Si no contesta, haz Skip + WhatsApp y sigue con el siguiente.`}
            </span>
          </div>
          <span className="font-bold shrink-0 tabular-nums">
            {lista.length} pendiente{lista.length === 1 ? '' : 's'}
          </span>
        </div>

        {/* Tarjeta del conductor EN TURNO ACTUAL */}
        {item ? (
          <div className="rounded-2xl border-2 border-rose-300 dark:border-rose-700/80 bg-gradient-to-br from-white to-rose-50/40 dark:from-slate-900 dark:to-rose-950/20 p-4 shadow-sm space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white flex items-center gap-1 animate-pulse">
                    <Phone className="w-3 h-3" /> DEBE LLAMAR AL CONDUCTOR
                  </span>
                  <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Pedido #{item.pedido_id}
                  </span>
                  {item.cliente && (
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-semibold">
                      {item.cliente}
                    </span>
                  )}
                  {item.zona && (
                    <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 text-[11px] font-semibold">
                      {item.zona}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-semibold">{item.origen}</span> → <span className="font-semibold text-slate-900 dark:text-white">{item.destino}</span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-3 flex-wrap">
                  <span>{isDescarga ? 'Hora descarga' : 'Hora carga'}: <strong className="text-slate-800 dark:text-slate-200">{item.hora_hito}</strong></span>
                  {item.conductor && <span>Transportista/Conductor: <strong>{item.conductor}</strong></span>}
                  {item.matricula && <span>Matrícula: <strong>{item.matricula}</strong></span>}
                </div>
              </div>

              <div className="flex flex-col items-end gap-1.5">
                <span className={`px-2.5 py-1 rounded-lg text-xs font-bold tabular-nums ${
                  item.minutos_restantes <= 15
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                }`}>
                  {formatMinutosRestantes(item.minutos_restantes)}
                </span>
                <span className="text-[11px] text-slate-400">
                  Turno {activeIdx + 1} de {lista.length}
                </span>
              </div>
            </div>

            {/* Teléfono listo para llamar / copiar */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                  <Phone className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Teléfono del conductor</div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white font-mono">
                    {item.phone ? `+${item.phone}` : 'Sin teléfono registrado'}
                  </div>
                </div>
              </div>
              {item.phone && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyPhone(item.phone)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedPhone ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedPhone ? 'Copiado' : 'Copiar tel.'}
                  </button>
                  <a
                    href={`tel:+${item.phone}`}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Phone className="w-3.5 h-3.5" /> Llamar
                  </a>
                </div>
              )}
            </div>

            {/* Nota rápida + editor opcional del mensaje WhatsApp de respaldo */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={notaLlamada}
                  onChange={(e) => setNotaLlamada(e.target.value)}
                  placeholder="Nota opcional de la llamada para trazabilidad (ej. llega en 20 min, esperando muelle...)"
                  className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => setWaPreviewOpen((v) => !v)}
                  className="px-2.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 cursor-pointer shrink-0"
                  title="Ver o editar el mensaje de WhatsApp que se enviará si no contesta"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {waPreviewOpen ? 'Ocultar WA' : 'Ver msg WA'}
                </button>
              </div>

              {waPreviewOpen && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Mensaje de WhatsApp automático si pulsas &quot;No contestó → Skip + WhatsApp&quot;:
                  </div>
                  <textarea
                    rows={3}
                    value={waDraft}
                    onChange={(e) => setWaDraft(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            {/* Botones principales de resolución */}
            <div className="flex items-center justify-between gap-2.5 flex-wrap pt-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  disabled={!!workingAction}
                  onClick={() => ejecutarAccionCola(tipo, item.pedido_id, 'contesto')}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {workingAction === 'contesto' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  Contestó · Registrar y siguiente
                </button>

                <button
                  type="button"
                  disabled={!!workingAction}
                  onClick={() => ejecutarAccionCola(tipo, item.pedido_id, 'no_contesto_skip_wa', waDraft)}
                  className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {workingAction === 'no_contesto_skip_wa' ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneOff className="w-4 h-4" />}
                  No contestó → Skip + Enviar WhatsApp
                </button>
              </div>

              <button
                type="button"
                disabled={!!workingAction}
                onClick={() => ejecutarAccionCola(tipo, item.pedido_id, 'posponer')}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1 cursor-pointer"
              >
                <SkipForward className="w-3.5 h-3.5" /> Posponer 15m
              </button>
            </div>
          </div>
        ) : (
          <div className="p-6 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-1.5">
            <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
            <div className="text-sm font-bold text-slate-800 dark:text-slate-200">
              No hay llamadas pendientes en la Cola de {isDescarga ? 'Descarga' : 'Carga'}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Cuando un pedido entre en la ventana de {minAntesLabel} min antes de su hora de {isDescarga ? 'descarga' : 'carga'} (hora España), aparecerá aquí con notificación automática.
            </div>
          </div>
        )}

        {/* Lista de siguientes en cola + Gestionados hoy */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-500" />
                En cola ({lista.length})
              </span>
              <span className="text-[11px] text-slate-500">Ordenados por urgencia</span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
              {lista.length === 0 ? (
                <div className="p-4 text-xs text-slate-400 text-center">Sin pedidos en cola ahora.</div>
              ) : (
                lista.map((it, idx) => (
                  <button
                    key={it.pedido_id}
                    type="button"
                    onClick={() => setSelectedIndexByTab((prev) => ({ ...prev, [activeTab]: idx }))}
                    className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      idx === activeIdx
                        ? 'bg-rose-50/80 dark:bg-rose-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                        {idx === activeIdx && <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />}
                        #{it.pedido_id} · {it.destino}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {it.phone ? `+${it.phone}` : 'Sin tel.'} · {isDescarga ? 'Desc.' : 'Carga'} {it.hora_hito}
                        {it.pospuesto ? ' · Pospuesto' : ''}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300 text-[11px] font-semibold shrink-0 tabular-nums">
                      {formatMinutosRestantes(it.minutos_restantes)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                Gestionados hoy ({gestionados.length})
              </span>
              <span className="text-[11px] text-slate-500">Con trazabilidad</span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
              {gestionados.length === 0 ? (
                <div className="p-4 text-xs text-slate-400 text-center">
                  Aún no hay llamadas gestionadas hoy en esta cola.
                </div>
              ) : (
                gestionados.map((g) => (
                  <div key={g.pedido_id} className="px-3.5 py-2 text-xs flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        #{g.pedido_id} · {g.destino}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {g.hora_espana} ({g.siglas}) · {g.accion === 'contesto' ? 'Llamada contestada' : 'Skip + WhatsApp enviado'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        g.accion === 'contesto'
                          ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : 'bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300'
                      }`}>
                        {g.accion === 'contesto' ? 'Contestó' : 'Skip + WA'}
                      </span>
                      <button
                        type="button"
                        disabled={!!workingAction}
                        onClick={() => ejecutarAccionCola(tipo, g.pedido_id, 'reabrir')}
                        className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        title="Devolver a la cola pendiente"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Colas Operativas de Carga y Descarga"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Colas Operativas de Carga y Descarga
                </h2>
                {data?.hora_espana && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    🇪🇸 Hora España: {data.hora_espana}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Con hora (Carga/Descarga): alerta de llamada 90m antes + Skip con WhatsApp · Sin hora de carga: WhatsApp automático 12h antes.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fetchStatus(false)}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="Actualizar colas"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 overflow-x-auto bg-slate-50/50 dark:bg-slate-900/50">
          <button
            type="button"
            onClick={() => setActiveTab('carga_llamadas')}
            className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
              activeTab === 'carga_llamadas'
                ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Phone className="w-3.5 h-3.5" />
            Cola de Carga (90 min)
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
              (metrics.llamadas_carga_pendientes || 0) > 0
                ? 'bg-rose-600 text-white'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
            }`}>
              {metrics.llamadas_carga_pendientes ?? 0}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('descarga_llamadas')}
            className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
              activeTab === 'descarga_llamadas'
                ? 'border-indigo-500 text-indigo-700 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            Cola de Descarga (90 min)
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
              (metrics.llamadas_descarga_pendientes || 0) > 0
                ? 'bg-rose-600 text-white'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
            }`}>
              {metrics.llamadas_descarga_pendientes ?? 0}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('carga_sin_hora')}
            className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
              activeTab === 'carga_sin_hora'
                ? 'border-emerald-500 text-emerald-700 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Send className="w-3.5 h-3.5" />
            Carga Sin Hora (Auto-WA 12h)
            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
              {metrics.queued_count ?? 0}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {feedback && (
            <div className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
              feedback.tipo === 'warn'
                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
            }`}>
              <span>{feedback.texto}</span>
              <button type="button" onClick={() => setFeedback(null)} className="text-[11px] opacity-70 hover:opacity-100 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {activeTab === 'carga_llamadas' && renderCallQueuePanel('carga')}
          {activeTab === 'descarga_llamadas' && renderCallQueuePanel('descarga')}

          {activeTab === 'carga_sin_hora' && (
            <div className="space-y-5">
              {/* Controles principales Auto-WA 12h sin hora de carga */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                      Motor Auto-WhatsApp (Sin Hora de Carga)
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${statusInfo.color}`}>
                        {statusInfo.label}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Envía WhatsApp automático {cfg.horas_antes_sin_hora ?? 12}h antes (hora España) con trazabilidad a pedidos sin hora de carga.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => updateConfig({ enabled: !cfg.enabled })}
                    className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                      cfg.enabled
                        ? 'bg-rose-600 hover:bg-rose-700 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    }`}
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : cfg.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {cfg.enabled ? 'Pausar' : 'Activar'}
                  </button>
                </div>

                <div className="p-4 rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <FlaskConical className="w-4 h-4 text-amber-600" />
                      Modo Solo Pruebas (TEST-*)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {cfg.test_only
                        ? 'Seguro: solo envía auto-WA 12h a pedidos TEST-* / PRUEBA.'
                        : 'Producción: envía auto-WA 12h a TODOS los pedidos sin hora de carga.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => updateConfig({ test_only: !cfg.test_only })}
                    className={`px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors shrink-0 ${
                      cfg.test_only
                        ? 'bg-amber-600 hover:bg-amber-700 text-white'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-600'
                    }`}
                  >
                    {cfg.test_only ? 'Solo TEST (ON)' : 'Todos (Prod)'}
                  </button>
                </div>
              </div>

              {/* Métricas en vivo */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Sin hora en cola (12h)</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                    {metrics.queued_count ?? 0}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Última hora (tope)</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                    {metrics.sent_last_hour ?? 0} / {metrics.max_por_hora ?? 22}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Enviados hoy</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                    {metrics.sent_today_count ?? 0} / {metrics.max_por_dia ?? 120}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Próximo envío
                  </div>
                  <div className="text-xl font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                    {formatCountdown(rt.seconds_until_next)}
                  </div>
                </div>
              </div>

              {/* Parámetros */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    Parámetros de Ventanas (Hora España) y Anti-Spam
                  </h3>
                  {formDirty && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => updateConfig(form)}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      Guardar parámetros
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Horas antes (sin hora)</span>
                    <input
                      type="number"
                      min={2}
                      max={36}
                      value={form.horas_antes_sin_hora}
                      onChange={(e) => { setForm({ ...form, horas_antes_sin_hora: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Min antes llamada Carga</span>
                    <input
                      type="number"
                      min={15}
                      max={240}
                      value={form.minutos_antes}
                      onChange={(e) => { setForm({ ...form, minutos_antes: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Min antes llamada Desc.</span>
                    <input
                      type="number"
                      min={15}
                      max={240}
                      value={form.minutos_antes_descarga}
                      onChange={(e) => { setForm({ ...form, minutos_antes_descarga: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Tope máx / hora</span>
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={form.max_por_hora}
                      onChange={(e) => { setForm({ ...form, max_por_hora: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Espera mín (seg)</span>
                    <input
                      type="number"
                      min={25}
                      max={600}
                      value={form.delay_min_seg}
                      onChange={(e) => { setForm({ ...form, delay_min_seg: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Espera máx (seg)</span>
                    <input
                      type="number"
                      min={40}
                      max={600}
                      value={form.delay_max_seg}
                      onChange={(e) => { setForm({ ...form, delay_max_seg: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-500 dark:text-slate-400 block">Descanso cada ~N envíos</span>
                    <input
                      type="number"
                      min={3}
                      max={20}
                      value={form.pausa_lote_cada}
                      onChange={(e) => { setForm({ ...form, pausa_lote_cada: Number(e.target.value) }); setFormDirty(true); }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                    />
                  </label>
                  <label className="flex items-center gap-2 pt-5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.simular_escribiendo}
                      onChange={(e) => { setForm({ ...form, simular_escribiendo: e.target.checked }); setFormDirty(true); }}
                      className="rounded border-slate-300"
                    />
                    <span className="text-slate-700 dark:text-slate-300 font-medium">Simular &quot;escribiendo...&quot;</span>
                  </label>
                </div>
              </div>

              {/* Cola sin hora y Enviados hoy */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
                  <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                      <Send className="w-3.5 h-3.5 text-sky-500" />
                      En cola sin hora ({queueSinHora.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Ventana {cfg.horas_antes_sin_hora ?? 12}h antes</span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
                    {queueSinHora.length === 0 ? (
                      <div className="p-4 text-xs text-slate-400 text-center">
                        No hay pedidos sin hora de carga dentro de la ventana de {cfg.horas_antes_sin_hora ?? 12} horas antes.
                      </div>
                    ) : (
                      queueSinHora.map((item) => (
                        <div key={item.pedido_id} className="px-3.5 py-2 text-xs flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 dark:text-white truncate">
                              #{item.pedido_id} · {item.destino}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              +{item.phone} · Ref: {item.hora_carga}
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300 text-[11px] font-semibold shrink-0 tabular-nums">
                            {formatMinutosRestantes(item.minutos_para_carga)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
                  <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      Enviados hoy ({sentToday.length})
                    </span>
                    {sentToday.length > 0 && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleResetSent(true)}
                        className="text-[11px] font-semibold text-amber-600 hover:text-amber-700 flex items-center gap-1 cursor-pointer"
                        title="Limpia solo pedidos TEST-* enviados hoy para repetir pruebas"
                      >
                        <RotateCcw className="w-3 h-3" /> Reset TEST
                      </button>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
                    {sentToday.length === 0 ? (
                      <div className="p-4 text-xs text-slate-400 text-center">
                        Aún no se han enviado avisos automáticos de carga (12h antes) hoy.
                      </div>
                    ) : (
                      sentToday.map((item) => (
                        <div key={item.pedido_id} className="px-3.5 py-2 text-xs flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 dark:text-white truncate">
                              #{item.pedido_id} · {item.destino}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              +{item.phone} · Enviado {item.sent_hora_espana} · sig. espera {item.next_delay_sec}s
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                            OK
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
