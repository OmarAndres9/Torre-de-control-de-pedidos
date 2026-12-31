/**
 * Helpers para agrupar alertas globales de cambios por pedido (una alerta por pedido)
 * sin exponer en el listado global el detalle completo campo a campo.
 */

export function extraerCamposDeCambio(item) {
  if (!item || typeof item !== 'object') return [];

  const vistos = new Set();
  const resultado = [];
  const pushUnique = (val) => {
    const clean = typeof val === 'string' ? val.trim() : '';
    if (clean && !vistos.has(clean)) {
      vistos.add(clean);
      resultado.push(clean);
    }
  };

  if (Array.isArray(item.campos_afectados) && item.campos_afectados.length > 0) {
    for (const campo of item.campos_afectados) {
      pushUnique(campo);
    }
    return resultado;
  }

  if (item.cambios && typeof item.cambios === 'object' && !Array.isArray(item.cambios)) {
    const entries = Object.entries(item.cambios);
    if (entries.length > 0) {
      for (const [key, info] of entries) {
        const label = info && typeof info === 'object' && typeof info.label === 'string'
          ? info.label
          : key;
        pushUnique(label);
      }
      return resultado;
    }
  }

  const resumen = typeof item.resumen === 'string' ? item.resumen : '';
  if (resumen) {
    for (const seg of resumen.split(' | ')) {
      const colonIdx = seg.indexOf(':');
      if (colonIdx !== -1 && (seg.includes('→') || seg.includes('->'))) {
        const prefix = seg.slice(0, colonIdx).trim();
        if (prefix.length >= 1 && prefix.length <= 60) {
          pushUnique(prefix);
        }
      }
    }
  }

  return resultado;
}

export function construirAlertaResumenPedido(item) {
  const campos = extraerCamposDeCambio(item);
  const totalEventos = Number(item?.total_eventos) > 0 ? Number(item.total_eventos) : 1;

  if (item?.tipo_evento === 'SOLICITUD_CORRECCION' && totalEventos === 1) {
    if (campos.length > 0) {
      return `Solicitud de corrección · ${campos[0]}`;
    }
    return 'Solicitud de corrección registrada · Abre la ficha para ver el detalle';
  }

  const n = campos.length;
  if (n === 1) {
    return `Alerta de cambio · 1 campo modificado (${campos[0]})`;
  }
  if (n >= 2 && n <= 3) {
    return `Alerta de cambio · ${n} campos modificados (${campos.join(', ')})`;
  }
  if (n > 3) {
    return `Alerta de cambio · ${n} campos modificados (${campos.slice(0, 3).join(', ')} y ${n - 3} más)`;
  }
  return 'Alerta de cambio · Abre la ficha para ver todo lo que cambió';
}

export function agruparAlertasCambiosPorPedido(items) {
  if (!Array.isArray(items)) return [];

  const grouped = new Map();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const pedId = String(item.pedido ?? '').trim();
    if (!pedId) continue;

    const itemEventos = Number(item.total_eventos) > 0 ? Number(item.total_eventos) : 1;
    const camposEv = extraerCamposDeCambio(item);

    if (!grouped.has(pedId)) {
      grouped.set(pedId, {
        ...item,
        pedido: pedId,
        total_eventos: itemEventos,
        campos_afectados: [...camposEv],
        tiene_solicitud_correccion:
          Boolean(item.tiene_solicitud_correccion) || item.tipo_evento === 'SOLICITUD_CORRECCION',
        _merged: false,
      });
    } else {
      const entry = grouped.get(pedId);
      entry.total_eventos += itemEventos;
      for (const lbl of camposEv) {
        if (!entry.campos_afectados.includes(lbl)) {
          entry.campos_afectados.push(lbl);
        }
      }
      if (item.tipo_evento === 'SOLICITUD_CORRECCION' || item.tiene_solicitud_correccion) {
        entry.tiene_solicitud_correccion = true;
      }
      entry._merged = true;
    }
  }

  const result = [];
  for (const entry of grouped.values()) {
    const merged = entry._merged;
    delete entry._merged;
    entry.total_campos = entry.campos_afectados.length;
    if (
      !merged &&
      typeof entry.alerta_resumen === 'string' &&
      entry.alerta_resumen.trim()
    ) {
      entry.alerta_resumen = entry.alerta_resumen.trim();
    } else {
      entry.alerta_resumen = construirAlertaResumenPedido(entry);
    }
    result.push(entry);
  }

  return result;
}

const MS_HORA = 3600 * 1000;
const MS_14_DIAS = 14 * 24 * MS_HORA;

export function parseTimestampMs(iso) {
  if (iso === null || iso === undefined || iso === '') return null;
  if (typeof iso === 'number') {
    return Number.isFinite(iso) ? iso : null;
  }
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : null;
}

