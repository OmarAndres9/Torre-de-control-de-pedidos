const SENTINEL_SLASH = '\uE000';

const RE_EPOCH_DATE =
  /(?:\b1899[-/]12[-/](?:30|31)|\b1900[-/]0?1[-/]0?[01]|\b(?:30|31)[/-]12[/-]1899|\b0?[01][/-]0?1[/-]1900)(?:[T\s]+)?/g;

const VALORES_VACIOS = new Set([
  '',
  'SIN DATOS',
  'SIN HORA',
  'SIN REFERENCIA',
  'SIN INFORMACION',
  'SIN INFORMACIÓN',
  'SIN INFO',
  'SIN TELEFONO',
  'SIN TELÉFONO',
  '-',
  'NAT',
  'NAN',
  'NONE',
  'NULL',
  'N/A',
  'S/D',
  'S/R',
]);

/**
 * Sanea una única franja horaria procedente de Excel/TMS:
 * elimina fechas época corruptas ('1899-12-31 ', '31/12/1899 ') y segundos ':00'.
 */
export function limpiarSegmentoHora(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).replace(RE_EPOCH_DATE, ' ').replace(/\s+/g, ' ').trim();
  if (!s || VALORES_VACIOS.has(s.toUpperCase())) return '';

  // H:MM:SS o HH:MM:SS -> HH:MM
  s = s.replace(/\b(\d{1,2}):(\d{2}):\d{2}\b/g, (full, hStr, mStr) => {
    const h = parseInt(hStr, 10);
    if (h >= 0 && h <= 23) {
      return `${String(h).padStart(2, '0')}:${mStr}`;
    }
    return full;
  });

  // Rango con horas enteras sin minutos: "6-14", "6 - 14", "6 a 14", "06h a 14h" -> "06:00 - 14:00"
  const mRangoEntero = s.match(/^(\d{1,2})\s*(?:h|hs|hrs)?\s*(?:-|a|hasta)\s*(\d{1,2})\s*(?:h|hs|hrs)?$/i);
  if (mRangoEntero) {
    const h1 = parseInt(mRangoEntero[1], 10);
    const h2 = parseInt(mRangoEntero[2], 10);
    if (h1 >= 0 && h1 <= 24 && h2 >= 0 && h2 <= 24) {
      return `${String(h1 === 24 ? 0 : h1).padStart(2, '0')}:00 - ${String(h2 === 24 ? 23 : h2).padStart(2, '0')}:${h2 === 24 ? '59' : '00'}`;
    }
  }

  // Hora entera suelta sin minutos: "9", "14", "9h", "09hs" -> "09:00", "14:00"
  const mHoraSuelta = s.match(/^(\d{1,2})\s*(?:h|hs|hrs)?$/i);
  if (mHoraSuelta) {
    const h = parseInt(mHoraSuelta[1], 10);
    if (h >= 0 && h <= 23) {
      return `${String(h).padStart(2, '0')}:00`;
    }
  }

  // Un dígito en hora (6:00 -> 06:00)
  s = s.replace(/\b(\d):(\d{2})\b/g, (_, hStr, mStr) => `0${hStr}:${mStr}`);

  return s.trim();
}

/**
 * Divide una cadena de ventana horaria potencialmente multiparada ('08:00 - 10:00 / 14:00 - 16:00')
 * eliminando primero fechas época de Excel ('31/12/1899 6:00:00') para evitar falsos splits en P1/P2/P3.
 */
export function dividirVentanasHorarias(raw) {
  if (raw === null || raw === undefined) return [];
  const sinEpoca = String(raw).replace(RE_EPOCH_DATE, ' ');
  const protegida = sinEpoca.replace(
    /\b([0-3]?\d)\/([01]?\d)(?:\/(\d{2,4}))?\b/g,
    (full, dStr, mStr, yStr) => {
      const d = parseInt(dStr, 10);
      const m = parseInt(mStr, 10);
      if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
        return yStr
          ? `${dStr}${SENTINEL_SLASH}${mStr}${SENTINEL_SLASH}${yStr}`
          : `${dStr}${SENTINEL_SLASH}${mStr}`;
      }
      return full;
    }
  );

  return protegida
    .split('/')
    .map((part) => limpiarSegmentoHora(part.replaceAll(SENTINEL_SLASH, '/')))
    .filter(Boolean);
}

/**
 * Devuelve una cadena de ventana horaria limpia y unida con ' / ', o el fallback indicado.
 */
export function formatearVentanaHoraria(raw, fallback = '00:00 - 23:59') {
  const segmentos = dividirVentanasHorarias(raw);
  return segmentos.length > 0 ? segmentos.join(' / ') : fallback;
}

/**
 * Divide destinos multiparada separados por '/' evitando partir direcciones con 'S/N', 'C/', 'N/A', etc.
 */
export function dividirParadasDestino(raw) {
  if (raw === null || raw === undefined) return [];
  const texto = String(raw).trim();
  if (!texto) return [];

  const protegida = texto
    .replace(/\b(s)\s*\/\s*(n)\b/gi, `$1${SENTINEL_SLASH}$2`)
    .replace(/\b(n|s)\s*\/\s*(a|r|d)\b/gi, `$1${SENTINEL_SLASH}$2`)
    .replace(/\b(c|p|av|avda|ctra|crta|pol|plg|pg|cmno)\/(?=\s*[a-zA-ZáéíóúÁÉÍÓÚñÑ0-9])/gi, `$1${SENTINEL_SLASH}`)
    .replace(/(\d)\/(\d)/g, `$1${SENTINEL_SLASH}$2`);

  return protegida
    .split('/')
    .map((part) => part.replaceAll(SENTINEL_SLASH, '/').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Determina si los textos de un pedido representan una multiparada real
 * (múltiples referencias válidas, múltiples destinos reales o múltiples ventanas horarias limpias).
 */
export function esPedidoMultiparadaTexto(pedido) {
  if (!pedido || typeof pedido !== 'object') return false;
  const refs = String(pedido.referencia || '')
    .split(/[,/]+/)
    .map((s) => s.trim())
    .filter((s) => s && !/^s\/?r$/i.test(s));
  if (refs.length > 1) return true;

  if (dividirParadasDestino(pedido.lugar_destino || pedido.nombre_destino || '').length > 1) {
    return true;
  }

  if (
    dividirVentanasHorarias(
      pedido.hora_entrega_drive || pedido.ventana_descarga_texto || pedido.periodo_descarga_tms || ''
    ).length > 1
  ) {
    return true;
  }

  return false;
}
