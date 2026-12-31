import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from 'react';
import { 
  MessageSquare, Send, RefreshCw, AlertTriangle, Play, 
  MessageCircle, VolumeX, Cpu, Pin, FileText, CheckCircle2, 
  Trash2, Clock, Unlink, ChevronDown, X, Settings, Loader2, Download, Search,
  Users, Phone, Copy, Check, ExternalLink, ArrowDown, Plus, RotateCcw, MapPin,
  Maximize2, CheckCheck, AlertCircle, Paperclip, Mic, Activity, FlaskConical, Link2, Zap, History
} from 'lucide-react';
import { esPedidoFinalizado, MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO } from '../utils/whatsappTemplates';
import {
  descargarAlbaranArchivo,
  cargarAlbaranComoBlob,
  resolverUrlAlbaranAutenticada,
  extraerMediaDeTextoChat,
  CHAT_MEDIA_URL_REGEX,
  esUrlPdf,
  esUrlAudio,
  esUrlDocumento,
} from '../utils/albaranHelper';

function useAuthenticatedBlob(url, pedidoNumero, accessToken) {
  const [state, setState] = useState({ blobUrl: '', isPdf: false, loading: Boolean(url), error: '' });

  useEffect(() => {
    if (!url) {
      setState({ blobUrl: '', isPdf: false, loading: false, error: '' });
      return undefined;
    }
    let cancelled = false;
    let created = '';
    const ctrl = new AbortController();
    setState((prev) => ({ ...prev, loading: true, error: '' }));

    cargarAlbaranComoBlob(url, pedidoNumero, accessToken, ctrl.signal)
      .then((res) => {
        if (cancelled) {
          if (res.needsRevoke && res.blobUrl) {
            try { window.URL.revokeObjectURL(res.blobUrl); } catch (_) {}
          }
          return;
        }
        if (res.needsRevoke) created = res.blobUrl;
        setState({ blobUrl: res.blobUrl, isPdf: Boolean(res.isPdf), loading: false, error: '' });
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        setState({ blobUrl: '', isPdf: esUrlPdf(url), loading: false, error: err?.message || 'Error cargando archivo' });
      });

    return () => {
      cancelled = true;
      ctrl.abort();
      if (created) {
        try { window.URL.revokeObjectURL(created); } catch (_) {}
      }
    };
  }, [url, pedidoNumero, accessToken]);

  return state;
}

function AuthenticatedChatImage({ url, pedidoNumero, accessToken, alt, className }) {
  const { blobUrl, isPdf, loading } = useAuthenticatedBlob(url, pedidoNumero, accessToken);
  if (loading) {
    return (
      <div className={`${className || 'w-12 h-12'} flex items-center justify-center bg-slate-200 dark:bg-slate-800 text-slate-500`} role="status" aria-label="Cargando imagen">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
      </div>
    );
  }
  if (!blobUrl || isPdf) {
    return (
      <div className={`${className || 'w-12 h-12'} flex items-center justify-center bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold`}>
        <FileText className="w-4 h-4" aria-hidden="true" />
      </div>
    );
  }
  return <img src={blobUrl} alt={alt} width={320} height={240} loading="lazy" decoding="async" className={className} />;
}

function AuthenticatedChatAudio({ url, pedidoNumero, accessToken }) {
  const { blobUrl, loading, error } = useAuthenticatedBlob(url, pedidoNumero, accessToken);
  if (loading) {
    return (
      <div role="status" aria-live="polite" className="flex items-center gap-1.5 text-[11px] opacity-80 py-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
        <span>Cargando audio…</span>
      </div>
    );
  }
  if (error || !blobUrl) {
    return <span role="alert" className="text-[11px] opacity-80">No se pudo cargar el audio.</span>;
  }
  return <audio controls preload="metadata" src={blobUrl} className="w-full h-8 max-w-[260px]" />;
}

