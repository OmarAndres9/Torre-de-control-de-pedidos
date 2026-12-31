import React, { useState, useEffect } from 'react';
import { AlertTriangle, CheckCircle2, History, Loader2, RotateCcw, ShieldCheck, X } from 'lucide-react';

export default function ModalLiberarSeguimientos({
  isOpen,
  onClose,
  totalEnSeguimiento = 0,
  session,
  role,
  onSuccess,
}) {
  const [confirmado, setConfirmado] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [resultData, setResultData] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setConfirmado(false);
      setLoading(false);
      setErrorMsg('');
      setResultData(null);
    }
  }, [isOpen]);

  if (!isOpen || role !== 'administrator') return null;

  const handleConfirmarLiberacion = async () => {
    if (!confirmado || loading) return;
    setLoading(true);
    setErrorMsg('');

    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/admin/pedidos/liberar-seguimientos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.detail || data.message || 'No se pudieron liberar los seguimientos.');
        return;
      }

      setResultData(data);
      if (onSuccess) {
        onSuccess(data);
      }
    } catch (err) {
      setErrorMsg('Error de conexión con el servidor al liberar los seguimientos.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
        {/* Cabecera */}
        <div className="p-4 bg-rose-50/80 dark:bg-rose-950/40 border-b border-rose-200/80 dark:border-rose-900/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-rose-100 dark:bg-rose-900/60 text-rose-600 dark:text-rose-300 shrink-0">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Liberar Todos los Seguimientos
                </h3>
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                  <ShieldCheck className="w-3 h-3" />
                  <span>Exclusivo Administrador</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Acción masiva auditada sobre la cola de Seguimiento Activo
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-white/60 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Cuerpo */}
        <div className="p-5 space-y-4 text-xs">
          {resultData ? (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80 flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-emerald-900 dark:text-emerald-200">
                  <p className="font-bold">Liberación masiva completada</p>
                  <p className="text-[11px] leading-relaxed">{resultData.message}</p>
                </div>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-bold text-xs cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-amber-950 dark:text-amber-200">
                  <p className="font-bold">
                    Se devolverán <span className="font-mono text-rose-700 dark:text-rose-300">{totalEnSeguimiento}</span> pedidos a Pedidos del Día (Sin Asignar).
                  </p>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                    Todos los pedidos abiertos actualmente en Seguimiento Activo quedarán disponibles sin gestor asignado (`Pendiente`).
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70 flex items-start gap-2.5">
                <History className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <p className="text-[11px] text-indigo-950 dark:text-indigo-200 leading-relaxed">
                  <strong>Auditoría garantizada:</strong> En el historial de cada pedido quedará guardado quién realizó el seguimiento previo (responsable/gestor), su estado anterior y la fecha de liberación. Ningún pedido se libera si falla el guardado del historial.
                </p>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmado}
                  onChange={(e) => setConfirmado(e.target.checked)}
                  disabled={loading || totalEnSeguimiento === 0}
                  className="mt-0.5 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
                />
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 leading-snug">
                  Confirmo que deseo liberar los <strong>{totalEnSeguimiento}</strong> pedidos en seguimiento conservando la trazabilidad histórica de quién los gestionó.
                </span>
              </label>

              {errorMsg && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-[11px] font-semibold">
                  {errorMsg}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={loading}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmarLiberacion}
                  disabled={!confirmado || loading || totalEnSeguimiento === 0}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Guardando historial y liberando...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Sí, liberar todos ({totalEnSeguimiento})</span>
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
