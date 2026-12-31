import { formatearVentanaHoraria } from './formatoOperativo.js';

/**
 * Motor operativo de horarios de Carga y Descarga + Alertas escalonadas:
 * - Pre-alerta preventiva: 30 minutos ANTES de que venza la hora (-30m a -1m)
 * - Alerta #1: apenas se venció (0m a +14m)
 * - Alerta #2: a los +15 min (+15m a +29m)
 * - Alerta #3: a los +30 min (+30m a +44m)
 * - Alerta #N: cada 15 minutos sucesivos
 */

export const PRE_ALERTA_MINUTOS = 30;
export const INTERVALO_ALERTA_MINUTOS = 15;

export function obtenerHoraActualMadrid(ahoraDate = null) {
  const ref = ahoraDate instanceof Date ? ahoraDate : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Madrid',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(ref);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    const fechaISO = `${get('year')}-${get('month')}-${get('day')}`;
    const hora = parseInt(get('hour'), 10) % 24;
    const minuto = parseInt(get('minute'), 10);
    return {
      fechaISO,
      hora,
      minuto,
      minutosDelDia: hora * 60 + minuto,
      horaTexto: `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}`,
    };
  } catch {
    const fechaISO = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, '0')}-${String(ref.getDate()).padStart(2, '0')}`;
    const hora = ref.getHours();
    const minuto = ref.getMinutes();
    return {
      fechaISO,
      hora,
      minuto,
      minutosDelDia: hora * 60 + minuto,
      horaTexto: `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}`,
    };
  }
}

export function extraerMinutosDeTexto(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const limpio = formatearVentanaHoraria(raw, '');
  const matches = [...limpio.matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
  if (!matches.length) return null;
  const vals = matches
    .map((m) => {
      const h = parseInt(m[1], 10);
      const min = parseInt(m[2], 10);
      if (h < 0 || h > 23 || min < 0 || min > 59) return null;
      return h * 60 + min;
    })
    .filter((v) => v !== null);
  if (!vals.length) return null;
  const inicio = Math.min(...vals);
  const fin = Math.max(...vals);
  const esVentanaAbierta = vals.length >= 2 && inicio <= 5 && fin >= 23 * 60 + 50;
  return {
    inicio,
    fin,
    esVentana: vals.length >= 2 && fin > inicio,
    esVentanaAbierta,
    texto: limpio,
  };
}

export function extraerHorarioCarga(pedido) {
  if (!pedido) return null;
  const fuentes = [
    pedido.hora_carga_drive,
    pedido.hora_carga,
    pedido.ventana_carga_texto,
    pedido.periodo_carga,
    pedido.periodo_carga_tms,
    // Solo usar fecha_carga_tms si trae hora explícita distinta de 00:00
    typeof pedido.fecha_carga_tms === 'string' && /\b(?!00:00)\d{1,2}:\d{2}\b/.test(pedido.fecha_carga_tms)
      ? pedido.fecha_carga_tms
      : null,
  ].filter(Boolean);

  for (const f of fuentes) {
    const parsed = extraerMinutosDeTexto(String(f));
    if (parsed && !parsed.esVentanaAbierta) return parsed;
  }
  return null;
}

export function extraerHorarioDescarga(pedido) {
  if (!pedido) return null;
  const fuentes = [
    pedido.hora_entrega_drive,
    pedido.hora_drive,
    pedido.ventana_descarga_texto,
    pedido.ventana_descarga_inicio && pedido.ventana_descarga_fin
      ? `${pedido.ventana_descarga_inicio} - ${pedido.ventana_descarga_fin}`
      : null,
    pedido.periodo_descarga,
    pedido.periodo_descarga_tms,
  ].filter(Boolean);

  let abiertaFallback = null;
  for (const f of fuentes) {
    const parsed = extraerMinutosDeTexto(String(f));
    if (!parsed) continue;
    if (!parsed.esVentanaAbierta) return parsed;
    if (!abiertaFallback) abiertaFallback = parsed;
  }
  return abiertaFallback;
}

export function normalizarHoraManualInput(rawInput) {
  const s = String(rawInput || '').trim();
  if (!s) return null;

  // Estilo Excel: "-18:30" o "-18" -> buscar horarios que TERMINAN en esa hora (ej. 17:30 - 18:30)
  const endOnlyMatch = s.match(/^[-–]\s*(\d{1,2})(?::(\d{1,2}))?$/);
  if (endOnlyMatch) {
    const h = parseInt(endOnlyMatch[1], 10);
    const minRaw = endOnlyMatch[2];
    const hasFullMin = minRaw !== undefined && minRaw.length === 2;
    const m = hasFullMin ? parseInt(minRaw, 10) : 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return {
        modo: 'FIN',
        minutos: h * 60 + m,
        exactMin: hasFullMin,
        fragmento: `-${String(h).padStart(2, '0')}:${minRaw || ''}`,
        fragmentoSinCero: `-${h}:${minRaw || ''}`,
      };
    }
  }

  // Estilo Excel: "17:30-" o "17-" -> buscar horarios que EMPIEZAN en esa hora (ej. 17:30 - 18:30)
  const startOnlyMatch = s.match(/^(\d{1,2})(?::(\d{1,2}))?\s*[-–]$/);
  if (startOnlyMatch) {
    const h = parseInt(startOnlyMatch[1], 10);
    const minRaw = startOnlyMatch[2];
    const hasFullMin = minRaw !== undefined && minRaw.length === 2;
    const m = hasFullMin ? parseInt(minRaw, 10) : 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return {
        modo: 'INICIO',
        minutos: h * 60 + m,
        exactMin: hasFullMin,
        fragmento: `${String(h).padStart(2, '0')}:${minRaw || ''}-`,
        fragmentoSinCero: `${h}:${minRaw || ''}-`,
      };
    }
  }

  // Rango manual: "17:30 - 18:30" o "17-18"
  const rangeMatch = s.match(/^(\d{1,2})(?::(\d{2}))?\s*[-–aA]\s*(\d{1,2})(?::(\d{2}))?$/);
  if (rangeMatch) {
    const h1 = parseInt(rangeMatch[1], 10);
    const m1 = parseInt(rangeMatch[2] || '0', 10);
    const h2 = parseInt(rangeMatch[3], 10);
    const m2 = parseInt(rangeMatch[4] || '0', 10);
    if (h1 >= 0 && h1 <= 23 && m1 >= 0 && m1 <= 59 && h2 >= 0 && h2 <= 23 && m2 >= 0 && m2 <= 59) {
      return { modo: 'RANGO', desde: h1 * 60 + m1, hasta: h2 * 60 + m2 };
    }
  }

  // Hora puntual manual: "18:30" o "18:00" o "18"
  const singleMatch = s.match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (singleMatch) {
    const h = parseInt(singleMatch[1], 10);
    const m = parseInt(singleMatch[2] || '0', 10);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      const target = h * 60 + m;
      return {
        modo: 'EXACTA',
        desde: target,
        hasta: target,
        fragmento: singleMatch[2] ? `${String(h).padStart(2, '0')}:${singleMatch[2]}` : `${String(h).padStart(2, '0')}:`,
      };
    }
  }

  // Cualquier otro fragmento parcial estilo Excel (ej. "18:", "-18:", "17:30-18")
  const compact = s.replace(/\s+/g, '').replace(/–/g, '-');
  if (/\d/.test(compact)) {
    return { modo: 'TEXTO', fragmento: compact };
  }
  return null;
}

function normalizarTextoHorarioCompacto(texto) {
  return String(texto || '')
    .replace(/\s*[-–]\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function rangoCoincideConTarget(rango, target) {
  if (!rango || !target) return false;
  if (rango.esVentanaAbierta) return false;
  const compact = normalizarTextoHorarioCompacto(rango.texto);

  if (target.modo === 'FIN') {
    if (compact.includes(target.fragmento) || compact.includes(target.fragmentoSinCero)) return true;
    if (!rango.esVentana) return false;
    return target.exactMin
      ? rango.fin === target.minutos
      : Math.floor(rango.fin / 60) === Math.floor(target.minutos / 60);
  }

  if (target.modo === 'INICIO') {
    if (compact.includes(target.fragmento) || compact.includes(target.fragmentoSinCero)) return true;
    return target.exactMin
      ? rango.inicio === target.minutos
      : Math.floor(rango.inicio / 60) === Math.floor(target.minutos / 60);
  }

  if (target.modo === 'TEXTO') {
    return compact.toLowerCase().includes(target.fragmento.toLowerCase());
  }

  if (target.modo === 'EXACTA') {
    if (target.fragmento && compact.includes(target.fragmento)) return true;
    if (rango.esVentana) {
      return target.desde >= rango.inicio && target.desde <= rango.fin;
    }
    return Math.abs(rango.inicio - target.desde) <= 15;
  }

  // RANGO manual [desde, hasta]: solapamiento de intervalos
  if (target.hasta >= target.desde) {
    return rango.inicio <= target.hasta && rango.fin >= target.desde;
  }
  return (rango.inicio >= target.desde || rango.fin >= target.desde) ||
         (rango.inicio <= target.hasta || rango.fin <= target.hasta);
}

/**
 * Filtra un pedido por horario manual (ej. "18:00" o "17:30 - 18:30") según tipoHito ('DESCARGA' | 'CARGA' | 'AMBAS').
 */
export function coincideHorarioManual(pedido, horaManualStr, tipoHito = 'DESCARGA') {
  const target = normalizarHoraManualInput(horaManualStr);
  if (!target) return true;
  const hCarga = extraerHorarioCarga(pedido);
  const hDescarga = extraerHorarioDescarga(pedido);
  const okCarga = rangoCoincideConTarget(hCarga, target);
  const okDescarga = rangoCoincideConTarget(hDescarga, target);
  if (tipoHito === 'CARGA') return okCarga;
  if (tipoHito === 'DESCARGA') return okDescarga;
  return okCarga || okDescarga;
}

export function esPedidoYaCargado(pedido) {
  if (!pedido) return false;
  if (pedido.carga_confirmada_top) return true;
  const textoEstados = [
    pedido.estado,
    pedido.estado_pedido,
    pedido.estado_transporte,
    pedido.estado_event_management,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(cargad|en ruta|en tr[aá]nsito|en destino|llegad|muelle|descarg|finaliz|cerrad|completad|entregad)/.test(textoEstados);
}

export function esPedidoYaDescargadoOCerrado(pedido) {
  if (!pedido) return false;
  const estAlb = String(pedido.estado_albaran || '').toLowerCase();
  if (
    pedido.tiene_albaran ||
    pedido.albaran_documento_url ||
    pedido.foto_albaran ||
    ['recibido', 'validado', 'aprobado'].includes(estAlb)
  ) {
    return true;
  }
  const textoEstados = [
    pedido.estado,
    pedido.estado_pedido,
    pedido.estado_transporte,
    pedido.estado_event_management,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(descargad|fin de descarga|finaliz|cerrad|completad|entregad)/.test(textoEstados);
}

function formatearMinutosAHora(min) {
  const safe = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function extraerFechaSoloISO(val) {
  if (!val) return '';
  const m = String(val).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

/**
 * Evalúa si el pedido tiene una Pre-alerta (-30 min) o Alerta vencida (#1 en 0m, #2 en +15m, #3 en +30m...)
 * enfocada en CARGA y DESCARGA.
 */
export function evaluarAlertaHorariaPedido(pedido, ahoraDate = null, fechaHoyOverride = null) {
  const sinAlerta = {
    tieneAlerta: false,
    hito: null,
    esPreventiva: false,
    numeroAlerta: 0,
    totalAlertasEmitidas: 0,
    minutosVencidos: 0,
    minutosRestantes: 0,
    horaObjetivoStr: '',
    etiquetaNivel: '',
    resumen: '',
    mensajeSugeridoWhatsApp: '',
    mensajeSolicitarAlbaran: '',
  };

  if (!pedido || esPedidoYaDescargadoOCerrado(pedido)) return sinAlerta;

  const ahora = obtenerHoraActualMadrid(ahoraDate);
  const fechaHoy = fechaHoyOverride || ahora.fechaISO;

  const fechaDescarga =
    extraerFechaSoloISO(pedido.fecha_descarga_tms) ||
    extraerFechaSoloISO(pedido.fecha_entrega_drive) ||
    extraerFechaSoloISO(pedido.fecha_descarga) ||
    extraerFechaSoloISO(pedido.fecha_base);
  const fechaCarga =
    extraerFechaSoloISO(pedido.fecha_carga_tms) ||
    extraerFechaSoloISO(pedido.fecha_carga_drive) ||
    extraerFechaSoloISO(pedido.fecha_carga) ||
    fechaDescarga;

  const hCarga = extraerHorarioCarga(pedido);
  const hDescarga = extraerHorarioDescarga(pedido);

  const evaluarHito = (hito, horario, fechaHito) => {
    if (!horario || horario.esVentanaAbierta) return null;
    if (fechaHito && fechaHito > fechaHoy) return null;

    // Si la fecha del hito es de un día anterior (atrasado de ayer), ya está vencido
    let deltaMin;
    const limiteMin = horario.esVentana ? horario.fin : horario.inicio;
    if (fechaHito && fechaHito < fechaHoy) {
      deltaMin = (1440 - limiteMin) + ahora.minutosDelDia;
    } else {
      deltaMin = ahora.minutosDelDia - limiteMin;
    }

    if (deltaMin < -PRE_ALERTA_MINUTOS) return null;

    const esPreventiva = deltaMin < 0;
    const minutosRestantes = esPreventiva ? Math.abs(deltaMin) : 0;
    const minutosVencidos = esPreventiva ? 0 : deltaMin;
    const numeroAlerta = esPreventiva ? 0 : Math.floor(minutosVencidos / INTERVALO_ALERTA_MINUTOS) + 1;
    const horaObjetivoStr = horario.texto || formatearMinutosAHora(limiteMin);
    const destino = pedido.nombre_destino || pedido.lugar_destino || 'destino';
    const origen = pedido.lugar_origen || pedido.cargador || 'origen';
    const pedId = pedido.pedido || 'S/N';

    const etiquetaNivel = esPreventiva
      ? `Pre-alerta (-${minutosRestantes} min)`
      : `Alerta #${numeroAlerta} (+${minutosVencidos} min)`;

    const resumen = esPreventiva
      ? hito === 'CARGA'
        ? `Quedan ${minutosRestantes} min para la hora de carga (${horaObjetivoStr}) en ${origen}. Validar preventivamente.`
        : `Quedan ${minutosRestantes} min para la hora de descarga (${horaObjetivoStr}) en ${destino}. Validar preventivamente.`
      : hito === 'CARGA'
        ? `Pasó la hora de carga (${horaObjetivoStr}) hace ${minutosVencidos} min sin confirmación. Validar en TMS o contactar al conductor.`
        : `Pasó la hora de descarga (${horaObjetivoStr}) hace ${minutosVencidos} min sin cierre. Validar en TMS o contactar al conductor.`;

    const mensajeSugeridoWhatsApp = hito === 'CARGA'
      ? esPreventiva
        ? `Hola, te contactamos de OrderFlow Tráfico por el pedido #${pedId}. Tu hora de carga en ${origen} es a las ${horaObjetivoStr}. ¿Ya estás posicionado o cómo vas con la carga?`
        : `Hola, te contactamos de OrderFlow Tráfico por el pedido #${pedId}. Vemos que tu hora de carga (${horaObjetivoStr}) en ${origen} ya ha pasado. ¿Ya cargaste o tienes alguna demora en muelle?`
      : esPreventiva
        ? `Hola, te contactamos de OrderFlow Tráfico por el pedido #${pedId}. Tu cita de descarga en ${destino} es a las ${horaObjetivoStr}. ¿Llegas en hora o prevés algún retraso?`
        : `Hola, te contactamos de OrderFlow Tráfico por el pedido #${pedId}. Tu hora de descarga (${horaObjetivoStr}) en ${destino} ya pasó. ¿Cómo va la descarga? Si ya terminaste, por favor envíanos la foto del albarán sellado.`;

    const mensajeSolicitarAlbaran = `Hola, vemos que el pedido #${pedId} en ${destino} ya figura descargado. Por favor envíanos por aquí la foto nítida del albarán sellado para cerrar el viaje. ¡Muchas gracias!`;

    return {
      tieneAlerta: true,
      hito,
      esPreventiva,
      numeroAlerta,
      totalAlertasEmitidas: esPreventiva ? 0 : numeroAlerta,
      minutosVencidos,
      minutosRestantes,
      horaObjetivoStr,
      etiquetaNivel,
      resumen,
      mensajeSugeridoWhatsApp,
      mensajeSolicitarAlbaran,
    };
  };

  // Prioridad 1: Si aún NO ha cargado y tiene horario de carga vencido o a ≤30 min
  if (!esPedidoYaCargado(pedido) && hCarga) {
    const alertaCarga = evaluarHito('CARGA', hCarga, fechaCarga);
    if (alertaCarga) return alertaCarga;
  }

  // Prioridad 2: Vigilancia de Descarga (a ≤30 min de vencer o ya vencida cada 15 min)
  if (hDescarga && !hDescarga.esVentanaAbierta) {
    const alertaDescarga = evaluarHito('DESCARGA', hDescarga, fechaDescarga);
    if (alertaDescarga) return alertaDescarga;
  }

  return sinAlerta;
}
