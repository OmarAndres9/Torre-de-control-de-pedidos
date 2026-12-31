// ==============================================================================
// DETECCIÓN DE DESTINOS PRIORITARIOS TOP (ORDERFLOW CONTROL TOWER)
// ==============================================================================

export const TOP_KEYWORDS = [
  'HIPERMERCADO NORTE',
  'MERCADOS IBERICOS',
  'SUPERCADENA CENTRAL',
  'DISTRIBUIDORA SUR',
  'GRUPO COMERCIAL ESTE',
  'GCE',
  'CADENA GLOBAL'
];

export function normalizarTexto(txt) {
  if (!txt) return '';
  return String(txt)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

const TOP_REGEXES = Array.from(
  new Set(TOP_KEYWORDS.map((kw) => normalizarTexto(kw)).filter(Boolean))
).map((kwNorm) => new RegExp(`\\b${kwNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));

export function esDestinoTop(nombreDestino) {
  if (!nombreDestino) return false;
  const textoNorm = normalizarTexto(nombreDestino);
  // Límite de palabra estricto (evita falsos positivos parciales dentro de otras palabras)
  return TOP_REGEXES.some((regex) => regex.test(textoNorm));
}
