import React, { useState, useEffect, useCallback, useRef } from 'react';
import { 
  AlertTriangle, MessageSquare, Clock, Send, RefreshCw, 
  CheckCircle2, Bot, User, PhoneCall, ExternalLink, Sparkles, 
  VolumeX, Play, Copy, ArrowRight, ShieldAlert, Check,
  Truck, FileCheck, FileText, AlertCircle
} from 'lucide-react';
import { copyToClipboard } from '../utils/clipboard';
import { subscribeSSE } from '../utils/sseBus';
import { cargarAlbaranComoBlob } from '../utils/albaranHelper';

function AlbaranMiniPreview({ url, pedidoNumero, accessToken }) {
  const [blobUrl, setBlobUrl] = useState('');
  const [isPdf, setIsPdf] = useState(false);

  useEffect(() => {
    if (!url) return undefined;
    let cancelled = false;
    let created = '';
    const ctrl = new AbortController();
    cargarAlbaranComoBlob(url, pedidoNumero, accessToken, ctrl.signal)
      .then((res) => {
        if (cancelled) {
          if (res.needsRevoke && res.blobUrl) {
            try { window.URL.revokeObjectURL(res.blobUrl); } catch (_) {}
          }
          return;
        }
        if (res.needsRevoke) created = res.blobUrl;
        setBlobUrl(res.blobUrl);
        setIsPdf(Boolean(res.isPdf));
      })
      .catch(() => {
        if (!cancelled) setBlobUrl('');
      });
    return () => {
      cancelled = true;
      ctrl.abort();
      if (created) {
        try { window.URL.revokeObjectURL(created); } catch (_) {}
      }
    };
  }, [url, pedidoNumero, accessToken]);

  return (
    <button
      type="button"
      disabled={!blobUrl}
      onClick={() => blobUrl && window.open(blobUrl, '_blank', 'noopener,noreferrer')}
      className="inline-flex items-center gap-2 p-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-400 transition group cursor-pointer disabled:opacity-60 text-left"
    >
      {blobUrl && !isPdf ? (
        <img
          src={blobUrl}
          alt="Comprobante POD"
          className="w-12 h-12 rounded object-cover border border-slate-200 dark:border-slate-700"
        />
      ) : (
        <div className="w-12 h-12 rounded bg-slate-200 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-[10px] font-bold text-slate-600 dark:text-slate-300">
          {isPdf ? 'PDF' : 'POD'}
        </div>
      )}
      <div className="text-[10px]">
        <span className="font-bold text-indigo-600 dark:text-indigo-400 group-hover:underline flex items-center gap-1">
          <span>{isPdf ? 'Ver PDF albarán' : 'Ver foto albarán'}</span>
          <ExternalLink className="w-2.5 h-2.5" />
        </span>
        <span className="text-slate-400 block text-[9px]">Comprobante sellado</span>
      </div>
    </button>
  );
}

