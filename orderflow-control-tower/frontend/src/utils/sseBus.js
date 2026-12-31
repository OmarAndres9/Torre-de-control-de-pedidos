// ==============================================================================
// BUS SSE ÚNICO AUTENTICADO (Ticket efímero /api/chat/sse-ticket + EventTarget)
// Evita abrir múltiples EventSource duplicados y protege el stream sin exponer
// el token de sesión permanente en la URL.
// ==============================================================================

const bus = new EventTarget();

const SSE_EVENTS = [
  'ping',
  'incidencia_alert',
  'albaran_alert',
  'cambio_datos_transporte',
  'pedido_updated',
  'pedido_created',
  'pedidos_bulk_created',
  'pedidos_bulk_updated',
  'dato_modificado',
  'seguimientos_liberados',
  'consolidado_updated',
  'new_message',
  'chat_read',
  'chat_status_updated',
  'chat_unanswered_alert',
  'chat_merged',
  'bot_mode_changed',
  'bot_global_changed',
  'bot_global_mode_changed',
  'group_ai_suggestion',
  'group_ai_suggestion_updated',
  'chats_cleaned',
  'history_synced',
  'outbox_queued',
  'solicitud_correccion',
  'alerta_estres_conductor',
  'alerta_estres_atendida',
  'cola_llamada_alerta',
  'zona_conflict_resolved',
];

let activeEs = null;
let currentToken = null;
let reconnectTimer = null;
let watchdogTimer = null;
let lastEventAt = 0;
let lifecycleListenersAttached = false;
let reconnectAttempt = 0;
let isConnecting = false;
let currentStatus = 'desconectado'; // 'conectado' | 'reconectando' | 'desconectado'

function emitStatus(status) {
  currentStatus = status;
  bus.dispatchEvent(new CustomEvent('__sse_status__', { detail: { status } }));
}

async function fetchSseTicket(token) {
  const res = await fetch('/api/chat/sse-ticket', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.ticket || null;
}

function closeCurrentEs() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeEs) {
    try {
      activeEs.close();
    } catch (_) {}
    activeEs = null;
  }
}

function stopWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

function ensureWatchdog() {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(() => {
    if (!currentToken || isConnecting) return;
    const now = Date.now();
    const isClosed = !activeEs || activeEs.readyState === EventSource.CLOSED;
    const isStale = lastEventAt > 0 && (now - lastEventAt) > 55000;
    if (isClosed || isStale) {
      emitStatus('reconectando');
      openSseConnection(currentToken);
    }
  }, 15000);
}

function ensureLifecycleListeners() {
  if (lifecycleListenersAttached || typeof window === 'undefined') return;
  lifecycleListenersAttached = true;

  const kickIfNeeded = () => {
    if (!currentToken || isConnecting) return;
    const isClosed = !activeEs || activeEs.readyState !== EventSource.OPEN;
    const isStale = lastEventAt > 0 && (Date.now() - lastEventAt) > 30000;
    if (isClosed || isStale) {
      reconnectAttempt = 0;
      emitStatus('reconectando');
      openSseConnection(currentToken);
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        kickIfNeeded();
      }
    });
  }
  window.addEventListener('online', kickIfNeeded);
  window.addEventListener('focus', kickIfNeeded);
}

async function openSseConnection(token) {
  if (!token || token !== currentToken || isConnecting) return;
  isConnecting = true;
  closeCurrentEs();

  try {
    const ticket = await fetchSseTicket(token);
    if (!ticket || token !== currentToken) {
      isConnecting = false;
      if (token === currentToken) {
        emitStatus('reconectando');
        scheduleReconnect(token);
      }
      return;
    }

    const url = `/api/chat/events?ticket=${encodeURIComponent(ticket)}`;
    const es = new EventSource(url);
    activeEs = es;
    lastEventAt = Date.now();

    es.onopen = () => {
      reconnectAttempt = 0;
      lastEventAt = Date.now();
      emitStatus('conectado');
    };

    es.onerror = () => {
      if (activeEs !== es) return;
      emitStatus('reconectando');
      try {
        es.close();
      } catch (_) {}
      activeEs = null;
      if (currentToken === token) {
        scheduleReconnect(token);
      }
    };

    for (const evName of SSE_EVENTS) {
      es.addEventListener(evName, (e) => {
        lastEventAt = Date.now();
        bus.dispatchEvent(new CustomEvent(evName, { detail: e.data }));
      });
    }
  } catch (_) {
    emitStatus('reconectando');
    if (currentToken === token) {
      scheduleReconnect(token);
    }
  } finally {
    isConnecting = false;
  }
}

function scheduleReconnect(token) {
  if (reconnectTimer || token !== currentToken) return;
  reconnectAttempt += 1;
  const delay = Math.min(2000 * Math.pow(1.5, reconnectAttempt - 1), 20000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (currentToken === token) {
      openSseConnection(token);
    }
  }, delay);
}

/**
 * Inicia (o actualiza el token de) la conexión SSE única global.
 * Pasar null/vacío cierra la conexión (logout).
 */
export function startGlobalSSE(token) {
  const clean = token ? String(token).trim() : null;
  if (!clean) {
    currentToken = null;
    reconnectAttempt = 0;
    lastEventAt = 0;
    stopWatchdog();
    closeCurrentEs();
    emitStatus('desconectado');
    return;
  }
  ensureLifecycleListeners();
  ensureWatchdog();
  if (clean === currentToken && activeEs && activeEs.readyState === EventSource.OPEN && (Date.now() - lastEventAt) < 45000) {
    return;
  }
  currentToken = clean;
  reconnectAttempt = 0;
  openSseConnection(clean);
}

export function stopGlobalSSE() {
  startGlobalSSE(null);
}

export function getSSEStatus() {
  return currentStatus;
}

/**
 * Suscribe un callback a un evento SSE específico.
 * Devuelve la función de desuscripción para cleanup de useEffect.
 */
export function subscribeSSE(eventName, handler) {
  const wrapped = (customEv) => {
    try {
      handler({ data: customEv.detail });
    } catch (_) {}
  };
  bus.addEventListener(eventName, wrapped);
  return () => bus.removeEventListener(eventName, wrapped);
}

export function subscribeSSEStatus(handler) {
  const wrapped = (customEv) => {
    try {
      handler(customEv.detail?.status || 'desconectado');
    } catch (_) {}
  };
  bus.addEventListener('__sse_status__', wrapped);
  return () => bus.removeEventListener('__sse_status__', wrapped);
}
