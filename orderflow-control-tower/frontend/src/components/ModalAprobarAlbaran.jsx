import React, { useState, useEffect } from 'react';
import { 
  X, CheckCircle, AlertCircle, RotateCw, ZoomIn, ZoomOut, 
  ExternalLink, Download, Send, FileText, Truck, User, 
  Clock, ArrowLeft, ArrowRight, Upload, Check, Loader2, RefreshCw
} from 'lucide-react';
import { resolverZonaPedido } from '../utils/zonas';
import { formatearTelefonoVisual } from '../utils/directorioFijos';
import { descargarAlbaranArchivo, cargarAlbaranComoBlob } from '../utils/albaranHelper';

export default function ModalAprobarAlbaran({
  isOpen,
  onClose,
  pedido,
  pedidosPorValidar = [],
  onAprobar,
  onRechazar,
  onSelectPedido,
  accessToken = '',
}) {
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [recienteValidado, setRecienteValidado] = useState(false);
  const [mostrarRechazo, setMostrarRechazo] = useState(false);
  const [motivoRechazo, setMotivoRechazo] = useState('Foto borrosa / no legible');
  const [motivoPersonalizado, setMotivoPersonalizado] = useState('');
  const [notificarWhatsApp, setNotificarWhatsApp] = useState(true);
  const [feedbackSuccess, setFeedbackSuccess] = useState('');
  const [actionError, setActionError] = useState('');
  const [previewBlobUrl, setPreviewBlobUrl] = useState('');
  const [previewIsPdf, setPreviewIsPdf] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewRetryTick, setPreviewRetryTick] = useState(0);

  const imageUrl = pedido?.albaran_documento_url || pedido?.foto_albaran || pedido?.url_albaran || '';

  // Reset controls when active pedido changes
  useEffect(() => {
    setRotation(0);
    setZoom(1);
    setMostrarRechazo(false);
    setFeedbackSuccess('');
    setActionError('');
    setRecienteValidado(false);
  }, [pedido?.pedido]);

  // Cierre con tecla Escape en fase capture para interceptar antes que App.jsx:
  // si el panel de rechazo está abierto, cierra solo ese panel sin cerrar el modal.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      if (mostrarRechazo) {
        setMostrarRechazo(false);
      } else if (onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, mostrarRechazo, onClose]);

  // Carga autenticada del albarán (imagen o PDF) como Blob URL (evita <img src> sin token)
  useEffect(() => {
    if (!isOpen || !pedido || !imageUrl) {
      setPreviewBlobUrl('');
      setPreviewIsPdf(false);
      setPreviewLoading(false);
      setPreviewError('');
      return undefined;
    }

    let cancelled = false;
    let createdBlobUrl = '';
    const controller = new AbortController();

    setPreviewLoading(true);
    setPreviewError('');

    cargarAlbaranComoBlob(imageUrl, pedido.pedido, accessToken, controller.signal)
      .then((res) => {
        if (cancelled) {
          if (res.needsRevoke && res.blobUrl) {
            try { window.URL.revokeObjectURL(res.blobUrl); } catch (_) {}
          }
          return;
        }
        if (res.needsRevoke) createdBlobUrl = res.blobUrl;
        setPreviewBlobUrl(res.blobUrl);
        setPreviewIsPdf(Boolean(res.isPdf));
        setPreviewLoading(false);
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        setPreviewBlobUrl('');
        setPreviewIsPdf(false);
        setPreviewLoading(false);
        setPreviewError(err?.message || 'No se pudo cargar la vista previa del albarán.');
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (createdBlobUrl) {
        try { window.URL.revokeObjectURL(createdBlobUrl); } catch (_) {}
      }
    };
  }, [isOpen, pedido?.pedido, imageUrl, accessToken, previewRetryTick]);

  if (!isOpen || !pedido) return null;

  // Estado consolidado de validación
  const estadoAlbaranNormalizado = (pedido.estado_albaran || '').toLowerCase();
  const esValidado = recienteValidado || estadoAlbaranNormalizado === 'validado' || estadoAlbaranNormalizado === 'aprobado';

  // Encontrar posición en la cola de validación
  const currentIndex = pedidosPorValidar.findIndex(p => String(p.pedido) === String(pedido.pedido));
  const totalEnCola = pedidosPorValidar.length;
  const tieneAnterior = currentIndex > 0;
  const tieneSiguiente = currentIndex >= 0 && currentIndex < totalEnCola - 1;

  const handleAnterior = () => {
    if (tieneAnterior && onSelectPedido) {
      onSelectPedido(pedidosPorValidar[currentIndex - 1]);
    }
  };

  const handleSiguiente = () => {
    if (tieneSiguiente && onSelectPedido) {
      onSelectPedido(pedidosPorValidar[currentIndex + 1]);
    }
  };

  const handleDescargar = async () => {
    if (!imageUrl || downloading) return;
    setDownloading(true);
    try {
      await descargarAlbaranArchivo(imageUrl, pedido.pedido, 'Albaran', accessToken);
    } catch (e) {
      console.error('Error descargando albarán:', e);
    } finally {
      setDownloading(false);
    }
  };

  const handleAbrirOriginal = () => {
    if (!previewBlobUrl) return;
    window.open(previewBlobUrl, '_blank', 'noopener,noreferrer');
  };

  const handleAprobarClick = async () => {
    if (submitting) return;
    setSubmitting(true);
    setActionError('');
    try {
      if (onAprobar) {
        await onAprobar(pedido);
      }
      setRecienteValidado(true);
      setFeedbackSuccess(
        pedido.telefono
          ? '¡Albarán validado y confirmación enviada al conductor por WhatsApp!'
          : '¡Albarán validado con éxito!'
      );
      // Permitimos al usuario descargar el albarán inmediatamente o continuar
      setTimeout(() => {
        setFeedbackSuccess('');
      }, 4000);
    } catch (e) {
      console.error('Error aprobando albarán:', e);
      setActionError('No se pudo aprobar el albarán. Comprueba la conexión e inténtalo de nuevo.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRechazarClick = async () => {
    if (submitting) return;
    setSubmitting(true);
    setActionError('');
    const motivoFinal = motivoRechazo === 'Otro' ? (motivoPersonalizado || 'Documento no válido') : motivoRechazo;
    try {
      if (onRechazar) {
        await onRechazar(pedido, motivoFinal, notificarWhatsApp);
      }
      setFeedbackSuccess('Albarán marcado como rechazado');
      setTimeout(() => {
        setFeedbackSuccess('');
        if (tieneSiguiente) {
          handleSiguiente();
        } else if (totalEnCola <= 1) {
          onClose();
        }
      }, 1000);
    } catch (e) {
      console.error('Error rechazando albarán:', e);
      setActionError('No se pudo registrar el rechazo del albarán. Recarga el pedido antes de reintentar.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-aprobar-albaran-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 motion-reduce:animate-none overscroll-contain"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl w-full max-w-5xl shadow-2xl overflow-hidden flex flex-col max-h-[95vh] overscroll-contain"
      >
        
        {/* ── Cabecera ── */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-950/40">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-purple-600 text-white shadow-md shadow-purple-600/20 shrink-0">
              <FileText className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3
                  id="modal-aprobar-albaran-title"
                  className="text-base font-black text-slate-900 dark:text-white tracking-tight text-balance"
                >
                  Validación de Albarán (POD)
                </h3>
                <span className="font-mono text-xs px-2 py-0.5 rounded-lg bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold tabular-nums">
                  #{pedido.pedido}
                </span>
                <span className="text-xs px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">
                  {pedido.cliente || 'CLIENTE_B'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Verifica nitidez, firma y sello antes de aprobar para facturación.
              </p>
            </div>
          </div>

          {/* Navegación y Cierre */}
          <div className="flex items-center space-x-2 shrink-0">
            {totalEnCola > 1 && (
              <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-1 shadow-2xs mr-2">
                <button
                  type="button"
                  onClick={handleAnterior}
                  disabled={!tieneAnterior}
                  aria-label="Albarán anterior"
                  className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  title="Albarán anterior"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <span className="px-2 text-xs font-mono font-bold text-slate-700 dark:text-slate-300 select-none tabular-nums">
                  {currentIndex >= 0 ? currentIndex + 1 : 1} / {totalEnCola}
                </span>
                <button
                  type="button"
                  onClick={handleSiguiente}
                  disabled={!tieneSiguiente}
                  aria-label="Siguiente albarán"
                  className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  title="Siguiente albarán"
                >
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar ventana"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              title="Cerrar ventana"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* ── Feedback de Éxito con opción de descarga ── */}
        {feedbackSuccess && (
          <div
            role="status"
            aria-live="polite"
            className="bg-emerald-600 text-white px-6 py-2.5 text-xs font-bold flex items-center justify-between shadow-xs animate-in slide-in-from-top duration-200 motion-reduce:animate-none"
          >
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4" aria-hidden="true" />
              {feedbackSuccess}
            </span>
            {imageUrl && (
              <button
                type="button"
                onClick={handleDescargar}
                disabled={downloading}
                className="px-3 py-1 bg-white text-emerald-800 hover:bg-emerald-50 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                title="Descargar archivo del albarán validado"
              >
                {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Download className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>Descargar Albarán</span>
              </button>
            )}
          </div>
        )}

        {/* ── Error inline de acción (reemplaza alert bloqueante) ── */}
        {actionError && (
          <div
            role="alert"
            aria-live="assertive"
            className="bg-rose-600 text-white px-6 py-2.5 text-xs font-bold flex items-center justify-between gap-3"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </span>
            <button
              type="button"
              onClick={() => setActionError('')}
              aria-label="Cerrar aviso de error"
              className="p-1 rounded-lg hover:bg-white/15 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* ── Cuerpo Principal en 2 Columnas ── */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          
          {/* Columna Izquierda: Visor del Albarán (7 cols) */}
          <div className="lg:col-span-7 bg-slate-950 flex flex-col justify-between overflow-hidden relative min-h-[380px] lg:min-h-[500px]">
            
            {/* Barra de Herramientas del Visor de Imagen (solo rotación/zoom para imágenes, no PDFs) */}
            <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between pointer-events-none">
              {!previewIsPdf ? (
                <div className="flex items-center space-x-1.5 bg-black/60 backdrop-blur-md p-1.5 rounded-2xl border border-white/10 pointer-events-auto shadow-lg">
                  <button
                    type="button"
                    onClick={() => setRotation(r => (r + 90) % 360)}
                    aria-label="Girar 90 grados hacia la derecha"
                    className="p-1.5 rounded-xl text-white/80 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Girar 90° hacia la derecha"
                  >
                    <RotateCw className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <div className="w-px h-4 bg-white/20" />
                  <button
                    type="button"
                    onClick={() => setZoom(z => Math.max(0.6, z - 0.25))}
                    aria-label="Reducir zoom"
                    className="p-1.5 rounded-xl text-white/80 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Reducir zoom"
                  >
                    <ZoomOut className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <span className="text-[10px] font-mono font-bold text-white/90 px-1 tabular-nums">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => setZoom(z => Math.min(3, z + 0.25))}
                    aria-label="Aumentar zoom"
                    className="p-1.5 rounded-xl text-white/80 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Aumentar zoom"
                  >
                    <ZoomIn className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRotation(0); setZoom(1); }}
                    className="text-[10px] font-bold text-white/70 hover:text-white px-2 py-1 rounded-lg hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Restablecer tamaño y orientación"
                  >
                    Reset
                  </button>
                </div>
              ) : (
                <div />
              )}

              {imageUrl && (
                <div className="flex items-center space-x-1.5 bg-black/60 backdrop-blur-md p-1.5 rounded-2xl border border-white/10 pointer-events-auto shadow-lg">
                  <button
                    type="button"
                    onClick={handleDescargar}
                    disabled={downloading}
                    className="p-1.5 rounded-xl text-white/90 hover:text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 text-[11px] font-bold px-2.5 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Descargar imagen o documento del albarán"
                  >
                    {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" aria-hidden="true" /> : <Download className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />}
                    <span>Descargar</span>
                  </button>
                  <div className="w-px h-4 bg-white/20" />
                  <button
                    type="button"
                    onClick={handleAbrirOriginal}
                    disabled={!previewBlobUrl || previewLoading}
                    className="p-1.5 rounded-xl text-white/80 hover:text-white hover:bg-white/10 transition-colors flex items-center gap-1 text-[11px] font-bold px-2.5 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    title="Abrir documento completo en pestaña nueva"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Abrir Original</span>
                  </button>
                </div>
              )}
            </div>

            {/* Lienzo de Imagen o PDF con Zoom y Rotación (cargado vía fetch autenticado -> Blob) */}
            <div className="flex-1 flex items-center justify-center p-6 overflow-auto max-h-[550px]">
              {imageUrl ? (
                previewLoading ? (
                  <div role="status" aria-live="polite" className="text-center p-8 space-y-2 text-slate-300">
                    <Loader2 className="w-8 h-8 animate-spin mx-auto text-purple-400" aria-hidden="true" />
                    <p className="text-xs font-medium">Cargando documento autenticado…</p>
                  </div>
                ) : previewError ? (
                  <div role="alert" className="text-center p-8 space-y-3 max-w-sm">
                    <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" aria-hidden="true" />
                    <p className="text-xs text-rose-200">{previewError}</p>
                    <button
                      type="button"
                      onClick={() => setPreviewRetryTick((t) => t + 1)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Reintentar</span>
                    </button>
                  </div>
                ) : previewBlobUrl ? (
                  previewIsPdf ? (
                    <iframe
                      src={previewBlobUrl}
                      title={`Albarán PDF pedido #${pedido.pedido}`}
                      className="w-full h-[460px] rounded-lg border border-slate-700 bg-white shadow-2xl"
                    />
                  ) : (
                    <img
                      src={previewBlobUrl}
                      alt={`Albarán de entrega pedido #${pedido.pedido}`}
                      width={800}
                      height={600}
                      decoding="async"
                      style={{
                        transform: `rotate(${rotation}deg) scale(${zoom})`,
                        transformOrigin: 'center center'
                      }}
                      className="max-h-[460px] max-w-full w-auto h-auto object-contain rounded-lg shadow-2xl select-none transition-transform duration-200 ease-out motion-reduce:transition-none"
                    />
                  )
                ) : null
              ) : (
                <div className="text-center p-8 space-y-3 max-w-sm">
                  <div className="w-14 h-14 rounded-3xl bg-slate-800 text-slate-400 flex items-center justify-center mx-auto border border-slate-700">
                    <FileText className="w-7 h-7" aria-hidden="true" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">Sin imagen previa digitalizada</h4>
                    <p className="text-xs text-slate-400 mt-1">
                      El pedido está marcado como albarán recibido, pero aún no tiene archivo adjunto o proviene de importación previa.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Pie del Visor */}
            <div className="px-4 py-2.5 bg-slate-900/90 border-t border-white/5 flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
              <span>{imageUrl ? (previewIsPdf ? 'Documento PDF recibido' : 'Documento digitalizado recibido') : 'Pendiente de archivo'}</span>
              <span>{previewIsPdf ? 'Visor PDF integrado' : `Rotación: ${rotation}° · Escala: ${Math.round(zoom * 100)}%`}</span>
            </div>
          </div>

          {/* Columna Derecha: Datos de Validación y Acciones (5 cols) */}
          <div className="lg:col-span-5 p-5 flex flex-col justify-between space-y-4 bg-white dark:bg-slate-900">
            <div className="space-y-4">
              
              {/* Tarjeta de Resumen del Pedido */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Datos de la Expedición
                  </span>
                  <div className="flex items-center space-x-1.5">
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700">
                      {pedido.estado || 'Finalizado'}
                    </span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                      pedido.estado_albaran === 'Validado' || pedido.estado_albaran === 'Aprobado'
                        ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                        : pedido.estado_albaran === 'Requiere nueva foto' || pedido.estado_albaran === 'Rechazado'
                        ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800'
                        : 'bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300 border border-purple-300 dark:border-purple-800'
                    }`}>
                      {pedido.estado_albaran || 'Recibido (Por Validar)'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Destino</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200 truncate block" title={pedido.nombre_destino || pedido.lugar_destino}>
                      {pedido.nombre_destino || pedido.lugar_destino || '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Zona</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200">
                      {resolverZonaPedido(pedido)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Matrícula / Remolque</span>
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                      {pedido.remolque || pedido.matricula || 'Sin Matrícula'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Transportista / Chofer</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200 truncate block">
                      {pedido.ajeno ? `${pedido.ajeno} ${pedido.conductor && pedido.conductor !== pedido.ajeno ? `(${pedido.conductor})` : ''}` : (pedido.conductor || 'Flota Propia')}
                    </span>
                    {pedido.telefono && (
                      <span className="font-mono text-xs font-bold text-indigo-600 dark:text-indigo-400 block mt-0.5">
                        📞 {formatearTelefonoVisual(pedido.telefono)}
                      </span>
                    )}
                  </div>
                  <div className="col-span-2">
                    <span className="text-[10px] text-slate-400 block">Ref. Entrega</span>
                    <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                      {pedido.referencia || 'Sin Referencia'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Checklist de Validación Humana */}
              <div className="space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                  Checklist de Calidad para Facturación
                </span>
                <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/60">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>¿Firma y sello del cliente visibles y legibles?</span>
                  </div>
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/60">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>¿El número de albarán corresponde a la entrega?</span>
                  </div>
                  <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/60">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>¿La imagen está derecha y sin sombras que oculten datos?</span>
                  </div>
                </div>
              </div>

              {/* Panel Desplegable de Rechazo */}
              {mostrarRechazo && (
                <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 space-y-3 animate-in fade-in motion-reduce:animate-none">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="modal-albaran-motivo-rechazo"
                      className="text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-600" aria-hidden="true" />
                      Motivo del Rechazo
                    </label>
                    <button
                      type="button"
                      onClick={() => setMostrarRechazo(false)}
                      className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white px-2 py-0.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Cancelar</span>
                    </button>
                  </div>

                  <select
                    id="modal-albaran-motivo-rechazo"
                    name="motivo_rechazo"
                    value={motivoRechazo}
                    onChange={(e) => setMotivoRechazo(e.target.value)}
                    className="w-full text-xs p-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 text-slate-800 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                  >
                    <option value="Foto borrosa / no legible">Foto borrosa / no legible</option>
                    <option value="Falta sello o firma del receptor">Falta sello o firma del receptor</option>
                    <option value="Documento cortado o incompleto">Documento cortado o incompleto</option>
                    <option value="Documento no corresponde al pedido">Documento no corresponde al pedido</option>
                    <option value="Otro">Otro motivo personalizado…</option>
                  </select>

                  {motivoRechazo === 'Otro' && (
                    <input
                      type="text"
                      name="motivo_personalizado"
                      aria-label="Motivo personalizado del rechazo"
                      autoComplete="off"
                      placeholder="Indica el motivo…"
                      value={motivoPersonalizado}
                      onChange={(e) => setMotivoPersonalizado(e.target.value)}
                      className="w-full text-xs p-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 text-slate-800 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    />
                  )}

                  {pedido.telefono && (
                    <label className="flex items-center gap-2 text-[11px] text-rose-900 dark:text-rose-200 font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        name="notificar_whatsapp"
                        checked={notificarWhatsApp}
                        onChange={(e) => setNotificarWhatsApp(e.target.checked)}
                        className="rounded text-rose-600 focus-visible:ring-2 focus-visible:ring-rose-500"
                      />
                      <span>Enviar WhatsApp automático al chofer solicitando foto nítida</span>
                    </label>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleRechazarClick}
                      disabled={submitting}
                      className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-xs active:scale-95 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    >
                      {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Send className="w-3.5 h-3.5" aria-hidden="true" />}
                      <span>Confirmar Rechazo y Notificar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setMostrarRechazo(false)}
                      className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
                    >
                      Volver
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* ── Botones Principales de Acción (SIEMPRE VISIBLES) ── */}
            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              {esValidado ? (
                <>
                  <div className="flex items-center justify-between p-2.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60">
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                        Albarán Validado y Listo para Facturar
                      </span>
                    </div>
                    {pedido.albaran_aprobado_por && (
                      <span className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 font-medium">
                        por {pedido.albaran_aprobado_por}
                      </span>
                    )}
                  </div>

                  {/* Botón Principal: DESCARGAR ALBARÁN */}
                  <button
                    type="button"
                    onClick={handleDescargar}
                    disabled={downloading || !imageUrl}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20 active:scale-98 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                    title="Descargar archivo del albarán validado a tu equipo"
                  >
                    {downloading ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>Descargar Albarán</span>
                  </button>

                  <div className="flex items-center gap-2 pt-1">
                    {tieneSiguiente && (
                      <button
                        type="button"
                        onClick={handleSiguiente}
                        className="flex-1 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 font-bold text-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                      >
                        <span>Siguiente Albarán</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
                    >
                      Cerrar
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* Botón Principal: APROBAR / ACEPTAR */}
                  <button
                    type="button"
                    onClick={handleAprobarClick}
                    disabled={submitting}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20 active:scale-98 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                    title="Aprobar y aceptar este albarán para que quede listo para facturación"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>Aprobar / Aceptar Albarán (Listo para Facturar)</span>
                  </button>

                  {/* Botón Descargar Copia si existe imagen */}
                  {imageUrl && (
                    <button
                      type="button"
                      onClick={handleDescargar}
                      disabled={downloading}
                      className="w-full py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 active:scale-98 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
                      title="Descargar copia del albarán recibido"
                    >
                      {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Download className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />}
                      <span>Descargar Albarán</span>
                    </button>
                  )}

                  {/* Botón Secundario: RECHAZAR */}
                  {!mostrarRechazo && (
                    <button
                      type="button"
                      onClick={() => setMostrarRechazo(true)}
                      disabled={submitting}
                      className="w-full py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-700 dark:text-rose-300 font-bold text-xs transition-colors cursor-pointer border border-rose-200 dark:border-rose-800/80 flex items-center justify-center gap-2 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                      title="Marcar como ilegible o faltan datos y solicitar nueva foto"
                    >
                      <AlertCircle className="w-3.5 h-3.5 text-rose-500" aria-hidden="true" />
                      <span>Rechazar / Foto Ilegible o Incompleta</span>
                    </button>
                  )}
                </>
              )}
            </div>

          </div>
        </div>

      </div>
    </div>
  );
}