function AuthenticatedChatLightbox({ url, pedidoNumero, accessToken, onClose }) {
  const { blobUrl, isPdf, loading, error } = useAuthenticatedBlob(url, pedidoNumero, accessToken);

  useEffect(() => {
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vista ampliada de archivo"
      onClick={onClose}
      className="fixed inset-0 z-[100] bg-navy/85 backdrop-blur-xs flex flex-col items-center justify-center p-4 sm:p-6 overscroll-contain"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl flex flex-col items-center gap-3"
      >
        <div className="w-full flex items-center justify-between gap-2 text-white">
          <span className="text-xs font-semibold truncate opacity-85">
            {isPdf ? 'Vista previa de PDF' : 'Vista previa de imagen'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!blobUrl || loading}
              onClick={() => blobUrl && window.open(blobUrl, '_blank', 'noopener,noreferrer')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Abrir original</span>
            </button>
            <button
              type="button"
              onClick={() => descargarAlbaranArchivo(url, pedidoNumero || 'chat', 'Adjunto', accessToken)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal text-white text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Descargar</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/25 text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              aria-label="Cerrar vista previa"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="max-h-[82vh] max-w-full w-full flex items-center justify-center overflow-auto rounded-xl border border-white/15 bg-black/30 p-1.5 shadow-2xl overscroll-contain">
          {loading ? (
            <div role="status" aria-live="polite" className="py-16 text-white/80 flex items-center gap-2 text-xs">
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
              <span>Cargando archivo autenticado…</span>
            </div>
          ) : error || !blobUrl ? (
            <div role="alert" className="py-16 text-rose-200 text-xs">{error || 'No se pudo cargar el archivo.'}</div>
          ) : isPdf ? (
            <iframe
              src={blobUrl}
              title="Vista previa PDF"
              className="w-full h-[76vh] rounded-lg bg-white"
            />
          ) : (
            <img
              src={blobUrl}
              alt="Vista ampliada"
              width={1200}
              height={900}
              decoding="async"
              className="max-h-[78vh] max-w-full w-auto h-auto object-contain rounded-lg"
            />
          )}
        </div>
      </div>
    </div>
  );
}
import {
  esMensajeAutomaticoBot,
  normalizarSiglas,
  resolverEstadoLecturaConversacion,
} from '../utils/trazabilidadComunicaciones';
import { subscribeSSE, subscribeSSEStatus } from '../utils/sseBus';
import BandejaIAGrupos from './BandejaIAGrupos';

const GROUP_SENDER_COLORS = [
  'text-indigo-700 dark:text-blue-400',
  'text-teal-700 dark:text-emerald-400',
  'text-amber-700 dark:text-amber-400',
  'text-purple-700 dark:text-purple-400',
  'text-rose-700 dark:text-rose-400',
  'text-cyan-700 dark:text-cyan-400',
  'text-emerald-700 dark:text-teal-400',
  'text-fuchsia-700 dark:text-fuchsia-400',
];

function sortMessagesChronologically(list) {
  if (!Array.isArray(list) || list.length <= 1) return list || [];
  return [...list].sort((a, b) => {
    const ta = a?.creado_en ? new Date(a.creado_en).getTime() : 0;
    const tb = b?.creado_en ? new Date(b.creado_en).getTime() : 0;
    const safeA = Number.isFinite(ta) ? ta : 0;
    const safeB = Number.isFinite(tb) ? tb : 0;
    if (safeA !== safeB) return safeA - safeB;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

function esTelefonoLidUI(phone) {
  const s = String(phone || '').trim();
  if (!s || s.toLowerCase().endsWith('@g.us')) return false;
  return /^\d{14,}$/.test(s.replace(/\D/g, ''));
}

function buildSlashShortcuts(pedido) {
  const pedNum = pedido?.pedido ? ` #${pedido.pedido}` : '';
  const pedTag = pedido?.pedido ? ` del viaje #${pedido.pedido}` : '';
  const destTag = pedido?.nombre_destino || pedido?.lugar_destino ? ` (${pedido.nombre_destino || pedido.lugar_destino})` : '';
  const cliRaw = String(pedido?.cliente || '').toUpperCase();
  const clienteLabel = cliRaw.includes('CLIENTE_B') ? 'CLIENTE_B' : 'Cliente Corporativo A';

  return [
    {
      cmd: '/descarga',
      label: '¿Llegas a tiempo a la descarga?',
      text: `Buen día,\n¿De este pedido${pedNum} tienes información?\n¿Llegas a tiempo a la descarga?`,
    },
    {
      cmd: '/comovas',
      label: '¿Cómo vas con esta carga?',
      text: `Buen día,\n¿Me indicas por favor cómo vas con esta carga${pedNum}?`,
    },
    {
      cmd: '/carga',
      label: '¿Llegas a tiempo a la CARGA?',
      text: `Buen día,\n¿De este pedido${pedNum} tienes información?\n¿Llegas a tiempo a la CARGA?`,
    },
    {
      cmd: '/albaran',
      label: `¿Ya se descargó? Pedir albarán (${clienteLabel})`,
      text: `Buen día,\n¿De este pedido${pedNum} tienes información?\n¿Ya se descargó, tienes el albarán? ${clienteLabel} nos lo solicita.`,
    },
    {
      cmd: '/ubicacion',
      label: 'Pedir ubicación y ETA',
      text: `Buen día, ¿nos puedes compartir tu ubicación actual y hora estimada de llegada${destTag}?`,
    },
    {
      cmd: '/retraso',
      label: 'Consultar motivo y minutos de demora',
      text: `Buen día, detectamos posible retraso${pedTag}${destTag}. ¿Nos indicas el motivo y cuántos minutos estimados de demora tienes para avisar al cliente?`,
    },
    {
      cmd: '/muelle',
      label: 'Estado en muelle',
      text: `Buen día, ¿ya estás posicionado en muelle${destTag}? Indícanos si estás esperando o ya cargando/descargando.`,
    },
    {
      cmd: '/ok',
      label: 'Acuse de recibo rápido',
      text: 'Perfecto, anotado en Tráfico. Muchas gracias y buen viaje.',
    },
  ];
}

// Compositor aislado con React.memo: escribir letras NO re-renderiza la lista de chats ni las burbujas
const ChatComposer = React.memo(function ChatComposer({
  activePhone,
  activePedido,
  botPaused,
  sendingOperator,
  pendingFile,
  attachmentError,
  onClearAttachmentError,
  onClearPendingFile,
  onAttachFile,
  onPaste,
  onOpenLightbox,
  onSend,
  textareaRef,
  fileInputRef,
}) {
  const [text, setText] = useState('');
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [autoActivateBot, setAutoActivateBot] = useState(false);
  const [shortcutLabel, setShortcutLabel] = useState(null);

  const isGroup = esGrupoChatUI(activePhone);

  const slashShortcuts = useMemo(() => buildSlashShortcuts(activePedido), [activePedido]);
  const slashMenuOpen = useMemo(
    () => /^\/[a-zA-Z0-9áéíóúñÁÉÍÓÚÑ_-]*$/.test(text),
    [text]
  );
  const slashMatches = useMemo(() => {
    if (!slashMenuOpen) return [];
    const q = text.toLowerCase();
    return slashShortcuts.filter(
      (item) => item.cmd.toLowerCase().includes(q) || item.label.toLowerCase().includes(q.slice(1))
    );
  }, [slashMenuOpen, text, slashShortcuts]);

  useEffect(() => {
    setSlashSelectedIdx(0);
  }, [text, activePhone]);

  useEffect(() => {
    setAutoActivateBot(false);
    setShortcutLabel(null);
  }, [activePhone]);

  // Auto-ajuste ligero de altura (vía rAF sin forzar reflow bloqueante si es 1 sola línea)
  useEffect(() => {
    const el = textareaRef?.current;
    if (!el) return;
    if (!text || (!text.includes('\n') && text.length < 70)) {
      if (el.style.height && el.style.height !== '36px') el.style.height = '36px';
      return;
    }
    const rafId = requestAnimationFrame(() => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    });
    return () => cancelAnimationFrame(rafId);
  }, [text, activePhone, textareaRef]);

  const applyShortcutText = useCallback((newText, label) => {
    setText(newText);
    if (!isGroup) {
      setAutoActivateBot(true);
      setShortcutLabel(label || 'Atajo');
    }
    setTimeout(() => textareaRef?.current?.focus(), 10);
  }, [isGroup, textareaRef]);

  const applySlashShortcut = useCallback((item) => {
    if (!item) return;
    applyShortcutText(item.text, item.cmd);
  }, [applyShortcutText]);

  const submittingRef = useRef(false);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (sendingOperator || submittingRef.current) return;
    const trimmed = text.trim();
    if (!trimmed && !pendingFile?.file) return;
    submittingRef.current = true;
    const shouldActivate = !isGroup && autoActivateBot && !pendingFile?.file;
    // Limpiar inmediatamente antes del await para evitar doble disparo por Enter rápido o atajo
    setText('');
    setAutoActivateBot(false);
    setShortcutLabel(null);
    try {
      const acliente_ated = await onSend(trimmed, {
        pauseBot: isGroup ? false : !shouldActivate,
        activateBot: shouldActivate,
      });
      if (acliente_ated === false) {
        setText(trimmed);
      }
    } finally {
      setTimeout(() => { submittingRef.current = false; }, 180);
    }
  };

  return (
    <div className="p-3.5 bg-paper dark:bg-slate-900 border-t border-slate-border dark:border-slate-800 flex flex-col gap-2.5 shrink-0">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted mr-0.5 shrink-0">Sugerencias:</span>
        {!isGroup && (
          <span
            title="Cualquier Sugerencia o /atajo activa el Bot automáticamente al enviarse"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-soft/75 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-[10px] font-semibold text-emerald-ink dark:text-emerald-300 shrink-0 mr-1"
          >
            <Zap className="w-2.5 h-2.5" />
            <span>Activa Bot</span>
          </span>
        )}
        <button
          type="button"
          onClick={() => applyShortcutText(
            `Hola, ¿dónde te encuentras en este momento? Por favor indícanos tu posición o si prevés algún retraso.`,
            '¿Dónde estás?'
          )}
          className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:border-indigo-brand whitespace-nowrap cursor-pointer transition"
        >
          ¿Dónde estás?
        </button>
        {activePedido?.periodo_descarga_tms && (
          <button
            type="button"
            onClick={() => applyShortcutText(
              `Te recordamos que tu ventana de cita en TMS es: ${activePedido.periodo_descarga_tms}.`,
              'Cita TMS'
            )}
            className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:border-indigo-brand whitespace-nowrap cursor-pointer transition"
          >
            Cita: {activePedido.periodo_descarga_tms}
          </button>
        )}
        {activePedido?.remolque && (
          <button
            type="button"
            onClick={() => applyShortcutText(
              `Por favor confírmanos si tienes enganchado el remolque ${activePedido.remolque}.`,
              `Remolque ${activePedido.remolque}`
            )}
            className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:border-indigo-brand whitespace-nowrap cursor-pointer transition"
          >
            Remolque {activePedido.remolque}
          </button>
        )}
        <button
          type="button"
          onClick={() => applyShortcutText(
            `Recuerda enviarnos por aquí la foto del albarán sellado al finalizar la descarga.`,
            'Recordar Albarán'
          )}
          className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:border-indigo-brand whitespace-nowrap cursor-pointer transition"
        >
          Recordar Albarán
        </button>
        <button
          type="button"
          onClick={() => applyShortcutText(
            `Por favor llama de inmediato a la central de tráfico para coordinar tu viaje.`,
            'Pedir que llame a Tráfico'
          )}
          className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-rose-ink dark:text-rose-400 hover:border-rose-dot whitespace-nowrap cursor-pointer transition"
        >
          Pedir que llame a Tráfico
        </button>
      </div>

      {autoActivateBot && !isGroup && !pendingFile && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-soft/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-[11px] text-emerald-ink dark:text-emerald-300">
          <div className="flex items-center gap-1.5 min-w-0">
            <Cpu className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              <strong>Atajo activo{shortcutLabel ? ` (${shortcutLabel})` : ''}:</strong> al enviar se activará el <strong>Bot automáticamente</strong> para atender la respuesta.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setAutoActivateBot(false);
              setShortcutLabel(null);
            }}
            title="Cambiar a envío manual (pausar Bot al enviar)"
            className="px-2 py-0.5 rounded bg-white/70 dark:bg-slate-900/70 border border-emerald-300/80 dark:border-emerald-700/70 hover:bg-white dark:hover:bg-slate-800 text-[10px] font-semibold cursor-pointer shrink-0 transition"
          >
            Enviar manual
          </button>
        </div>
      )}

      {attachmentError && (
        <div role="alert" className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-rose-soft dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-ink dark:text-rose-300">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{attachmentError}</span>
          </div>
          <button
            type="button"
            onClick={onClearAttachmentError}
            aria-label="Cerrar aviso de error de adjunto"
            className="p-0.5 hover:opacity-75 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {pendingFile && (
        <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-indigo-brand/35 dark:border-blue-800/70">
          <div className="flex items-center gap-2.5 min-w-0">
            {pendingFile.isImage && pendingFile.previewUrl ? (
              <button
                type="button"
                onClick={() => onOpenLightbox(pendingFile.previewUrl)}
                aria-label="Ampliar vista previa del adjunto"
                className="shrink-0 rounded-md overflow-hidden border border-slate-border dark:border-slate-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                title="Ampliar vista previa"
              >
                <img src={pendingFile.previewUrl} alt="Vista previa" width={44} height={44} className="w-11 h-11 object-cover" />
              </button>
            ) : (
              <div className="w-10 h-10 rounded-lg bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-navy dark:text-white truncate">{pendingFile.name}</div>
              <div className="text-[11px] text-slate-muted">
                {pendingFile.isImage ? 'Imagen lista para enviar' : 'Documento listo para enviar'}
                {pendingFile.sizeLabel ? ` · ${pendingFile.sizeLabel}` : ''}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClearPendingFile}
            aria-label="Quitar archivo adjunto"
            title="Quitar archivo adjunto"
            className="p-1.5 rounded-md text-slate-muted hover:text-rose-ink hover:bg-rose-soft dark:hover:bg-rose-950/40 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="relative">
        {slashMenuOpen && (
          <div
            role="listbox"
            aria-label="Respuestas rápidas con barra inclinada"
            className="absolute bottom-full left-0 right-0 mb-2 z-30 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-xl overflow-hidden"
          >
            <div className="px-3 py-1.5 bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-muted">
              <span className="inline-flex items-center gap-1.5 font-semibold text-navy dark:text-slate-200">
                <Zap className="w-3.5 h-3.5 text-amber-dot" aria-hidden="true" />
                <span>Respuestas rápidas (/atajos)</span>
                {!isGroup && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-soft/75 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-[10px] font-semibold text-emerald-ink dark:text-emerald-300">
                    ⚡ Activa Bot
                  </span>
                )}
              </span>
              <span>↑↓ navegar · Enter/Tab insertar · Esc cerrar</span>
            </div>
            {slashMatches.length > 0 ? (
              <ul className="max-h-56 overflow-y-auto divide-y divide-slate-border/50 dark:divide-slate-800/70">
                {slashMatches.map((item, idx) => {
                  const active = idx === slashSelectedIdx;
                  return (
                    <li key={item.cmd} role="option" aria-selected={active}>
                      <button
                        type="button"
                        onMouseEnter={() => setSlashSelectedIdx(idx)}
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          applySlashShortcut(item);
                        }}
                        className={`w-full text-left px-3 py-2 flex items-start justify-between gap-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-brand ${
                          active
                            ? 'bg-indigo-soft/80 dark:bg-blue-950/60'
                            : 'hover:bg-mist dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-indigo-brand dark:text-blue-400">
                              {item.cmd}
                            </span>
                            <span className="text-xs font-semibold text-navy dark:text-slate-100">
                              {item.label}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-muted truncate mt-0.5">{item.text.replace(/\n+/g, ' · ')}</p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="px-3 py-2.5 text-xs text-slate-muted">
                Sin atajos coincidentes. Prueba <code className="font-mono">/albaran</code>, <code className="font-mono">/carga</code>, <code className="font-mono">/descarga</code>, <code className="font-mono">/ubicacion</code> o <code className="font-mono">/retraso</code>.
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            name="chat_attachment"
            aria-label="Seleccionar archivo adjunto"
            acliente_at="image/*,.pdf,audio/*,.xlsx,.docx"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onAttachFile(f);
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef?.current?.click()}
            disabled={sendingOperator}
            aria-label="Adjuntar imagen, PDF o audio"
            title="Adjuntar imagen, PDF o audio (también puedes pegar con Ctrl+V o arrastrar aquí)"
            className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand ${
              pendingFile
                ? 'bg-indigo-soft dark:bg-blue-950/70 border-indigo-brand text-indigo-brand dark:text-blue-400'
                : 'bg-mist dark:bg-slate-800 border-slate-border dark:border-slate-700 text-slate-muted hover:text-indigo-brand hover:border-indigo-brand dark:hover:text-blue-400'
            }`}
          >
            <Paperclip className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setText((prev) => (prev.startsWith('/') ? '' : '/'));
              setTimeout(() => textareaRef?.current?.focus(), 10);
            }}
            disabled={sendingOperator}
            aria-label="Abrir menú de respuestas rápidas"
            aria-expanded={slashMenuOpen}
            title="Respuestas rápidas (/albaran, /carga, /descarga, /retraso, /ubicacion)"
            className={`px-2 py-2 rounded-lg border text-xs font-mono font-bold transition-colors cursor-pointer shrink-0 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand ${
              slashMenuOpen
                ? 'bg-indigo-soft dark:bg-blue-950/70 border-indigo-brand text-indigo-brand dark:text-blue-400'
                : 'bg-mist dark:bg-slate-800 border-slate-border dark:border-slate-700 text-slate-muted hover:text-indigo-brand hover:border-indigo-brand dark:hover:text-blue-400'
            }`}
          >
            /
          </button>
          <textarea
            ref={textareaRef}
            name="mensaje_chat"
            aria-label="Escribir mensaje"
            rows={1}
            value={text}
            onChange={(e) => {
              const val = e.target.value;
              setText(val);
              if (!val.trim()) {
                setAutoActivateBot(false);
                setShortcutLabel(null);
              }
            }}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (slashMenuOpen && slashMatches.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashSelectedIdx((idx) => (idx + 1) % slashMatches.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashSelectedIdx((idx) => (idx - 1 + slashMatches.length) % slashMatches.length);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  applySlashShortcut(slashMatches[slashSelectedIdx] || slashMatches[0]);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setText('');
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              pendingFile
                ? 'Añade un comentario opcional al adjunto y pulsa Enter…'
                : isGroup
                  ? 'Escribe al grupo, usa /atajos o pega captura (Ctrl+V)…'
                  : botPaused
                    ? 'Modo operador — escribe, usa /atajos o pega captura (Ctrl+V)…'
                    : 'Escribe al conductor, usa /atajos (/albaran, /carga…) o Ctrl+V…'
            }
            className="flex-1 px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none placeholder:text-slate-muted resize-none leading-relaxed max-h-[120px] overflow-y-auto"
          />
          <button
            type="submit"
            disabled={sendingOperator || (!text.trim() && !pendingFile)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-sm cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:ring-offset-1"
          >
            <span>{pendingFile ? 'Enviar adjunto' : 'Enviar'}</span>
            {sendingOperator ? <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </form>
      </div>
    </div>
  );
});

function parseGroupSenderPrefix(texto, isGroup) {
  const raw = String(texto || '');
  if (!isGroup) return { senderName: null, body: raw };
  const match = raw.match(/^\[([^\]]{1,48})\]:\s*([\s\S]*)$/);
  if (!match) return { senderName: null, body: raw };
  return { senderName: match[1].trim(), body: match[2] };
}

function getSenderColorClass(senderName) {
  const str = String(senderName || '');
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return GROUP_SENDER_COLORS[Math.abs(hash) % GROUP_SENDER_COLORS.length];
}

function getAvatarInitials(label, fallbackPhone = '') {
  const clean = String(label || '').replace(/\(\+?\d+\)/g, '').trim();
  const words = clean.split(/\s+/).filter((w) => /[a-zA-ZÀ-ÿ]/.test(w));
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  const digits = String(fallbackPhone || label || '').replace(/\D/g, '');
  return digits.length >= 2 ? digits.slice(-2) : 'WA';
}

function getDayKey(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getDateSeparatorLabel(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const todayKey = getDayKey(now.toISOString());
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const yestKey = getDayKey(yest.toISOString());
  const targetKey = getDayKey(isoString);
  if (targetKey === todayKey) return 'Hoy';
  if (targetKey === yestKey) return 'Ayer';
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('es-ES', sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatConversationListTime(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const todayKey = getDayKey(now.toISOString());
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const yestKey = getDayKey(yest.toISOString());
  const targetKey = getDayKey(isoString);
  if (targetKey === todayKey) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (targetKey === yestKey) return 'Ayer';
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' });
}

function isPdfUrl(url) {
  return /\.pdf(\?|$)/i.test(String(url || ''));
}

function isAudioUrl(url) {
  return /\.(ogg|opus|mp3|m4a|wav|webm)(\?|$)/i.test(String(url || ''));
}

function isOfficeDocUrl(url) {
  return /\.(xlsx|xls|docx|doc|csv)(\?|$)/i.test(String(url || ''));
}

function isImageUrl(url) {
  const s = String(url || '');
  if (!s || isPdfUrl(s) || isAudioUrl(s) || isOfficeDocUrl(s)) return false;
  return /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(s) || /\/albaranes\//i.test(s);
}

function extractInlineMediaFromText(text) {
  return extraerMediaDeTextoChat(text);
}

function formatDurationShort(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return '—';
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) return remSec > 0 && mins < 10 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function formatFileSizeShort(bytes) {
  const n = Number(bytes || 0);
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderRichMessageText(
  bodyText,
  isOutgoingHuman,
  inlineImageUrl = null,
  inlineAudioUrl = null,
  { accessToken = '', pedidoNumero = '', onOpenLightbox = null } = {}
) {
  const text = String(bodyText || '');
  if (!text) return null;
  const parts = text.split(CHAT_MEDIA_URL_REGEX);

  return parts.map((part, idx) => {
    if (!part) return null;
    if (/^(https?:\/\/|\/api\/pedidos\/albaranes\/)/i.test(part)) {
      const cleanUrl = part.replace(/[),.;]+$/, '');
      const trailing = part.slice(cleanUrl.length);
      if ((inlineImageUrl && cleanUrl === inlineImageUrl) || (inlineAudioUrl && cleanUrl === inlineAudioUrl)) {
        return trailing ? <span key={idx}>{trailing}</span> : null;
      }
      const lower = cleanUrl.toLowerCase();
      const isMaps = lower.includes('maps.google.') || lower.includes('google.com/maps') || lower.includes('maps.app.goo.gl') || lower.includes('goo.gl/maps');
      const isPdf = esUrlPdf(cleanUrl);
      const isOffice = esUrlDocumento(cleanUrl);
      const isAuthMedia = resolverUrlAlbaranAutenticada(cleanUrl, pedidoNumero).requiresAuth;

      if (isMaps) {
        return (
          <React.Fragment key={idx}>
            <a
              href={cleanUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`my-1 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition ${
                isOutgoingHuman
                  ? 'bg-white/15 border-white/25 text-white hover:bg-white/25'
                  : 'bg-mist dark:bg-slate-900 border-slate-border dark:border-slate-700 text-indigo-brand dark:text-blue-400 hover:border-indigo-brand'
              }`}
            >
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span>Abrir ubicación en Google Maps</span>
              <ExternalLink className="w-3 h-3 shrink-0 opacity-75" />
            </a>
            {trailing}
          </React.Fragment>
        );
      }

      if (isPdf || isOffice || isAuthMedia) {
        const rawPathName = decodeURIComponent(cleanUrl.split('?')[0].split('/').pop() || (isPdf ? 'documento.pdf' : 'documento'));
        const cleanDocLabel = rawPathName.replace(/^(?:out|document|doc)_\d+_/, '').slice(0, 42) || (isPdf ? 'Documento PDF' : 'Documento');
        return (
          <React.Fragment key={idx}>
            <span className="my-1 inline-flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={async () => {
                  if (isPdf && onOpenLightbox) {
                    onOpenLightbox(cleanUrl);
                    return;
                  }
                  if (isAuthMedia) {
                    try {
                      const res = await cargarAlbaranComoBlob(cleanUrl, pedidoNumero, accessToken);
                      window.open(res.blobUrl, '_blank', 'noopener,noreferrer');
                    } catch (_) {
                      descargarAlbaranArchivo(cleanUrl, pedidoNumero || 'chat', 'Documento', accessToken);
                    }
                  } else {
                    window.open(cleanUrl, '_blank', 'noopener,noreferrer');
                  }
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                  isOutgoingHuman
                    ? 'bg-white/15 border-white/25 text-white hover:bg-white/25'
                    : 'bg-mist dark:bg-slate-900 border-slate-border dark:border-slate-700 text-navy dark:text-slate-100 hover:border-indigo-brand'
                }`}
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-[200px]">{cleanDocLabel}</span>
                <ExternalLink className="w-3 h-3 shrink-0 opacity-75" />
              </button>
              <button
                type="button"
                onClick={() => descargarAlbaranArchivo(cleanUrl, pedidoNumero || 'chat', 'Documento', accessToken)}
                aria-label={`Descargar ${cleanDocLabel}`}
                title="Descargar documento"
                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand ${
                  isOutgoingHuman
                    ? 'bg-white/15 border-white/25 text-white hover:bg-white/25'
                    : 'bg-paper dark:bg-slate-800 border-slate-border dark:border-slate-700 text-indigo-brand dark:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <Download className="w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            </span>
            {trailing}
          </React.Fragment>
        );
      }

      return (
        <React.Fragment key={idx}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`underline break-all ${
              isOutgoingHuman
                ? 'text-blue-100 hover:text-white'
                : 'text-indigo-brand dark:text-blue-400 hover:opacity-80'
            }`}
          >
            {cleanUrl}
          </a>
          {trailing}
        </React.Fragment>
      );
    }
    return <span key={idx} className="whitespace-pre-line">{part}</span>;
  });
}

export function normalizarTelefonoChatUI(rawPhone) {
  let s = String(rawPhone || '').trim();
  if (!s) return '';
  if (s.toLowerCase().endsWith('@g.us')) return s.toLowerCase();
  if (s.includes('@')) s = s.split('@')[0];
  let digits = s.replace(/\D/g, '');
  if (!digits) return s.replace(/[+ \-()]/g, '').trim();
  if (digits.startsWith('00') && digits.length > 4) digits = digits.slice(2);
  if (digits.length === 9 && /^[6789]/.test(digits)) return `34${digits}`;
  if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`;
  return digits;
}

export function esGrupoChatUI(phoneOrConv) {
  if (!phoneOrConv) return false;
  if (typeof phoneOrConv === 'object') {
    return Boolean(phoneOrConv.es_grupo) || String(phoneOrConv.telefono || '').toLowerCase().endsWith('@g.us');
  }
  return String(phoneOrConv).toLowerCase().endsWith('@g.us');
}

export function telefonosCoincidenChatUI(a, b) {
  const na = normalizarTelefonoChatUI(a);
  const nb = normalizarTelefonoChatUI(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.endsWith('@g.us') || nb.endsWith('@g.us')) return false;
  if (na.length >= 9 && nb.length >= 9 && na.slice(-9) === nb.slice(-9)) return true;
  return false;
}

export default function ChatConductores({
  session,
  role = 'operador',
  selectedPedidoInitial,
  pendingChatPhone = null,
  onConsumePendingChatPhone = null,
  allPedidos = [],
  onRefreshPedidos,
  isDark = false,
  gestorIniciales = 'OP',
  onWaitingCountChange,
  globalBotState = null,
  onToggleGlobalBot = null,
  onSelectPedido = null,
}) {
  const siglasGestor = useMemo(() => normalizarSiglas(gestorIniciales, 'OP'), [gestorIniciales]);
  const getAuthHeaders = useCallback(() => {
    const token = session?.access_token || '';
    const h = { 'Content-Type': 'application/json' };
    if (token) {
      h['Authorization'] = `Bearer ${token}`;
    }
    return h;
  }, [session]);

  const [conversations, setConversations] = useState([]);
  const [activePhone, setActivePhone] = useState(null);
  const [activePedido, setActivePedido] = useState(null);
  const [messages, setMessages] = useState([]);
  const [comentarioInput, setComentarioInput] = useState('');
  const [savingComentario, setSavingComentario] = useState(false);
  const [showComentarioSuccess, setShowComentarioSuccess] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingConversations, setLoadingConversations] = useState(false);
  const [sendingOperator, setSendingOperator] = useState(false);
  const [alertasEstres, setAlertasEstres] = useState([]);
  const [atendiendoEstresId, setAtendiendoEstresId] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const deferredSearchFilter = useDeferredValue(searchFilter);

  // Índice O(1) de pedidos por teléfono normalizado (y últimos 9 dígitos) para evitar O(C×P)
  const pedidosByPhoneIndex = useMemo(() => {
    const exactMap = new Map();
    const tail9Map = new Map();
    if (!Array.isArray(allPedidos) || allPedidos.length === 0) {
      return { exactMap, tail9Map };
    }
    for (let i = 0; i < allPedidos.length; i += 1) {
      const p = allPedidos[i];
      const rawTel = p?.telefono;
      if (!rawTel) continue;
      const norm = normalizarTelefonoChatUI(rawTel);
      if (!norm || norm.endsWith('@g.us')) continue;
      const isFin = esPedidoFinalizado(p);
      const prevExact = exactMap.get(norm);
      if (!prevExact || (esPedidoFinalizado(prevExact) && !isFin)) {
        exactMap.set(norm, p);
      }
      if (norm.length >= 9) {
        const tail9 = norm.slice(-9);
        const prevTail = tail9Map.get(tail9);
        if (!prevTail || (esPedidoFinalizado(prevTail) && !isFin)) {
          tail9Map.set(tail9, p);
        }
      }
    }
    return { exactMap, tail9Map };
  }, [allPedidos]);

  const findLinkedOrderByPhone = useCallback((phone) => {
    if (!phone || esGrupoChatUI(phone)) return null;
    const norm = normalizarTelefonoChatUI(phone);
    if (!norm) return null;
    const direct = pedidosByPhoneIndex.exactMap.get(norm);
    if (direct) return direct;
    if (norm.length >= 9) {
      return pedidosByPhoneIndex.tail9Map.get(norm.slice(-9)) || null;
    }
    return null;
  }, [pedidosByPhoneIndex]);
  const [categoryFilter, setCategoryFilter] = useState('todos'); // 'todos' | 'incidencias' | 'albaranes' | 'manual'
  const [reviewingAlbaran, setReviewingAlbaran] = useState(false);

  // Limpieza de chats y sincronización de grupos / historial empresarial
  const [showCleanMenu, setShowCleanMenu] = useState(false);
  const [cleaningChats, setCleaningChats] = useState(false);
  const [syncingGroups, setSyncingGroups] = useState(false);
  const [syncingHistory, setSyncingHistory] = useState(false);
  const [syncingChatHistory, setSyncingChatHistory] = useState(false);
  const [historySyncNotice, setHistorySyncNotice] = useState(null);

  // Bot mode (Human Takeover) + fallback estado global si se monta aislado
  const [botPaused, setBotPaused] = useState(false);
  const [botRemainingMinutes, setBotRemainingMinutes] = useState(0);
  const [togglingBot, setTogglingBot] = useState(false);
  const [localGlobalBotState, setLocalGlobalBotState] = useState({
    enabled: true,
    test_only: false, // TEMPORAL: Modo Solo TEST
    updated_by: null,
    updated_at: null,
    loading: false,
  });

  const effectiveGlobalBot = globalBotState || localGlobalBotState;

  const fetchLocalGlobalBotState = useCallback(async () => {
    if (globalBotState || !session?.access_token) return;
    try {
      const res = await fetch('/api/chat/bot-global', {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setLocalGlobalBotState({
          enabled: data.enabled !== false,
          test_only: Boolean(data.test_only),
          updated_by: data.updated_by || null,
          updated_at: data.updated_at || null,
          loading: false,
        });
      }
    } catch (_) {}
  }, [globalBotState, session?.access_token, getAuthHeaders]);

  const handleToggleGlobalBotAction = useCallback(async (nextEnabled, nextTestOnly = null) => {
    if (onToggleGlobalBot) {
      await onToggleGlobalBot(nextEnabled, nextTestOnly);
      return;
    }
    if (!session?.access_token) return;
    if (nextEnabled === false) {
      const ok = window.confirm(
        '¿Deseas apagar el bot automático para TODOS los usuarios y conductores? No enviará respuestas automáticas hasta que alguien lo vuelva a activar.'
      );
      if (!ok) return;
    } else if (nextEnabled === true && nextTestOnly === false && localGlobalBotState.test_only) {
      const ok = window.confirm(
        '¿Desactivar el Modo Solo TEST? El bot volverá a responder automáticamente a TODOS los conductores reales.\n\nSi prefieres apagar el bot por completo, pulsa Cancelar y usa el botón "Apagar".'
      );
      if (!ok) return;
    }
    setLocalGlobalBotState((prev) => ({ ...prev, loading: true }));
    try {
      const payload = {};
      if (nextEnabled !== null && nextEnabled !== undefined) payload.enabled = Boolean(nextEnabled);
      if (nextTestOnly !== null && nextTestOnly !== undefined) payload.test_only = Boolean(nextTestOnly);
      const res = await fetch('/api/chat/bot-global', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        setLocalGlobalBotState({
          enabled: data.enabled !== false,
          test_only: Boolean(data.test_only),
          updated_by: data.updated_by || null,
          updated_at: data.updated_at || null,
          loading: false,
        });
      } else {
        setLocalGlobalBotState((prev) => ({ ...prev, loading: false }));
      }
    } catch (_) {
      setLocalGlobalBotState((prev) => ({ ...prev, loading: false }));
    }
  }, [onToggleGlobalBot, session?.access_token, getAuthHeaders, localGlobalBotState.test_only]);

  // WhatsApp Gateway
  const [gwStatus, setGwStatus] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('orderflow_gw_last_status');
      if (saved) return saved;
    }
    return 'connecting';
  });
  const [gwPhone, setGwPhone] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('orderflow_gw_last_phone') || '';
    }
    return '';
  });
  const [gwQr, setGwQr] = useState('');
  const [showQrLink, setShowQrLink] = useState(false);
  const [desvinculandoGw, setDesvinculandoGw] = useState(false);
  const [restartingGw, setRestartingGw] = useState(false);
  const [gwActionFeedback, setGwActionFeedback] = useState('');
  const checkingGwRef = useRef(false);
  const [gwUrl, setGwUrl] = useState(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('orderflow_gw_url') : null;
    if (saved && (saved.includes('loca.lt') || saved.includes('ngrok'))) {
      localStorage.removeItem('orderflow_gw_url');
      return 'http://localhost:8080';
    }
    return saved || 'http://localhost:8080';
  });
  const [showGwSettings, setShowGwSettings] = useState(false);
  const [gwSettingsInput, setGwSettingsInput] = useState(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('orderflow_gw_url') : null;
    if (saved && (saved.includes('loca.lt') || saved.includes('ngrok'))) {
      return 'http://localhost:8080';
    }
    return saved || 'http://localhost:8080';
  });
  const [pnaBlocked, setPnaBlocked] = useState(false);
  const gwTransitionGraceUntilRef = useRef(0);
  const gwPollTimersRef = useRef([]);

  // Estados de lectura, viñeta temporal y alerta "Leído sin respuesta"
  const [vinetaTemporal, setVinetaTemporal] = useState(null);
  const vinetaTimeoutRef = useRef(null);
  const initialVinetaMostradaRef = useRef(false);
  const unansweredTimerRef = useRef(null);
  const activeTrackingRef = useRef({
    phone: null,
    pedido_id: null,
    esperando_respuesta: false,
    replied: false,
  });

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const composerRef = useRef(null);
  const fileInputRef = useRef(null);

  // UX Pro: copiar teléfono, nuevo chat, visor lightbox, scroll inteligente, adjuntos y Ctrl+V
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [newChatInput, setNewChatInput] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState(null);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [unreadInThreadCount, setUnreadInThreadCount] = useState(0);
  const [pendingFile, setPendingFile] = useState(null); // { file, previewUrl, isImage, name, sizeLabel }
  const [isDragOver, setIsDragOver] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');

  // Métricas SLA de tiempos de respuesta y salud LID/Bot/Outbox
  const [showSlaPanel, setShowSlaPanel] = useState(false);
  const [slaWindowHours, setSlaWindowHours] = useState(24);
  const [slaMetrics, setSlaMetrics] = useState(null);
  const [loadingSla, setLoadingSla] = useState(false);
  const [syncingLids, setSyncingLids] = useState(false);
  const [gwLidsCount, setGwLidsCount] = useState(null);

  // Bandeja IA de Grupos WhatsApp (requiere aval explícito del gestor)
  const [showGroupAiPanel, setShowGroupAiPanel] = useState(false);
  const [groupAiItems, setGroupAiItems] = useState([]);
  const [groupAiPendingCount, setGroupAiPendingCount] = useState(0);
  const [groupAiFilter, setGroupAiFilter] = useState('pendiente');
  const [loadingGroupAi, setLoadingGroupAi] = useState(false);
  const [scanningGroupAi, setScanningGroupAi] = useState(false);
  const [groupAiFeedback, setGroupAiFeedback] = useState('');
  const groupAiFilterRef = useRef('pendiente');
  useEffect(() => {
    groupAiFilterRef.current = groupAiFilter;
  }, [groupAiFilter]);

  const fetchGroupAiSuggestions = useCallback(async (estadoParam = null, silent = false) => {
    if (!session?.access_token) return;
    const targetEst = estadoParam || groupAiFilterRef.current || 'pendiente';
    if (!silent) setLoadingGroupAi(true);
    try {
      const res = await fetch(`/api/chat/group-suggestions?estado=${encodeURIComponent(targetEst)}&limit=50`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setGroupAiItems(Array.isArray(data.items) ? data.items : []);
        setGroupAiPendingCount(Number(data.pending_count || 0));
      }
    } catch (_) {
    } finally {
      if (!silent) setLoadingGroupAi(false);
    }
  }, [session?.access_token, getAuthHeaders]);

  const fetchGroupAiRef = useRef(fetchGroupAiSuggestions);
  useEffect(() => {
    fetchGroupAiRef.current = fetchGroupAiSuggestions;
  }, [fetchGroupAiSuggestions]);

  useEffect(() => {
    if (!session?.access_token) return;
    const t = setTimeout(() => fetchGroupAiRef.current?.('pendiente', true), 1500);
    return () => clearTimeout(t);
  }, [session?.access_token]);

  const handleScanRecentGroups = useCallback(async () => {
    if (!session?.access_token || scanningGroupAi) return;
    setScanningGroupAi(true);
    setGroupAiFeedback('');
    try {
      const res = await fetch('/api/chat/group-suggestions/scan-recent?hours=24', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setGroupAiItems(Array.isArray(data.items) ? data.items : []);
        setGroupAiPendingCount(Number(data.pending_count || 0));
        setGroupAiFilter('pendiente');
        setGroupAiFeedback(
          data.newly_detected > 0
            ? `Se detectaron ${data.newly_detected} novedad(es) en los grupos listas para tu aval.`
            : 'Escaneo completado: sin novedades nuevas en las últimas 24h.'
        );
        setTimeout(() => setGroupAiFeedback(''), 5000);
      }
    } catch (_) {
      setGroupAiFeedback('No se pudieron analizar los grupos recientes.');
    } finally {
      setScanningGroupAi(false);
    }
  }, [session?.access_token, scanningGroupAi, getAuthHeaders]);

  const handleApproveGroupSuggestion = useCallback(async (sugId, payload) => {
    if (!session?.access_token) return;
    setGroupAiFeedback('');
    try {
      const res = await fetch(`/api/chat/group-suggestions/${encodeURIComponent(sugId)}/approve`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGroupAiFeedback(data?.detail || `Error aplicando sugerencia (HTTP ${res.status})`);
        return;
      }
      setGroupAiFeedback(data?.suggestion?.resultado_detalle || 'Validado y aplicado correctamente.');
      setTimeout(() => setGroupAiFeedback(''), 6000);
      await fetchGroupAiSuggestions(groupAiFilterRef.current, true);
      onRefreshPedidos?.();
    } catch (_) {
      setGroupAiFeedback('Error de conexión al validar la sugerencia.');
    }
  }, [session?.access_token, getAuthHeaders, fetchGroupAiSuggestions, onRefreshPedidos]);

  const handleRejectGroupSuggestion = useCallback(async (sugId) => {
    if (!session?.access_token) return;
    setGroupAiFeedback('');
    try {
      const res = await fetch(`/api/chat/group-suggestions/${encodeURIComponent(sugId)}/reject`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        setGroupAiFeedback('Sugerencia descartada (ningún pedido fue modificado).');
        setTimeout(() => setGroupAiFeedback(''), 4000);
        await fetchGroupAiSuggestions(groupAiFilterRef.current, true);
      }
    } catch (_) {}
  }, [session?.access_token, getAuthHeaders, fetchGroupAiSuggestions]);

  const handleOpenGroupFromAi = useCallback((grupoJid) => {
    if (!grupoJid) return;
    setActivePhone(grupoJid);
    fetchMessagesRef.current?.(grupoJid);
    setShowGroupAiPanel(false);
  }, []);

  // Vincular/Fusionar chat @lid antiguo con teléfono real
  const [showMergeLidModal, setShowMergeLidModal] = useState(false);
  const [mergeLidSearch, setMergeLidSearch] = useState('');
  const [mergeLidPhone, setMergeLidPhone] = useState('');
  const [mergeLidPedido, setMergeLidPedido] = useState('');
  const [mergingLid, setMergingLid] = useState(false);
  const [mergeLidError, setMergeLidError] = useState('');
  const [mergeLidSuccess, setMergeLidSuccess] = useState('');

  // Cierre con Escape para modales y menús desplegables de ChatConductores
  useEffect(() => {
    if (!showMergeLidModal && !showCleanMenu) return undefined;
    const onKeyDown = (ev) => {
      if (ev.key !== 'Escape') return;
      if (showMergeLidModal && !mergingLid) {
        ev.preventDefault();
        setShowMergeLidModal(false);
      } else if (showCleanMenu) {
        ev.preventDefault();
        setShowCleanMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showMergeLidModal, mergingLid, showCleanMenu]);

  const mergeLidCandidates = useMemo(() => {
    if (!showMergeLidModal) return [];
    const q = mergeLidSearch.trim().toLowerCase();
    const list = Array.isArray(allPedidos) ? allPedidos : [];
    const withPhone = list.filter((p) => {
      const digits = String(p?.telefono || '').replace(/\D/g, '');
      return digits.length >= 8 && digits.length <= 13;
    });
    if (!q) return withPhone.slice(0, 8);
    return withPhone
      .filter((p) => {
        const blob = `${p.pedido || ''} ${p.conductor || ''} ${p.chofer || ''} ${p.telefono || ''} ${p.remolque || ''} ${p.matricula_tms || ''} ${p.nombre_destino || ''}`.toLowerCase();
        return blob.includes(q);
      })
      .slice(0, 10);
  }, [showMergeLidModal, mergeLidSearch, allPedidos]);

  const openMergeLidModal = useCallback(() => {
    setMergeLidSearch('');
    setMergeLidPhone('');
    setMergeLidPedido('');
    setMergeLidError('');
    setShowMergeLidModal(true);
  }, []);

  const handleMergeLidSubmit = useCallback(async (e) => {
    if (e) e.preventDefault();
    if (!activePhone || !session?.access_token) return;
    const cleanTarget = normalizarTelefonoChatUI(mergeLidPhone);
    if (!cleanTarget || cleanTarget.length < 8 || cleanTarget.length > 13) {
      setMergeLidError('Ingresa un teléfono real válido (8 a 13 dígitos, ej. +34 612 345 678).');
      return;
    }
    setMergingLid(true);
    setMergeLidError('');
    try {
      const res = await fetch('/api/chat/merge-lid', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          lid_phone: activePhone,
          real_phone: cleanTarget,
          pedido_id: mergeLidPedido.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMergeLidError(data?.detail || `Error al vincular (HTTP ${res.status})`);
        return;
      }
      const targetReal = data.real_phone || cleanTarget;
      setShowMergeLidModal(false);
      setMergeLidSuccess(
        `Vinculado a +${targetReal} (${data.messages_moved ?? 0} mensajes unificados y mapeo guardado en la nube).`
      );
      setTimeout(() => setMergeLidSuccess(''), 7000);
      setActivePhone(targetReal);
      fetchConversationsRef.current?.(true);
      fetchMessagesRef.current?.(targetReal);
    } catch (err) {
      setMergeLidError('Error de conexión al vincular el chat.');
    } finally {
      setMergingLid(false);
    }
  }, [activePhone, session?.access_token, mergeLidPhone, mergeLidPedido, getAuthHeaders]);

  const mostrarVinetaTemporal = useCallback((payload) => {
    if (!payload) return;
    if (vinetaTimeoutRef.current) {
      clearTimeout(vinetaTimeoutRef.current);
    }
    setVinetaTemporal(payload);
    vinetaTimeoutRef.current = setTimeout(() => {
      setVinetaTemporal(null);
    }, 8000);
  }, []);

  const markChatRead = useCallback(async (phone, pedidoId = null) => {
    const clean = normalizarTelefonoChatUI(phone);
    if (!clean || !session?.access_token) return;
    try {
      const res = await fetch('/api/chat/mark-read', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          telefono: clean,
          pedido_id: pedidoId ? String(pedidoId) : null,
          siglas: siglasGestor,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const tracking = data.tracking || {};
        setConversations((prev) =>
          prev.map((c) => (telefonosCoincidenChatUI(c.telefono, clean) ? { ...c, ...tracking } : c))
        );
      }
    } catch (err) {
      console.warn('No se pudo registrar lectura de chat:', err);
    }
  }, [session?.access_token, getAuthHeaders, siglasGestor]);

  const triggerUnansweredAlert = useCallback(async (phone, pedidoId = null) => {
    const clean = normalizarTelefonoChatUI(phone);
    if (!clean || !session?.access_token) return;
    try {
      const res = await fetch('/api/chat/unanswered-alert', {
        method: 'POST',
        headers: getAuthHeaders(),
        keepalive: true,
        body: JSON.stringify({
          telefono: clean,
          pedido_id: pedidoId ? String(pedidoId) : null,
          siglas: siglasGestor,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const tracking = data.tracking || {};
        if (tracking.alerta_sin_respuesta) {
          setConversations((prev) =>
            prev.map((c) => (telefonosCoincidenChatUI(c.telefono, clean) ? { ...c, ...tracking } : c))
          );
        }
      }
    } catch (err) {
      console.warn('No se pudo registrar alerta de chat sin respuesta:', err);
    }
  }, [session?.access_token, getAuthHeaders, siglasGestor]);

  // Comprobar estado del Gateway WhatsApp de forma rápida, autenticada y sin solapamientos
  const checkGwStatus = useCallback(async () => {
    if (!session?.access_token || checkingGwRef.current) return;
    checkingGwRef.current = true;
    let success = false;
    try {
      const response = await fetch('/api/whatsapp/status', {
        headers: getAuthHeaders(),
      });
      if (response.ok) {
        const data = await response.json();
        const st = typeof data.status === 'string' ? data.status : 'disconnected';
        const ph = typeof data.phone === 'string' ? data.phone : String(data.phone || '');
        setGwStatus(st);
        if (st === 'connected') {
          if (ph) setGwPhone(ph);
          setGwActionFeedback('');
        } else if (st === 'disconnected' || st === 'qr') {
          setGwPhone('');
          if (st === 'qr' && data.qr) setGwActionFeedback('');
          if (typeof window !== 'undefined') {
            localStorage.removeItem('orderflow_gw_last_status');
            localStorage.removeItem('orderflow_gw_last_phone');
          }
        } else if (st === 'connecting') {
          if (ph) setGwPhone(ph);
          else setGwPhone('');
        }
        setGwQr(typeof data.qr === 'string' ? data.qr : '');
        if (typeof data.lidsCount === 'number') setGwLidsCount(data.lidsCount);
        if (data.lastError && st !== 'connected' && !data.qr) {
          const errStr = typeof data.lastError === 'string' ? data.lastError : JSON.stringify(data.lastError);
          setGwActionFeedback(`Estado del Gateway: ${errStr}`);
        }
        setPnaBlocked(false);
        if (typeof window !== 'undefined' && st === 'connected') {
          localStorage.setItem('orderflow_gw_last_status', 'connected');
          if (ph) localStorage.setItem('orderflow_gw_last_phone', ph);
        }
        if (data.status && data.status !== 'disconnected') {
          success = true;
        }
      }
    } catch {
      // Error transitorio de red
    } finally {
      checkingGwRef.current = false;
    }

    if (!success) {
      const inGrace = Date.now() < gwTransitionGraceUntilRef.current;
      setGwStatus((prev) => {
        if (prev === 'connected') return prev;
        if (inGrace && prev === 'connecting') return prev;
        return 'disconnected';
      });
    }
  }, [session?.access_token, getAuthHeaders]);

  const fetchConversations = async (silent = false) => {
    if (!session?.access_token) return;
    if (!silent) setLoadingConversations(true);
    try {
      const response = await fetch('/api/chat/conversations', {
        headers: getAuthHeaders()
      });
      if (response.ok) {
        const data = await response.json();
        const rawConvs = data.conversations || [];
        // Unificar en frontend conversaciones que sean el mismo teléfono con y sin código de país (ej. +3008388072 y +573008388072)
        const byCanon = new Map();
        rawConvs.forEach((c) => {
          const canon = normalizarTelefonoChatUI(c.telefono);
          if (!canon) return;
          const item = { ...c, telefono: canon };
          const prev = byCanon.get(canon);
          if (!prev) {
            byCanon.set(canon, item);
          } else {
            const prevTs = String(prev.creado_en || '');
            const currTs = String(item.creado_en || '');
            if (currTs > prevTs) {
              if (!item.pedido_id && prev.pedido_id) item.pedido_id = prev.pedido_id;
              byCanon.set(canon, item);
            } else if (!prev.pedido_id && item.pedido_id) {
              prev.pedido_id = item.pedido_id;
            }
          }
        });
        const convs = Array.from(byCanon.values()).sort((a, b) =>
          String(b.creado_en || '').localeCompare(String(a.creado_en || ''))
        );
        setConversations(convs);
        // Actualizar estado del bot para el chat activo
        if (activePhone) {
          const active = convs.find(c => telefonosCoincidenChatUI(c.telefono, activePhone));
          if (active) setBotPaused(active.bot_paused ?? false);
        }
      }
    } catch (err) {
      console.error("Error al obtener conversaciones:", err);
    } finally {
      if (!silent) setLoadingConversations(false);
    }
  };

  const fetchMessages = async (phone, silent = false) => {
    if (!phone || !session?.access_token) return;
    if (!silent) setLoadingMessages(true);
    try {
      const response = await fetch(`/api/chat/messages/by-phone/${encodeURIComponent(phone)}`, {
        headers: getAuthHeaders()
      });
      if (response.ok) {
        const data = await response.json();
        // Evitar sobrescribir si el gestor ya cambió a otra conversación mientras cargaba
        if (activePhoneRef.current && !telefonosCoincidenChatUI(activePhoneRef.current, phone)) {
          return;
        }
        const serverMsgs = sortMessagesChronologically(data.messages || []);
        setMessages((prev) => {
          const pendingOrFailed = prev.filter(
            (m) =>
              m?.id &&
              String(m.id).startsWith('temp-') &&
              (m._status === 'failed' || m._status === 'sending') &&
              !serverMsgs.some(
                (sm) =>
                  sm.direccion === m.direccion &&
                  sm.texto === m.texto &&
                  Math.abs(new Date(sm.creado_en) - new Date(m.creado_en)) < 15000
              )
          );
          const merged = pendingOrFailed.length > 0
            ? sortMessagesChronologically([...serverMsgs, ...pendingOrFailed])
            : serverMsgs;
          // Evitar recargas visuales / saltos de scroll si la lista silenciosa es idéntica
          if (
            silent &&
            prev.length === merged.length &&
            prev.length > 0 &&
            prev[prev.length - 1]?.id === merged[merged.length - 1]?.id &&
            prev[0]?.id === merged[0]?.id
          ) {
            return prev;
          }
          return merged;
        });
      }
    } catch (err) {
      console.error("Error al cargar mensajes:", err);
    } finally {
      if (!silent) setLoadingMessages(false);
    }
  };

  // Consultar estado del bot al cambiar de chat activo (omite grupos @g.us)
  const fetchBotMode = useCallback(async (phone) => {
    if (!phone || !session?.access_token || esGrupoChatUI(phone)) {
      setBotPaused(false);
      setBotRemainingMinutes(0);
      return;
    }
    try {
      const res = await fetch(`/api/chat/bot-status/${encodeURIComponent(phone)}`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        setBotPaused(Boolean(data.bot_paused));
        setBotRemainingMinutes(data.remaining_minutes || 0);
      }
    } catch {}
  }, [session?.access_token, getAuthHeaders]);

  // Reanudar bot manualmente
  const handleResumeBot = async () => {
    if (!activePhone || togglingBot) return;
    setTogglingBot(true);
    try {
      const res = await fetch('/api/chat/resume-bot', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ phone: activePhone })
      });
      if (res.ok) {
        setBotPaused(false);
        setBotRemainingMinutes(0);
      }
    } catch (err) {
      console.error("Error al reanudar bot:", err);
    } finally {
      setTogglingBot(false);
    }
  };

  // Toggle bot pausado / activo
  const handleToggleBot = async () => {
    if (!activePhone || togglingBot) return;
    setTogglingBot(true);
    try {
      if (botPaused) {
        await handleResumeBot();
      } else {
        const res = await fetch('/api/chat/bot-mode', {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({ phone: activePhone, paused: true })
        });
        if (res.ok) {
          setBotPaused(true);
          setBotRemainingMinutes(30);
        }
      }
    } catch (err) {
      console.error("Error al cambiar modo del bot:", err);
    } finally {
      setTogglingBot(false);
    }
  };

  // Guardar comentario final del pedido desde el chat
  const handleSaveComentarioFinal = async (texto) => {
    if (!activePedido?.pedido || !texto?.trim() || savingComentario) return;
    setSavingComentario(true);
    try {
      const res = await fetch(`/api/pedidos/${activePedido.pedido}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          comentario: texto.trim()
        })
      });
      if (res.ok) {
        setShowComentarioSuccess(true);
        setTimeout(() => setShowComentarioSuccess(false), 3000);
        setActivePedido(prev => prev ? { ...prev, comentario: texto.trim() } : prev);
        if (onRefreshPedidos) onRefreshPedidos();
      }
    } catch (e) {
      console.error("Error guardando comentario final:", e);
    } finally {
      setSavingComentario(false);
    }
  };

  // Revisión de albarán (validar o solicitar foto nítida)
  const handleReviewAlbaran = async (action) => {
    if (!activePedido?.pedido || reviewingAlbaran) return;
    setReviewingAlbaran(true);
    try {
      const res = await fetch(`/api/pedidos/${activePedido.pedido}/albaran-review`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action })
      });
      if (res.ok) {
        const data = await res.json();
        setActivePedido(prev => prev ? { ...prev, estado_albaran: data.estado_albaran } : prev);
        if (onRefreshPedidos) onRefreshPedidos();
        if (activePhone) fetchMessages(activePhone);
      } else {
        const err = await res.json();
        alert(`Error al revisar albarán: ${err.detail || 'Error en servidor'}`);
      }
    } catch (e) {
      console.error("Error revisando albarán:", e);
      alert("Error de conexión al revisar el albarán.");
    } finally {
      setReviewingAlbaran(false);
    }
  };

  // Refs estables para evitar closures obsoletos y reconexiones SSE en bucle
  const fetchConversationsRef = useRef(fetchConversations);
  fetchConversationsRef.current = fetchConversations;
  const fetchMessagesRef = useRef(fetchMessages);
  fetchMessagesRef.current = fetchMessages;
  const onRefreshPedidosRef = useRef(onRefreshPedidos);
  onRefreshPedidosRef.current = onRefreshPedidos;
  const activePhoneRef = useRef(activePhone);
  activePhoneRef.current = activePhone;

  // ── Suscripción al Bus SSE Único Global (<10ms sin conexiones duplicadas) ──
  useEffect(() => {
    const unsubs = [
      subscribeSSE('new_message', (e) => {
        try {
          const payload = JSON.parse(e.data);
          const msg = payload.message;
          const phone = payload.phone;
          const esGrupo = Boolean(payload.es_grupo) || esGrupoChatUI(phone);

          if (phone && msg) {
            const esEntradaChofer = msg.direccion === 'entrada' && !esGrupo;
            const esSalidaHumana = msg.direccion === 'salida' && !esMensajeAutomaticoBot(msg.texto, msg);

            const currentActive = activePhoneRef.current;
            if (currentActive && telefonosCoincidenChatUI(currentActive, phone)) {
              let appendedNew = false;
              setMessages((prev) => {
                if (prev.some((m) => m.id === msg.id || (m.texto === msg.texto && m.direccion === msg.direccion && Math.abs(new Date(m.creado_en) - new Date(msg.creado_en)) < 15000))) {
                  return prev.map((m) => (m.id && m.id.toString().startsWith('temp-') && m.texto === msg.texto ? msg : m));
                }
                appendedNew = true;
                return sortMessagesChronologically([...prev, msg]);
              });
              if (appendedNew && !isNearBottomRef.current) {
                setUnreadInThreadCount((c) => c + 1);
              }
              if (esEntradaChofer) {
                activeTrackingRef.current.esperando_respuesta = true;
                activeTrackingRef.current.replied = false;
                markChatRead(phone, msg.pedido_id);
              } else if (esSalidaHumana) {
                activeTrackingRef.current.esperando_respuesta = false;
                activeTrackingRef.current.replied = true;
                if (unansweredTimerRef.current) clearTimeout(unansweredTimerRef.current);
              }
            } else if (esEntradaChofer) {
              mostrarVinetaTemporal({
                phone,
                pedido: msg.pedido_id || null,
                tipo: 'sin_leer',
                texto: 'Este chat no ha sido leído y el conductor está a la espera',
              });
            }

            if (esSalidaHumana) {
              setVinetaTemporal((curr) => (curr && telefonosCoincidenChatUI(curr.phone, phone) ? null : curr));
            }

            fetchConversationsRef.current?.(true);
          }
        } catch (err) {
          console.error("Error procesando evento SSE new_message:", err);
        }
      }),

      subscribeSSE('chat_read', (e) => {
        try {
          const data = JSON.parse(e.data);
          const phone = data.phone;
          const tracking = data.tracking || {};
          if (phone) {
            setConversations((prev) =>
              prev.map((c) => (telefonosCoincidenChatUI(c.telefono, phone) ? { ...c, ...tracking } : c))
            );
            setVinetaTemporal((curr) => (curr && telefonosCoincidenChatUI(curr.phone, phone) && curr.tipo === 'sin_leer' ? null : curr));
          }
        } catch (_) {}
      }),

      subscribeSSE('chat_unanswered_alert', (e) => {
        try {
          const data = JSON.parse(e.data);
          const phone = data.phone;
          if (!phone || esGrupoChatUI(phone)) return;
          const tracking = data.tracking || {};
          setConversations((prev) =>
            prev.map((c) => (telefonosCoincidenChatUI(c.telefono, phone) ? { ...c, ...tracking, alerta_sin_respuesta: true } : c))
          );
          const siglas = tracking.leido_por_siglas || 'Gestor';
          const hora = tracking.leido_en
            ? new Date(tracking.leido_en).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '';
          mostrarVinetaTemporal({
            phone,
            pedido: data.pedido_id || tracking.pedido_id || null,
            tipo: 'sin_respuesta',
            texto: hora
              ? `Mensaje leído por ${siglas} (${hora}) pero sin respuesta — conductor a la espera`
              : `Mensaje leído por ${siglas} pero sin respuesta — conductor a la espera`,
          });
        } catch (_) {}
      }),

      subscribeSSE('chat_status_updated', (e) => {
        try {
          const data = JSON.parse(e.data);
          const phone = data.phone;
          const tracking = data.tracking || {};
          if (phone) {
            setConversations((prev) =>
              prev.map((c) => (telefonosCoincidenChatUI(c.telefono, phone) ? { ...c, ...tracking } : c))
            );
            if (tracking.esperando_respuesta === false) {
              setVinetaTemporal((curr) => (curr && telefonosCoincidenChatUI(curr.phone, phone) ? null : curr));
            }
          }
        } catch (_) {}
      }),

      subscribeSSE('history_synced', () => {
        fetchConversationsRef.current?.(true);
        if (activePhoneRef.current) {
          fetchMessagesRef.current?.(activePhoneRef.current, true);
        }
      }),

      subscribeSSE('chat_merged', (e) => {
        try {
          const data = JSON.parse(e.data);
          fetchConversationsRef.current?.(true);
          if (data?.lid_phone && data?.real_phone && activePhoneRef.current && telefonosCoincidenChatUI(activePhoneRef.current, data.lid_phone)) {
            setActivePhone(data.real_phone);
            fetchMessagesRef.current?.(data.real_phone);
          }
        } catch (_) {
          fetchConversationsRef.current?.(true);
        }
      }),

      subscribeSSE('group_ai_suggestion', (e) => {
        try {
          const data = JSON.parse(e.data);
          fetchGroupAiRef.current?.(groupAiFilterRef.current, true);
          const sug = data?.suggestion;
          if (sug) {
            mostrarVinetaTemporal({
              phone: sug.grupo_jid,
              pedido: (sug.pedidos_detectados || [])[0] || null,
              tipo: 'sin_leer',
              texto: `IA Grupo «${sug.nombre_grupo || 'WhatsApp'}» detectó novedad pendiente de tu aval: ${sug.titulo}`,
            });
          }
        } catch (_) {
          fetchGroupAiRef.current?.(groupAiFilterRef.current, true);
        }
      }),

      subscribeSSE('group_ai_suggestion_updated', () => {
        fetchGroupAiRef.current?.(groupAiFilterRef.current, true);
      }),

      subscribeSSE('chats_cleaned', () => {
        fetchConversationsRef.current?.(true);
        if (activePhoneRef.current) {
          fetchMessagesRef.current?.(activePhoneRef.current, true);
        }
      }),

      subscribeSSE('bot_mode_changed', (e) => {
        try {
          const data = JSON.parse(e.data);
          if (activePhoneRef.current && telefonosCoincidenChatUI(data.phone, activePhoneRef.current)) {
            setBotPaused(data.bot_paused);
          }
          fetchConversationsRef.current?.(true);
        } catch (_) {}
      }),

      subscribeSSE('bot_global_mode_changed', (e) => {
        try {
          const data = JSON.parse(e.data);
          setLocalGlobalBotState({
            enabled: data.enabled !== false,
            test_only: Boolean(data.test_only),
            updated_by: data.updated_by || null,
            updated_at: data.updated_at || null,
            loading: false,
          });
        } catch (_) {}
      }),

      subscribeSSE('alerta_estres_conductor', (e) => {
        try {
          const nueva = JSON.parse(e.data);
          if (!nueva?.id) return;
          setAlertasEstres((prev) => [nueva, ...prev.filter((a) => a.id !== nueva.id)].slice(0, 100));
        } catch (_) {}
      }),

      subscribeSSE('alerta_estres_atendida', (e) => {
        try {
          const data = JSON.parse(e.data);
          setAlertasEstres((prev) =>
            prev.filter((a) => {
              if (data.alerta_id && a.id === data.alerta_id) return false;
              if (data.phone && telefonosCoincidenChatUI(a.phone, data.phone)) return false;
              return true;
            })
          );
        } catch (_) {}
      }),

      subscribeSSE('pedido_updated', () => {
        onRefreshPedidosRef.current?.();
      }),
    ];

    return () => {
      unsubs.forEach((fn) => fn && fn());
      if (vinetaTimeoutRef.current) clearTimeout(vinetaTimeoutRef.current);
      if (unansweredTimerRef.current) clearTimeout(unansweredTimerRef.current);
      const prevTrack = activeTrackingRef.current;
      if (prevTrack?.phone && !esGrupoChatUI(prevTrack.phone) && prevTrack.esperando_respuesta && !prevTrack.replied) {
        triggerUnansweredAlert(prevTrack.phone, prevTrack.pedido_id);
      }
    };
  }, [markChatRead, mostrarVinetaTemporal, triggerUnansweredAlert]);

  // Carga inicial única por sesión + heartbeat ligero + auto-sincronización al volver de inactividad/reconexión SSE
  useEffect(() => {
    if (!session?.access_token) return;
    fetchConversationsRef.current?.(false);
    fetch('/api/chat/alertas-estres?solo_pendientes=true&limit=50', {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.items) setAlertasEstres(json.items);
      })
      .catch(() => {});
    checkGwStatus();
    fetchLocalGlobalBotState();

    let sseConnected = false;
    const syncNow = (forceThread = false) => {
      checkGwStatus();
      fetchConversationsRef.current?.(true);
      // Si el SSE está conectado en tiempo real, no recargar el hilo cada 15s (evita recargas solas del chat)
      if (activePhoneRef.current && (forceThread || !sseConnected)) {
        fetchMessagesRef.current?.(activePhoneRef.current, true);
      }
    };

    const interval = setInterval(() => syncNow(false), 45000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow(false);
      }
    };
    const onOnline = () => syncNow(true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    let prevSseStatus = '';
    const unsubSseStatus = subscribeSSEStatus((status) => {
      sseConnected = status === 'conectado';
      if (status === 'conectado' && prevSseStatus && prevSseStatus !== 'conectado') {
        syncNow(true);
      }
      prevSseStatus = status;
    });

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      if (unsubSseStatus) unsubSseStatus();
    };
  }, [session?.access_token, checkGwStatus, fetchLocalGlobalBotState]);

  const lastInitialTelRef = useRef('');
  useEffect(() => {
    const clean = normalizarTelefonoChatUI(selectedPedidoInitial?.telefono || '');
    if (clean && clean !== lastInitialTelRef.current) {
      lastInitialTelRef.current = clean;
      const existingConv = conversations.find((c) => telefonosCoincidenChatUI(c.telefono, clean)) || {
        telefono: clean,
        pedido_id: selectedPedidoInitial.pedido,
        direccion: 'salida',
        esperando_respuesta: false,
      };
      handleSelectConversation(existingConv, selectedPedidoInitial);
    }
  }, [selectedPedidoInitial]);

  useEffect(() => {
    const clean = normalizarTelefonoChatUI(pendingChatPhone || '');
    if (!clean) return;
    const existingConv = conversations.find((c) => telefonosCoincidenChatUI(c.telefono, clean)) || {
      telefono: clean,
      pedido_id: null,
      direccion: 'entrada',
      esperando_respuesta: true,
    };
    const linked = findLinkedOrderByPhone(clean);
    handleSelectConversation(existingConv, linked || null);
    onConsumePendingChatPhone?.();
  }, [pendingChatPhone]);

  useEffect(() => {
    setComentarioInput('');
    if (!activePhone || esGrupoChatUI(activePhone)) {
      setActivePedido(null);
      return;
    }
    const cleanActive = activePhone.replace(/\D/g, '');
    const linked = findLinkedOrderByPhone(activePhone);

    if (linked) {
      setActivePedido(linked);
    } else if (cleanActive.length >= 6 && session?.access_token) {
      // Fallback: búsqueda directa por API en tiempo real (usa data.results)
      fetch(`/api/pedidos/search?q=${encodeURIComponent(cleanActive)}`, {
        headers: getAuthHeaders(),
      })
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          const list = data?.results || data?.pedidos || [];
          if (list.length > 0) {
            setActivePedido(list[0]);
          } else {
            setActivePedido(null);
          }
        })
        .catch(() => setActivePedido(null));
    } else {
      setActivePedido(null);
    }
  }, [activePhone, findLinkedOrderByPhone, getAuthHeaders, session?.access_token]);

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    isNearBottomRef.current = true;
    setShowScrollBottomBtn(false);
    setUnreadInThreadCount(0);
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 110;
    isNearBottomRef.current = nearBottom;
    setShowScrollBottomBtn(!nearBottom);
    if (nearBottom) {
      setUnreadInThreadCount(0);
    }
  }, []);

  useEffect(() => {
    // Al cambiar de hilo activo, bajar automáticamente al último mensaje
    isNearBottomRef.current = true;
    setShowScrollBottomBtn(false);
    setUnreadInThreadCount(0);
    setCopiedPhone(false);
  }, [activePhone]);

  useEffect(() => {
    const last = messages[messages.length - 1];
    const isOwnOptimistic = Boolean(last?.id && String(last.id).startsWith('temp-'));
    if (isNearBottomRef.current || isOwnOptimistic) {
      messagesEndRef.current?.scrollIntoView({ behavior: isOwnOptimistic ? 'smooth' : 'auto' });
    }
  }, [messages]);

  // Cerrar lightbox o modal de nuevo chat con Escape
  useEffect(() => {
    if (!lightboxUrl && !showNewChatModal) return;
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        if (lightboxUrl) setLightboxUrl(null);
        else if (showNewChatModal) setShowNewChatModal(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxUrl, showNewChatModal]);

  const handleCopyPhone = useCallback((phone) => {
    if (!phone) return;
    const formatted = `+${String(phone).replace(/^\+/, '')}`;
    navigator.clipboard?.writeText(formatted).then(() => {
      setCopiedPhone(true);
      setTimeout(() => setCopiedPhone(false), 1800);
    }).catch(() => {});
  }, []);

  const scheduleGwStatusChecks = useCallback((delays = [1400, 3200, 5500]) => {
    gwPollTimersRef.current.forEach((id) => clearTimeout(id));
    gwPollTimersRef.current = delays.map((ms) => setTimeout(() => checkGwStatus(), ms));
  }, [checkGwStatus]);

  useEffect(() => {
    return () => {
      gwPollTimersRef.current.forEach((id) => clearTimeout(id));
      gwPollTimersRef.current = [];
    };
  }, []);

  // Polling rápido cada 3s cuando el usuario tiene abierto el panel para escanear el QR.
  // Importante: depender de `isGwConnected` (boolean) y NO de `gwStatus` evita bucles de re-ejecución
  // cuando el estado oscila entre connecting / disconnected / qr.
  const isGwConnected = gwStatus === 'connected';
  useEffect(() => {
    if (!showQrLink || isGwConnected || !session?.access_token) return;
    checkGwStatus();
    const qrTimer = setInterval(checkGwStatus, 3000);
    return () => clearInterval(qrTimer);
  }, [showQrLink, isGwConnected, session?.access_token, checkGwStatus]);

  const handleRestartGw = async () => {
    if (restartingGw || !session?.access_token) return;
    setRestartingGw(true);
    gwTransitionGraceUntilRef.current = Date.now() + 12000;
    setGwActionFeedback('Reiniciando sesión y solicitando nuevo QR...');
    setShowQrLink(true);
    try {
      setGwStatus('connecting');
      setGwPhone('');
      setGwQr('');
      if (typeof window !== 'undefined') {
        localStorage.removeItem('orderflow_gw_last_status');
        localStorage.removeItem('orderflow_gw_last_phone');
      }
      const res = await fetch('/api/whatsapp/restart', {
        method: 'POST',
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ force_new_qr: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const rawErr = data?.detail ?? data?.error;
        const safeErr = typeof rawErr === 'string' ? rawErr : (rawErr ? JSON.stringify(rawErr) : '');
        setGwActionFeedback(safeErr || `No se pudo forzar el QR (HTTP ${res.status}).`);
        return;
      }
      setGwActionFeedback(
        data?.queued
          ? 'Solicitud enviada al Gateway (en cola). Asegúrate de que el servicio whatsapp-gw esté encendido.'
          : 'Sesión reiniciada. Esperando nuevo código QR...'
      );
      scheduleGwStatusChecks([1400, 3200, 5500]);
    } catch (e) {
      console.error("Error al reiniciar gateway WhatsApp:", e);
      setGwActionFeedback('Error de conexión con el servidor al forzar el código QR.');
    } finally {
      setRestartingGw(false);
    }
  };

  const clearAttachmentError = useCallback(() => setAttachmentError(''), []);

  const clearPendingFile = useCallback(() => {
    setPendingFile((prev) => {
      if (prev?.previewUrl) {
        try { URL.revokeObjectURL(prev.previewUrl); } catch (_) {}
      }
      return null;
    });
    setAttachmentError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const attachFileCandidate = useCallback((rawFile) => {
    if (!rawFile) return;
    setAttachmentError('');
    const maxBytes = 12 * 1024 * 1024;
    if (rawFile.size > maxBytes) {
      setAttachmentError('El archivo supera el máximo permitido de 12 MB.');
      return;
    }
    const mime = String(rawFile.type || '').toLowerCase();
    const name = rawFile.name || `captura_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
    const lowerName = name.toLowerCase();
    const isImage = mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/.test(lowerName);
    const isAllowed =
      isImage ||
      mime === 'application/pdf' ||
      lowerName.endsWith('.pdf') ||
      mime.startsWith('audio/') ||
      /\.(ogg|mp3|m4a|wav|xlsx|docx)$/.test(lowerName);

    if (!isAllowed) {
      setAttachmentError('Formato no soportado. Adjunta imagen (JPG/PNG/WEBP), PDF o audio.');
      return;
    }

    const normalizedFile = rawFile.name ? rawFile : new File([rawFile], name, { type: mime || 'image/png' });
    const previewUrl = isImage ? URL.createObjectURL(normalizedFile) : null;

    setPendingFile((prev) => {
      if (prev?.previewUrl) {
        try { URL.revokeObjectURL(prev.previewUrl); } catch (_) {}
      }
      return {
        file: normalizedFile,
        previewUrl,
        isImage,
        name: normalizedFile.name,
        sizeLabel: formatFileSizeShort(normalizedFile.size),
      };
    });
    setTimeout(() => composerRef.current?.focus(), 40);
  }, []);

  const handleComposerPaste = useCallback((e) => {
    const items = e.clipboardData?.items;
    if (!items || items.length === 0) return;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it.kind === 'file') {
        const pasted = it.getAsFile();
        if (pasted) {
          e.preventDefault();
          attachFileCandidate(pasted);
          return;
        }
      }
    }
  }, [attachFileCandidate]);

  // Limpiar archivo pendiente si cambia el chat activo
  useEffect(() => {
    clearPendingFile();
  }, [activePhone, clearPendingFile]);

  const dispatchOperatorMedia = async (fileObj, captionText, tempId) => {
    const targetPhone = activePhone;
    const targetPedidoId = activePedido?.pedido || null;
    try {
      const formData = new FormData();
      formData.append('phone', targetPhone);
      if (captionText) formData.append('caption', captionText);
      if (targetPedidoId) formData.append('pedido_id', String(targetPedidoId));
      formData.append('siglas', siglasGestor);
      formData.append('file', fileObj);

      const authHeaders = {};
      if (session?.access_token) {
        authHeaders['Authorization'] = `Bearer ${session.access_token}`;
      }

      const resMedia = await fetch('/api/whatsapp/send-media', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
      });

      if (!resMedia.ok) {
        const errData = await resMedia.json().catch(() => ({}));
        const errMsg = errData?.detail || 'No se pudo enviar el adjunto por WhatsApp.';
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, _status: 'failed', _error: errMsg } : m))
        );
        return;
      }

      const data = await resMedia.json().catch(() => ({}));
      const insertedRec = data?.message_record;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== tempId) return m;
          if (m._localPreviewUrl) {
            try { URL.revokeObjectURL(m._localPreviewUrl); } catch (_) {}
          }
          if (insertedRec) return { ...insertedRec, _status: 'sent' };
          return { ...m, _status: 'sent', _error: null, _retryFile: null };
        })
      );

      await fetchMessages(targetPhone, true);
      await fetchConversations(true);
      if (onRefreshPedidos) onRefreshPedidos();
    } catch (err) {
      console.error('Error enviando adjunto de WhatsApp:', err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, _status: 'failed', _error: 'Error de conexión al subir el adjunto.' }
            : m
        )
      );
    } finally {
      setSendingOperator(false);
    }
  };

  const dispatchOperatorMessage = async (textToSend, tempId, options = {}) => {
    const targetPhone = activePhone;
    const targetPedidoId = activePedido?.pedido || null;
    const isGroupTarget = esGrupoChatUI(targetPhone);
    const pauseBotOpt = isGroupTarget ? false : (options.pauseBot !== false);
    const activateBotOpt = !isGroupTarget && Boolean(options.activateBot);
    try {
      const payload = {
        phone: targetPhone,
        text: textToSend,
        pedido_id: targetPedidoId,
        siglas: siglasGestor,
        pause_bot: pauseBotOpt,
        activate_bot: activateBotOpt,
      };

      // Enviar siempre vía /api/whatsapp/send-direct (directo al Gateway o cola whatsapp_outbox)
      // para garantizar despacho real a WhatsApp + registro de autor y trazabilidad.
      const resDirect = await fetch('/api/whatsapp/send-direct', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });

      if (!resDirect.ok) {
        const errData = await resDirect.json().catch(() => ({}));
        const errMsg = errData?.detail || 'No se pudo enviar ni encolar por WhatsApp.';
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, _status: 'failed', _error: errMsg } : m))
        );
        return;
      }

      const dataDirect = await resDirect.json().catch(() => ({}));
      if (!isGroupTarget && typeof dataDirect?.bot_paused === 'boolean') {
        setBotPaused(dataDirect.bot_paused);
      }

      const realRecord = dataDirect?.message_record;
      setMessages((prev) => {
        // Si SSE ya insertó el mensaje real antes de responder el POST, eliminar el tempId sin duplicar
        if (realRecord?.id && prev.some((m) => m.id === realRecord.id && m.id !== tempId)) {
          return prev.filter((m) => m.id !== tempId);
        }
        return prev.map((m) =>
          m.id === tempId
            ? { ...(realRecord || m), _status: 'sent', _error: null }
            : m
        );
      });

      // Refrescar lista de conversaciones y pedidos en segundo plano sin bloquear al gestor
      fetchConversations(true);
      if (onRefreshPedidos) onRefreshPedidos();
    } catch (err) {
      console.error("Error al enviar mensaje del operador:", err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, _status: 'failed', _error: 'Sin conexión con el servidor.' }
            : m
        )
      );
    } finally {
      setSendingOperator(false);
    }
  };

  const recentSendGuardRef = useRef(new Map());

  const handleOperatorSend = useCallback(async (rawTextInput = '', sendOptions = {}) => {
    if (sendingOperator) return false;
    if (!activePhone) return false;
    const hasFile = Boolean(pendingFile?.file);
    const textToSend = String(rawTextInput || '').trim();
    if (!hasFile && !textToSend) return false;

    // Antiduplicado rápido (3s) por teléfono + texto exacto: bloquea dobles envíos de atajos / doble Enter
    if (!hasFile && textToSend) {
      const guardKey = `${activePhone}::${textToSend}`;
      const nowMs = Date.now();
      const prevMs = recentSendGuardRef.current.get(guardKey) || 0;
      if (nowMs - prevMs < 3000) {
        return true;
      }
      recentSendGuardRef.current.set(guardKey, nowMs);
      if (recentSendGuardRef.current.size > 100) {
        for (const [k, ts] of recentSendGuardRef.current.entries()) {
          if (nowMs - ts >= 5000) recentSendGuardRef.current.delete(k);
        }
      }
    }
    
    if (activePedido && esPedidoFinalizado(activePedido)) {
      const ok = window.confirm(MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO);
      if (!ok) return false;
    }

    isNearBottomRef.current = true;

    // El operador sí respondió: cancelar temporizador y limpiar alerta/espera
    activeTrackingRef.current.replied = true;
    activeTrackingRef.current.esperando_respuesta = false;
    if (unansweredTimerRef.current) clearTimeout(unansweredTimerRef.current);
    setVinetaTemporal((curr) => (curr && curr.phone === activePhone ? null : curr));

    if (hasFile) {
      const fileToSend = pendingFile.file;
      const localPreview = pendingFile.isImage ? URL.createObjectURL(fileToSend) : null;
      const fileName = pendingFile.name;
      clearPendingFile();

      const tempId = 'temp-' + Date.now();
      const previewLabel = textToSend || (pendingFile.isImage ? '📷 Enviando imagen...' : `📄 Enviando ${fileName}...`);
      const tempMsg = {
        id: tempId,
        direccion: 'salida',
        texto: previewLabel,
        creado_en: new Date().toISOString(),
        autor_siglas: siglasGestor,
        from_bot: false,
        _status: 'sending',
        _localPreviewUrl: localPreview,
        _retryFile: fileToSend,
        _retryCaption: textToSend,
      };
      setMessages((prev) => [...prev, tempMsg]);
      if (!esGrupoChatUI(activePhone)) setBotPaused(true);
      setSendingOperator(true);

      dispatchOperatorMedia(fileToSend, textToSend, tempId);
      return true;
    }

    const isGroupTarget = esGrupoChatUI(activePhone);
    const pauseBotOpt = isGroupTarget ? false : (sendOptions?.pauseBot !== false);
    const activateBotOpt = !isGroupTarget && Boolean(sendOptions?.activateBot);
    
    // Actualización optimista inmediata en la UI (solo texto)
    const tempId = 'temp-' + Date.now();
    const tempMsg = {
      id: tempId,
      direccion: 'salida',
      texto: textToSend,
      creado_en: new Date().toISOString(),
      autor_siglas: siglasGestor,
      from_bot: false,
      _status: 'sending',
      _pauseBot: pauseBotOpt,
      _activateBot: activateBotOpt,
    };
    setMessages(prev => [...prev, tempMsg]);
    if (!isGroupTarget) setBotPaused(pauseBotOpt);

    // Envío no bloqueante: el gestor puede seguir escribiendo o cambiar de chat al instante
    dispatchOperatorMessage(textToSend, tempId, { pauseBot: pauseBotOpt, activateBot: activateBotOpt });
    return true;
  }, [sendingOperator, activePhone, pendingFile, activePedido, siglasGestor, clearPendingFile]);

  const handleRetryMessage = async (failedMsg) => {
    if (!failedMsg || sendingOperator || !activePhone) return;
    setSendingOperator(true);
    setMessages((prev) =>
      prev.map((m) => (m.id === failedMsg.id ? { ...m, _status: 'sending', _error: null } : m))
    );
    if (failedMsg._retryFile) {
      await dispatchOperatorMedia(failedMsg._retryFile, failedMsg._retryCaption || '', failedMsg.id);
    } else {
      await dispatchOperatorMessage(failedMsg.texto, failedMsg.id, {
        pauseBot: failedMsg._pauseBot !== false,
        activateBot: Boolean(failedMsg._activateBot),
      });
    }
  };

  const handleDismissFailedMessage = (failedId) => {
    setMessages((prev) => {
      const target = prev.find((m) => m.id === failedId);
      if (target?._localPreviewUrl) {
        try { URL.revokeObjectURL(target._localPreviewUrl); } catch (_) {}
      }
      return prev.filter((m) => m.id !== failedId);
    });
  };

  const handleGwLogout = async () => {
    if (!window.confirm('¿Estás seguro de que deseas desvincular WhatsApp? Se cerrará la sesión actual y tendrás que escanear un nuevo código QR para volver a conectar.')) {
      return;
    }
    setDesvinculandoGw(true);
    gwTransitionGraceUntilRef.current = Date.now() + 12000;
    setGwActionFeedback('Desvinculando sesión y solicitando nuevo código QR...');
    try {
      // 1. Actualización optimista inmediata en la interfaz
      setGwStatus('connecting');
      setGwPhone('');
      setGwQr('');
      setShowQrLink(true);
      if (typeof window !== 'undefined') {
        localStorage.removeItem('orderflow_gw_last_status');
        localStorage.removeItem('orderflow_gw_last_phone');
      }

      // 2. Notificar al backend FastAPI (ejecuta logout directo en el Gateway o encola COMMAND_LOGOUT)
      const res = await fetch('/api/whatsapp/logout', { 
        method: 'POST',
        headers: getAuthHeaders()
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const rawErr = data?.detail ?? data?.error;
        const safeErr = typeof rawErr === 'string' ? rawErr : (rawErr ? JSON.stringify(rawErr) : '');
        setGwActionFeedback(safeErr || `No se pudo desvincular (HTTP ${res.status}).`);
        return;
      }
      setGwActionFeedback(
        data?.queued
          ? 'Desvinculación encolada. Asegúrate de que el servicio whatsapp-gw esté encendido para ver el nuevo QR.'
          : 'Sesión desvinculada. Esperando nuevo código QR...'
      );

      // 3. Revalidar estado de forma controlada para mostrar el QR apenas lo emita Baileys
      scheduleGwStatusChecks([1500, 3400, 5800]);
    } catch (e) {
      console.error("Error al desvincular WhatsApp:", e);
      setGwActionFeedback('Error de conexión al desvincular WhatsApp.');
    } finally {
      setDesvinculandoGw(false);
    }
  };

  // ── Sincronizar Grupos e Historial del WhatsApp Empresarial bajo demanda ────
  const handleSyncGroups = async () => {
    if (syncingGroups) return;
    setSyncingGroups(true);
    try {
      const res = await fetch('/api/whatsapp/sync-groups', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        await fetchConversations(true);
        // Re-fetch diferido por si el gateway procesó COMMAND_SYNC_GROUPS vía Outbox
        setTimeout(() => fetchConversationsRef.current?.(true), 3500);
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`No se pudieron sincronizar los grupos: ${err.detail || 'Verifica la conexión de WhatsApp'}`);
      }
    } catch (err) {
      console.error('Error sincronizando grupos de WhatsApp:', err);
      alert('Error de conexión al sincronizar los grupos de WhatsApp.');
    } finally {
      setSyncingGroups(false);
    }
  };

  // ── Sincronizar Historial de WhatsApp bajo demanda (global o de un chat) ────
  const handleSyncHistory = async (targetPhone = null) => {
    const isPerChat = Boolean(targetPhone);
    if (isPerChat ? syncingChatHistory : syncingHistory) return;
    if (isPerChat) setSyncingChatHistory(true);
    else setSyncingHistory(true);
    setHistorySyncNotice(null);

    try {
      const payload = isPerChat ? { phone: targetPhone, count: 50 } : { count: 50 };
      const res = await fetch('/api/whatsapp/sync-history', {
        method: 'POST',
        headers: {
          ...getAuthHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setHistorySyncNotice({
          type: 'ok',
          text: data.message || 'Historial sincronizado correctamente.',
        });
        await fetchConversations(true);
        if (isPerChat) {
          await fetchMessages(targetPhone, true);
        } else if (activePhoneRef.current) {
          await fetchMessages(activePhoneRef.current, true);
        }
        // Re-fetch diferido para capturar los mensajes que lleguen vía messaging-history.set
        setTimeout(() => {
          fetchConversationsRef.current?.(true);
          const ph = isPerChat ? targetPhone : activePhoneRef.current;
          if (ph) fetchMessagesRef.current?.(ph, true);
        }, 2800);
      } else {
        setHistorySyncNotice({
          type: 'error',
          text: data.detail || data.error || 'No se pudo sincronizar el historial. Verifica la conexión de WhatsApp.',
        });
      }
    } catch (err) {
      console.error('Error sincronizando historial de WhatsApp:', err);
      setHistorySyncNotice({
        type: 'error',
        text: 'Error de conexión al sincronizar el historial de WhatsApp.',
      });
    } finally {
      if (isPerChat) setSyncingChatHistory(false);
      else setSyncingHistory(false);
      setTimeout(() => {
        setHistorySyncNotice((curr) => (curr ? null : curr));
      }, 6500);
    }
  };

  const fetchSlaMetrics = useCallback(async (hoursOverride = null, silent = false) => {
    if (!session?.access_token) return;
    const h = hoursOverride ?? slaWindowHours;
    if (!silent) setLoadingSla(true);
    try {
      const res = await fetch(`/api/chat/metrics?hours=${encodeURIComponent(h)}`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setSlaMetrics(data);
      }
    } catch (_) {
    } finally {
      if (!silent) setLoadingSla(false);
    }
  }, [session?.access_token, slaWindowHours, getAuthHeaders]);

  const handlePreloadLids = useCallback(async () => {
    if (syncingLids || !session?.access_token) return;
    setSyncingLids(true);
    try {
      const res = await fetch('/api/whatsapp/preload-lids', {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (typeof data?.lidsCount === 'number') setGwLidsCount(data.lidsCount);
        setTimeout(() => {
          checkGwStatus();
          fetchSlaMetrics(slaWindowHours, true);
        }, 1800);
      }
    } catch (_) {
    } finally {
      setSyncingLids(false);
    }
  }, [syncingLids, session?.access_token, getAuthHeaders, fetchSlaMetrics, slaWindowHours]);

  useEffect(() => {
    if (!session?.access_token) return;
    // Diferir 2.5s en carga inicial para priorizar lista de chats y estado QR
    const initTimer = setTimeout(() => fetchSlaMetrics(slaWindowHours, true), showSlaPanel ? 0 : 2500);
    const t = setInterval(() => fetchSlaMetrics(slaWindowHours, true), 60000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(t);
    };
  }, [session?.access_token, slaWindowHours, showSlaPanel, fetchSlaMetrics]);

  // ── Acciones de Limpieza y Depuración de Chats ────────────────────────────
  const handleCleanChats = async (tipo) => {
    let confirmMsg = "";
    if (tipo === 'no_asociados') {
      confirmMsg = "¿Deseas eliminar todos los mensajes de chat que no tienen ningún pedido vinculado?";
    } else if (tipo === 'inactivos_1_dia') {
      confirmMsg = "¿Deseas eliminar las conversaciones y mensajes con más de 1 día (24 horas) sin interacción?";
    } else if (tipo === 'todos') {
      confirmMsg = "ATENCIÓN: Estás a punto de borrar TODO el historial de mensajes de chat de la plataforma. ¿Deseas continuar?";
    }

    if (!window.confirm(confirmMsg)) return;

    setCleaningChats(true);
    try {
      const response = await fetch('/api/chat/limpiar', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ tipo })
      });
      if (response.ok) {
        const data = await response.json();
        alert(`Operación completada: se han eliminado ${data.deleted_count || 0} mensajes.`);
        setShowCleanMenu(false);
        if (tipo === 'todos') {
          setActivePhone(null);
          setActivePedido(null);
          setMessages([]);
        }
        await fetchConversations();
        if (activePhone && tipo !== 'todos') {
          await fetchMessages(activePhone);
        }
      } else {
        alert("Error al limpiar los chats.");
      }
    } catch (err) {
      console.error("Error al limpiar chats:", err);
      alert("Error de conexión al limpiar chats.");
    } finally {
      setCleaningChats(false);
    }
  };

  const estadosPorTelefono = useMemo(() => {
    const mapa = {};
    conversations.forEach((c) => {
      mapa[c.telefono] = resolverEstadoLecturaConversacion(c);
    });
    return mapa;
  }, [conversations]);

  const statsEspera = useMemo(() => {
    let totalEspera = 0;
    let sinRespuesta = 0;
    let sinLeer = 0;
    let primerSinLeer = null;
    conversations.forEach((c) => {
      const st = estadosPorTelefono[c.telefono];
      if (!st) return;
      if (st.enEspera) totalEspera += 1;
      if (st.sinRespuestaAlerta) sinRespuesta += 1;
      if (st.sinLeer) {
        sinLeer += 1;
        if (!primerSinLeer) primerSinLeer = c;
      }
    });
    return { totalEspera, sinRespuesta, sinLeer, primerSinLeer };
  }, [conversations, estadosPorTelefono]);

  useEffect(() => {
    if (onWaitingCountChange) {
      onWaitingCountChange({
        totalEspera: statsEspera.totalEspera,
        sinRespuesta: statsEspera.sinRespuesta,
        sinLeer: statsEspera.sinLeer,
      });
    }
  }, [statsEspera.totalEspera, statsEspera.sinRespuesta, statsEspera.sinLeer, onWaitingCountChange]);

  useEffect(() => {
    if (!initialVinetaMostradaRef.current && statsEspera.primerSinLeer) {
      initialVinetaMostradaRef.current = true;
      const c = statsEspera.primerSinLeer;
      const linked = findLinkedOrderByPhone(c.telefono);
      mostrarVinetaTemporal({
        phone: c.telefono,
        pedido: linked?.pedido || c.pedido_id || null,
        tipo: 'sin_leer',
        texto: 'Este chat no ha sido leído y el conductor está a la espera',
      });
    }
  }, [statsEspera.primerSinLeer, findLinkedOrderByPhone, mostrarVinetaTemporal]);

  const handleSelectConversation = useCallback((c, overridePedido = null) => {
    const nextPhone = normalizarTelefonoChatUI(c?.telefono || '');
    if (!nextPhone) return;

    const prevTrack = activeTrackingRef.current;
    if (prevTrack?.phone && prevTrack.phone !== nextPhone && prevTrack.esperando_respuesta && !prevTrack.replied) {
      triggerUnansweredAlert(prevTrack.phone, prevTrack.pedido_id);
    }
    if (unansweredTimerRef.current) {
      clearTimeout(unansweredTimerRef.current);
      unansweredTimerRef.current = null;
    }

    const ped = overridePedido || findLinkedOrderByPhone(nextPhone) || null;
    const estado = estadosPorTelefono[nextPhone] || resolverEstadoLecturaConversacion(c);

    setActivePhone(nextPhone);
    setActivePedido(ped);
    fetchMessages(nextPhone);
    fetchBotMode(nextPhone);
    setVinetaTemporal((curr) => (curr && curr.phone === nextPhone ? null : curr));

    const soloSupervisionBot = Boolean(estado.botPendienteSupervision);
    activeTrackingRef.current = {
      phone: nextPhone,
      pedido_id: ped?.pedido || c?.pedido_id || null,
      esperando_respuesta: Boolean(estado.enEspera) && !soloSupervisionBot,
      replied: soloSupervisionBot,
    };

    if (estado.enEspera || !estado.leidoPor) {
      markChatRead(nextPhone, ped?.pedido || c?.pedido_id || null);
    }

    if (estado.enEspera && !soloSupervisionBot) {
      unansweredTimerRef.current = setTimeout(() => {
        const currTrack = activeTrackingRef.current;
        if (currTrack.phone === nextPhone && currTrack.esperando_respuesta && !currTrack.replied) {
          triggerUnansweredAlert(nextPhone, ped?.pedido || c?.pedido_id || null);
        }
      }, 45000);
    }
  }, [findLinkedOrderByPhone, estadosPorTelefono, fetchBotMode, markChatRead, triggerUnansweredAlert]);

  const gruposCount = useMemo(() => {
    return conversations.filter((c) => esGrupoChatUI(c)).length;
  }, [conversations]);

  const activeConversation = useMemo(() => {
    if (!activePhone) return null;
    return conversations.find((c) => telefonosCoincidenChatUI(c.telefono, activePhone)) || null;
  }, [conversations, activePhone]);

  const filteredConversations = useMemo(() => {
    let list = conversations;

    if (categoryFilter === 'grupos') {
      list = list.filter((c) => esGrupoChatUI(c));
    } else if (categoryFilter === 'espera') {
      list = list.filter((c) => Boolean(estadosPorTelefono[c.telefono]?.enEspera));
    } else if (categoryFilter === 'sin_respuesta') {
      list = list.filter((c) => Boolean(estadosPorTelefono[c.telefono]?.sinRespuestaAlerta));
    } else if (categoryFilter === 'incidencias') {
      list = list.filter(c => {
        const linked = findLinkedOrderByPhone(c.telefono);
        const txt = (c.texto || '').toLowerCase();
        return txt.includes('retras') || txt.includes('averí') || txt.includes('atasco') || txt.includes('demora') || Boolean(linked?.alerta);
      });
    } else if (categoryFilter === 'albaranes') {
      list = list.filter(c => {
        const linked = findLinkedOrderByPhone(c.telefono);
        const txt = (c.texto || '').toLowerCase();
        return Boolean(linked?.tiene_albaran || linked?.albaran_documento_url || txt.includes('albar') || txt.includes('pod'));
      });
    } else if (categoryFilter === 'manual') {
      list = list.filter(c => Boolean(c.bot_paused));
    }

    const term = deferredSearchFilter.trim().toLowerCase();
    const termDigits = term.replace(/\D/g, '');
    if (!term) return list;

    return list.filter(c => {
      const cleanPhone = (c.telefono || '').replace(/[+ \-()]/g, '');
      const phoneDigits = cleanPhone.replace(/\D/g, '');
      const linkedOrder = findLinkedOrderByPhone(c.telefono);

      const matchesPhone = cleanPhone.toLowerCase().includes(term) || (termDigits.length >= 4 && phoneDigits.includes(termDigits));
      const matchesName = (c.nombre_chat || '').toLowerCase().includes(term);
      const matchesText = (c.texto || '').toLowerCase().includes(term);
      const matchesPedidoId = (c.pedido_id || '').toLowerCase().includes(term);

      const matchesLinkedPedido = linkedOrder ? (
        (linkedOrder.pedido || '').toLowerCase().includes(term) ||
        (linkedOrder.referencia || '').toLowerCase().includes(term) ||
        (linkedOrder.remolque || '').toLowerCase().includes(term) ||
        (linkedOrder.matricula_tms || '').toLowerCase().includes(term) ||
        (linkedOrder.conductor || linkedOrder.chofer || '').toLowerCase().includes(term) ||
        (linkedOrder.nombre_destino || '').toLowerCase().includes(term) ||
        (linkedOrder.lugar_destino || '').toLowerCase().includes(term) ||
        (linkedOrder.alias || '').toLowerCase().includes(term) ||
        (linkedOrder.gestor || '').toLowerCase().includes(term) ||
        (linkedOrder.comentario_final || '').toLowerCase().includes(term)
      ) : false;

      return matchesPhone || matchesName || matchesText || matchesPedidoId || matchesLinkedPedido;
    });
  }, [conversations, categoryFilter, deferredSearchFilter, findLinkedOrderByPhone, estadosPorTelefono]);

  // Pedidos que coinciden con la búsqueda pero que aún no tienen mensajes previos
  const extraMatchedOrders = useMemo(() => {
    const term = deferredSearchFilter.trim().toLowerCase();
    const termDigits = term.replace(/\D/g, '');
    if (!term || term.length < 2) return [];

    const existingPhones = new Set(conversations.map(c => (c.telefono || '').replace(/\D/g, '')));
    return allPedidos.filter(p => {
      const pDigits = String(p.telefono || '').replace(/\D/g, '');
      if (pDigits && existingPhones.has(pDigits)) return false;

      const matchesPhone = termDigits.length >= 4 && pDigits.includes(termDigits);

      return (
        matchesPhone ||
        (p.pedido || '').toLowerCase().includes(term) ||
        (p.referencia || '').toLowerCase().includes(term) ||
        (p.remolque || '').toLowerCase().includes(term) ||
        (p.matricula_tms || '').toLowerCase().includes(term) ||
        (p.conductor || p.chofer || '').toLowerCase().includes(term) ||
        (p.telefono || '').toLowerCase().includes(term)
      );
    }).slice(0, 5); // Mostrar hasta 5 coincidencias directas de pedidos
  }, [allPedidos, conversations, deferredSearchFilter]);

  // Búsqueda rápida dentro del drawer "+ Nuevo Chat"
  const newChatPedidosMatches = useMemo(() => {
    const raw = newChatInput.trim().toLowerCase();
    const digits = raw.replace(/\D/g, '');
    if (!raw) {
      return allPedidos.filter((p) => String(p.telefono || '').replace(/\D/g, '').length >= 8).slice(0, 6);
    }
    return allPedidos.filter((p) => {
      const pDigits = String(p.telefono || '').replace(/\D/g, '');
      if (pDigits.length < 8) return false;
      return (
        (digits.length >= 3 && pDigits.includes(digits)) ||
        (p.pedido || '').toLowerCase().includes(raw) ||
        (p.conductor || p.chofer || '').toLowerCase().includes(raw) ||
        (p.remolque || '').toLowerCase().includes(raw) ||
        (p.nombre_destino || p.lugar_destino || '').toLowerCase().includes(raw)
      );
    }).slice(0, 6);
  }, [allPedidos, newChatInput]);

  const handleStartNewChat = (rawPhone, linkedPedido = null) => {
    const clean = normalizarTelefonoChatUI(rawPhone);
    if (!clean || (!esGrupoChatUI(clean) && clean.replace(/\D/g, '').length < 8)) {
      return;
    }
    const existingConv = conversations.find((c) => telefonosCoincidenChatUI(c.telefono, clean));
    const targetConv = existingConv || {
      telefono: clean,
      pedido_id: linkedPedido?.pedido || null,
      nombre_chat: linkedPedido?.conductor || linkedPedido?.chofer || null,
      direccion: 'salida',
      esperando_respuesta: false,
    };
    handleSelectConversation(targetConv, linkedPedido);
    setShowNewChatModal(false);
    setNewChatInput('');
    setTimeout(() => composerRef.current?.focus(), 80);
  };

  return (
    <div className="flex flex-col gap-4 h-full min-h-[600px] text-navy dark:text-slate-100 font-body">
      {/* Top Header & Session Status (Azul Rey) */}
      <header className="flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight">Chat Conductores</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Chip WhatsApp Session */}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 text-xs">
            <span className={`w-2 h-2 rounded-full shrink-0 ${
              gwStatus === 'connected' ? 'bg-teal-dot' :
              gwStatus === 'connecting' ? 'bg-indigo-brand animate-pulse' :
              gwStatus === 'qr' ? 'bg-amber-dot animate-pulse' : 'bg-slate-400'
            }`} />
            <span className="font-medium text-navy dark:text-slate-200">
              {gwStatus === 'connected' ? 'WhatsApp:' :
               gwStatus === 'connecting' ? 'Conectando...' :
               gwStatus === 'qr' ? 'QR pendiente' : 'Desconectado'}
            </span>
            {(gwStatus === 'connected' || gwStatus === 'connecting') && gwPhone && (
              <span className="font-mono text-slate-muted dark:text-slate-300 tabular-nums">+{gwPhone}</span>
            )}
            <button
              type="button"
              onClick={() => setShowGwSettings(!showGwSettings)}
              title="Configurar URL del Gateway WhatsApp"
              className="text-slate-muted hover:text-navy dark:hover:text-white p-0.5 rounded transition cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
            {(gwStatus === 'connected' || Boolean(gwPhone)) ? (
              <button
                type="button"
                onClick={handleGwLogout}
                disabled={desvinculandoGw}
                className="text-rose-ink dark:text-rose-400 font-semibold hover:underline disabled:opacity-50 cursor-pointer ml-0.5"
                title="Cerrar sesión de WhatsApp y desvincular el dispositivo"
              >
                {desvinculandoGw ? '...' : 'Desvincular'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const nextShow = !showQrLink;
                  setShowQrLink(nextShow);
                  if (nextShow) checkGwStatus();
                }}
                className="text-indigo-brand dark:text-blue-400 font-semibold hover:underline cursor-pointer ml-0.5"
              >
                {showQrLink ? 'Ocultar QR' : 'Vincular'}
              </button>
            )}
          </div>

          {/* Chip IA Lectura de Grupos (Human-in-the-loop: requiere aval del gestor) */}
          <button
            type="button"
            onClick={() => {
              const next = !showGroupAiPanel;
              setShowGroupAiPanel(next);
              if (next) fetchGroupAiSuggestions(groupAiFilter, false);
            }}
            title="Información valiosa detectada por la IA en grupos WhatsApp — pendiente de tu validación antes de aplicar"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
              showGroupAiPanel
                ? 'bg-indigo-soft dark:bg-blue-950/60 border-indigo-brand dark:border-blue-700 text-indigo-brand dark:text-blue-200'
                : groupAiPendingCount > 0
                  ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-400 dark:border-amber-700 text-amber-950 dark:text-amber-200'
                  : 'bg-paper dark:bg-slate-900 border-slate-border dark:border-slate-800 text-navy dark:text-slate-200 hover:border-indigo-brand/50'
            }`}
          >
            <Cpu className={`w-3.5 h-3.5 shrink-0 ${groupAiPendingCount > 0 ? 'text-amber-dot' : 'text-indigo-brand dark:text-blue-400'}`} />
            <span>IA Grupos</span>
            {groupAiPendingCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-white font-mono text-[10px] font-bold leading-none tabular-nums">
                {groupAiPendingCount}
              </span>
            )}
          </button>

          {/* Chip SLA & Salud WhatsApp (desplegable) */}
          <button
            type="button"
            onClick={() => {
              const next = !showSlaPanel;
              setShowSlaPanel(next);
              if (next) fetchSlaMetrics(slaWindowHours, false);
            }}
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs transition cursor-pointer ${
              showSlaPanel
                ? 'bg-indigo-soft dark:bg-blue-950/60 border-indigo-brand/40 dark:border-blue-700 text-indigo-brand dark:text-blue-300'
                : 'bg-paper dark:bg-slate-900 border-slate-border dark:border-slate-800 text-navy dark:text-slate-200 hover:border-indigo-brand/50'
            }`}
            title="Ver métricas de tiempos de respuesta (SLA) y salud LID / Outbox"
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${
              (slaMetrics?.health?.outbox_failed_24h || 0) > 0 || (slaMetrics?.avg_response_seconds || 0) > 900
                ? 'bg-rose-dot'
                : (slaMetrics?.avg_response_seconds || 0) > 300
                  ? 'bg-amber-dot'
                  : 'bg-teal-dot'
            }`} />
            <Activity className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400 shrink-0" />
            <span className="font-medium">SLA {slaWindowHours === 24 ? '24h' : '7d'}:</span>
            <span className="font-mono font-bold tabular-nums">
              {slaMetrics ? formatDurationShort(slaMetrics.avg_response_seconds) : '—'}
            </span>
            <ChevronDown className={`w-3.5 h-3.5 text-slate-muted transition-transform ${showSlaPanel ? 'rotate-180' : ''}`} />
          </button>

          {/* Chip Bot Global */}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 text-xs">
            <span className={`w-2 h-2 rounded-full shrink-0 ${
              !effectiveGlobalBot.enabled ? 'bg-rose-dot' : effectiveGlobalBot.test_only ? 'bg-amber-dot' : 'bg-teal-dot'
            }`} />
            <span className="font-medium text-navy dark:text-slate-200">
              {!effectiveGlobalBot.enabled ? 'Bot: Apagado' : effectiveGlobalBot.test_only ? 'Bot: Solo TEST' : 'Bot: Activo'}
            </span>
            <button
              type="button"
              disabled={effectiveGlobalBot.loading}
              onClick={() => handleToggleGlobalBotAction(!effectiveGlobalBot.enabled, false)}
              className="text-indigo-brand dark:text-blue-400 font-semibold hover:underline ml-0.5 cursor-pointer disabled:opacity-50"
            >
              {effectiveGlobalBot.loading ? '...' : (effectiveGlobalBot.enabled ? 'Apagar' : 'Activar')}
            </button>
          </div>

          {/* TEMPORAL: Botón Solo TEST (Bot solo responde a pedidos TEST-* / número de prueba) */}
          <button
            type="button"
            disabled={effectiveGlobalBot.loading}
            onClick={() => handleToggleGlobalBotAction(true, !effectiveGlobalBot.test_only)}
            title="Botón temporal: activa el bot SOLO para pedidos de prueba (TEST-*) y el número de prueba, sin responder a choferes reales"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
              effectiveGlobalBot.test_only
                ? 'bg-amber-100 dark:bg-amber-950/60 border-amber-400 dark:border-amber-700 text-amber-950 dark:text-amber-200 shadow-xs'
                : 'bg-paper dark:bg-slate-900 border-slate-border dark:border-slate-800 text-slate-muted hover:text-navy dark:hover:text-white hover:border-amber-400'
            }`}
          >
            <FlaskConical className={`w-3.5 h-3.5 shrink-0 ${effectiveGlobalBot.test_only ? 'text-amber-dot' : ''}`} />
            <span>{effectiveGlobalBot.test_only ? 'Solo TEST activo (Temp)' : 'Solo TEST (Temp)'}</span>
          </button>
        </div>
      </header>

      {/* Bandeja IA de Grupos WhatsApp (Pendiente de aval del gestor) */}
      {showGroupAiPanel && (
        <BandejaIAGrupos
          items={groupAiItems}
          pendingCount={groupAiPendingCount}
          filterEstado={groupAiFilter}
          loading={loadingGroupAi}
          scanning={scanningGroupAi}
          actionFeedback={groupAiFeedback}
          allPedidos={allPedidos}
          onChangeFilter={(est) => {
            setGroupAiFilter(est);
            fetchGroupAiSuggestions(est, false);
          }}
          onScanRecent={handleScanRecentGroups}
          onApprove={handleApproveGroupSuggestion}
          onReject={handleRejectGroupSuggestion}
          onOpenGroupChat={handleOpenGroupFromAi}
          onSelectPedido={onSelectPedido}
          onClose={() => setShowGroupAiPanel(false)}
        />
      )}

      {/* Panel desplegable de Métricas de Tiempos de Respuesta (SLA) y Salud LID / Bot */}
      {showSlaPanel && (
        <section
          aria-label="Métricas de tiempos de respuesta y salud WhatsApp"
          className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3 shrink-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
              <h2 className="font-display font-bold text-sm text-navy dark:text-white">
                Tiempos de Respuesta (SLA) y Salud WhatsApp
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <div className="inline-flex rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 p-0.5">
                {[
                  { h: 24, label: '24h' },
                  { h: 168, label: '7 días' },
                ].map((opt) => (
                  <button
                    key={opt.h}
                    type="button"
                    onClick={() => setSlaWindowHours(opt.h)}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold transition cursor-pointer ${
                      slaWindowHours === opt.h
                        ? 'bg-indigo-brand text-white'
                        : 'text-slate-muted hover:text-navy dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handlePreloadLids}
                disabled={syncingLids || gwStatus !== 'connected'}
                title="Actualizar caché de teléfonos ↔ LID desde pedidos activos"
                className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-navy dark:text-slate-200 hover:border-indigo-brand inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-45"
              >
                <RefreshCw className={`w-3 h-3 ${syncingLids ? 'animate-spin' : ''}`} />
                <span>{syncingLids ? 'Sync LIDs...' : 'Sync LIDs'}</span>
              </button>
              <button
                type="button"
                onClick={() => fetchSlaMetrics(slaWindowHours, false)}
                disabled={loadingSla}
                className="p-1.5 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                title="Actualizar métricas"
              >
                <RefreshCw className={`w-3 h-3 ${loadingSla ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* KPI 1: Tiempo medio + P50/P90 */}
            <div className="rounded-lg bg-mist dark:bg-slate-950/70 border border-slate-border dark:border-slate-800 p-3 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted">Tiempo medio respuesta</div>
              <div className="font-mono text-xl font-bold text-navy dark:text-white tabular-nums">
                {formatDurationShort(slaMetrics?.avg_response_seconds)}
              </div>
              <div className="text-[11px] text-slate-muted tabular-nums">
                Mediana P50: <strong className="text-navy dark:text-slate-200">{formatDurationShort(slaMetrics?.p50_response_seconds)}</strong>
                {' · '}
                P90: <strong className="text-navy dark:text-slate-200">{formatDurationShort(slaMetrics?.p90_response_seconds)}</strong>
              </div>
            </div>

            {/* KPI 2: Cumplimiento SLA <= 5m */}
            <div className="rounded-lg bg-mist dark:bg-slate-950/70 border border-slate-border dark:border-slate-800 p-3 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted">SLA ≤ 5 min</div>
              <div className="font-mono text-xl font-bold text-teal-dot dark:text-emerald-400 tabular-nums">
                {slaMetrics?.sla_under_5m_pct !== null && slaMetrics?.sla_under_5m_pct !== undefined
                  ? `${slaMetrics.sla_under_5m_pct}%`
                  : '—'}
              </div>
              <div className="text-[11px] text-slate-muted tabular-nums">
                ≤ 15 min: <strong className="text-navy dark:text-slate-200">
                  {slaMetrics?.sla_under_15m_pct !== null && slaMetrics?.sla_under_15m_pct !== undefined ? `${slaMetrics.sla_under_15m_pct}%` : '—'}
                </strong>
                {' · '}
                {slaMetrics?.sla_samples || 0} respuestas medidas
              </div>
            </div>

            {/* KPI 3: Mayor espera actual */}
            <div className="rounded-lg bg-mist dark:bg-slate-950/70 border border-slate-border dark:border-slate-800 p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted">Espera actual</span>
                <span className="font-mono text-[11px] font-semibold text-navy dark:text-slate-300 tabular-nums">
                  {slaMetrics?.waiting_now_count || 0} en cola
                </span>
              </div>
              <div className={`font-mono text-xl font-bold tabular-nums ${
                (slaMetrics?.max_current_wait_seconds || 0) > 600
                  ? 'text-rose-ink dark:text-rose-400'
                  : (slaMetrics?.max_current_wait_seconds || 0) > 180
                    ? 'text-amber-dot dark:text-amber-400'
                    : 'text-navy dark:text-white'
              }`}>
                {slaMetrics?.waiting_now_count > 0 ? formatDurationShort(slaMetrics?.max_current_wait_seconds) : 'Al día'}
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-muted">
                {slaMetrics?.oldest_waiting ? (
                  <>
                    <span className="font-mono truncate">+{slaMetrics.oldest_waiting.phone}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const targetPh = slaMetrics.oldest_waiting.phone;
                        const conv = conversations.find((c) => telefonosCoincidenChatUI(c.telefono, targetPh)) || {
                          telefono: targetPh,
                          pedido_id: slaMetrics.oldest_waiting.pedido_id,
                          direccion: 'entrada',
                          esperando_respuesta: true,
                        };
                        handleSelectConversation(conv);
                      }}
                      className="text-indigo-brand dark:text-blue-400 font-semibold hover:underline shrink-0 cursor-pointer"
                    >
                      Atender →
                    </button>
                  </>
                ) : (
                  <span>Sin conductores esperando</span>
                )}
              </div>
            </div>

            {/* KPI 4: Salud LID / Bot / Outbox */}
            <div className="rounded-lg bg-mist dark:bg-slate-950/70 border border-slate-border dark:border-slate-800 p-3 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted">Salud LID · Bot · Cola</div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xl font-bold text-navy dark:text-white tabular-nums">
                  {gwLidsCount ?? slaMetrics?.health?.lids_backup_count ?? 0}
                </span>
                <span className="text-[11px] text-slate-muted">LIDs mapeados</span>
              </div>
              <div className="text-[11px] text-slate-muted tabular-nums flex flex-wrap gap-x-2">
                <span>Pausa manual: <strong className="text-navy dark:text-slate-200">{slaMetrics?.health?.bot_paused_threads ?? 0}</strong></span>
                <span>·</span>
                <span>Outbox: <strong className={`${(slaMetrics?.health?.outbox_failed_24h || 0) > 0 ? 'text-rose-ink dark:text-rose-400' : 'text-navy dark:text-slate-200'}`}>
                  {slaMetrics?.health?.outbox_pending ?? 0} pend / {slaMetrics?.health?.outbox_failed_24h ?? 0} err
                </strong></span>
                {(slaMetrics?.health?.unresolved_lids_24h || 0) > 0 && (
                  <span className="text-amber-dot font-semibold">· {slaMetrics.health.unresolved_lids_24h} LID sin tel</span>
                )}
              </div>
            </div>
          </div>

          {/* Desglose por Gestor + Volumen Humano vs Bot */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-border/70 dark:border-slate-800 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold uppercase tracking-wider text-slate-muted mr-1">Por gestor:</span>
              {slaMetrics?.by_gestor && slaMetrics.by_gestor.length > 0 ? (
                slaMetrics.by_gestor.map((g) => (
                  <span
                    key={g.siglas}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 font-mono tabular-nums text-navy dark:text-slate-200"
                  >
                    <strong className="text-indigo-brand dark:text-blue-400">{g.siglas}</strong>
                    <span>{g.respuestas} resp</span>
                    {g.avg_seconds !== null && (
                      <span className="text-slate-muted">· {formatDurationShort(g.avg_seconds)}</span>
                    )}
                  </span>
                ))
              ) : (
                <span className="text-slate-muted">Sin respuestas humanas registradas en esta ventana.</span>
              )}
            </div>
            <div className="font-mono text-slate-muted tabular-nums">
              Volumen: <strong className="text-navy dark:text-slate-200">{slaMetrics?.driver_messages || 0}</strong> chofer ·{' '}
              <strong className="text-navy dark:text-slate-200">{slaMetrics?.human_replies || 0}</strong> humano ·{' '}
              <strong className="text-navy dark:text-slate-200">{slaMetrics?.bot_replies || 0}</strong> bot ·{' '}
              <strong className="text-navy dark:text-slate-200">{slaMetrics?.group_messages || 0}</strong> grupos
            </div>
          </div>
        </section>
      )}

      {/* Panel desplegable de Configuración URL / QR WhatsApp Gateway */}
      {(showGwSettings || (showQrLink && gwStatus !== 'connected')) && (
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3 shrink-0">
          {showGwSettings && (
            <div className="space-y-2 text-xs">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-muted">URL del Gateway WhatsApp:</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={gwSettingsInput}
                  onChange={(e) => setGwSettingsInput(e.target.value)}
                  placeholder="http://localhost:8080 o https://tu-tunel.ngrok-free.app"
                  className="flex-1 bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs text-navy dark:text-white focus:outline-none focus:border-indigo-brand"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = gwSettingsInput.trim() || 'http://localhost:8080';
                    localStorage.setItem('orderflow_gw_url', clean);
                    setGwUrl(clean);
                    setShowGwSettings(false);
                    checkGwStatus();
                  }}
                  className="px-3.5 py-1.5 bg-indigo-brand hover:bg-royal text-white rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Guardar
                </button>
              </div>
              <p className="text-[11px] text-slate-muted">
                Por defecto: <code className="font-mono text-navy dark:text-slate-300">http://localhost:8080</code>.
              </p>
            </div>
          )}

          {showQrLink && gwStatus !== 'connected' && (
            <div className="flex flex-col items-center space-y-2.5 pt-1">
              {gwQr ? (
                <>
                  <div className="bg-white p-2.5 rounded-xl border border-slate-border shadow-sm">
                    <img src={gwQr} alt="WhatsApp QR" className="h-44 w-44" />
                  </div>
                  <p className="text-xs text-slate-muted dark:text-slate-300 text-center max-w-xs">
                    Abre WhatsApp → Dispositivos vinculados → Vincular un dispositivo
                  </p>
                  <button
                    type="button"
                    onClick={handleRestartGw}
                    disabled={restartingGw}
                    className="text-xs text-indigo-brand dark:text-blue-400 hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${restartingGw ? 'animate-spin' : ''}`} />
                    <span>{restartingGw ? 'Regenerando QR...' : 'Regenerar código QR'}</span>
                  </button>
                </>
              ) : (
                <div className="text-center py-3 text-slate-muted text-xs flex flex-col items-center gap-2">
                  <div className="flex items-center gap-2">
                    <RefreshCw className="h-4 w-4 animate-spin text-indigo-brand" />
                    <span className="font-medium text-navy dark:text-slate-200">
                      {restartingGw ? 'Forzando nuevo código QR...' : 'Generando código QR...'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRestartGw}
                    disabled={restartingGw}
                    className="px-3 py-1.5 bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition cursor-pointer inline-flex items-center gap-1.5"
                  >
                    {restartingGw && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>{restartingGw ? 'Reiniciando...' : 'Forzar nuevo código QR'}</span>
                  </button>
                </div>
              )}

              {gwActionFeedback && (
                <p className="text-[11px] text-center text-indigo-brand dark:text-blue-300 bg-indigo-soft/70 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-1.5 max-w-md">
                  {gwActionFeedback}
                </p>
              )}

              {pnaBlocked && (
                <div className="w-full max-w-lg p-3 bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 rounded-lg text-xs text-navy dark:text-slate-300 space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-dot">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Aviso de red del navegador (PNA / HTTPS)</span>
                  </div>
                  <p className="text-[11px] text-slate-muted">
                    Abre en local (<code className="font-mono">http://localhost:3000</code>) o configura un túnel HTTPS en Ajustes.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sober Unread Alert Strip */}
      {vinetaTemporal && (
        <div role="status" aria-live="polite" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${vinetaTemporal.tipo === 'sin_respuesta' ? 'bg-rose-dot' : 'bg-amber-dot'}`} aria-hidden="true" />
            <span className="font-medium text-navy dark:text-slate-100">{vinetaTemporal.texto}:</span>
            <span className="font-mono font-semibold text-indigo-brand dark:text-blue-400 tabular-nums">
              +{vinetaTemporal.phone}
              {vinetaTemporal.pedido ? ` · #${vinetaTemporal.pedido}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const targetConv = conversations.find((c) => c.telefono === vinetaTemporal.phone) || {
                  telefono: vinetaTemporal.phone,
                  pedido_id: vinetaTemporal.pedido,
                  direccion: 'entrada',
                  esperando_respuesta: true,
                };
                handleSelectConversation(targetConv);
                setVinetaTemporal(null);
              }}
              className="px-3 py-1 rounded-md bg-indigo-brand hover:bg-royal text-white font-semibold whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
            >
              Abrir chat
            </button>
            <button
              type="button"
              onClick={() => setVinetaTemporal(null)}
              aria-label="Cerrar aviso de chat"
              className="p-1 rounded-md text-slate-muted hover:text-navy dark:hover:text-white hover:bg-mist dark:hover:bg-slate-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {statsEspera.sinRespuesta > 0 && !vinetaTemporal && (
        <div role="status" aria-live="polite" className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-rose-dot shrink-0" />
            <span className="text-navy dark:text-slate-200">
              <strong>{statsEspera.sinRespuesta}</strong>{' '}
              {statsEspera.sinRespuesta === 1
                ? 'chat leído por un gestor pero sin respuesta — conductor a la espera.'
                : 'chats leídos por gestores pero sin respuesta — conductores a la espera.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setCategoryFilter('sin_respuesta')}
            className="px-3 py-1 rounded-md bg-indigo-brand hover:bg-royal text-white font-semibold whitespace-nowrap cursor-pointer transition"
          >
            Filtrar sin respuesta
          </button>
        </div>
      )}

      {/* Split Inbox 5/7 (Conversations + Thread) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-[600px]">

        {/* Left Pane (5 cols): Conversations List */}
        <section aria-label="Conversaciones" className="lg:col-span-5 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 flex flex-col overflow-hidden h-full">
          <div className="p-3.5 border-b border-slate-border dark:border-slate-800 flex flex-col gap-3 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display font-bold text-sm text-navy dark:text-white">Conversaciones</h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNewChatModal((v) => !v)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold inline-flex items-center gap-1 transition cursor-pointer ${
                    showNewChatModal
                      ? 'bg-royal text-white shadow-sm'
                      : 'bg-indigo-brand hover:bg-royal text-white shadow-sm'
                  }`}
                  title="Iniciar un nuevo chat con un número o conductor"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nuevo</span>
                </button>

                <button
                  type="button"
                  onClick={handleSyncGroups}
                  disabled={syncingGroups || gwStatus !== 'connected'}
                  className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-45"
                  title="Sincronizar los grupos y nombres activos del WhatsApp Empresarial"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingGroups ? 'animate-spin' : ''}`} />
                  <span>{syncingGroups ? 'Sync...' : 'Sync Grupos'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSyncHistory(null)}
                  disabled={syncingHistory || gwStatus !== 'connected'}
                  className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-indigo-brand dark:text-blue-400 hover:bg-indigo-50 dark:hover:bg-slate-700 inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-45"
                  title="Sincronizar historial de mensajes y grupos de WhatsApp bajo demanda"
                >
                  {syncingHistory ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <History className="w-3 h-3" />
                  )}
                  <span>{syncingHistory ? 'Sincronizando...' : 'Historial'}</span>
                </button>

                {role === 'administrator' && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowCleanMenu(!showCleanMenu)}
                      aria-expanded={showCleanMenu}
                      aria-haspopup="menu"
                      className="px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-slate-muted dark:text-slate-300 hover:text-navy dark:hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                      title="Herramientas de depuración y limpieza de chats (solo administradores)"
                    >
                      <span>Limpiar</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${showCleanMenu ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>

                    {showCleanMenu && (
                      <div role="menu" className="absolute right-0 top-8 w-72 bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 rounded-xl shadow-2xl z-50 p-1.5 space-y-1">
                        <div className="px-2.5 py-1.5 border-b border-slate-border dark:border-slate-800 flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted">Opciones de Limpieza</span>
                          <button
                            type="button"
                            onClick={() => setShowCleanMenu(false)}
                            aria-label="Cerrar menú de limpieza"
                            className="p-0.5 rounded text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleCleanChats('no_asociados')}
                          disabled={cleaningChats}
                          className="w-full text-left p-2 rounded-lg hover:bg-mist dark:hover:bg-slate-800 text-xs transition flex items-start gap-2.5 cursor-pointer"
                        >
                          <Unlink className="w-4 h-4 text-amber-dot shrink-0 mt-0.5" />
                          <div>
                            <div className="font-semibold text-navy dark:text-white">Limpiar No Asociados</div>
                            <p className="text-[11px] text-slate-muted leading-tight">Elimina mensajes sin pedido vinculado (conserva grupos).</p>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleCleanChats('inactivos_1_dia')}
                          disabled={cleaningChats}
                          className="w-full text-left p-2 rounded-lg hover:bg-mist dark:hover:bg-slate-800 text-xs transition flex items-start gap-2.5 cursor-pointer"
                        >
                          <Clock className="w-4 h-4 text-indigo-brand shrink-0 mt-0.5" />
                          <div>
                            <div className="font-semibold text-navy dark:text-white">Limpiar Inactivos (&gt; 1 día)</div>
                            <p className="text-[11px] text-slate-muted leading-tight">Elimina conversaciones con más de 24 horas sin mensajes.</p>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleCleanChats('todos')}
                          disabled={cleaningChats}
                          className="w-full text-left p-2 rounded-lg hover:bg-rose-soft dark:hover:bg-rose-950/40 text-xs transition flex items-start gap-2.5 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4 text-rose-dot shrink-0 mt-0.5" />
                          <div>
                            <div className="font-semibold text-rose-ink dark:text-rose-400">Limpiar Todos los Chats</div>
                            <p className="text-[11px] text-slate-muted leading-tight">Vacía por completo el historial de conversaciones.</p>
                          </div>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Aviso de resultado de sincronización global cuando no hay chat abierto */}
            {historySyncNotice && !activePhone && (
              <div
                className={`rounded-lg border px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] ${
                  historySyncNotice.type === 'error'
                    ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                    : 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800 text-indigo-900 dark:text-indigo-200'
                }`}
              >
                <span className="font-medium leading-tight">{historySyncNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setHistorySyncNotice(null)}
                  aria-label="Cerrar aviso de sincronización"
                  className="p-0.5 hover:opacity-75 cursor-pointer shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Panel desplegable: Iniciar Nuevo Chat por número o pedido */}
            {showNewChatModal && (
              <div className="rounded-xl bg-mist dark:bg-slate-950 border border-indigo-brand/30 dark:border-blue-800/60 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-brand dark:text-blue-400">
                    Nuevo chat por teléfono o pedido
                  </span>
                  <button
                    type="button"
                    onClick={() => { setShowNewChatModal(false); setNewChatInput(''); }}
                    className="p-0.5 text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer"
                    aria-label="Cerrar nuevo chat"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <form
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    handleStartNewChat(newChatInput);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    name="nuevo_chat_telefono"
                    aria-label="Número de teléfono, pedido o nombre del conductor"
                    autoComplete="off"
                    value={newChatInput}
                    onChange={(e) => setNewChatInput(e.target.value)}
                    placeholder="Ej: 612345678, +34…, #pedido o chofer"
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white placeholder:text-slate-muted focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={normalizarTelefonoChatUI(newChatInput).replace(/\D/g, '').length < 8}
                    className="px-3 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-45 text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                  >
                    Abrir
                  </button>
                </form>
                {normalizarTelefonoChatUI(newChatInput).replace(/\D/g, '').length >= 8 && (
                  <p className="text-[11px] text-slate-muted">
                    Destino normalizado: <span className="font-mono font-semibold text-navy dark:text-slate-200">+{normalizarTelefonoChatUI(newChatInput)}</span>
                  </p>
                )}
                {newChatPedidosMatches.length > 0 && (
                  <div className="space-y-1 max-h-40 overflow-y-auto pt-1 border-t border-slate-border/70 dark:border-slate-800">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block">
                      Conductores / pedidos con teléfono
                    </span>
                    {newChatPedidosMatches.map((p, idx) => {
                      const normTel = normalizarTelefonoChatUI(p.telefono);
                      return (
                        <button
                          key={p.id ? `nc-${p.id}-${idx}` : `nc-${p.pedido}-${idx}`}
                          type="button"
                          onClick={() => handleStartNewChat(normTel, p)}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 hover:border-indigo-brand transition flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold text-indigo-brand dark:text-blue-400">#{p.pedido}</span>
                              {(p.conductor || p.chofer) && (
                                <span className="text-[11px] font-medium text-navy dark:text-slate-200 truncate">{p.conductor || p.chofer}</span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-slate-muted truncate">
                              +{normTel} {p.nombre_destino || p.lugar_destino ? `· ${p.nombre_destino || p.lugar_destino}` : ''}
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400 shrink-0">Chatear</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Search */}
            <label className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-muted absolute left-2.5 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                name="buscar_chats"
                aria-label="Filtrar conversaciones y grupos"
                autoComplete="off"
                placeholder="Filtrar solo en chats y grupos…"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 text-xs text-navy dark:text-white placeholder:text-slate-muted focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
              />
            </label>

            {/* Single-Line Clean Filter Strip */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {[
                { id: 'todos', label: 'Todos' },
                { id: 'espera', label: `A la espera${statsEspera.totalEspera > 0 ? ` (${statsEspera.totalEspera})` : ''}` },
                { id: 'sin_respuesta', label: `Sin respuesta${statsEspera.sinRespuesta > 0 ? ` (${statsEspera.sinRespuesta})` : ''}` },
                { id: 'grupos', label: `Grupos${gruposCount > 0 ? ` (${gruposCount})` : ''}` },
                { id: 'incidencias', label: 'Retrasos' },
                { id: 'albaranes', label: 'Albaranes' },
                { id: 'manual', label: 'Manual' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md whitespace-nowrap transition cursor-pointer tabular-nums ${
                    categoryFilter === tab.id
                      ? 'bg-indigo-brand text-white font-semibold'
                      : 'bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-300 font-medium hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Conversation Cards */}
          <div className="divide-y divide-slate-border dark:divide-slate-800/70 flex-1 overflow-y-auto">
            {loadingConversations && conversations.length === 0 ? (
              <div className="text-center py-12 text-slate-muted text-xs">
                <RefreshCw className="h-4 w-4 animate-spin mx-auto mb-2 text-indigo-brand" />
                Buscando chats...
              </div>
            ) : filteredConversations.length > 0 || extraMatchedOrders.length > 0 ? (
              <>
                {filteredConversations.map((c) => {
                  const isSelected = activePhone && telefonosCoincidenChatUI(activePhone, c.telefono);
                  const isGroup = esGrupoChatUI(c);
                  const linkedOrder = !isGroup ? findLinkedOrderByPhone(c.telefono) : null;
                  const estadoChat = estadosPorTelefono[c.telefono] || resolverEstadoLecturaConversacion(c);
                  const driverLabel = linkedOrder?.conductor || linkedOrder?.chofer || c.nombre_chat || '';
                  const displayTitle = isGroup
                    ? (c.nombre_chat || 'Grupo WhatsApp')
                    : (driverLabel ? `${driverLabel} (+${c.telefono})` : `+${c.telefono}`);
                  const avatarInitials = isGroup ? null : getAvatarInitials(driverLabel, c.telefono);
                  const previewParsed = parseGroupSenderPrefix(c.texto || '', isGroup);
                  const dotCls = isSelected
                    ? 'bg-indigo-brand'
                    : isGroup
                      ? 'bg-teal-dot'
                      : estadoChat.sinRespuestaAlerta
                        ? 'bg-rose-dot'
                        : estadoChat.sinLeer
                          ? 'bg-amber-dot'
                          : 'bg-teal-dot';

                  return (
                    <button
                      key={c.telefono}
                      type="button"
                      onClick={() => handleSelectConversation(c, linkedOrder)}
                      className={`w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors cursor-pointer [content-visibility:auto] [contain-intrinsic-size:76px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-brand ${
                        isSelected
                          ? 'bg-indigo-soft/75 dark:bg-blue-950/55 hover:bg-indigo-soft dark:hover:bg-blue-950/65'
                          : 'hover:bg-mist/70 dark:hover:bg-slate-800/45'
                      }`}
                    >
                      {/* Avatar + status dot */}
                      <div className="relative shrink-0 mt-0.5">
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold border ${
                          isGroup
                            ? 'bg-teal-50 dark:bg-teal-950/60 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300'
                            : isSelected
                              ? 'bg-indigo-brand border-indigo-brand text-white'
                              : 'bg-mist dark:bg-slate-800 border-slate-border dark:border-slate-700 text-royal dark:text-blue-300'
                        }`}>
                          {isGroup ? <Users className="w-4 h-4" /> : avatarInitials}
                        </div>
                        <span className={`w-2.5 h-2.5 rounded-full absolute -bottom-0.5 -right-0.5 ring-2 ring-paper dark:ring-slate-900 ${dotCls}`} />
                      </div>

                      {/* Content */}
                      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-xs font-bold text-navy dark:text-white truncate tabular-nums ${isGroup || driverLabel ? 'font-body' : 'font-mono'}`} title={displayTitle}>
                            {displayTitle}
                          </span>
                          <span className="font-mono text-[11px] text-slate-muted dark:text-slate-400 tabular-nums shrink-0">
                            {formatConversationListTime(c.creado_en)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-slate-muted dark:text-slate-300 truncate">
                            {previewParsed.senderName ? (
                              <>
                                <span className={`font-semibold ${getSenderColorClass(previewParsed.senderName)}`}>
                                  {previewParsed.senderName}:
                                </span>{' '}
                                {previewParsed.body || 'Sin mensajes.'}
                              </>
                            ) : (
                              c.texto || 'Sin mensajes.'
                            )}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isGroup && estadoChat.sinRespuestaAlerta && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-soft dark:bg-rose-950/70 text-[10px] font-semibold text-rose-ink dark:text-rose-300">
                                Sin respuesta
                              </span>
                            )}
                            {!isGroup && !estadoChat.sinRespuestaAlerta && estadoChat.sinLeer && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                                {estadoChat.botPendienteSupervision ? 'Sin leer · Bot' : 'Sin leer'}
                              </span>
                            )}
                            {linkedOrder ? (
                              <span className="font-mono text-[11px] font-semibold text-indigo-brand dark:text-blue-400 tabular-nums">
                                #{linkedOrder.pedido}
                              </span>
                            ) : isGroup ? (
                              <span className="text-[11px] font-medium text-teal-dot dark:text-emerald-400">
                                Grupo · IA
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-muted dark:text-slate-400">
                          <span className="truncate">
                            {linkedOrder
                              ? `${linkedOrder.nombre_destino || linkedOrder.lugar_destino || linkedOrder.cliente || 'Pedido'}${linkedOrder.remolque ? ` · ${linkedOrder.remolque}` : ''}`
                              : estadoChat.etiquetaPrincipal || (isGroup ? 'Solo lectura IA' : 'General')}
                          </span>
                          <span className={`shrink-0 ${isSelected ? 'font-medium text-indigo-brand dark:text-blue-400' : ''}`}>
                            {!isGroup && /^\d{14,}$/.test(String(c.telefono || ''))
                              ? 'ID privado (LID)'
                              : !isGroup && c.bot_paused
                                ? 'Manual'
                                : isSelected
                                  ? 'Activo'
                                  : (isGroup ? 'Grupo' : 'General')}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}

                {/* Pedidos que coinciden con la búsqueda pero sin chat previo */}
                {extraMatchedOrders.length > 0 && (
                  <div className="p-3 bg-mist/50 dark:bg-slate-950/40 space-y-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-muted block">
                      Pedidos sin chat previo
                    </span>
                    {extraMatchedOrders.map((p, idx) => {
                      const cleanPhone = (p.telefono || '').replace(/[+ \-()]/g, '');
                      return (
                        <button
                          key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)}
                          type="button"
                          onClick={() => handleSelectConversation({
                            telefono: cleanPhone,
                            pedido_id: p.pedido,
                            direccion: 'salida',
                            esperando_respuesta: false,
                          }, p)}
                          className="w-full text-left p-2.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 hover:border-indigo-brand transition flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-semibold text-indigo-brand dark:text-blue-400">#{p.pedido}</div>
                            <div className="text-[11px] text-slate-muted truncate">+{cleanPhone} · {p.nombre_destino || p.lugar_destino || ''}</div>
                          </div>
                          <span className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400 shrink-0">Iniciar chat</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div className="text-center py-12 text-slate-muted text-xs">
                No se encontraron chats ni pedidos con ese criterio.
              </div>
            )}
          </div>
        </section>

        {/* Right Pane (7 cols): Active Thread */}
        <section
          aria-label="Hilo activo"
          onDragOver={(e) => {
            if (!activePhone) return;
            e.preventDefault();
            if (!isDragOver) setIsDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            setIsDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (!activePhone) return;
            const dropped = e.dataTransfer?.files?.[0];
            if (dropped) attachFileCandidate(dropped);
          }}
          className="relative lg:col-span-7 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 flex flex-col overflow-hidden h-full"
        >
          {isDragOver && activePhone && (
            <div className="absolute inset-0 z-30 bg-royal/15 dark:bg-blue-950/60 backdrop-blur-[1px] border-2 border-dashed border-indigo-brand rounded-xl flex flex-col items-center justify-center gap-2 pointer-events-none">
              <div className="px-4 py-2.5 rounded-xl bg-paper dark:bg-slate-900 border border-indigo-brand shadow-lg flex items-center gap-2 text-xs font-semibold text-indigo-brand dark:text-blue-300">
                <Paperclip className="w-4 h-4" />
                <span>Suelta aquí la foto o PDF para adjuntar al chat</span>
              </div>
            </div>
          )}
          {activePhone ? (
            <>
              {/* Thread Header */}
              <div className="px-4 py-3 border-b border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
                <div className="flex items-center gap-3 min-w-[260px] flex-1">
                  {/* Avatar hilo activo */}
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0 border ${
                    esGrupoChatUI(activePhone)
                      ? 'bg-teal-50 dark:bg-teal-950/60 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300'
                      : 'bg-indigo-soft dark:bg-blue-950/70 border-blue-200 dark:border-blue-800 text-royal dark:text-blue-300'
                  }`}>
                    {esGrupoChatUI(activePhone)
                      ? <Users className="w-4 h-4" />
                      : getAvatarInitials(activePedido?.conductor || activePedido?.chofer || activeConversation?.nombre_chat, activePhone)}
                  </div>

                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-sm font-bold text-navy dark:text-white tabular-nums truncate ${esGrupoChatUI(activePhone) || activeConversation?.nombre_chat || activePedido?.conductor ? 'font-display' : 'font-mono'}`}>
                        {esGrupoChatUI(activePhone)
                          ? (activeConversation?.nombre_chat || 'Grupo WhatsApp')
                          : (() => {
                              const label = activePedido?.conductor || activePedido?.chofer || activeConversation?.nombre_chat;
                              return label ? `${label} (+${activePhone})` : `+${activePhone}`;
                            })()}
                      </span>
                      {activePedido && (
                        <>
                          <span className="text-xs text-slate-muted">·</span>
                          {onSelectPedido ? (
                            <button
                              type="button"
                              onClick={() => onSelectPedido(activePedido)}
                              title="Abrir Ficha Completa del Pedido"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800 font-mono text-xs font-semibold text-indigo-brand dark:text-blue-300 hover:bg-indigo-brand hover:text-white dark:hover:bg-blue-700 transition cursor-pointer tabular-nums"
                            >
                              <span>Pedido #{activePedido.pedido}</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ) : (
                            <span className="font-mono text-xs font-semibold text-indigo-brand dark:text-blue-400 tabular-nums">
                              Pedido #{activePedido.pedido}
                            </span>
                          )}
                        </>
                      )}
                      {activePedido && esPedidoFinalizado(activePedido) && (
                        <span className="px-2 py-0.5 rounded bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[10px] font-semibold text-teal-dot uppercase">
                          Finalizado
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-slate-muted dark:text-slate-400 truncate">
                      {activePedido
                        ? `${activePedido.cliente || 'CLIENTE_A'}${activePedido.remolque ? ` · Matrícula ${activePedido.remolque}` : ''} · ${activePedido.nombre_destino || activePedido.lugar_destino || ''}`
                        : esGrupoChatUI(activePhone)
                          ? 'Grupo sincronizado de WhatsApp · Bot en solo lectura'
                          : 'Número no vinculado a ningún pedido de hoy'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {/* Acción para vincular/fusionar chats con ID privado (@lid) */}
                  {esTelefonoLidUI(activePhone) && (
                    <button
                      type="button"
                      onClick={openMergeLidModal}
                      title="Asociar este ID privado (@lid) a un teléfono real y unificar su historial"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-100 dark:bg-amber-950/60 border border-amber-400 dark:border-amber-700 text-xs font-semibold text-amber-950 dark:text-amber-200 hover:bg-amber-200 dark:hover:bg-amber-900/70 transition cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5 text-amber-dot shrink-0" />
                      <span>Vincular teléfono</span>
                    </button>
                  )}

                  {/* Acciones rápidas 1-clic para conductores (Copiar nº + Llamar Telefonía IP) */}
                  {!esGrupoChatUI(activePhone) && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(activePhone)}
                        title="Copiar número de teléfono"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
                      >
                        {copiedPhone ? <Check className="w-3.5 h-3.5 text-teal-dot" /> : <Copy className="w-3.5 h-3.5 text-slate-muted" />}
                        <span className="hidden sm:inline">{copiedPhone ? 'Copiado' : 'Copiar'}</span>
                      </button>
                      <a
                        href={`tel:+${String(activePhone).replace(/^\+/, '')}`}
                        title={`Llamar a +${activePhone} (Telefonía IP / teléfono)`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 hover:border-indigo-brand hover:text-indigo-brand dark:hover:text-blue-400 transition"
                      >
                        <Phone className="w-3.5 h-3.5 text-teal-dot" />
                        <span className="hidden sm:inline">Llamar</span>
                      </a>
                    </>
                  )}

                  {esGrupoChatUI(activePhone) ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200">
                      <span className="w-1.5 h-1.5 rounded-full bg-teal-dot" />
                      <span>Grupo · Solo lectura IA</span>
                    </span>
                  ) : !effectiveGlobalBot.enabled ? (
                    <>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-dot" />
                        <span>Bot apagado</span>
                      </span>
                      <button
                        type="button"
                        disabled={effectiveGlobalBot.loading}
                        onClick={() => handleToggleGlobalBotAction(true)}
                        className="px-3 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                      >
                        Activar Bot
                      </button>
                    </>
                  ) : effectiveGlobalBot.test_only && !(
                    String(activePhone || '').replace(/\D/g, '').endsWith('3228343847') ||
                    String(activeConversation?.pedido_id || activePedido?.pedido || '').toUpperCase().startsWith('TEST') ||
                    String(activeConversation?.pedido_id || activePedido?.pedido || '').toUpperCase().includes('PRUEBA')
                  ) ? (
                    <span
                      title="Modo Solo TEST (Temp) activo: el bot NO responderá automáticamente en este chat real"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-xs font-medium text-amber-900 dark:text-amber-200"
                    >
                      <FlaskConical className="w-3.5 h-3.5 text-amber-dot shrink-0" />
                      <span>Solo TEST · Silenciado aquí</span>
                    </span>
                  ) : botPaused ? (
                    <>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-dot" />
                        <span>Pausa ({botRemainingMinutes > 0 ? `${botRemainingMinutes}m` : '<1m'})</span>
                      </span>
                      <button
                        type="button"
                        onClick={handleResumeBot}
                        disabled={togglingBot}
                        className="px-3 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-indigo-brand dark:text-blue-400 hover:bg-mist dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                      >
                        Reanudar Bot
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleToggleBot}
                      disabled={togglingBot}
                      title="Bot activo — Haz clic para pausarlo e intervenir manualmente"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${effectiveGlobalBot.test_only ? 'bg-amber-dot' : 'bg-teal-dot'}`} />
                      <span>{togglingBot ? '...' : (effectiveGlobalBot.test_only ? 'Bot activo (TEST)' : 'Bot activo')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleSyncHistory(activePhone)}
                    disabled={syncingChatHistory || gwStatus !== 'connected'}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-medium text-indigo-brand dark:text-blue-400 hover:bg-indigo-50 dark:hover:bg-slate-700 transition cursor-pointer disabled:opacity-45"
                    title="Sincronizar mensajes anteriores de este chat desde WhatsApp"
                  >
                    {syncingChatHistory ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <History className="h-3.5 w-3.5" />
                    )}
                    <span className="hidden xl:inline">{syncingChatHistory ? 'Sincronizando...' : 'Sincronizar historial'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      fetchMessages(activePhone);
                      fetchBotMode(activePhone);
                    }}
                    aria-label="Actualizar mensajes"
                    className="p-1.5 rounded-md bg-mist dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                    title="Actualizar mensajes"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Aviso de resultado tras sincronizar historial */}
              {historySyncNotice && (
                <div
                  role={historySyncNotice.type === 'error' ? 'alert' : 'status'}
                  aria-live="polite"
                  className={`border-b px-4 py-2 flex items-center justify-between gap-2 text-xs shrink-0 ${
                    historySyncNotice.type === 'error'
                      ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                      : 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800 text-indigo-900 dark:text-indigo-200'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {historySyncNotice.type === 'error' ? (
                      <AlertCircle className="w-4 h-4 text-rose-dot shrink-0" aria-hidden="true" />
                    ) : (
                      <History className="w-4 h-4 text-indigo-brand dark:text-blue-400 shrink-0" aria-hidden="true" />
                    )}
                    <span className="font-medium truncate">{historySyncNotice.text}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHistorySyncNotice(null)}
                    aria-label="Cerrar aviso de sincronización"
                    className="p-0.5 hover:opacity-75 cursor-pointer shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Aviso de éxito tras fusionar un chat @lid */}
              {mergeLidSuccess && (
                <div role="status" aria-live="polite" className="bg-emerald-50 dark:bg-emerald-950/50 border-b border-emerald-200 dark:border-emerald-800 px-4 py-2 flex items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-teal-dot shrink-0" aria-hidden="true" />
                    <span className="font-medium truncate">{mergeLidSuccess}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMergeLidSuccess('')}
                    aria-label="Cerrar aviso de vinculación"
                    className="p-0.5 hover:opacity-75 cursor-pointer shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {/* Banner explicativo y acción rápida para chats @lid antiguos */}
              {esTelefonoLidUI(activePhone) && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-300 dark:border-amber-800 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                  <div className="flex items-center gap-2 text-amber-950 dark:text-amber-200 min-w-0">
                    <Link2 className="w-4 h-4 text-amber-dot shrink-0" />
                    <span>
                      Chat guardado con <strong>ID privado de WhatsApp (@lid)</strong>. Vincúlalo al teléfono real del conductor para unificar su historial y asociar futuros mensajes automáticamente.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={openMergeLidModal}
                    className="px-3 py-1 rounded-md bg-amber-500 hover:bg-amber-600 text-white font-semibold text-xs transition cursor-pointer shrink-0"
                  >
                    Vincular ahora
                  </button>
                </div>
              )}

              {/* Banner de Revisión y Validación de Albarán */}
              {activePedido && (activePedido.albaran_documento_url || activePedido.tiene_albaran) && (
                <div className="bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {activePedido.albaran_documento_url ? (
                      <button
                        type="button"
                        onClick={() => setLightboxUrl(activePedido.albaran_documento_url)}
                        className="shrink-0 relative group cursor-pointer"
                        title="Clic para ampliar albarán"
                      >
                        <AuthenticatedChatImage
                          url={activePedido.albaran_documento_url}
                          pedidoNumero={activePedido.pedido}
                          accessToken={session?.access_token || ''}
                          alt="Albarán"
                          className="w-9 h-9 object-cover rounded-lg border border-slate-border dark:border-slate-700 group-hover:opacity-85 transition"
                        />
                      </button>
                    ) : (
                      <div className="w-8 h-8 rounded-lg bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-400 flex items-center justify-center shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-navy dark:text-white">Albarán de Entrega</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-[10px] font-semibold text-navy dark:text-slate-200">
                          <span className={`w-1.5 h-1.5 rounded-full ${
                            activePedido.estado_albaran === 'Validado' ? 'bg-teal-dot' :
                            activePedido.estado_albaran === 'Requiere nueva foto' ? 'bg-rose-dot' : 'bg-amber-dot'
                          }`} />
                          <span>{activePedido.estado_albaran || 'Recibido'}</span>
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-muted truncate">
                        {activePedido.numero_albaran ? `Nº ${activePedido.numero_albaran} · ` : ''}
                        Pedido #{activePedido.pedido}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleReviewAlbaran('aprobar')}
                      disabled={reviewingAlbaran || activePedido.estado_albaran === 'Validado'}
                      className="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-brand hover:bg-royal text-white transition disabled:opacity-50 cursor-pointer"
                    >
                      {activePedido.estado_albaran === 'Validado' ? 'Validado' : 'Aprobar'}
                    </button>
                    {activePedido.albaran_documento_url && (
                      <button
                        type="button"
                        onClick={() => descargarAlbaranArchivo(activePedido.albaran_documento_url, activePedido.pedido, 'Albaran', session?.access_token || '')}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        Descargar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleReviewAlbaran('rechazar_borroso')}
                      disabled={reviewingAlbaran}
                      className="px-2.5 py-1 rounded-md text-xs font-medium bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-rose-ink dark:text-rose-400 hover:bg-rose-soft cursor-pointer disabled:opacity-50"
                    >
                      Foto clara
                    </button>
                  </div>
                </div>
              )}

              {/* Tarjeta INTERNA de transferencia preventiva por estrés/frustración (solo visible para el gestor) */}
              {(() => {
                const alertaEstresActiva = activePhone
                  ? alertasEstres.find((a) => !a.atendida && telefonosCoincidenChatUI(a.phone, activePhone))
                  : null;
                if (!alertaEstresActiva) return null;
                const ident = alertaEstresActiva.conductor_identificacion || {};
                const prio = String(alertaEstresActiva.prioridad || 'ALTA').toUpperCase();
                const isCritica = prio === 'CRITICA';
                const frag = Array.isArray(alertaEstresActiva.fragmento_conversacion)
                  ? alertaEstresActiva.fragmento_conversacion.slice(-3)
                  : [];
                return (
                  <div
                    className={`border-b px-4 py-3 shrink-0 space-y-2 ${
                      isCritica
                        ? 'bg-rose-50/90 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800'
                        : 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide ${
                            isCritica
                              ? 'bg-rose-600 text-white'
                              : prio === 'ALTA'
                              ? 'bg-amber-600 text-white'
                              : 'bg-sky-600 text-white'
                          }`}
                        >
                          Prioridad {prio}
                        </span>
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          Transferencia preventiva al gestor (uso interno)
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {ident.nombre && ident.nombre !== 'Conductor' ? `${ident.nombre} · ` : ''}
                          +{alertaEstresActiva.phone}
                          {ident.matricula ? ` · ${ident.matricula}` : ''}
                          {alertaEstresActiva.hora_espana ? ` · ${alertaEstresActiva.hora_espana}` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={atendiendoEstresId === alertaEstresActiva.id}
                        onClick={async () => {
                          setAtendiendoEstresId(alertaEstresActiva.id);
                          try {
                            await fetch(`/api/chat/alertas-estres/${encodeURIComponent(alertaEstresActiva.id)}/atender`, {
                              method: 'POST',
                              headers: getAuthHeaders(),
                            });
                            setAlertasEstres((prev) => prev.filter((x) => x.id !== alertaEstresActiva.id));
                          } finally {
                            setAtendiendoEstresId('');
                          }
                        }}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        Marcar atendida
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                      <div className="space-y-1">
                        <div className="text-slate-800 dark:text-slate-100">
                          <span className="font-semibold">Motivo:</span> {alertaEstresActiva.motivo_alerta}
                        </div>
                        <div className="text-slate-600 dark:text-slate-300 text-[11px]">
                          <span className="font-semibold">Contexto:</span> {alertaEstresActiva.contexto_situacion}
                        </div>
                        {alertaEstresActiva.recomendacion_intervencion && (
                          <div className="text-emerald-800 dark:text-emerald-300 text-[11px] font-medium">
                            <span className="font-bold">Recomendación:</span> {alertaEstresActiva.recomendacion_intervencion}
                          </div>
                        )}
                      </div>
                      {frag.length > 0 && (
                        <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-700/70 px-2.5 py-1.5 space-y-0.5 text-[11px]">
                          <div className="font-semibold text-slate-500 dark:text-slate-400 text-[10px] uppercase">
                            Fragmento relevante
                          </div>
                          {frag.map((m, i) => (
                            <div key={i} className="truncate text-slate-700 dark:text-slate-200">
                              <span className="font-semibold">{m.direccion === 'entrada' ? 'Conductor:' : 'OrderFlow:'}</span> {m.texto}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Final Note Pin Bar */}
              {activePedido && (
                <div className="px-4 py-2 bg-mist dark:bg-slate-950/70 border-b border-slate-border dark:border-slate-800 flex items-center gap-2 shrink-0">
                  <label
                    htmlFor="chat-comentario-final"
                    className="text-[11px] font-semibold uppercase tracking-wider text-slate-muted whitespace-nowrap"
                  >
                    Comentario final:
                  </label>
                  <input
                    id="chat-comentario-final"
                    type="text"
                    name="comentario_final"
                    autoComplete="off"
                    value={comentarioInput}
                    onChange={(e) => setComentarioInput(e.target.value)}
                    placeholder="Escribe o fija un comentario final…"
                    className="flex-1 px-2.5 py-1 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-slate-100 focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveComentarioFinal(comentarioInput)}
                    disabled={savingComentario || !comentarioInput.trim()}
                    className="px-3 py-1 rounded-md bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                  >
                    {savingComentario ? '…' : showComentarioSuccess ? 'Guardado ✓' : 'Guardar'}
                  </button>
                </div>
              )}

              {/* Message History + Floating Scroll-to-Bottom */}
              <div className="relative flex-1 min-h-0 flex flex-col">
                <div
                  ref={messagesContainerRef}
                  onScroll={handleMessagesScroll}
                  className="flex-1 p-4 bg-mist/40 dark:bg-slate-950/50 flex flex-col gap-2.5 overflow-y-auto"
                >
                  {loadingMessages ? (
                    <div role="status" aria-live="polite" className="flex items-center justify-center h-full text-slate-muted text-xs">
                      <RefreshCw className="h-4 w-4 animate-spin mr-2 text-indigo-brand" aria-hidden="true" />
                      Cargando chat…
                    </div>
                  ) : messages.length > 0 ? (
                    (() => {
                      const isGroupThread = esGrupoChatUI(activePhone);
                      return messages.map((m, idx) => {
                        const isIncoming = m.direccion === 'entrada';
                        const isBot = !isIncoming && esMensajeAutomaticoBot(m.texto, m);
                        const isOutgoingHuman = !isIncoming && !isBot;
                        const autorSiglas = isOutgoingHuman
                          ? (m.autor_siglas || (String(m.id || '').startsWith('temp-') ? siglasGestor : 'MC'))
                          : null;
                        const prevDayKey = idx > 0 ? getDayKey(messages[idx - 1]?.creado_en) : '';
                        const currDayKey = getDayKey(m.creado_en);
                        const showDateDivider = currDayKey && currDayKey !== prevDayKey;

                        const parsedGroup = isIncoming
                          ? parseGroupSenderPrefix(m.texto, isGroupThread)
                          : { senderName: null, body: String(m.texto || '') };
                        const safeBody = parsedGroup.body;
                        const { imageUrl: parsedImageUrl, audioUrl: inlineAudioUrl } = extractInlineMediaFromText(safeBody);
                        const inlineImageUrl = parsedImageUrl || m._localPreviewUrl || null;

                        return (
                          <React.Fragment key={m.id || `${idx}-${m.creado_en}`}>
                            {showDateDivider && (
                              <div className="flex items-center justify-center my-1.5">
                                <span className="px-3 py-0.5 rounded-full bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 text-[11px] font-semibold text-slate-muted dark:text-slate-400 shadow-xs">
                                  {getDateSeparatorLabel(m.creado_en)}
                                </span>
                              </div>
                            )}

                            <div className={`flex flex-col gap-1 max-w-[82%] sm:max-w-md ${isIncoming ? 'self-start items-start' : 'self-end items-end'}`}>
                              <div className={`px-3.5 py-2.5 rounded-xl text-xs leading-relaxed shadow-sm ${
                                isIncoming
                                  ? 'rounded-bl-sm bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-navy dark:text-slate-100'
                                  : isBot
                                    ? 'rounded-br-sm bg-indigo-soft dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-navy dark:text-blue-100'
                                    : m._status === 'failed'
                                      ? 'rounded-br-sm bg-indigo-brand/85 border border-rose-400 text-white'
                                      : 'rounded-br-sm bg-indigo-brand text-white'
                              }`}>
                                {/* Nombre del remitente en grupos (@g.us) + acción Fijar */}
                                {(parsedGroup.senderName || (isIncoming && activePedido)) && (
                                  <div className="flex items-center justify-between gap-3 mb-1">
                                    {parsedGroup.senderName ? (
                                      <span className={`text-[11px] font-bold leading-tight ${getSenderColorClass(parsedGroup.senderName)}`}>
                                        {parsedGroup.senderName}
                                      </span>
                                    ) : <span />}
                                    {isIncoming && activePedido && (
                                      <button
                                        type="button"
                                        onClick={() => handleSaveComentarioFinal(safeBody || m.texto)}
                                        title="Fijar este mensaje como Comentario Final del pedido"
                                        className="text-[10px] text-indigo-brand dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer shrink-0"
                                      >
                                        <Pin className="h-2.5 w-2.5" /> Fijar
                                      </button>
                                    )}
                                  </div>
                                )}

                                {inlineImageUrl && (
                                  <div className="my-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setLightboxUrl(inlineImageUrl)}
                                      className="relative group block rounded-lg overflow-hidden border border-slate-border dark:border-slate-700 cursor-pointer"
                                      title="Ampliar imagen"
                                    >
                                      <AuthenticatedChatImage
                                        url={inlineImageUrl}
                                        pedidoNumero={activePedido?.pedido || ''}
                                        accessToken={session?.access_token || ''}
                                        alt="Foto enviada"
                                        className="max-h-52 max-w-full object-cover group-hover:opacity-90 transition"
                                      />
                                      <span className="absolute bottom-1.5 right-1.5 p-1 rounded-md bg-navy/70 text-white opacity-0 group-hover:opacity-100 transition">
                                        <Maximize2 className="w-3 h-3" />
                                      </span>
                                    </button>
                                  </div>
                                )}

                                {inlineAudioUrl && (
                                  <div className={`my-1.5 p-2 rounded-lg border flex flex-col gap-1.5 min-w-[220px] ${
                                    isOutgoingHuman
                                      ? 'bg-white/15 border-white/25'
                                      : 'bg-mist dark:bg-slate-900 border-slate-border dark:border-slate-700'
                                  }`}>
                                    <div className="flex items-center justify-between gap-1.5 text-[11px] font-semibold">
                                      <span className="inline-flex items-center gap-1.5">
                                        <Mic className={`w-3.5 h-3.5 shrink-0 ${isOutgoingHuman ? 'text-blue-100' : 'text-indigo-brand dark:text-blue-400'}`} />
                                        <span>Nota de voz / Audio</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => descargarAlbaranArchivo(inlineAudioUrl, activePedido?.pedido || 'audio', 'Audio', session?.access_token || '')}
                                        aria-label="Descargar nota de voz"
                                        className="opacity-80 hover:opacity-100 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
                                        title="Descargar audio"
                                      >
                                        <Download className="w-3 h-3" aria-hidden="true" />
                                      </button>
                                    </div>
                                    <AuthenticatedChatAudio
                                      url={inlineAudioUrl}
                                      pedidoNumero={activePedido?.pedido || ''}
                                      accessToken={session?.access_token || ''}
                                    />
                                  </div>
                                )}

                                <div className="break-words">
                                  {renderRichMessageText(safeBody, isOutgoingHuman, inlineImageUrl, inlineAudioUrl, {
                                    accessToken: session?.access_token || '',
                                    pedidoNumero: activePedido?.pedido || '',
                                    onOpenLightbox: setLightboxUrl,
                                  })}
                                </div>
                              </div>

                              {/* Meta: hora, autor y estado de envío optimista */}
                              <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-muted dark:text-slate-400 tabular-nums">
                                <span>
                                  {new Date(m.creado_en).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                                <span>·</span>
                                <span>
                                  {isIncoming
                                    ? (parsedGroup.senderName || (isGroupThread ? 'Miembro' : 'Conductor'))
                                    : isBot
                                      ? 'Bot'
                                      : autorSiglas}
                                </span>
                                {isOutgoingHuman && m._status === 'sending' && (
                                  <span className="inline-flex items-center gap-1 text-indigo-brand dark:text-blue-400 font-sans font-medium">
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                    Enviando
                                  </span>
                                )}
                                {isOutgoingHuman && !m._status && (
                                  <CheckCheck className="w-3 h-3 text-indigo-brand/75 dark:text-blue-400/80" title="Enviado" />
                                )}
                                {isOutgoingHuman && m._status === 'sent' && (
                                  <CheckCheck className="w-3 h-3 text-teal-dot" title="Entregado a WhatsApp" />
                                )}
                                {isOutgoingHuman && m._status === 'failed' && (
                                  <span className="inline-flex items-center gap-1.5 font-sans text-rose-ink dark:text-rose-400 font-semibold">
                                    <AlertCircle className="w-3 h-3" />
                                    <span>Error</span>
                                    <button
                                      type="button"
                                      onClick={() => handleRetryMessage(m)}
                                      disabled={sendingOperator}
                                      className="inline-flex items-center gap-0.5 underline hover:opacity-80 cursor-pointer disabled:opacity-50"
                                      title={m._error || 'Reintentar envío'}
                                    >
                                      <RotateCcw className="w-2.5 h-2.5" />
                                      Reintentar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDismissFailedMessage(m.id)}
                                      aria-label="Descartar mensaje fallido"
                                      className="text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                                      title="Descartar mensaje fallido"
                                    >
                                      ×
                                    </button>
                                  </span>
                                )}
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      });
                    })()
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full text-center p-6 text-slate-muted space-y-2">
                      <MessageCircle className="h-8 w-8 text-slate-300 dark:text-slate-700" />
                      <p className="text-xs">No hay mensajes en este chat todavía. Escribe abajo para iniciar la conversación.</p>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Botón flotante "Ir al final" cuando el usuario hace scroll hacia arriba */}
                {showScrollBottomBtn && (
                  <button
                    type="button"
                    onClick={() => scrollToBottom('smooth')}
                    className="absolute bottom-3 right-4 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 shadow-lg text-xs font-semibold text-navy dark:text-white hover:border-indigo-brand transition cursor-pointer"
                    title="Bajar al último mensaje"
                  >
                    <ArrowDown className="w-3.5 h-3.5 text-indigo-brand dark:text-blue-400" />
                    <span>{unreadInThreadCount > 0 ? `${unreadInThreadCount} nuevo${unreadInThreadCount > 1 ? 's' : ''}` : 'Ir al final'}</span>
                  </button>
                )}
              </div>

              {/* Aviso si pedido activo está finalizado */}
              {activePedido && esPedidoFinalizado(activePedido) && (
                <div className="bg-mist dark:bg-slate-950 border-t border-slate-border dark:border-slate-800 px-4 py-1.5 flex items-center justify-between text-[11px] text-slate-muted shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-dot" />
                    <span>Este pedido <strong className="text-navy dark:text-white">#{activePedido.pedido}</strong> ya fue finalizado.</span>
                  </div>
                  <span className="font-mono text-[10px] font-semibold uppercase">Viaje cerrado</span>
                </div>
              )}

              {/* Composer & Quick Suggestions (aislado con React.memo para escritura instantánea) */}
              <ChatComposer
                activePhone={activePhone}
                activePedido={activePedido}
                botPaused={botPaused}
                sendingOperator={sendingOperator}
                pendingFile={pendingFile}
                attachmentError={attachmentError}
                onClearAttachmentError={clearAttachmentError}
                onClearPendingFile={clearPendingFile}
                onAttachFile={attachFileCandidate}
                onPaste={handleComposerPaste}
                onOpenLightbox={setLightboxUrl}
                onSend={handleOperatorSend}
                textareaRef={composerRef}
                fileInputRef={fileInputRef}
              />
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-muted">
              <MessageSquare className="h-10 w-10 text-slate-300 dark:text-slate-700 mb-2" />
              <h4 className="font-display text-sm font-bold text-navy dark:text-slate-200">Sin chat activo</h4>
              <p className="text-xs max-w-[260px] mt-1">Selecciona una conversación de la izquierda o pulsa <strong>+ Nuevo</strong> para escribir a un conductor.</p>
            </div>
          )}
        </section>

      </div>

      {/* Modal Lightbox autenticado vía Blob para ampliar imágenes y PDFs sin salir del chat */}
      {lightboxUrl && (
        <AuthenticatedChatLightbox
          url={lightboxUrl}
          pedidoNumero={activePedido?.pedido || ''}
          accessToken={session?.access_token || ''}
          onClose={() => setLightboxUrl(null)}
        />
      )}

      {/* Modal Vincular / Fusionar chat @lid con teléfono real */}
      {showMergeLidModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Vincular chat con ID privado a teléfono real"
          onClick={() => !mergingLid && setShowMergeLidModal(false)}
          className="fixed inset-0 z-[95] bg-navy/70 backdrop-blur-xs flex items-center justify-center p-4 overscroll-contain"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 shadow-2xl overflow-hidden overscroll-contain"
          >
            <div className="px-5 py-3.5 border-b border-slate-border dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <Link2 className="w-4 h-4 text-amber-dot shrink-0" aria-hidden="true" />
                <h3 className="font-display font-bold text-sm text-navy dark:text-white truncate">
                  Vincular ID privado (+{activePhone})
                </h3>
              </div>
              <button
                type="button"
                disabled={mergingLid}
                onClick={() => setShowMergeLidModal(false)}
                aria-label="Cerrar modal de vinculación"
                className="p-1 rounded-md text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-brand"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleMergeLidSubmit} className="p-5 space-y-4">
              <p className="text-xs text-slate-muted leading-relaxed">
                Al vincular, todos los mensajes de este ID privado se moverán al teléfono real del conductor y el sistema guardará la equivalencia para que sus próximos mensajes entren asociados automáticamente.
              </p>

              {/* Buscador rápido en pedidos cargados */}
              <div className="space-y-1.5">
                <label htmlFor="merge-lid-search" className="text-[11px] font-semibold uppercase tracking-wide text-slate-muted">
                  Buscar conductor o pedido (opcional)
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                  <input
                    id="merge-lid-search"
                    type="search"
                    name="merge_lid_search"
                    autoComplete="off"
                    value={mergeLidSearch}
                    onChange={(e) => setMergeLidSearch(e.target.value)}
                    placeholder="Nombre del chofer, nº pedido, matrícula o teléfono…"
                    className="w-full pl-8 pr-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
                  />
                </div>
                {mergeLidCandidates.length > 0 && (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-border dark:border-slate-800 divide-y divide-slate-border/60 dark:divide-slate-800">
                    {mergeLidCandidates.map((p) => {
                      const normTel = normalizarTelefonoChatUI(p.telefono);
                      const isSel = normTel && normTel === normalizarTelefonoChatUI(mergeLidPhone);
                      return (
                        <button
                          key={`${p.pedido}-${normTel}`}
                          type="button"
                          onClick={() => {
                            setMergeLidPhone(normTel);
                            setMergeLidPedido(String(p.pedido || ''));
                            setMergeLidError('');
                          }}
                          className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-brand ${
                            isSel
                              ? 'bg-indigo-soft dark:bg-blue-950/60 text-indigo-brand dark:text-blue-300'
                              : 'hover:bg-mist dark:hover:bg-slate-800/70 text-navy dark:text-slate-200'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">
                              {p.conductor || p.chofer || 'Conductor'} · <span className="font-mono">#{p.pedido}</span>
                            </div>
                            <div className="text-[11px] text-slate-muted truncate">
                              {p.nombre_destino || p.lugar_destino || 'Sin destino'} {p.remolque ? `· ${p.remolque}` : ''}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] font-semibold shrink-0 tabular-nums">+{normTel}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="merge-lid-phone" className="text-[11px] font-semibold uppercase tracking-wide text-slate-muted">
                    Teléfono real destino *
                  </label>
                  <input
                    id="merge-lid-phone"
                    type="tel"
                    inputMode="tel"
                    name="merge_lid_phone"
                    autoComplete="tel"
                    required
                    value={mergeLidPhone}
                    onChange={(e) => setMergeLidPhone(e.target.value)}
                    placeholder="Ej: 34612345678"
                    className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 font-mono text-xs text-navy dark:text-white focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="merge-lid-pedido" className="text-[11px] font-semibold uppercase tracking-wide text-slate-muted">
                    Pedido asociado (opcional)
                  </label>
                  <input
                    id="merge-lid-pedido"
                    type="text"
                    inputMode="numeric"
                    name="merge_lid_pedido"
                    autoComplete="off"
                    value={mergeLidPedido}
                    onChange={(e) => setMergeLidPedido(e.target.value)}
                    placeholder="Ej: 28501234"
                    className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 font-mono text-xs text-navy dark:text-white focus-visible:border-indigo-brand focus-visible:ring-2 focus-visible:ring-indigo-brand focus-visible:outline-none"
                  />
                </div>
              </div>

              {mergeLidError && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-rose-soft dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-ink dark:text-rose-300">
                  {mergeLidError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-border dark:border-slate-800">
                <button
                  type="button"
                  disabled={mergingLid}
                  onClick={() => setShowMergeLidModal(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 hover:bg-mist dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={mergingLid || !mergeLidPhone.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer"
                >
                  {mergingLid ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                  <span>{mergingLid ? 'Fusionando...' : 'Vincular y fusionar historial'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
