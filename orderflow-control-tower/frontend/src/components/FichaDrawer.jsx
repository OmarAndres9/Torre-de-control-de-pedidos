import React, { useEffect } from 'react';
import { X, FileText } from 'lucide-react';
import FichaDetalladaPedido from './FichaDetalladaPedido';

export default function FichaDrawer({
  isOpen,
  onRequestClose,
  hasUnsavedDraft = false,
  fichaProps,
}) {
  // Bloquear scroll del body de fondo solo mientras el drawer está abierto,
  // conservando intacta la posición de scroll interna de las tablas
  useEffect(() => {
    if (!isOpen) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  if (!isOpen || !fichaProps?.selectedPedido) return null;

  const pedidoNum = fichaProps.selectedPedido.pedido;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Ficha detallada del pedido ${pedidoNum}`}
      data-testid="ficha-drawer"
    >
      {/* Backdrop: clic fuera cierra con confirmación si hay borrador */}
      <div
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px] transition-opacity"
        onClick={onRequestClose}
        data-testid="ficha-drawer-backdrop"
      />

      {/* Panel lateral derecho (~70% escritorio, pantalla completa en móvil) */}
      <aside
        className="relative z-10 w-full lg:w-[70vw] max-w-[1220px] h-full bg-mist dark:bg-slate-950 border-l border-slate-border dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        data-testid="ficha-drawer-panel"
      >
        {/* Barra superior fija del panel */}
        <div className="shrink-0 px-4 sm:px-5 py-3 bg-paper dark:bg-slate-900 border-b border-slate-border dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-display font-bold text-sm text-navy dark:text-white truncate">
                  Ficha Detallada · #{pedidoNum}
                </span>
                {hasUnsavedDraft && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800"
                    data-testid="ficha-drawer-dirty-badge"
                  >
                    Borrador sin guardar
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-muted dark:text-slate-400 truncate">
                {fichaProps.selectedPedido.cliente || 'CLIENTE_A'} · {fichaProps.selectedPedido.lugar_destino || fichaProps.selectedPedido.nombre_destino || 'Sin destino'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onRequestClose}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-mist dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-navy dark:text-slate-200 border border-slate-border dark:border-slate-700 text-xs font-semibold transition cursor-pointer shrink-0"
            title="Cerrar panel (Esc)"
            aria-label="Cerrar ficha detallada"
            data-testid="ficha-drawer-close"
          >
            <X className="w-4 h-4" />
            <span className="hidden sm:inline">Cerrar</span>
          </button>
        </div>

        {/* Contenido scrollable de la ficha reutilizable */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5">
          <FichaDetalladaPedido
            {...fichaProps}
            isDrawerMode={true}
            onCloseDrawer={onRequestClose}
          />
        </div>
      </aside>
    </div>
  );
}
