// ==============================================================================
// HELPER DE RESALTADO DE CAMBIOS EN LA FICHA DETALLADA DEL PEDIDO
// Mapea la respuesta de /api/pedidos/{pedido}/cambios (por_campo) a los bloques
// visuales de la ficha para mostrar resaltador + badge "CAMBIÓ" y valor anterior.
// ==============================================================================

/**
 * Construye un diccionario normalizado { campoLower: { campo, label, total, anterior, actual, desde, origen } }
 * a partir de la respuesta de /api/pedidos/:pedido/cambios.
 */
export function indexarCambiosPorCampo(cambiosData) {
  const mapa = {};
  const porCampo = Array.isArray(cambiosData?.por_campo) ? cambiosData.por_campo : [];

  for (const grupo of porCampo) {
    const campoKey = String(grupo?.campo || '').trim().toLowerCase();
    if (!campoKey) continue;

    const periodos = Array.isArray(grupo.periodos) ? grupo.periodos : [];
    const actual = periodos.find((p) => p?.es_actual) || periodos[periodos.length - 1] || null;
    const previos = periodos.filter((p) => p !== actual);
    const anterior = previos.length > 0 ? previos[previos.length - 1] : null;

    mapa[campoKey] = {
      campo: grupo.campo,
      label: grupo.label || grupo.campo,
      total: Number(grupo.total_cambios || Math.max(1, periodos.length - 1)),
      anterior: anterior?.valor ?? null,
      actual: actual?.valor ?? null,
      desde: actual?.desde ?? null,
      origen: actual?.origen_label && actual.origen_label !== 'Registro previo' ? actual.origen_label : null,
    };
  }

  return mapa;
}

/**
 * Busca cambios recientes para un conjunto de claves de campo (ej. ['ajeno', 'remolque', 'matricula']).
 * Devuelve { changed: boolean, items: Array, summaryTooltip: string, previewText: string }.
 */
export function resolverCambiosDeBloque(cambiosMapa, campos = []) {
  if (!cambiosMapa || typeof cambiosMapa !== 'object' || !Array.isArray(campos) || campos.length === 0) {
    return { changed: false, items: [], summaryTooltip: '', previewText: '' };
  }

  const items = [];
  const seen = new Set();

  for (const rawCampo of campos) {
    const key = String(rawCampo || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    const info = cambiosMapa[key];
    if (info) {
      seen.add(key);
      items.push(info);
    }
  }

  if (items.length === 0) {
    return { changed: false, items: [], summaryTooltip: '', previewText: '' };
  }

  const summaryTooltip = items
    .map((it) => {
      const diff = it.anterior
        ? `${it.label}: "${it.anterior}" → "${it.actual || '—'}"`
        : `${it.label}: actualizado a "${it.actual || '—'}"`;
      return it.origen ? `${diff} (${it.origen})` : diff;
    })
    .join(' · ');

  const first = items[0];
  const previewText = first.anterior
    ? `${items.length > 1 ? `${first.label}: ` : ''}Antes: ${first.anterior}`
    : `${first.label} actualizado`;

  return {
    changed: true,
    items,
    summaryTooltip,
    previewText,
  };
}
