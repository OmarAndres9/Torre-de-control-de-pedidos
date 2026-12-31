import React, { useState } from 'react';
import {
  Cpu, CheckCircle2, X, RefreshCw, Users, ShieldCheck, ExternalLink,
  AlertTriangle, FileText, Clock, MessageSquare
} from 'lucide-react';

const CATEGORY_META = {
  CIERRE_PEDIDOS: {
    label: 'Cierre / Descarga',
    cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800',
  },
  PEDIDOS_NUEVOS_ACTUALIZADOS: {
    label: 'Pedidos nuevos / Actualizados',
    cls: 'bg-indigo-soft dark:bg-blue-950/60 text-indigo-brand dark:text-blue-200 border-blue-300 dark:border-blue-800',
  },
  CAMBIO_DATOS: {
    label: 'Cambio de datos',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800',
  },
  ANULACION: {
    label: 'Posible anulación',
    cls: 'bg-rose-soft dark:bg-rose-950/60 text-rose-ink dark:text-rose-200 border-rose-300 dark:border-rose-800',
  },
  INCIDENCIA_RETRASO: {
    label: 'Incidencia / Retraso',
    cls: 'bg-rose-soft dark:bg-rose-950/60 text-rose-ink dark:text-rose-200 border-rose-300 dark:border-rose-800',
  },
  HITO_CARGA_RUTA: {
    label: 'Carga / En ruta',
    cls: 'bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 border-sky-300 dark:border-sky-800',
  },
  NOVEDAD_OPERATIVA: {
    label: 'Novedad operativa',
    cls: 'bg-mist dark:bg-slate-800 text-navy dark:text-slate-200 border-slate-border dark:border-slate-700',
  },
};

