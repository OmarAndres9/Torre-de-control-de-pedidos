/**
 * Utilidades para carga autenticada (vista previa Blob) y descarga de albaranes y adjuntos del chat.
 * Soporta rutas internas autenticadas (/api/pedidos/albaranes/...) y URLs públicas heredadas
 * de Supabase Storage redirigiéndolas por el endpoint privado del backend con Bearer token.
 */
export function getStoredAccessToken() {
  try {
    const raw = sessionStorage.getItem('orderflow_session') || localStorage.getItem('orderflow_session');
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return String(parsed?.access_token || '').trim();
  } catch (_) {
    return '';
  }
}

export const CHAT_MEDIA_URL_REGEX = /(https?:\/\/[^\s]+|\/api\/pedidos\/albaranes\/[^\s]+)/gi;

export function esUrlPdf(url) {
  return /\.pdf(\?|$)/i.test(String(url || ''));
}

export function esUrlAudio(url) {
  return /\.(ogg|opus|mp3|m4a|wav|webm|aac)(\?|$)/i.test(String(url || ''));
}

export function esUrlDocumento(url) {
  return /\.(xlsx|xls|docx|doc|csv|txt)(\?|$)/i.test(String(url || ''));
}

export function esUrlImagen(url) {
  const s = String(url || '').trim();
  if (!s || esUrlPdf(s) || esUrlAudio(s) || esUrlDocumento(s)) return false;
  return /\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(s) || /\/albaranes\//i.test(s);
}

/**
 * Extrae URLs de adjuntos de un texto de chat, soportando tanto URLs https://
 * (incluyendo URLs públicas heredadas de Supabase) como rutas relativas /api/pedidos/albaranes/...
 */
export function extraerMediaDeTextoChat(text) {
  const matches = String(text || '').match(CHAT_MEDIA_URL_REGEX) || [];
  let imageUrl = null;
  let audioUrl = null;
  let pdfUrl = null;
  let docUrl = null;
  const mediaUrls = [];

  for (const raw of matches) {
    const clean = raw.replace(/[),.;]+$/, '');
    if (!clean) continue;
    mediaUrls.push(clean);
    if (!audioUrl && esUrlAudio(clean)) {
      audioUrl = clean;
    } else if (!pdfUrl && esUrlPdf(clean)) {
      pdfUrl = clean;
    } else if (!docUrl && esUrlDocumento(clean)) {
      docUrl = clean;
    } else if (!imageUrl && esUrlImagen(clean)) {
      imageUrl = clean;
    }
  }

  return { imageUrl, audioUrl, pdfUrl, docUrl, mediaUrls };
}

/**
 * Convierte cualquier URL de albarán/adjunto (nueva o pública heredada de Supabase Storage)
 * en la URL autenticada del backend para hacer fetch con Authorization: Bearer <token>.
 */
