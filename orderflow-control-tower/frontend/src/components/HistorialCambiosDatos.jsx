import React, { useState, useEffect, useCallback } from 'react';
import {
  History,
  RefreshCw,
  Clock,
  FileSpreadsheet,
  User,
  ArrowRight,
  Flag,
  CheckCircle2,
  AlertCircle,
  Plus,
  X,
  Send
} from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || '';

const CAMPOS_SOLICITUD = [
  { value: 'hora_entrega_drive', label: 'Hora de entrega' },
  { value: 'fecha_entrega_drive', label: 'Fecha de entrega' },
  { value: 'remolque', label: 'Remolque' },
  { value: 'matricula', label: 'Matrícula tractora' },
  { value: 'conductor', label: 'Conductor' },
  { value: 'telefono', label: 'Teléfono' },
  { value: 'ajeno', label: 'Transportista / Ajeno' },
  { value: 'referencia', label: 'Referencia' },
  { value: 'lugar_destino', label: 'Lugar de descarga' },
  { value: 'observaciones', label: 'Observaciones' },
  { value: 'general', label: 'Dato general' },
];

function formatFechaHoraCorta(iso) {
  if (!iso) return 'Inicio';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('es-ES', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

export default function HistorialCambiosDatos({ pedido, session, role, refreshKey = 0, onDirtyChange, onCambiosLoaded }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [vista, setVista] = useState('campos'); // 'campos' | 'cronologico'

  // Formulario ligero de Solicitar Corrección
  const [showSolicitudForm, setShowSolicitudForm] = useState(false);
  const [campoSol, setCampoSol] = useState('hora_entrega_drive');
  const [valorEsperado, setValorEsperado] = useState('');
  const [notaSol, setNotaSol] = useState('');
  const [enviandoSol, setEnviandoSol] = useState(false);
  const [feedbackSol, setFeedbackSol] = useState('');

  useEffect(() => {
    if (!onDirtyChange) return undefined;
    const isDirty = Boolean(showSolicitudForm && (valorEsperado.trim() || notaSol.trim()));
    onDirtyChange('solicitud_correccion', isDirty);
    return undefined;
  }, [showSolicitudForm, valorEsperado, notaSol, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.('solicitud_correccion', false);
    };
  }, [onDirtyChange]);

  const fetchCambios = useCallback(async () => {
    if (!pedido?.pedido) return;
    setLoading(true);
    setError('');
    try {
      const token = session?.access_token || '';
      const res = await fetch(`${API_BASE_URL}/api/pedidos/${encodeURIComponent(pedido.pedido)}/cambios`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const json = await res.json();
        setData(json);
        onCambiosLoaded?.(json);
      } else {
        setError('No se pudo cargar el historial de cambios');
      }
    } catch {
      setError('Error de conexión al consultar cambios');
    } finally {
      setLoading(false);
    }
  }, [pedido?.pedido, session?.access_token, role]);

  useEffect(() => {
    fetchCambios();
  }, [fetchCambios, refreshKey]);

  const handleEnviarSolicitud = async (e) => {
    e.preventDefault();
    if (!pedido?.pedido) return;
    setEnviandoSol(true);
    setFeedbackSol('');
    try {
      const token = session?.access_token || '';
      const res = await fetch(`${API_BASE_URL}/api/pedidos/${encodeURIComponent(pedido.pedido)}/solicitar-correccion`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          campo: campoSol,
          valor_esperado: valorEsperado.trim() || null,
          nota: notaSol.trim() || null,
          zona_destino: pedido.zona || null,
        }),
      });
      if (res.ok) {
        setShowSolicitudForm(false);
        setValorEsperado('');
        setNotaSol('');
        setFeedbackSol('Solicitud registrada. Se medirá cuánto tarda en cambiarse.');
        setTimeout(() => setFeedbackSol(''), 4000);
        fetchCambios();
      } else {
        setFeedbackSol('No se pudo registrar la solicitud.');
      }
    } catch {
      setFeedbackSol('Error de red al registrar la solicitud.');
    } finally {
      setEnviandoSol(false);
    }
  };

  if (!pedido?.pedido) return null;

  const porCampo = data?.por_campo || [];
  const eventos = data?.eventos || [];
  const solicitudes = data?.solicitudes || [];
  const totalCambios = data?.total_cambios || 0;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
      {/* Cabecera */}
      <div className="p-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 shrink-0">
            <History className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
              Cambios en Excel / Datos
            </h4>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {totalCambios > 0
                ? `${totalCambios} ${totalCambios === 1 ? 'cambio detectado' : 'cambios detectados'} · quién y hasta qué hora`
                : 'Trazabilidad desde → hasta por campo'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowSolicitudForm(!showSolicitudForm)}
            className="px-2 py-1 rounded-lg text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 transition flex items-center gap-1 cursor-pointer"
            title="Dejar constancia de que se solicitó un cambio a la zona"
          >
            {showSolicitudForm ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
            <span>Solicitar</span>
          </button>
          <button
            type="button"
            onClick={fetchCambios}
            disabled={loading}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 transition cursor-pointer"
            title="Actualizar historial de cambios"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin text-indigo-500' : ''}`} />
          </button>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {/* Formulario de Solicitud de Corrección */}
        {showSolicitudForm && (
          <form onSubmit={handleEnviarSolicitud} className="p-2.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70 space-y-2 text-xs">
            <div className="font-bold text-[11px] text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
              <Flag className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Registrar solicitud de corrección ({pedido.zona || 'Zona'})</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <select
                value={campoSol}
                onChange={(e) => setCampoSol(e.target.value)}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200"
              >
                {CAMPOS_SOLICITUD.map((c) => (
                  <option key={c.value} value={c.value}>{c.label}</option>
                ))}
              </select>
              <input
                type="text"
                value={valorEsperado}
                onChange={(e) => setValorEsperado(e.target.value)}
                placeholder="Valor pedido (ej: 10:30)"
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={notaSol}
                onChange={(e) => setNotaSol(e.target.value)}
                placeholder="Detalle opcional (ej: pedido por Teams a Zona Sur)"
                className="flex-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200"
              />
              <button
                type="submit"
                disabled={enviandoSol}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3 h-3" />
                <span>{enviandoSol ? '...' : 'Guardar'}</span>
              </button>
            </div>
          </form>
        )}

        {feedbackSol && (
          <div className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
            {feedbackSol}
          </div>
        )}

        {/* Solicitudes de Corrección (si existen) */}
        {solicitudes.length > 0 && (
          <div className="space-y-1.5">
            {solicitudes.map((sol, sIdx) => (
              <div
                key={sol.id || sIdx}
                className={`p-2 rounded-xl border text-[11px] space-y-1 ${
                  sol.atendida
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold flex items-center gap-1 text-slate-800 dark:text-slate-100">
                    {sol.atendida ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    )}
                    <span>Solicitud: {sol.campo_label}</span>
                  </span>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                    sol.atendida
                      ? 'bg-emerald-100 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200'
                      : 'bg-amber-100 dark:bg-amber-900 text-amber-800 dark:text-amber-200'
                  }`}>
                    {sol.atendida ? `Atendida en ${sol.tiempo_respuesta_texto || 'breve'}` : `Pendiente (${sol.tiempo_respuesta_texto || 'hoy'})`}
                  </span>
                </div>
                <div className="text-[10px] text-slate-600 dark:text-slate-300 pl-4 space-y-0.5">
                  <div>
                    Pedida el <strong className="font-mono">{formatFechaHoraCorta(sol.creado_en)}</strong>
                    {sol.solicitado_por && <> por <strong>{sol.solicitado_por.split('@')[0]}</strong></>}
                    {sol.valor_esperado && <> · esperado: <span className="font-mono font-bold">{sol.valor_esperado}</span></>}
                  </div>
                  {sol.atendida && (
                    <div className="text-emerald-700 dark:text-emerald-300 font-semibold">
                      Cambiado el <span className="font-mono">{formatFechaHoraCorta(sol.atendida_en)}</span> → <span className="font-mono">{sol.valor_nuevo}</span>
                      {sol.origen_respuesta && <> ({sol.origen_respuesta})</>}
                    </div>
                  )}
                  {sol.nota && <div className="italic text-slate-500 dark:text-slate-400">"{sol.nota}"</div>}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Selector de Vista cuando hay cambios */}
        {porCampo.length > 0 && (
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-950 p-0.5 border border-slate-200 dark:border-slate-800 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => setVista('campos')}
                className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                  vista === 'campos'
                    ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-300 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Por campo (desde → hasta)
              </button>
              <button
                type="button"
                onClick={() => setVista('cronologico')}
                className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                  vista === 'cronologico'
                    ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-300 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Por actualización ({eventos.length})
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="text-[11px] text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-xl p-2.5">
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="py-5 flex items-center justify-center text-slate-400 text-xs">
            <RefreshCw className="w-4 h-4 animate-spin text-indigo-500 mr-2" />
            <span>Cargando cambios registrados...</span>
          </div>
        ) : porCampo.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 text-center space-y-1">
            <Clock className="w-5 h-5 text-slate-400 mx-auto" />
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Sin cambios de datos registrados
            </p>
            <p className="text-[10px] text-slate-400 max-w-[290px] mx-auto leading-relaxed">
              Cuando cambie algún dato en Excel de Zonas, TMS o en la App, verás aquí qué valor tenía, hasta qué hora estuvo vigente y quién lo cambió.
            </p>
            {data?.creado_en && (
              <p className="text-[10px] font-mono text-slate-400 pt-1">
                Vigilado desde: {formatFechaHoraCorta(data.creado_en)}
              </p>
            )}
          </div>
        ) : vista === 'campos' ? (
          <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-0.5">
            {porCampo.map((grupo) => (
              <div
                key={grupo.campo}
                className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/90 dark:border-slate-800/80 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-100">
                    {grupo.label}
                  </span>
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-mono">
                    {grupo.total_cambios} {grupo.total_cambios === 1 ? 'cambio' : 'cambios'}
                  </span>
                </div>

                <div className="space-y-1.5 relative before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-px before:bg-slate-200 dark:before:bg-slate-800">
                  {grupo.periodos.map((per, idx) => (
                    <div key={idx} className="relative pl-5 text-[11px]">
                      <span
                        className={`absolute left-1 top-1.5 w-2 h-2 rounded-full ring-2 ring-white dark:ring-slate-950 ${
                          per.es_actual ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
                        }`}
                      />
                      <div className={`p-2 rounded-lg border ${
                        per.es_actual
                          ? 'bg-white dark:bg-slate-900 border-emerald-200 dark:border-emerald-800/70 shadow-2xs'
                          : 'bg-white/70 dark:bg-slate-900/40 border-slate-200/70 dark:border-slate-800/70'
                      }`}>
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className={`font-mono font-bold text-xs ${
                            per.es_actual
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-slate-700 dark:text-slate-300 line-through decoration-slate-400/70'
                          }`}>
                            {per.valor}
                          </span>
                          {per.es_actual ? (
                            <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 uppercase">
                              Actual
                            </span>
                          ) : (
                            per.duracion_texto && (
                              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                                duró {per.duracion_texto}
                              </span>
                            )
                          )}
                        </div>

                        <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono mt-1 flex items-center gap-1 flex-wrap">
                          <span>{per.desde ? formatFechaHoraCorta(per.desde) : 'Inicio'}</span>
                          <ArrowRight className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                          <span className={per.es_actual ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-rose-600 dark:text-rose-400 font-bold'}>
                            {per.hasta ? formatFechaHoraCorta(per.hasta) : 'ahora'}
                          </span>
                        </div>

                        {(per.origen_label || per.autor) && per.origen_label !== 'Registro previo' && (
                          <div className="mt-1 pt-1 border-t border-slate-100 dark:border-slate-800/70 flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 flex-wrap">
                            <span className="inline-flex items-center gap-1 truncate max-w-full">
                              <FileSpreadsheet className="w-3 h-3 text-indigo-500 shrink-0" />
                              <span className="truncate">{per.origen_label}</span>
                            </span>
                            {per.autor && (
                              <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                                <User className="w-3 h-3 text-slate-400 shrink-0" />
                                <span>{per.autor}</span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
            {eventos.map((ev, idx) => (
              <div
                key={ev.id || idx}
                className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                    {ev.origen_label}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                    {formatFechaHoraCorta(ev.creado_en)}
                  </span>
                </div>
                <div className="space-y-1">
                  {Object.entries(ev.cambios || {}).map(([campo, info]) => (
                    <div key={campo} className="flex items-center justify-between gap-2 text-[10px] bg-white dark:bg-slate-900 px-2 py-1 rounded-lg border border-slate-200/70 dark:border-slate-800">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">{info.label}</span>
                      <span className="font-mono flex items-center gap-1 text-right">
                        <span className="text-slate-400 line-through">{info.antes}</span>
                        <ArrowRight className="w-2.5 h-2.5 text-amber-500 shrink-0" />
                        <span className="font-bold text-emerald-700 dark:text-emerald-300">{info.despues}</span>
                      </span>
                    </div>
                  ))}
                </div>
                {(ev.autor || ev.modificado_excel_en) && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2 pt-0.5">
                    {ev.autor ? (
                      <span className="inline-flex items-center gap-1">
                        <User className="w-3 h-3" />
                        <span>{ev.autor}</span>
                      </span>
                    ) : <span />}
                    {ev.modificado_excel_en && (
                      <span className="font-mono text-[9px]">Excel: {formatFechaHoraCorta(ev.modificado_excel_en)}</span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