function formatTimeShort(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString([], {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch (_) {
    return '';
  }
}

const BandejaIAGrupos = React.memo(function BandejaIAGrupos({
  items = [],
  pendingCount = 0,
  filterEstado = 'pendiente',
  loading = false,
  scanning = false,
  actionFeedback = '',
  allPedidos = [],
  onChangeFilter,
  onScanRecent,
  onApprove,
  onReject,
  onOpenGroupChat,
  onSelectPedido,
  onClose,
}) {
  const [pedidosDraftById, setPedidosDraftById] = useState({});
  const [notaDraftById, setNotaDraftById] = useState({});
  const [busyId, setBusyId] = useState(null);

  const handleAction = async (sug, mode) => {
    setBusyId(sug.id);
    try {
      if (mode === 'reject') {
        await onReject(sug.id);
        return;
      }
      const rawDraft = pedidosDraftById[sug.id];
      const pedidosOverride =
        rawDraft !== undefined
          ? rawDraft
              .split(/[\s,;]+/)
              .map((s) => s.trim().replace(/^#/, '').toUpperCase())
              .filter(Boolean)
          : sug.pedidos_detectados || [];
      const nota = (notaDraftById[sug.id] || '').trim();
      await onApprove(sug.id, {
        pedidos_override: pedidosOverride,
        nota_gestor: nota || null,
        solo_observacion: mode === 'obs_only',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Bandeja IA de Grupos WhatsApp pendiente de validación"
      className="rounded-xl bg-paper dark:bg-slate-900 border border-indigo-brand/35 dark:border-blue-800/70 p-4 space-y-3 shrink-0 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <Cpu className="w-4 h-4 text-indigo-brand dark:text-blue-400 shrink-0" />
          <h2 className="font-display font-bold text-sm text-navy dark:text-white">
            IA Lectura de Grupos ({pendingCount} por validar)
          </h2>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px] font-medium text-emerald-800 dark:text-emerald-200">
            <ShieldCheck className="w-3 h-3 shrink-0" />
            <span>Nada se aplica sin tu aval</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="inline-flex rounded-lg border border-slate-border dark:border-slate-700 overflow-hidden text-[11px]">
            <button
              type="button"
              onClick={() => onChangeFilter('pendiente')}
              className={`px-2.5 py-1 font-semibold cursor-pointer ${
                filterEstado === 'pendiente'
                  ? 'bg-indigo-brand text-white'
                  : 'bg-mist dark:bg-slate-800 text-slate-muted hover:text-navy dark:hover:text-white'
              }`}
            >
              Pendientes ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter('todas')}
              className={`px-2.5 py-1 font-semibold cursor-pointer ${
                filterEstado === 'todas'
                  ? 'bg-indigo-brand text-white'
                  : 'bg-mist dark:bg-slate-800 text-slate-muted hover:text-navy dark:hover:text-white'
              }`}
            >
              Historial
            </button>
          </div>

          <button
            type="button"
            disabled={scanning}
            onClick={onScanRecent}
            title="Escanear mensajes de grupos de las últimas 24h en busca de pedidos cerrados, nuevos o incidencias"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin text-indigo-brand' : ''}`} />
            <span>{scanning ? 'Analizando...' : 'Analizar grupos (24h)'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel IA de grupos"
            className="p-1 rounded-md text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {actionFeedback && (
        <div className="px-3 py-1.5 rounded-lg bg-indigo-soft/70 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-xs text-indigo-brand dark:text-blue-200 font-medium">
          {actionFeedback}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-muted">
          <RefreshCw className="w-4 h-4 animate-spin mx-auto mb-1.5 text-indigo-brand" />
          Cargando avisos de grupos...
        </div>
      ) : items.length === 0 ? (
        <div className="py-5 px-4 rounded-lg bg-mist/60 dark:bg-slate-950/60 border border-dashed border-slate-border dark:border-slate-800 text-center space-y-1.5">
          <p className="text-xs font-semibold text-navy dark:text-slate-200">
            {filterEstado === 'pendiente'
              ? 'No hay novedades de grupos pendientes de validar.'
              : 'Aún no hay sugerencias registradas.'}
          </p>
          <p className="text-[11px] text-slate-muted">
            Cuando en un grupo avisen de pedidos cerrados, pedidos nuevos/actualizados, cambios de matrícula o incidencias, aparecerán aquí para que los valides antes de integrarlos.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-[340px] overflow-y-auto pr-1">
          {items.map((sug) => {
            const meta = CATEGORY_META[sug.categoria] || CATEGORY_META.NOVEDAD_OPERATIVA;
            const isPending = sug.estado === 'pendiente';
            const isBusy = busyId === sug.id;
            const draftPedidos =
              pedidosDraftById[sug.id] !== undefined
                ? pedidosDraftById[sug.id]
                : (sug.pedidos_detectados || []).join(', ');
            const hasStructuredUpdate = sug.update_propuesto && Object.keys(sug.update_propuesto).length > 0;

            return (
              <div
                key={sug.id}
                className={`rounded-xl border p-3 space-y-2.5 text-xs ${
                  isPending
                    ? 'bg-mist/50 dark:bg-slate-950/70 border-slate-border dark:border-slate-800'
                    : 'bg-paper/60 dark:bg-slate-900/50 border-slate-border/60 dark:border-slate-800/60 opacity-80'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                    <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${meta.cls}`}>
                      {meta.label}
                    </span>
                    <span className="inline-flex items-center gap-1 font-semibold text-navy dark:text-slate-100 truncate">
                      <Users className="w-3 h-3 text-teal-dot shrink-0" />
                      <span className="truncate">{sug.nombre_grupo || 'Grupo'}</span>
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[10px] text-slate-muted shrink-0">
                    <Clock className="w-3 h-3" />
                    {formatTimeShort(sug.creado_en)}
                  </span>
                </div>

                {/* Mensaje original citado */}
                <div className="rounded-lg bg-paper dark:bg-slate-900 border border-slate-border/70 dark:border-slate-800 px-2.5 py-2 space-y-1">
                  <div className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400">
                    {sug.remitente || 'Participante'} escribió:
                  </div>
                  <p className="text-xs text-navy dark:text-slate-200 whitespace-pre-wrap break-words line-clamp-3">
                    {sug.mensaje_original}
                  </p>
                </div>

                {/* Acción propuesta */}
                <div className="flex items-start gap-1.5 text-[11px] text-navy dark:text-slate-300">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-dot shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Propuesta IA: </span>
                    <span>{sug.accion_propuesta}</span>
                  </div>
                </div>

                {/* Pedidos detectados (clicables si existen en allPedidos) */}
                {(sug.pedidos_detectados || []).length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] font-semibold uppercase text-slate-muted">Detectados:</span>
                    {sug.pedidos_detectados.map((pid) => {
                      const matchPed = allPedidos.find((p) => String(p.pedido).toUpperCase() === String(pid).toUpperCase());
                      return matchPed && onSelectPedido ? (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => onSelectPedido(matchPed)}
                          title="Abrir ficha del pedido"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-soft dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 font-mono text-[11px] font-semibold text-indigo-brand dark:text-blue-300 hover:bg-indigo-brand hover:text-white cursor-pointer"
                        >
                          <span>#{pid}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </button>
                      ) : (
                        <span
                          key={pid}
                          className="px-1.5 py-0.5 rounded bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-mono text-[11px] font-semibold text-navy dark:text-slate-200"
                        >
                          #{pid}
                        </span>
                      );
                    })}
                  </div>
                )}

                {isPending ? (
                  <div className="space-y-2 pt-1 border-t border-slate-border/60 dark:border-slate-800">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={draftPedidos}
                        onChange={(e) => setPedidosDraftById((prev) => ({ ...prev, [sug.id]: e.target.value }))}
                        placeholder="Pedidos a actualizar (ej: 28501234, 28501235)"
                        className="px-2.5 py-1.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 font-mono text-[11px] text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
                      />
                      <input
                        type="text"
                        value={notaDraftById[sug.id] || ''}
                        onChange={(e) => setNotaDraftById((prev) => ({ ...prev, [sug.id]: e.target.value }))}
                        placeholder="Nota opcional del gestor..."
                        className="px-2.5 py-1.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-[11px] text-navy dark:text-white focus:border-indigo-brand focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onOpenGroupChat?.(sug.grupo_jid)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-slate-muted hover:text-indigo-brand dark:hover:text-blue-400 cursor-pointer"
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>Ver grupo</span>
                      </button>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleAction(sug, 'reject')}
                          className="px-2.5 py-1 rounded-md border border-slate-border dark:border-slate-700 bg-paper dark:bg-slate-800 text-[11px] font-semibold text-slate-muted hover:text-rose-ink hover:border-rose-dot cursor-pointer disabled:opacity-50"
                        >
                          Descartar
                        </button>
                        {hasStructuredUpdate && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAction(sug, 'obs_only')}
                            title="Guardar solo como observación en el pedido sin cambiar su estado"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-border dark:border-slate-700 bg-paper dark:bg-slate-800 text-[11px] font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand cursor-pointer disabled:opacity-50"
                          >
                            <FileText className="w-3 h-3" />
                            <span>Solo nota</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleAction(sug, 'approve')}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50 shadow-xs"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isBusy ? 'Aplicando...' : 'Validar y aplicar'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="pt-1.5 border-t border-slate-border/60 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                    <span className={`font-semibold ${sug.estado === 'aprobada' ? 'text-teal-dot' : 'text-slate-muted'}`}>
                      {sug.estado === 'aprobada' ? '✓ Validada y aplicada' : '✕ Descartada'}
                      {sug.resuelto_por ? ` por ${sug.resuelto_por.split('@')[0]}` : ''}
                    </span>
                    {sug.resultado_detalle && (
                      <span className="text-slate-muted truncate" title={sug.resultado_detalle}>
                        {sug.resultado_detalle}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});

export default BandejaIAGrupos;
