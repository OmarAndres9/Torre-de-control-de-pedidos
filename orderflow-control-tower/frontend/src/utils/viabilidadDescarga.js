// ==============================================================================
// MOTOR DE VIABILIDAD HORARIA Y CRONÓMETRO DE VENTANA DE DESCARGA (ORDERFLOW CONTROL TOWER)
// Cruce en tiempo real:
// 1. Fecha y Horario de Ventana de Descarga pactada (TMS / Drive)
// 2. Estado de Recogida / Cargue del Vehículo (Planta vs En Ruta vs En Muelle)
// 3. Duración de Ruta estimada en camión pesado 40t (geo.js / etaTruck.js)
// 4. Momento Actual vs Plazo de Entrega (Detección de Fecha Vencida, Inviabilidad y Retraso)
// ==============================================================================

import { 
  getCoordinatesForOrigen, 
  getCoordinatesForPedido, 
  calculateDistanceKm, 
  calculateEstimatedTravel 
} from './geo.js';
import { resolverFechaOperativa, normalizarAFechaISO } from './fechas.js';
import { obtenerHoraActualEspana, haCargadoPedido } from './contrasteTurnos.js';
import { dividirVentanasHorarias } from './formatoOperativo.js';

/**
 * Parsea una cadena de hora o ventana ("08:00 - 14:00", "06:45", "15:30", etc.)
 * y devuelve los minutos desde las 00:00 del día.
 */
export function parsearMinutosDia(horaStr) {
  if (!horaStr || typeof horaStr !== 'string') return null;
  const match = horaStr.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
}

/**
 * Extrae hora de inicio y fin de una ventana de descarga.
 * Formatos habituales: "08:00 - 14:00", "06:45 - 15:30", "14:00", "00:00 - 23:59"
 * Soporta multiparadas delimitadas por barra ("08:00 - 10:00 / 14:00 - 16:00") si se especifica paradaNum.
 */
export function extraerLimitesVentana(ventanaTexto, paradaNum = null) {
  if (!ventanaTexto || typeof ventanaTexto !== 'string') {
    return { minutosInicio: 0, minutosFin: 23 * 60 + 59, esDiaCompleto: true, textoLimpio: '00:00 - 23:59' };
  }

  const segmentos = dividirVentanasHorarias(ventanaTexto);
  let textoAUsar = segmentos.length > 0 ? segmentos[0] : ventanaTexto;
  if (segmentos.length > 1 && paradaNum) {
    const pIdx = Math.max(0, Math.min(segmentos.length - 1, (parseInt(paradaNum, 10) || 1) - 1));
    if (segmentos[pIdx]) {
      textoAUsar = segmentos[pIdx];
    }
  } else if (segmentos.length === 1) {
    textoAUsar = segmentos[0];
  }

  const matches = [...textoAUsar.matchAll(/(\d{1,2}):(\d{2})/g)];
  if (matches.length === 0) {
    return { minutosInicio: 0, minutosFin: 23 * 60 + 59, esDiaCompleto: true, textoLimpio: textoAUsar || ventanaTexto };
  }

  const minutosInicio = parseInt(matches[0][1], 10) * 60 + parseInt(matches[0][2], 10);
  const minutosFin = matches.length > 1 
    ? parseInt(matches[matches.length - 1][1], 10) * 60 + parseInt(matches[matches.length - 1][2], 10)
    : minutosInicio; // Cita fija puntual (ej: "10:00 - 10:00" o "10:00")

  const esDiaCompleto = (minutosInicio <= 60 && minutosFin >= 23 * 60);

  return {
    minutosInicio,
    minutosFin,
    esDiaCompleto,
    textoLimpio: textoAUsar.trim()
  };
}

/**
 * Formatea minutos en horas y minutos legibles (ej: 135 -> "2h 15m", 45 -> "45m")
 */