export function resolverUrlAlbaranAutenticada(url, pedidoNumero = '') {
  const safeUrl = String(url || '').trim();
  if (!safeUrl) return { fetchUrl: '', requiresAuth: false, isDataUrl: false };

  if (safeUrl.startsWith('data:') || safeUrl.startsWith('blob:')) {
    return { fetchUrl: safeUrl, requiresAuth: false, isDataUrl: true };
  }

  if (safeUrl.startsWith('/api/pedidos/albaranes/') || safeUrl.includes('/api/pedidos/albaranes/')) {
    return { fetchUrl: safeUrl, requiresAuth: true, isDataUrl: false };
  }

  // URL heredada de Supabase Storage (/storage/v1/object/public/albaranes/... o /authenticated/albaranes/...)
  const legacyMatch = safeUrl.match(/\/storage\/v1\/object\/(?:public|authenticated|sign)\/albaranes\/([^?#]+)/i);
  if (legacyMatch && legacyMatch[1]) {
    const relPath = legacyMatch[1].replace(/^\/+/, '');
    // Para adjuntos de chat (chat_media/...) usamos siempre la ruta directa del objeto en el bucket privado
    if (pedidoNumero && !relPath.startsWith('chat_media/')) {
      return {
        fetchUrl: `/api/pedidos/${encodeURIComponent(String(pedidoNumero))}/albaran-archivo`,
        requiresAuth: true,
        isDataUrl: false,
      };
    }
    return {
      fetchUrl: `/api/pedidos/albaranes/${relPath}`,
      requiresAuth: true,
      isDataUrl: false,
    };
  }

  return { fetchUrl: safeUrl, requiresAuth: false, isDataUrl: false };
}

/**
 * Descarga un albarán o adjunto (imagen, audio, PDF o documento) mediante fetch autenticado
 * y retorna un Blob URL listo para <img>, <audio> o <iframe>, evitando exponer tokens en URLs.
 */
export async function cargarAlbaranComoBlob(url, pedidoNumero = '', accessToken = '', signal = undefined) {
  const { fetchUrl, requiresAuth, isDataUrl } = resolverUrlAlbaranAutenticada(url, pedidoNumero);
  if (!fetchUrl) {
    throw new Error('No hay documento disponible.');
  }

  if (isDataUrl) {
    const low = fetchUrl.toLowerCase();
    return {
      blobUrl: fetchUrl,
      isPdf: low.startsWith('data:application/pdf') || esUrlPdf(url),
      isAudio: low.startsWith('data:audio/') || esUrlAudio(url),
      contentType: low.startsWith('data:application/pdf') ? 'application/pdf' : 'image/*',
      needsRevoke: false,
    };
  }

  const token = String(accessToken || '').trim() || getStoredAccessToken();
  const fetchOpts = requiresAuth
    ? {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal,
      }
    : { mode: 'cors', signal };

  const response = await fetch(fetchUrl, fetchOpts);
  if (!response.ok) {
    throw new Error(`No se pudo cargar el archivo (HTTP ${response.status}).`);
  }

  const blob = await response.blob();
  const contentType = (blob.type || response.headers.get('content-type') || '').toLowerCase();
  const isPdf = contentType.includes('pdf') || esUrlPdf(url);
  const isAudio = contentType.startsWith('audio/') || esUrlAudio(url);
  const blobUrl = window.URL.createObjectURL(blob);

  return {
    blobUrl,
    isPdf,
    isAudio,
    contentType,
    needsRevoke: true,
  };
}

function inferirExtensionArchivo(contentType, safeUrl) {
  const ct = String(contentType || '').toLowerCase();
  const u = String(safeUrl || '').toLowerCase().split('?')[0];
  if (ct.includes('pdf') || u.endsWith('.pdf')) return 'pdf';
  if (ct.includes('png') || u.endsWith('.png')) return 'png';
  if (ct.includes('webp') || u.endsWith('.webp')) return 'webp';
  if (ct.includes('svg') || u.endsWith('.svg')) return 'svg';
  if (ct.includes('ogg') || u.endsWith('.ogg') || u.endsWith('.opus')) return 'ogg';
  if (ct.includes('mpeg') || u.endsWith('.mp3')) return 'mp3';
  if (ct.includes('mp4') || u.endsWith('.m4a')) return 'm4a';
  if (ct.includes('wav') || u.endsWith('.wav')) return 'wav';
  if (ct.includes('spreadsheetml') || u.endsWith('.xlsx')) return 'xlsx';
  if (ct.includes('ms-excel') || u.endsWith('.xls')) return 'xls';
  if (ct.includes('wordprocessingml') || u.endsWith('.docx')) return 'docx';
  if (ct.includes('msword') || u.endsWith('.doc')) return 'doc';
  if (ct.includes('csv') || u.endsWith('.csv')) return 'csv';
  return 'jpg';
}

export async function descargarAlbaranArchivo(url, pedidoNumero, nombreFallback = 'Albaran', accessToken = '') {
  if (!url) {
    console.warn('[albaranHelper] No se proporcionó URL para descargar');
    return false;
  }

  const num = pedidoNumero || 'Doc';
  const safeUrl = String(url || '').trim();
  const { fetchUrl, requiresAuth } = resolverUrlAlbaranAutenticada(safeUrl, pedidoNumero);
  const token = String(accessToken || '').trim() || getStoredAccessToken();

  try {
    const fetchOpts = requiresAuth
      ? {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }
      : { mode: 'cors' };
    const response = await fetch(fetchUrl, fetchOpts);
    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}`);
    }

    const blob = await response.blob();
    const contentType = blob.type || response.headers?.get?.('content-type') || '';
    const ext = inferirExtensionArchivo(contentType, safeUrl);

    const filename = `${nombreFallback}_Pedido_${num}.${ext}`;
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        window.URL.revokeObjectURL(blobUrl);
      } catch (_) {}
    }, 1500);
    return true;
  } catch (error) {
    console.warn('[albaranHelper] Descarga directa por Blob falló:', error);
    if (requiresAuth) {
      return false;
    }
    if (!/^https?:\/\//i.test(safeUrl)) {
      console.error('[albaranHelper] Bloqueada URL de albarán con esquema no permitido:', safeUrl);
      return false;
    }
    try {
      const link = document.createElement('a');
      link.href = safeUrl;
      link.download = `${nombreFallback}_Pedido_${num}.${inferirExtensionArchivo('', safeUrl)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return true;
    } catch (fallbackError) {
      console.error('[albaranHelper] Error en fallback:', fallbackError);
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      return false;
    }
  }
}