export function esCambioNoLeido(
  item,
  estadoVisto = null,
  ahoraMs = Date.now(),
  ventanaInicialHoras = 24,
  maxEdadActivaHoras = 48
) {
  const itemMs = parseTimestampMs(item?.creado_en);
  if (itemMs === null) return false;

  if (maxEdadActivaHoras > 0 && (ahoraMs - itemMs) > maxEdadActivaHoras * MS_HORA) {
    return false;
  }

  const pedId = String(item?.pedido ?? '').trim();
  const seenByPedido =
    estadoVisto?.seenByPedido && typeof estadoVisto.seenByPedido === 'object'
      ? estadoVisto.seenByPedido
      : {};
  const lastSeenAt =
    typeof estadoVisto?.lastSeenAt === 'number' && Number.isFinite(estadoVisto.lastSeenAt)
      ? estadoVisto.lastSeenAt
      : null;

  if (pedId && typeof seenByPedido[pedId] === 'number' && seenByPedido[pedId] >= itemMs) {
    return false;
  }

  if (lastSeenAt !== null) {
    return itemMs > lastSeenAt;
  }

  const cutoffMs = ahoraMs - ventanaInicialHoras * MS_HORA;
  return itemMs >= cutoffMs;
}

export function clasificarCambiosPorEstado(
  items,
  estadoVisto = null,
  ahoraMs = Date.now(),
  ventanaInicialHoras = 24,
  maxEdadActivaHoras = 48
) {
  const list = Array.isArray(items) ? items : [];
  const cutoff24h = ahoraMs - 24 * MS_HORA;

  const todos = [];
  const noLeidos = [];
  const ultimas24h = [];
  const mapaNoLeidosPorPedido = {};
  const mapaModificadosPorPedido = {};

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const noLeido = esCambioNoLeido(item, estadoVisto, ahoraMs, ventanaInicialHoras, maxEdadActivaHoras);
    const annotated = { ...item, es_no_leido: noLeido };
    todos.push(annotated);

    const pedId = String(item.pedido ?? '').trim();
    if (pedId && !mapaModificadosPorPedido[pedId]) {
      mapaModificadosPorPedido[pedId] = {
        total_cambios: Number(item.total_eventos) > 0 ? Number(item.total_eventos) : 1,
        ultimo_cambio_en: item.creado_en || null,
        ultimo_resumen: item.alerta_resumen || item.resumen || '',
        tiene_solicitud_correccion: Boolean(item.tiene_solicitud_correccion),
      };
    }

    if (noLeido) {
      noLeidos.push(annotated);
      if (pedId && !mapaNoLeidosPorPedido[pedId]) {
        mapaNoLeidosPorPedido[pedId] = annotated;
      }
    }

    const itemMs = parseTimestampMs(item.creado_en);
    if (itemMs !== null && itemMs >= cutoff24h) {
      ultimas24h.push(annotated);
    }
  }

  return {
    todos,
    noLeidos,
    ultimas24h,
    mapaNoLeidosPorPedido,
    mapaModificadosPorPedido,
  };
}

export function marcarPedidoComoVisto(
  estadoVisto,
  pedido,
  itemCreadoEn = null,
  ahoraMs = Date.now()
) {
  const lastSeenAt =
    typeof estadoVisto?.lastSeenAt === 'number' && Number.isFinite(estadoVisto.lastSeenAt)
      ? estadoVisto.lastSeenAt
      : null;
  const prevMap =
    estadoVisto?.seenByPedido && typeof estadoVisto.seenByPedido === 'object'
      ? estadoVisto.seenByPedido
      : {};

  const limitePoda = ahoraMs - MS_14_DIAS;
  const seenByPedido = {};
  for (const [k, ts] of Object.entries(prevMap)) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts >= limitePoda) {
      seenByPedido[k] = ts;
    }
  }

  const pedId = String(pedido ?? '').trim();
  if (pedId) {
    const itemMs = parseTimestampMs(itemCreadoEn);
    const prevTs = typeof seenByPedido[pedId] === 'number' ? seenByPedido[pedId] : 0;
    seenByPedido[pedId] = Math.max(prevTs, itemMs ?? ahoraMs);
  }

  return { lastSeenAt, seenByPedido };
}

export function marcarTodosComoVistos(estadoVisto, items = [], ahoraMs = Date.now()) {
  let maxItemMs = 0;
  if (Array.isArray(items)) {
    for (const item of items) {
      const ms = parseTimestampMs(item?.creado_en);
      if (ms !== null && ms > maxItemMs) {
        maxItemMs = ms;
      }
    }
  }
  const prevLast =
    typeof estadoVisto?.lastSeenAt === 'number' && Number.isFinite(estadoVisto.lastSeenAt)
      ? estadoVisto.lastSeenAt
      : 0;

  return {
    lastSeenAt: Math.max(ahoraMs, maxItemMs, prevLast),
    seenByPedido: {},
  };
}

export function formatearTiempoRelativoCambio(iso, ahoraMs = Date.now()) {
  const ms = parseTimestampMs(iso);
  if (ms === null) return '';
  const diffMin = Math.floor((ahoraMs - ms) / 60000);
  if (diffMin < 1) return 'ahora';
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffHoras = Math.floor(diffMin / 60);
  if (diffHoras < 24) return `hace ${diffHoras} h`;
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}