export function formatearMinutos(minutos) {
  const abs = Math.abs(minutos);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

/**
 * Resuelve la fecha y hora exacta del límite de la ventana de descarga
 * utilizando como reloj maestro la hora oficial de España (Europe/Madrid).
 */
export function resolverFechaFinVentana(pedido, ventana, ahoraRef = new Date()) {
  const infoEspana = obtenerHoraActualEspana(ahoraRef);
  const fechaHoyStr = infoEspana.fechaYYYYMMDD; // YYYY-MM-DD oficial en España
  const minutosDiaHoy = infoEspana.minutosDia;  // Minutos transcurridos hoy en España

  const fechaStr = (
    normalizarAFechaISO(pedido?.fecha_descarga_tms) ||
    normalizarAFechaISO(pedido?.fecha_entrega_drive) ||
    normalizarAFechaISO(pedido?.fecha_descarga) ||
    (typeof resolverFechaOperativa === 'function' ? resolverFechaOperativa(pedido, 'descarga') : '') ||
    ''
  );

  let anio = parseInt(fechaHoyStr.slice(0, 4), 10);
  let mes = parseInt(fechaHoyStr.slice(5, 7), 10);
  let dia = parseInt(fechaHoyStr.slice(8, 10), 10);
  let tieneFechaExplicita = false;

  if (fechaStr && /^\d{4}-\d{2}-\d{2}$/.test(fechaStr)) {
    const partes = fechaStr.split('-').map(Number);
    anio = partes[0];
    mes = partes[1];
    dia = partes[2];
    tieneFechaExplicita = true;
  }

  const objStr = `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const esMismoDia = (fechaHoyStr === objStr);
  const esDiaPasado = (objStr < fechaHoyStr);
  const esDiaFuturo = (objStr > fechaHoyStr);

  // Diferencia de días de calendario con respecto a hoy en España
  const hoyMid = new Date(fechaHoyStr).getTime();
  const objMid = new Date(objStr).getTime();
  const diasDiferencia = Math.round((objMid - hoyMid) / (1000 * 60 * 60 * 24));

  // Minutos de cierre de la ventana
  let minutosCierre = ventana.minutosFin;
  // Si la ventana cruza la medianoche (ej: 22:00 a 06:00), el cierre es al día siguiente
  if (ventana.minutosFin < ventana.minutosInicio) {
    minutosCierre += 1440;
  }

  // Minutos restantes: diferencia de días en minutos + diferencia horaria de la jornada
  const minutosRestantes = (diasDiferencia * 1440) + (minutosCierre - minutosDiaHoy);

  return {
    minutosRestantes,
    tieneFechaExplicita,
    fechaStr: objStr,
    dia,
    mes,
    anio,
    esMismoDia,
    esDiaPasado,
    esDiaFuturo,
    diasDiferencia
  };
}

/**
 * Formatea el desfase o tiempo transcurrido cuando una ventana o fecha ya venció.
 */
export function formatearDemoraOFecha(minutosDemora, infoFecha) {
  const abs = Math.abs(minutosDemora);
  const dias = Math.floor(abs / (24 * 60));
  const horas = Math.floor((abs % (24 * 60)) / 60);
  const mins = abs % 60;

  if (infoFecha?.esDiaPasado || dias >= 1) {
    const fCorta = `${String(infoFecha?.dia || '').padStart(2, '0')}/${String(infoFecha?.mes || '').padStart(2, '0')}`;
    const diasAtras = Math.max(1, Math.abs(infoFecha?.diasDiferencia || dias));
    if (diasAtras === 1) {
      return `Cita era ayer (${fCorta}) • +${horas > 0 ? `${horas}h ` : ''}${mins}m`;
    }
    return `Cita era el ${fCorta} (hace ${diasAtras}d)`;
  }

  if (horas > 0 && mins > 0) return `Cerró hace ${horas}h ${mins}m`;
  if (horas > 0) return `Cerró hace ${horas}h`;
  return `Cerró hace ${mins}m`;
}

/**
 * Evalúa exhaustivamente la viabilidad horaria y el estado del cronómetro de un pedido
 * teniendo en cuenta FECHA + HORA en tiempo real.
 * 
 * @param {Object} pedido - Objeto del pedido con sus datos de ruta, horarios y estados.
 * @param {Date} [ahora=new Date()] - Momento actual para cálculos en tiempo real.
 * @returns {Object} Diagnóstico estructurado para la celda de la tabla.
 */
export function evaluarViabilidadDescarga(pedido, ahora = new Date()) {
  if (!pedido) {
    return {
      codigo: 'DESCONOCIDO',
      titulo: 'Sin Datos',
      subtexto: '',
      colorTexto: 'text-slate-400',
      colorBg: 'bg-slate-100 dark:bg-slate-800',
      colorBorde: 'border-slate-300 dark:border-slate-700',
      icono: '⚪',
      esAlertaCritica: false,
      detalle: 'Información de horario no disponible',
      tiempoRutaTexto: '',
      minutosRuta: 0
    };
  }

  // 1. Ventana horaria pactada (con soporte para multiparadas)
  const paradaNum = pedido.parada_numero || pedido.parada || (pedido.referencia && pedido.referencia.includes('Parada') ? (pedido.referencia.match(/Parada\s*(\d+)/i) || [])[1] : null);
  const rawVentana = (
    pedido.periodo_descarga_tms ||
    pedido.hora_entrega_drive ||
    pedido.ventana_descarga_texto ||
    pedido.periodo_descarga ||
    '00:00 - 23:59'
  );
  const ventana = extraerLimitesVentana(rawVentana, paradaNum);

  // 2. Fecha y Límite de la ventana en tiempo real (Hora oficial España)
  const infoFecha = resolverFechaFinVentana(pedido, ventana, ahora);
  const minutosRestantesVentana = infoFecha.minutosRestantes;

  // 3. Cálculo de tiempo y distancia de ruta en carretera (Camión pesado 40t)
  let minutosRuta = 60; // 1 hora por defecto si no se puede geolocalizar
  let tiempoRutaTexto = '1h 00m';
  let distanciaKm = 0;

  try {
    const coordsOrigen = getCoordinatesForOrigen(pedido);
    const coordsDestino = getCoordinatesForPedido(pedido);
    if (coordsOrigen && coordsDestino) {
      const orig = coordsOrigen.coords || coordsOrigen;
      const dest = coordsDestino.coords || coordsDestino;
      distanciaKm = calculateDistanceKm(orig, dest);
      const travel = calculateEstimatedTravel(distanciaKm);
      minutosRuta = travel.minutos || 60;
      tiempoRutaTexto = travel.texto || `${Math.round(minutosRuta / 60)}h`;
    }
  } catch (_) {}

  // 4. Estados de entrega y ciclo de vida del pedido
  const est = (pedido.estado || '').toLowerCase();
  const estPed = (pedido.estado_pedido || '').toLowerCase();
  const estTr = (pedido.estado_transporte || '').toLowerCase();
  const estEM = (pedido.estado_event_management || '').toLowerCase();
  const estAlb = (pedido.estado_albaran || '').toLowerCase();

  const tieneAlbaran = Boolean(pedido.tiene_albaran || pedido.albaran_documento_url || pedido.foto_albaran || ['aprobado', 'validado', 'recibido'].includes(estAlb));
  
  // Detección exhaustiva de descarga física en destino según Event Management (TMS) o switch de guardia
  const esDescargadoEM = estEM.includes('fin de descarga') || 
                         estEM.includes('salida del lugar de descarga') || 
                         estEM.includes('salida de descarga') || 
                         estEM.includes('descarga finalizada') || 
                         estEM.includes('descargado') || 
                         estPed.includes('descargado') || 
                         estTr.includes('descargado') || 
                         pedido.contraste_descarga === 'Descargada';

  const esFinalizado = tieneAlbaran || 
                       est.includes('finaliz') || est.includes('cerrad') || 
                       estPed.includes('finaliz') || estPed.includes('cerrad') || 
                       estTr.includes('finaliz') || estTr.includes('completad') || 
                       estEM.includes('finaliz') || 
                       (esDescargadoEM && tieneAlbaran);

  const esEnMuelle = !esFinalizado && !esDescargadoEM && (
    est.includes('muelle') || est.includes('destino') || est.includes('descargando') || 
    estTr.includes('destino') || estTr.includes('descargando') || 
    estEM.includes('destino') || estEM.includes('descargando') || 
    estEM.includes('llegada al lugar de descarga') || estEM.includes('inicio de descarga') ||
    estEM.includes('llegada a descarga') ||
    Boolean(pedido.hora_llegada_muelle)
  );

  const haRecogido = haCargadoPedido(pedido);

  const esEnRuta = !esFinalizado && !esDescargadoEM && !esEnMuelle && (
    haRecogido || Boolean(pedido.hora_salida_ruta) ||
    est.includes('ruta') || est.includes('transito') || est.includes('tránsito') || est.includes('curso') ||
    estTr.includes('ruta') || estTr.includes('transito') ||
    estPed.includes('transito') || estPed.includes('ruta')
  );

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO A0: DESCARGADO EN DESTINO (REGISTRADO EN EVENT MANAGEMENT PERO SIN ALBARÁN AÚN)
  // ─────────────────────────────────────────────────────────────────────────────
  if (esDescargadoEM && !tieneAlbaran) {
    const subtextoEM = estEM.includes('salida') 
      ? 'Salida de destino en EM' 
      : 'Fin de descarga en EM';
    return {
      codigo: 'DESCARGADO_PENDIENTE_POD',
      titulo: 'Descargado (Falta POD)',
      subtexto: subtextoEM,
      colorTexto: 'text-indigo-800 dark:text-indigo-300',
      colorBg: 'bg-indigo-50 dark:bg-indigo-950/60',
      colorBorde: 'border-indigo-300 dark:border-indigo-800',
      icono: '📦✅',
      esAlertaCritica: false,
      detalle: 'TMS Event Management registró Fin / Salida de descarga en destino. El vehículo ya entregó la mercancía; pendiente recepción de albarán firmado (POD).',
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO A: PEDIDOS YA FINALIZADOS / CON ALBARÁN VALIDADO
  // ─────────────────────────────────────────────────────────────────────────────
  if (esFinalizado) {
    const cumplimiento = (pedido.cumplimiento_horario || '').toLowerCase();
    
    // Si ya tiene dictamen explícito en BD
    if (cumplimiento.includes('fuera de horario') || cumplimiento.includes('fuera de fecha') || cumplimiento.includes('tard') || cumplimiento.includes('retraso')) {
      return {
        codigo: 'DESCARGADO_FUERA_HORARIO',
        titulo: 'Descargó fuera de horario',
        subtexto: pedido.cumplimiento_horario || 'Demora en descarga',
        colorTexto: 'text-amber-700 dark:text-amber-400',
        colorBg: 'bg-amber-50 dark:bg-amber-950/50',
        colorBorde: 'border-amber-300 dark:border-amber-800',
        icono: '⚠️',
        esAlertaCritica: false,
        detalle: 'Entrega finalizada posterior a la fecha/hora pactada.',
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    // Por defecto en finalizados que no tienen registro tardío: cumplió
    return {
      codigo: 'DESCARGADO_EN_HORARIO',
      titulo: 'Descargó dentro de horario',
      subtexto: 'Entrega puntual en ventana',
      colorTexto: 'text-emerald-700 dark:text-emerald-400',
      colorBg: 'bg-emerald-50 dark:bg-emerald-950/50',
      colorBorde: 'border-emerald-300 dark:border-emerald-800',
      icono: '✅',
      esAlertaCritica: false,
      detalle: 'Pedido completado y recepcionado dentro del rango previsto.',
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO B: PEDIDO YA EN MUELLE / DESTINO (DESCARGANDO)
  // ─────────────────────────────────────────────────────────────────────────────
  if (esEnMuelle) {
    if (minutosRestantesVentana < 0) {
      const subtextoMuelle = formatearDemoraOFecha(minutosRestantesVentana, infoFecha);
      return {
        codigo: infoFecha.esDiaPasado ? 'EN_MUELLE_FECHA_SUPERADA' : 'EN_MUELLE_VENTANA_SUPERADA',
        titulo: infoFecha.esDiaPasado ? 'En muelle (Fecha superada)' : 'En muelle (Ventana superada)',
        subtexto: `En destino • ${subtextoMuelle}`,
        colorTexto: 'text-purple-700 dark:text-purple-300',
        colorBg: 'bg-purple-50 dark:bg-purple-950/60',
        colorBorde: 'border-purple-300 dark:border-purple-800',
        icono: '🟣',
        esAlertaCritica: false,
        detalle: `El vehículo se encuentra en instalaciones del cliente; sin riesgo de rechazo en puerta de entrada. (${subtextoMuelle})`,
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    return {
      codigo: 'EN_MUELLE',
      titulo: 'En muelle / Descargando',
      subtexto: 'Vehículo en destino',
      colorTexto: 'text-cyan-700 dark:text-cyan-300',
      colorBg: 'bg-cyan-50 dark:bg-cyan-950/60',
      colorBorde: 'border-cyan-300 dark:border-cyan-800',
      icono: '🟣',
      esAlertaCritica: false,
      detalle: 'Camión ubicado en el muelle de descarga del cliente.',
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO C: LA VENTANA / FECHA YA VENCIÓ (minutosRestantesVentana < 0)
  // Aplica tanto si la fecha era anterior a hoy como si la hora de hoy ya pasó.
  // ─────────────────────────────────────────────────────────────────────────────
  if (minutosRestantesVentana < 0) {
    const subtextoDemora = formatearDemoraOFecha(minutosRestantesVentana, infoFecha);

    // 1. Sigue rodando en carretera habiendo vencido el plazo
    if (esEnRuta) {
      const esFechaPasada = infoFecha.esDiaPasado;
      return {
        codigo: esFechaPasada ? 'EN_RUTA_FECHA_VENCIDA' : 'EN_RUTA_VENTANA_VENCIDA',
        titulo: esFechaPasada ? 'En ruta | Fecha vencida' : 'En ruta | Ventana vencida',
        subtexto: subtextoDemora,
        colorTexto: 'text-rose-700 dark:text-rose-300',
        colorBg: 'bg-rose-100/90 dark:bg-rose-950/80',
        colorBorde: 'border-rose-400 dark:border-rose-800',
        icono: '🚨',
        esAlertaCritica: true,
        detalle: esFechaPasada 
          ? `La entrega estaba programada para el ${infoFecha.fechaStr} (${subtextoDemora}) y el camión continúa en tránsito. Requiere regularización urgente con Tráfico.`
          : `La ventana de descarga cerró hace ${formatearMinutos(Math.abs(minutosRestantesVentana))} y el camión sigue en carretera. Requiere aviso inmediato a cliente.`,
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    // 2. Ni siquiera ha salido de planta / no despachado
    if (!haRecogido) {
      const esFechaPasada = infoFecha.esDiaPasado;
      return {
        codigo: esFechaPasada ? 'FALLO_SALIDA_FECHA_VENCIDA' : 'FALLO_SALIDA_NO_DESPACHADO',
        titulo: esFechaPasada ? 'Fecha vencida | No despachado' : 'Fallo de salida | No despachado',
        subtexto: subtextoDemora,
        colorTexto: 'text-rose-900 dark:text-rose-200',
        colorBg: 'bg-rose-200/90 dark:bg-rose-900/60',
        colorBorde: 'border-rose-500 dark:border-rose-700',
        icono: '🛑',
        esAlertaCritica: true,
        detalle: esFechaPasada
          ? `La entrega estaba programada para el ${infoFecha.fechaStr} (${subtextoDemora}) y el camión nunca recogió la carga en fábrica. Requiere reprogramación obligatoria.`
          : 'La ventana de entrega de hoy venció y el camión nunca recogió la carga en fábrica. Requiere reprogramación.',
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    // 3. Fallback: Expirado general
    return {
      codigo: infoFecha.esDiaPasado ? 'FECHA_EXPIRADA_GENERAL' : 'VENTANA_EXPIRADA_GENERAL',
      titulo: infoFecha.esDiaPasado ? 'Fecha Vencida' : 'Ventana Vencida',
      subtexto: subtextoDemora,
      colorTexto: 'text-rose-700 dark:text-rose-300',
      colorBg: 'bg-rose-100 dark:bg-rose-950/70',
      colorBorde: 'border-rose-400 dark:border-rose-800',
      icono: '⚠️',
      esAlertaCritica: true,
      detalle: `El plazo pactado (${infoFecha.fechaStr} ${ventana.textoLimpio}) ha vencido sin confirmación de entrega.`,
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO D: VENTANAS DE DÍA COMPLETO VIGENTES (00:00 - 23:59 y fecha no vencida)
  // ─────────────────────────────────────────────────────────────────────────────
  if (ventana.esDiaCompleto) {
    if (!haRecogido) {
      const titulo = infoFecha.esDiaFuturo 
        ? `Programado (${infoFecha.diasDiferencia === 1 ? 'Mañana' : `${infoFecha.dia}/${infoFecha.mes}`})`
        : 'Pendiente de Salida';
      return {
        codigo: 'PENDIENTE_CARGA_DIA_COMPLETO',
        titulo,
        subtexto: `Ruta: ${tiempoRutaTexto}`,
        colorTexto: 'text-slate-600 dark:text-slate-300',
        colorBg: 'bg-slate-100 dark:bg-slate-800',
        colorBorde: 'border-slate-300 dark:border-slate-700',
        icono: '📦',
        esAlertaCritica: false,
        detalle: `Ventana abierta todo el día (${infoFecha.fechaStr}). Pendiente de carga en origen.`,
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }
    return {
      codigo: 'EN_RUTA_DIA_COMPLETO',
      titulo: infoFecha.esDiaFuturo 
        ? `En Tránsito (${infoFecha.diasDiferencia === 1 ? 'Mañana' : `${infoFecha.dia}/${infoFecha.mes}`})`
        : 'En Tránsito (Todo el día)',
      subtexto: `Ruta: ${tiempoRutaTexto}`,
      colorTexto: 'text-emerald-700 dark:text-emerald-400',
      colorBg: 'bg-emerald-50 dark:bg-emerald-950/50',
      colorBorde: 'border-emerald-300 dark:border-emerald-800',
      icono: '🟢',
      esAlertaCritica: false,
      detalle: `Vehículo en tránsito para entrega el ${infoFecha.fechaStr}. Ventana sin restricción horaria.`,
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // GRUPO E: LA VENTANA SIGUE VIGENTE (minutosRestantesVentana >= 0)
  // Contrastar: Tiempo de Viaje en Camión vs Tiempo Restante hasta el cierre
  // ─────────────────────────────────────────────────────────────────────────────
  const holguraMinutos = minutosRestantesVentana - minutosRuta;

  // 1. INVIABILIDAD HORARIA (El viaje en carretera toma MÁS tiempo del que queda hasta el cierre)
  if (holguraMinutos < 0) {
    const desfase = Math.abs(holguraMinutos);

    if (!haRecogido) {
      return {
        codigo: 'INVIABLE_NO_RECOGIDO',
        titulo: 'No cargado | Inviable',
        subtexto: `Ruta ${tiempoRutaTexto} • Desfase -${formatearMinutos(desfase)}`,
        colorTexto: 'text-rose-800 dark:text-rose-300',
        colorBg: 'bg-rose-100 dark:bg-rose-950/90',
        colorBorde: 'border-rose-400 dark:border-rose-800 animate-pulse',
        icono: '⛔',
        esAlertaCritica: true,
        detalle: `Físicamente imposible llegar a tiempo: la ruta toma ${tiempoRutaTexto} pero la ventana cierra en ${formatearMinutos(minutosRestantesVentana)} (${infoFecha.fechaStr} ${ventana.textoLimpio}). Desfase de -${formatearMinutos(desfase)}.`,
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    // Si ya está en ruta pero va retrasado
    return {
      codigo: 'EN_RUTA_RETRASO',
      titulo: 'Retraso en ruta',
      subtexto: `Llegada tardía: +${formatearMinutos(desfase)}`,
      colorTexto: 'text-rose-700 dark:text-rose-300',
      colorBg: 'bg-rose-50 dark:bg-rose-950/70',
      colorBorde: 'border-rose-300 dark:border-rose-800',
      icono: '🚨',
      esAlertaCritica: true,
      detalle: `El camión está en viaje pero su hora estimada de llegada supera el límite pactado por ${formatearMinutos(desfase)}.`,
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // 2. PEDIDOS PROGRAMADOS PARA DÍAS FUTUROS (Mañana o posterior con margen holgado)
  if (infoFecha.esDiaFuturo) {
    const etiquetaDia = infoFecha.diasDiferencia === 1 
      ? 'Mañana' 
      : `${String(infoFecha.dia).padStart(2, '0')}/${String(infoFecha.mes).padStart(2, '0')}`;

    if (!haRecogido) {
      return {
        codigo: 'PROGRAMADO_FUTURO',
        titulo: `Programado (${etiquetaDia})`,
        subtexto: `Cita: ${ventana.textoLimpio} • Ruta: ${tiempoRutaTexto}`,
        colorTexto: 'text-sky-800 dark:text-sky-300',
        colorBg: 'bg-sky-50 dark:bg-sky-950/60',
        colorBorde: 'border-sky-300 dark:border-sky-800',
        icono: '🗓️',
        esAlertaCritica: false,
        detalle: `Expedición programada para ${etiquetaDia} (${infoFecha.fechaStr}) con cita a las ${ventana.textoLimpio}. Tiempo estimado de ruta: ${tiempoRutaTexto}.`,
        tiempoRutaTexto,
        minutosRuta,
        infoFecha
      };
    }

    return {
      codigo: 'EN_RUTA_FUTURO',
      titulo: `En Tránsito (${etiquetaDia})`,
      subtexto: `Cita: ${ventana.textoLimpio} • Holgura: +${formatearMinutos(holguraMinutos)}`,
      colorTexto: 'text-emerald-700 dark:text-emerald-300',
      colorBg: 'bg-emerald-50 dark:bg-emerald-950/60',
      colorBorde: 'border-emerald-300 dark:border-emerald-800',
      icono: '🟢',
      esAlertaCritica: false,
      detalle: `Vehículo en ruta hacia destino para entrega el ${infoFecha.fechaStr} a las ${ventana.textoLimpio}. Margen de llegada cómodo.`,
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // 3. JORNADA DE HOY: MARGEN AJUSTADO (Llegará a tiempo, pero con menos de 45 minutos de margen)
  if (holguraMinutos < 45) {
    return {
      codigo: 'MARGEN_AJUSTADO',
      titulo: 'Margen Crítico',
      subtexto: `Holgura: +${formatearMinutos(holguraMinutos)}`,
      colorTexto: 'text-amber-800 dark:text-amber-300',
      colorBg: 'bg-amber-100/80 dark:bg-amber-950/70',
      colorBorde: 'border-amber-400 dark:border-amber-700',
      icono: '⏳',
      esAlertaCritica: false,
      detalle: `Margen preventivo: el camión llegará con apenas ${formatearMinutos(holguraMinutos)} antes del cierre. Cualquier retención causará retraso.`,
      tiempoRutaTexto,
      minutosRuta,
      infoFecha
    };
  }

  // 4. JORNADA DE HOY: EN TIEMPO (Holgura confortable >= 45 min)
  return {
    codigo: 'EN_TIEMPO',
    titulo: 'En Tiempo',
    subtexto: `Holgura: +${formatearMinutos(holguraMinutos)}`,
    colorTexto: 'text-emerald-700 dark:text-emerald-300',
    colorBg: 'bg-emerald-50 dark:bg-emerald-950/60',
    colorBorde: 'border-emerald-300 dark:border-emerald-800',
    icono: '🟢',
    esAlertaCritica: false,
    detalle: `En horario holgado. El vehículo llegará con ${formatearMinutos(holguraMinutos)} de anticipación al cierre de ventana de hoy.`,
    tiempoRutaTexto,
    minutosRuta,
    infoFecha
  };
}
