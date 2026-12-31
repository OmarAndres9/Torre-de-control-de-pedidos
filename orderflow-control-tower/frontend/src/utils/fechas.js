// ==============================================================================
// GESTOR CENTRALIZADO DE FECHAS OPERATIVAS (ORDERFLOW)
// Normaliza y resuelve la jornada de cada pedido considerando:
// 1. fecha_descarga_tms
// 2. fecha_entrega_drive (columna nativa de Excels de Tráfico / Zonas)
// 3. fecha_carga_tms / fecha_drive / fecha_base
// 4. Inferencia por nombre de hoja (ej: '0610' -> 2026-10-06)
// ==============================================================================

/**
 * Normaliza cualquier entrada de fecha (ISO, barras, guiones) a formato canónico YYYY-MM-DD.
 * @param {string|number|Date} raw
 * @returns {string} Fecha YYYY-MM-DD o cadena vacía
 */
export const normalizarAFechaISO = (raw) => {
  if (!raw) return '';
  const s = String(raw).trim();
  if (!s) return '';

  const maxYear = new Date().getFullYear() + 1;
  const fixYear = (yStr) => {
    const yNum = parseInt(yStr, 10);
    if (yNum > maxYear) return String(new Date().getFullYear());
    return yStr;
  };

  // Formato ISO estándar YYYY-MM-DD, YYYY/MM/DD o YYYY.MM.DD
  const mIso = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/);
  if (mIso) {
    const y = fixYear(mIso[1]);
    const m = mIso[2].padStart(2, '0');
    const d = mIso[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Formato europeo DD/MM/YYYY, DD-MM-YYYY o DD.MM.YYYY (TMS)
  const mEur = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (mEur) {
    const d = mEur[1].padStart(2, '0');
    const m = mEur[2].padStart(2, '0');
    let y = mEur[3];
    if (y.length === 2) y = `20${y}`;
    y = fixYear(y);
    return `${y}-${m}-${d}`;
  }

  return '';
};

/**
 * Resuelve la fecha operativa estandarizada (YYYY-MM-DD) de un pedido.
 * @param {Object} p - Registro del pedido
 * @param {('descarga'|'carga'|'auto')} [tipoHito='descarga'] - Tipo de fecha prioritario
 * @returns {string} Fecha en formato YYYY-MM-DD o cadena vacía si no se puede determinar.
 */
export const resolverFechaOperativa = (p, tipoHito = 'descarga') => {
  if (!p) return '';

  // 1. Campos según el hito evaluado (por defecto entrega/descarga)
  let candidatas = [];
  if (tipoHito === 'carga') {
    candidatas = [
      p.fecha_carga_tms,
      p.fecha_carga,
      p.fecha_drive,
      p.fecha_descarga_tms,
      p.fecha_entrega_drive,
      p.fecha_descarga,
      p.fecha_base
    ];
  } else {
    // Para descarga y seguimiento general de ruta: priorizar fechas de entrega
    candidatas = [
      p.fecha_descarga_tms,
      p.fecha_entrega_drive,
      p.fecha_descarga,
      p.fecha_carga_tms,
      p.fecha_carga,
      p.fecha_drive,
      p.fecha_base
    ];
  }

  for (const cand of candidatas) {
    const iso = normalizarAFechaISO(cand);
    if (iso) return iso;
  }

  // 2. Inferencia inteligente por origen_hoja (ej: '0610' -> 2026-10-06, '0510' -> 2026-10-05)
  const hoja = String(p.origen_hoja || '').trim();
  const mHoja = hoja.match(/\b([0-3][0-9])([0-1][0-9])\b/);
  if (mHoja) {
    const dia = mHoja[1];
    const mes = mHoja[2];
    const anioActual = new Date().getFullYear();
    return `${anioActual}-${mes}-${dia}`;
  }

  // 3. Fallback a creado_en si existe
  if (p.creado_en) {
    const isoCreado = normalizarAFechaISO(p.creado_en);
    if (isoCreado) return isoCreado;
  }

  return '';
};

/**
 * Comprueba si un pedido pertenece a una fecha objetivo específica (YYYY-MM-DD).
 * @param {Object} p - Registro del pedido
 * @param {string} targetFecha - Fecha YYYY-MM-DD a contrastar
 * @returns {boolean}
 */
export const esPedidoDeFecha = (p, targetFecha) => {
  if (!p || !targetFecha) return false;
  const f = resolverFechaOperativa(p);
  return f === targetFecha;
};