export default function PanelAlertasConductorBot({
  pedido,
  allPedidos = [],
  onSelectPedido,
  onOpenChat,
  session,
  isDark = false,
  onDirtyChange
}) {
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [botPaused, setBotPaused] = useState(false);
  const [togglingBot, setTogglingBot] = useState(false);
  const [copiedAlert, setCopiedAlert] = useState(false);
  const [feedIncidencias, setFeedIncidencias] = useState([]);
  const [loadingFeed, setLoadingFeed] = useState(false);

  const messagesEndRef = useRef(null);

  useEffect(() => {
    if (!onDirtyChange) return undefined;
    onDirtyChange('alerta_reply', Boolean(replyText.trim()));
    return undefined;
  }, [replyText, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.('alerta_reply', false);
    };
  }, [onDirtyChange]);

  // Headers de autenticación estándar (sin X-Internal-API-Key en cliente)
  const getAuthHeaders = useCallback(() => {
    const token = session?.access_token || '';
    const h = { 'Content-Type': 'application/json' };
    if (token) h['Authorization'] = `Bearer ${token}`;
    return h;
  }, [session]);

  const cleanPhone = pedido?.telefono ? pedido.telefono.replace(/[+ \-()]/g, '') : '';
  const pedidoNum = pedido?.pedido ? String(pedido.pedido) : '';

  // ─── 1. Cargar mensajes del pedido o teléfono ───
  const fetchMessages = useCallback(async () => {
    if (!cleanPhone && !pedidoNum) {
      setMessages([]);
      return;
    }
    setLoadingMessages(true);
    try {
      let data = null;
      // Primero intentar por teléfono si existe
      if (cleanPhone) {
        const res = await fetch(`/api/chat/messages/by-phone/${cleanPhone}`, {
          headers: getAuthHeaders()
        });
        if (res.ok) {
          const json = await res.json();
          data = json.messages || [];
        }
      }
      // Si no hay mensajes por teléfono y tenemos número de pedido, buscar por pedido
      if ((!data || data.length === 0) && pedidoNum) {
        const resPed = await fetch(`/api/chat/messages/by-pedido/${pedidoNum}`, {
          headers: getAuthHeaders()
        });
        if (resPed.ok) {
          const jsonPed = await resPed.json();
          data = jsonPed.messages || [];
        }
      }
      setMessages(data || []);
    } catch (e) {
      console.warn('[PanelAlertas] Error cargando mensajes:', e);
    } finally {
      setLoadingMessages(false);
    }
  }, [cleanPhone, pedidoNum, getAuthHeaders]);

  // ─── 2. Cargar estado del bot para este teléfono ───
  const fetchBotStatus = useCallback(async () => {
    if (!cleanPhone || !session?.access_token) return;
    try {
      const res = await fetch(`/api/chat/bot-status/${encodeURIComponent(cleanPhone)}`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const json = await res.json();
        setBotPaused(Boolean(json.bot_paused));
      }
    } catch {
      // ignore
    }
  }, [cleanPhone, session?.access_token, getAuthHeaders]);

  // ─── 3. Cargar Feed Global cuando no hay pedido seleccionado ───
  const fetchGlobalFeed = useCallback(async () => {
    setLoadingFeed(true);
    try {
      const res = await fetch('/api/chat/incidencias/recent?limit=15', {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const json = await res.json();
        setFeedIncidencias(json.messages || []);
      }
    } catch (e) {
      console.warn('[PanelAlertas] Error cargando feed:', e);
    } finally {
      setLoadingFeed(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    if (pedido) {
      fetchMessages();
      fetchBotStatus();
    } else {
      fetchGlobalFeed();
    }
  }, [pedido, cleanPhone, pedidoNum, fetchMessages, fetchBotStatus, fetchGlobalFeed]);

  // Auto-scroll al final del chat al cargar mensajes
  useEffect(() => {
    if (messages.length > 0) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  // ─── 4. Escuchar eventos en tiempo real vía Bus SSE único ───
  const fetchMessagesRef = useRef(fetchMessages);
  fetchMessagesRef.current = fetchMessages;
  const fetchGlobalFeedRef = useRef(fetchGlobalFeed);
  fetchGlobalFeedRef.current = fetchGlobalFeed;

  useEffect(() => {
    const unsubMsg = subscribeSSE('new_message', (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (payload.es_grupo) return;
        const msg = payload.message || payload;
        const msgPhone = (payload.phone || msg.telefono || '').replace(/[+ \-()]/g, '');
        const msgPed = String(msg.pedido_id || '');

        if (pedidoNum && ((cleanPhone && msgPhone === cleanPhone) || msgPed === pedidoNum)) {
          setMessages(prev => {
            if (prev.some(m => m.id === msg.id)) return prev;
            return [...prev, msg];
          });
          if (payload.bot_paused !== undefined) {
            setBotPaused(Boolean(payload.bot_paused));
          }
        } else if (!pedidoNum) {
          fetchGlobalFeedRef.current?.();
        }
      } catch (err) {
        console.error('[PanelAlertas] Error parseando SSE new_message:', err);
      }
    });

    const unsubInc = subscribeSSE('incidencia_alert', (e) => {
      try {
        const payload = JSON.parse(e.data);
        const incPhone = (payload.phone || '').replace(/[+ \-()]/g, '');
        const incPed = String(payload.pedido || '');
        if (pedidoNum && ((cleanPhone && incPhone === cleanPhone) || incPed === pedidoNum)) {
          fetchMessagesRef.current?.();
        } else if (!pedidoNum) {
          fetchGlobalFeedRef.current?.();
        }
      } catch (err) {
        console.error('[PanelAlertas] Error SSE incidencia:', err);
      }
    });

    return () => {
      unsubMsg();
      unsubInc();
    };
  }, [cleanPhone, pedidoNum]);

  // ─── 5. Enviar mensaje del operador directamente desde la tarjeta ───
  const handleSendReply = async (e) => {
    e?.preventDefault();
    if (!replyText.trim() || !cleanPhone) return;

    setSendingReply(true);
    try {
      const res = await fetch('/api/chat/send', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          pedido_id: pedidoNum || null,
          telefono: cleanPhone,
          texto: replyText.trim()
        })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.message) {
          setMessages(prev => [...prev, json.message]);
        }
        setReplyText('');
        setBotPaused(true);
      }
    } catch (e) {
      console.error('[PanelAlertas] Error enviando respuesta:', e);
    } finally {
      setSendingReply(false);
    }
  };

  // ─── 6. Alternar pausa del Bot ───
  const handleToggleBot = async () => {
    if (!cleanPhone) return;
    setTogglingBot(true);
    try {
      const endpoint = botPaused ? `/api/chat/resume-bot/${cleanPhone}` : `/api/chat/pause-bot/${cleanPhone}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      if (res.ok) {
        setBotPaused(!botPaused);
      }
    } catch (e) {
      console.error('[PanelAlertas] Error al alternar bot:', e);
    } finally {
      setTogglingBot(false);
    }
  };

  // ─── 7. Copiar reporte de Incidencia ───
  const handleCopyAlert = async () => {
    if (!pedido) return;
    const txt = `🚨 *INCIDENCIA CONDUCTOR (BOT)*\n` +
      `📦 Pedido: #${pedido.pedido}\n` +
      `👤 Chofer: ${pedido.conductor || pedido.chofer || 'Asignado'}\n` +
      `📱 Tel: +${cleanPhone}\n` +
      `⚠️ Alerta: ${pedido.alerta || pedido.comentario || 'Incidencia de transporte'}\n` +
      (pedido.eta_estimada ? `⏰ Nueva ETA: ${pedido.eta_estimada}\n` : '') +
      `📍 Ruta: ${pedido.lugar_origen || 'Origen'} ➔ ${pedido.nombre_destino || pedido.lugar_destino || 'Destino'}`;
    
    await copyToClipboard(txt);
    setCopiedAlert(true);
    setTimeout(() => setCopiedAlert(false), 2500);
  };

  // Detectar si el pedido actual tiene una alerta o incidencia activa (excluyendo confirmaciones rutinarias)
  const tieneAlerta = Boolean(
    pedido && (
      pedido.alerta2 || 
      (pedido.alerta && 
        !pedido.alerta.toLowerCase().includes('confirmó viaje') && 
        !pedido.alerta.toLowerCase().includes('confirmado')
      ) || 
      (pedido.comentario && (
        pedido.comentario.toLowerCase().includes('[retraso') || 
        pedido.comentario.toLowerCase().includes('[reclamación') || 
        pedido.comentario.toLowerCase().includes('[reclamacion') || 
        pedido.comentario.toLowerCase().includes('incidencia') ||
        pedido.comentario.toLowerCase().includes('demora') ||
        pedido.comentario.toLowerCase().includes('no le corresponde') ||
        pedido.comentario.toLowerCase().includes('avería') ||
        pedido.comentario.toLowerCase().includes('averia') ||
        pedido.comentario.toLowerCase().includes('atasco')
      )) ||
      pedido.estado_pedido === 'Incidencia' ||
      pedido.estado === 'Incidencia en carga'
    )
  );

  // Extraer texto limpio del chofer para incidencia activa
  const getMensajeChoferTexto = () => {
    if (!pedido) return null;
    if (pedido.alerta && !pedido.alerta.toLowerCase().includes('confirmó viaje')) {
      if (pedido.alerta.includes(':')) {
        return pedido.alerta.split(':').slice(1).join(':').trim();
      }
      return pedido.alerta;
    }
    const c = pedido.comentario || '';
    if (c.toLowerCase().includes('confirmó viaje')) return null;
    const match = c.match(/'([^']+)'/);
    if (match && match[1]) return match[1];
    if (c.includes('[Chatbot Retraso]')) return c.replace(/\[Chatbot Retraso\]\s*/i, '').trim();
    if (c.includes('[Chatbot Reclamación]')) return c.replace(/\[Chatbot Reclamación\]\s*/i, '').trim();
    if (c.includes('[Chatbot]') && (c.includes('Demora') || c.includes('retraso') || c.includes('incidencia'))) {
      return c.replace(/\[Chatbot\]\s*/i, '').trim();
    }
    return null;
  };

  const textoIncidenciaChofer = getMensajeChoferTexto();

  // ─── Extraer exclusivamente registros importantes (Cambio de matrícula/remolque, incidencias, retrasos, albaranes) ───
  const getRegistrosImportantes = useCallback(() => {
    const list = [];
    const seenKeys = new Set();

    // 1. Mensajes del chat que representen eventos y registros clave
    (messages || []).forEach((m) => {
      const isChofer = m.direccion === 'entrada';
      const txt = (m.texto || '').trim();
      const txtLower = txt.toLowerCase();

      // Albarán POD con fotografía
      const imgMatch = txt.match(/(https?:\/\/[^\s]+(?:\.jpg|\.jpeg|\.png|albaranes[^\s]*))/i);
      if (imgMatch || m.albaran_url) {
        const url = imgMatch ? imgMatch[1] : m.albaran_url;
        const key = `alb-${url}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          list.push({
            id: m.id || key,
            tipo: 'albaran',
            badge: 'Albarán POD',
            badgeBg: 'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
            icon: FileCheck,
            iconColor: 'text-emerald-600 dark:text-emerald-400',
            titulo: 'Albarán Firmado / Sellado Recibido',
            detalle: 'Fotografía de albarán o CMR remitida por el conductor.',
            fecha: m.creado_en,
            url: url
          });
        }
        return;
      }

      // IMPORTANTE: En mensajes del bot (salida), ignorar los textos de menú rutinarios
      // para evitar que textos como "*4* si tienes demora" se clasifiquen como retraso del chofer.
      if (!isChofer) {
        if (txtLower.includes('remolque actualizado a') || txtLower.includes('matrícula actualizada a')) {
          const key = `transp-sal-${txt.slice(0, 35)}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            list.push({
              id: m.id || key,
              tipo: 'cambio_datos',
              badge: 'Cambio de Datos',
              badgeBg: 'bg-purple-50 dark:bg-purple-950/70 border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300',
              icon: Truck,
              iconColor: 'text-purple-600 dark:text-purple-400',
              titulo: 'Actualización de Matrícula / Remolque',
              detalle: txt.replace(/\n\n📱 \*Menú\*:.*$/s, '').replace(/✓\s*/, ''),
              fecha: m.creado_en
            });
          }
        }
        return;
      }

      // ── MENSAJES ENVIADOS POR EL CHOFER (entrada) ──

      // Confirmación de viaje por el chofer
      if (txtLower === 'confirmo pedido' || txtLower.includes('confirmo pedido') || (txtLower === '1' && pedido?.estado === 'Confirmado')) {
        const key = `conf-${m.id || m.creado_en}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          list.push({
            id: m.id || key,
            tipo: 'confirmacion',
            badge: 'Confirmado',
            badgeBg: 'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
            icon: CheckCircle2,
            iconColor: 'text-emerald-600 dark:text-emerald-400',
            titulo: 'Viaje Confirmado por Conductor',
            detalle: `El conductor confirmó la asignación del viaje vía WhatsApp ("${txt}").`,
            fecha: m.creado_en
          });
        }
      }

      // Cambio de remolque o tractora reportado por el chofer
      else if (
        txtLower.includes('cambió de remolque') ||
        txtLower.includes('cambie de remolque') ||
        txtLower.includes('no es mi remolque') ||
        txtLower.includes('no es mi matrícula') ||
        txtLower.includes('no es mi matricula') ||
        txtLower.includes('cambio remolque') ||
        txtLower.includes('cambio tractora')
      ) {
        const key = `transp-in-${txt.slice(0, 35)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          list.push({
            id: m.id || key,
            tipo: 'cambio_datos',
            badge: 'Cambio de Datos',
            badgeBg: 'bg-purple-50 dark:bg-purple-950/70 border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300',
            icon: Truck,
            iconColor: 'text-purple-600 dark:text-purple-400',
            titulo: 'Reporte de Cambio de Transporte',
            detalle: txt,
            fecha: m.creado_en
          });
        }
      }

      // Incidencia, Retraso o Rechazo reportado por el chofer
      else if (
        txtLower.includes('retraso') ||
        txtLower.includes('demora') ||
        txtLower.includes('atasco') ||
        txtLower.includes('averia') ||
        txtLower.includes('avería') ||
        txtLower.includes('pinchazo') ||
        txtLower.includes('accidente') ||
        txtLower.includes('reclamacion') ||
        txtLower.includes('reclamación') ||
        txtLower.includes('rotura') ||
        txtLower.includes('no es mi viaje') ||
        txtLower.includes('no llevo ese') ||
        txtLower.startsWith('4 ') ||
        txtLower.startsWith('4.')
      ) {
        const isRechazo = txtLower.includes('no es mi viaje') || txtLower.includes('no llevo');
        const key = `inc-in-${txt.slice(0, 35)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          list.push({
            id: m.id || key,
            tipo: isRechazo ? 'rechazo' : 'incidencia',
            badge: isRechazo ? 'Alerta Crítica' : 'Retraso / Incidencia',
            badgeBg: isRechazo
              ? 'bg-rose-50 dark:bg-rose-950/70 border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300'
              : 'bg-amber-50 dark:bg-amber-950/70 border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300',
            icon: isRechazo ? ShieldAlert : AlertTriangle,
            iconColor: isRechazo ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400',
            titulo: isRechazo ? 'Rechazo de Asignación de Viaje' : 'Incidencia / Retraso Reportado por Chofer',
            detalle: txt,
            fecha: m.creado_en
          });
        }
      }
    });

    // 2. Alerta activa en la ficha del pedido
    if (pedido?.alerta) {
      const aLower = pedido.alerta.toLowerCase();
      if (!aLower.includes('confirmó viaje') && !aLower.includes('confirmado')) {
        const key = `alerta-${pedido.alerta.slice(0, 30)}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          list.unshift({
            id: key,
            tipo: 'alerta',
            badge: 'Alerta Tráfico',
            badgeBg: 'bg-rose-50 dark:bg-rose-950/70 border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300',
            icon: AlertTriangle,
            iconColor: 'text-rose-600 dark:text-rose-400',
            titulo: 'Incidencia Registrada en Pedido',
            detalle: pedido.alerta,
            fecha: pedido.actualizado_en || pedido.hora_comentario
          });
        }
      }
    }

    // 3. Comprobante de albarán en ficha
    if (pedido?.albaran_documento_url) {
      const key = `alb-ficha-${pedido.albaran_documento_url}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        list.unshift({
          id: key,
          tipo: 'albaran',
          badge: 'Albarán POD',
          badgeBg: 'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
          icon: FileCheck,
          iconColor: 'text-emerald-600 dark:text-emerald-400',
          titulo: 'Albarán POD en Ficha',
          detalle: 'Documento de entrega archivado en el sistema.',
          fecha: pedido.fecha_recepcion_albaran || pedido.actualizado_en,
          url: pedido.albaran_documento_url
        });
      }
    }

    return list.sort((a, b) => {
      const ta = a.fecha ? new Date(a.fecha).getTime() : 0;
      const tb = b.fecha ? new Date(b.fecha).getTime() : 0;
      return tb - ta;
    });
  }, [messages, pedido]);

  const registrosImportantes = getRegistrosImportantes();

  // ─── VISTA 1: CUANDO HAY PEDIDO SELECCIONADO ───
  if (pedido) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden shadow-xs">
        {/* Cabecera del Panel */}
        <div className="p-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <div className={`p-1.5 rounded-lg ${
              tieneAlerta 
                ? 'bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-400 animate-pulse' 
                : 'bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400'
            }`}>
              <ShieldAlert className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-black text-slate-800 dark:text-slate-100 uppercase tracking-tight">
                  Alertas & Bot Conductor
                </span>
                {tieneAlerta && (
                  <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-rose-600 text-white font-bold uppercase tracking-wider animate-pulse">
                    Incidencia
                  </span>
                )}
              </div>
              <p className="text-[10px] text-slate-400 truncate max-w-[210px]">
                Viaje #{pedido.pedido} {cleanPhone ? `• +${cleanPhone.length === 9 ? `34${cleanPhone}` : cleanPhone}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Estado del Bot */}
            {cleanPhone && (
              <button
                type="button"
                onClick={handleToggleBot}
                disabled={togglingBot}
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition flex items-center gap-1 cursor-pointer ${
                  botPaused
                    ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                }`}
                title={botPaused ? 'Bot en Pausa (Modo Operador). Clic para reanudar.' : 'Bot Activo. Clic para pausar e intervenir.'}
              >
                {togglingBot ? (
                  <RefreshCw className="w-3 h-3 animate-spin" />
                ) : botPaused ? (
                  <>
                    <VolumeX className="w-3 h-3 text-amber-500" />
                    <span>Pausado</span>
                  </>
                ) : (
                  <>
                    <Bot className="w-3 h-3 text-emerald-500" />
                    <span>Bot ON</span>
                  </>
                )}
              </button>
            )}

            {/* Botón Refrescar */}
            <button
              type="button"
              onClick={fetchMessages}
              disabled={loadingMessages}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              title="Actualizar mensajes del bot"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMessages ? 'animate-spin text-indigo-500' : ''}`} />
            </button>

            {/* Abrir en pestaña Chat */}
            {onOpenChat && cleanPhone && (
              <button
                type="button"
                onClick={() => onOpenChat(pedido)}
                className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 transition flex items-center gap-1 cursor-pointer"
                title="Abrir conversación completa en la vista de Chat Conductores"
              >
                <span>Chat</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>

        {/* ── CUERPO PRINCIPAL DEL PANEL ── */}
        <div className="p-3 space-y-3 max-h-[380px] overflow-y-auto">
          {/* SECCIÓN 1: TARJETA DE ALERTA DESTACADA */}
          {tieneAlerta ? (
            <div className="p-3 rounded-xl bg-gradient-to-r from-rose-50 to-orange-50 dark:from-rose-950/50 dark:to-orange-950/40 border border-rose-300 dark:border-rose-800/80 space-y-2 shadow-2xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span>Incidencia Registrada por Chofer:</span>
                </span>
                <button
                  type="button"
                  onClick={handleCopyAlert}
                  className="px-2 py-0.5 rounded text-[10px] font-bold bg-white/90 dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 transition flex items-center gap-1 cursor-pointer"
                  title="Copiar reporte de incidencia"
                >
                  {copiedAlert ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span className="text-emerald-600">¡Copiado!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>
              </div>

              {/* Mensaje Textual o Reporte */}
              <div className="p-2.5 rounded-lg bg-white/90 dark:bg-slate-950/80 border border-rose-200/80 dark:border-rose-900/60 font-mono text-xs text-rose-950 dark:text-rose-100 leading-relaxed">
                <span className="font-bold text-rose-600 dark:text-rose-400 mr-1.5 uppercase text-[10px]">
                  💬 Reporte:
                </span>
                "{textoIncidenciaChofer || pedido.alerta || 'Demora reportada por WhatsApp'}"
              </div>

              {/* Métricas asociadas a la alerta */}
              <div className="flex flex-wrap items-center gap-2 text-[10px] pt-1">
                {pedido.eta_estimada && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 font-mono font-bold flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    <span>Nueva ETA: {pedido.eta_estimada}</span>
                  </span>
                )}
                {pedido.estado_pedido && (
                  <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-200 font-bold uppercase">
                    Estado: {pedido.estado_pedido}
                  </span>
                )}
                {pedido.cumplimiento_horario && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono">
                    {pedido.cumplimiento_horario}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/60 dark:border-emerald-800/40 flex items-center justify-between text-xs text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-semibold text-[11px]">Sin incidencias de chofer activas</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 font-bold">
                Normal
              </span>
            </div>
          )}

          {/* SECCIÓN 2: REGISTROS IMPORTANTES DEL CONDUCTOR (Cambios de datos, retrasos, albaranes e incidencias) */}
          <div className="space-y-2 pt-1 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <span>Registros Importantes ({registrosImportantes.length})</span>
              </span>
              {registrosImportantes.length > 0 && (
                <span className="text-[9px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-mono">
                  Matrículas • Retrasos • PODs
                </span>
              )}
            </div>

            {loadingMessages ? (
              <div className="py-6 flex items-center justify-center text-slate-400 text-xs">
                <RefreshCw className="w-4 h-4 animate-spin text-indigo-500 mr-2" />
                <span>Cargando registros importantes...</span>
              </div>
            ) : registrosImportantes.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/80 text-center space-y-1.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto" />
                <p className="text-xs text-slate-700 dark:text-slate-300 font-semibold">
                  Sin registros importantes activos
                </p>
                <p className="text-[10px] text-slate-400 max-w-[280px] mx-auto">
                  Los cambios de remolque/tractora, demoras reportadas, albaranes sellados o incidencias del conductor aparecerán aquí.
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-[260px] overflow-y-auto pr-0.5">
                {registrosImportantes.map((reg) => {
                  const Icon = reg.icon || AlertTriangle;
                  return (
                    <div 
                      key={reg.id}
                      className="p-2.5 rounded-xl bg-white dark:bg-slate-950/80 border border-slate-200/90 dark:border-slate-800/80 space-y-1.5 shadow-2xs hover:border-slate-300 dark:hover:border-slate-700 transition"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${reg.iconColor}`} />
                          <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                            {reg.titulo}
                          </span>
                        </div>
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md border shrink-0 uppercase tracking-tight ${reg.badgeBg}`}>
                          {reg.badge}
                        </span>
                      </div>

                      <p className="text-xs text-slate-700 dark:text-slate-300 font-mono whitespace-pre-line leading-relaxed pl-5">
                        {reg.detalle}
                      </p>

                      {/* Miniatura de Albarán autenticada vía Blob si tiene URL */}
                      {reg.url && (
                        <div className="pl-5 pt-1">
                          <AlbaranMiniPreview
                            url={reg.url}
                            pedidoNumero={pedido?.pedido}
                            accessToken={session?.access_token || ''}
                          />
                        </div>
                      )}

                      <div className="flex items-center justify-between text-[9px] text-slate-400 pl-5 pt-0.5 border-t border-slate-100 dark:border-slate-900">
                        <span>Registro de Tráfico</span>
                        <span>{reg.fecha ? new Date(reg.fecha).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ─── VISTA 2: CUANDO NO HAY PEDIDO SELECCIONADO (FEED GLOBAL DE ALERTAS & REPORTES) ───
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden shadow-xs">
      <div className="p-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-900 dark:text-white">
              Centro de Alertas & Bot WhatsApp
            </h4>
            <p className="text-[10px] text-slate-400">
              Últimos reportes e incidencias enviados por conductores
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={fetchGlobalFeed}
          disabled={loadingFeed}
          className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          title="Actualizar feed de alertas"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingFeed ? 'animate-spin text-indigo-500' : ''}`} />
        </button>
      </div>

      <div className="p-3 divide-y divide-slate-100 dark:divide-slate-800/60 max-h-[380px] overflow-y-auto space-y-2">
        {loadingFeed ? (
          <div className="py-8 flex items-center justify-center text-slate-400 text-xs">
            <RefreshCw className="w-4 h-4 animate-spin text-indigo-500 mr-2" />
            <span>Consultando reportes de conductores...</span>
          </div>
        ) : feedIncidencias.length === 0 ? (
          <div className="p-6 text-center text-slate-400 text-xs space-y-1">
            <Bot className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto mb-1" />
            <p className="font-semibold text-slate-600 dark:text-slate-300">Sin mensajes recientes</p>
            <p className="text-[11px]">Cuando los conductores interactúen con el bot de WhatsApp, los verás aquí.</p>
          </div>
        ) : (
          feedIncidencias.map((msg, idx) => {
            // Intentar emparejar con un pedido en memoria
            const matchedPed = allPedidos.find(p => {
              if (msg.pedido_id && String(p.pedido) === String(msg.pedido_id)) return true;
              const pClean = (p.telefono || '').replace(/[+ \-()]/g, '');
              const mClean = (msg.telefono || '').replace(/[+ \-()]/g, '');
              return pClean && mClean && pClean === mClean;
            });

            const isIncidencia = (msg.texto || '').length > 5 && (
              (msg.texto || '').toLowerCase().includes('retraso') ||
              (msg.texto || '').toLowerCase().includes('demora') ||
              (msg.texto || '').toLowerCase().includes('averia') ||
              (msg.texto || '').toLowerCase().includes('atasco') ||
              (msg.texto || '').toLowerCase().includes('baño') ||
              (msg.texto || '').toLowerCase().includes('mal')
            );

            return (
              <div
                key={msg.id || idx}
                onClick={() => {
                  if (matchedPed && onSelectPedido) {
                    onSelectPedido(matchedPed);
                  }
                }}
                className={`p-2.5 rounded-xl transition text-xs flex flex-col gap-1 cursor-pointer ${
                  matchedPed ? 'hover:bg-indigo-50 dark:hover:bg-indigo-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    {msg.pedido_id ? (
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 text-xs">
                        #{msg.pedido_id}
                      </span>
                    ) : (
                      <span className="font-mono text-[10px] text-slate-500 font-semibold">
                        +{msg.telefono}
                      </span>
                    )}

                    {isIncidencia && (
                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 font-bold uppercase">
                        Alerta
                      </span>
                    )}
                  </div>

                  <span className="text-[9px] text-slate-400 font-mono">
                    {msg.creado_en ? new Date(msg.creado_en).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                  </span>
                </div>

                <div className="text-[11px] text-slate-700 dark:text-slate-200 font-mono bg-slate-50 dark:bg-slate-950 p-2 rounded-lg border border-slate-100 dark:border-slate-800 line-clamp-2">
                  "{msg.texto}"
                </div>

                {matchedPed && (
                  <div className="flex items-center justify-between text-[10px] text-slate-400 mt-0.5">
                    <span className="truncate max-w-[180px]">
                      {matchedPed.nombre_destino || matchedPed.lugar_destino || 'Destino'}
                    </span>
                    <span className="text-indigo-600 dark:text-indigo-400 font-bold flex items-center gap-0.5">
                      <span>Ver Ficha</span>
                      <ArrowRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
