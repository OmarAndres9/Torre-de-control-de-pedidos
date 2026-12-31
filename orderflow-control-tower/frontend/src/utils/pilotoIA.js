// ==============================================================================
// MOTOR DE PILOTO IA OPERATIVO (ASISTENTE GUIADO PARA GESTOR + BOT AZURE)
// Evalúa en tiempo real cada pedido y devuelve de forma ultra simplificada:
// 1. Hito actual claro: ¿Cargó o Descargó? (Pendiente carga | Cargó | Descargando | Descargó)
// 2. Acción recomendada ("¿Qué hacer ahora?"): Guía paso a paso para un gestor nuevo
// 3. Mensaje de WhatsApp sugerido listo para enviar o automatizar con Azure OpenAI
// ==============================================================================

import { haCargadoPedido, resolverReglaHorariaCompleta } from './contrasteTurnos.js';
import { evaluarViabilidadDescarga } from './viabilidadDescarga.js';
import { limpiarSegmentoHora } from './formatoOperativo.js';

/**
 * Extrae un rango horario { inicio, fin, texto } desde múltiples fuentes posibles.
 */
function parsearRangoDeFuentes(fuentes = []) {
  for (const raw of fuentes) {
    if (raw === null || raw === undefined) continue;
    const limpio = limpiarSegmentoHora(String(raw));
    if (!limpio) continue;
    const matches = [...limpio.matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
    if (!matches.length) continue;

    const tiempos = matches.map((m) => parseInt(m[1], 10) * 60 + parseInt(m[2], 10));
    // Respetar orden cronológico [inicio, fin] para soportar ventanas nocturnas (ej. 22:00 - 02:00)
    const inicio = tiempos[0];
    const finRaw = tiempos.length > 1 ? tiempos[tiempos.length - 1] : tiempos[0];
    const cruzaMedianoche = tiempos.length > 1 && finRaw < inicio;
    const fin = cruzaMedianoche ? finRaw + 1440 : finRaw;
    const esDiaCompleto = !cruzaMedianoche && inicio <= 60 && fin >= 23 * 60;

    if (!esDiaCompleto) {
      return {
        inicio,
        fin,
        cruzaMedianoche,
        esDiaCompleto: false,
        texto: limpio,
      };
    }
  }
  return null;
}

/**
 * Extrae los rangos horarios tanto de CARGA como de DESCARGA de un pedido.
 * Si el pedido no tiene hora explícita de carga, estima la ventana de carga
 * a partir de la ventana de descarga y el tiempo estimado de ruta.
 */
export function obtenerRangosCargaYDescarga(p) {
  if (!p) return { carga: null, descarga: null };

  // 1. Fuentes explícitas de DESCARGA
  const rangoDescarga = parsearRangoDeFuentes([
    p.hora_entrega_drive,
    p.ventana_descarga_texto,
    p.ventana_descarga_inicio && p.ventana_descarga_fin
      ? `${p.ventana_descarga_inicio} - ${p.ventana_descarga_fin}`
      : null,
    p.ventana_descarga_fin,
    p.periodo_descarga_tms,
    p.hora_drive,
  ]);

  // 2. Fuentes explícitas de CARGA
  let rangoCarga = parsearRangoDeFuentes([
    p.periodo_carga_tms,
    p.hora_carga_tms,
    p.ventana_carga_texto,
    p.hora_carga,
    p.hora_cargue,
    p.ventana_carga_inicio && p.ventana_carga_fin
      ? `${p.ventana_carga_inicio} - ${p.ventana_carga_fin}`
      : null,
  ]);

  // Si hora_drive es distinta a hora_entrega_drive, en varios Excels representa la cita de carga
  if (!rangoCarga && p.hora_drive && p.hora_entrega_drive && p.hora_drive !== p.hora_entrega_drive) {
    rangoCarga = parsearRangoDeFuentes([p.hora_drive]);
  }

  // Si no hay hora explícita de carga pero sí hay de descarga, inferir ventana de carga estimada
  // (inicio de descarga menos tiempo de ruta o 2h por defecto para que el filtro de carga también lo encuentre)
  if (!rangoCarga && rangoDescarga) {
    const minRuta = Number(p.tiempo_estimado_minutos) > 0 ? Number(p.tiempo_estimado_minutos) : 120;
    const inicioEst = Math.max(0, rangoDescarga.inicio - minRuta);
    const hIni = String(Math.floor(inicioEst / 60)).padStart(2, '0');
    const mIni = String(inicioEst % 60).padStart(2, '0');
    const hFin = String(Math.floor(rangoDescarga.inicio / 60)).padStart(2, '0');
    const mFin = String(rangoDescarga.inicio % 60).padStart(2, '0');
    rangoCarga = {
      inicio: inicioEst,
      fin: rangoDescarga.inicio,
      esDiaCompleto: false,
      esEstimado: true,
      texto: `${hIni}:${mIni} - ${hFin}:${mFin}`,
    };
  }

  return {
    carga: rangoCarga,
    descarga: rangoDescarga,
  };
}

/**
 * Evalúa si un rango horario del pedido coincide con el filtro [targetDesde, targetHasta].
 * Prioriza que la hora de inicio, la hora de fin o una ventana corta (< 4h) caigan dentro del rango buscado,
 * evitando que ventanas gigantes de todo el día (ej. 06:00 - 22:00) ensucien un filtro fino como 06:00 a 07:00
 * a menos que empiecen o terminen en esa franja.
 */
export function coincideRangoHorario(rango, targetDesde, targetHasta) {
  if (!rango || rango.esDiaCompleto) return false;

  const spanFiltro = Math.max(15, targetHasta - targetDesde);
  const spanPedido = Math.max(0, rango.fin - rango.inicio);

  // 1. La hora de inicio o de fin del pedido cae exactamente dentro del rango buscado [Desde, Hasta]
  const inicioDentro = rango.inicio >= targetDesde && rango.inicio <= targetHasta;
  const finDentro = rango.fin >= targetDesde && rango.fin <= targetHasta;
  if (inicioDentro || finDentro) return true;

  // 2. Si el filtro es pequeño (ej. 1 o 2 horas, como 06:00 a 07:00) y el pedido tiene una ventana muy ancha (> 4h),
  // no lo colamos por simple solapamiento intermedio para que el filtro sea preciso.
  if (spanFiltro <= 150 && spanPedido > 240) {
    return false;
  }

  // 3. Solapamiento estándar para ventanas acotadas
  return rango.inicio <= targetHasta && rango.fin >= targetDesde;
}

/**
 * Evalúa en qué fase simple está el pedido y qué acción concreta recomienda el Piloto IA
 * para guiar a un gestor nuevo (y preparar la automatización con Azure OpenAI).
 */
export function evaluarPilotoIA(p, fechaOperativaHoy = null) {
  if (!p) {
    return {
      hitoCodigo: 'PENDIENTE_CARGA',
      hitoLabel: 'Pendiente carga',
      hitoIcono: '⏳',
      hitoClass: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      accionCodigo: 'REVISAR',
      accionLabel: 'Revisar pedido',
      accionIcono: '🤖',
      accionDetalle: 'Revisar estado del pedido',
      accionClass: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800',
      mensajeSugeridoWA: '',
      tipoBoton: 'ficha',
    };
  }

  const regla = resolverReglaHorariaCompleta(p, null, fechaOperativaHoy);
  const viab = evaluarViabilidadDescarga(p);

  const est = (p.estado || '').toLowerCase();
  const estPed = (p.estado_pedido || '').toLowerCase();
  const estTr = (p.estado_transporte || '').toLowerCase();
  const estEM = (p.estado_event_management || '').toLowerCase();
  const estAlb = (p.estado_albaran || '').toLowerCase();

  const tieneDoc = Boolean(
    p.tiene_albaran ||
      p.albaran_documento_url ||
      p.foto_albaran ||
      p.url_albaran
  );
  const albAprobado = estAlb === 'aprobado' || estAlb === 'validado';
  const albRechazado = estAlb === 'rechazado' || estAlb.includes('requiere');
  const albRecibido = estAlb === 'recibido' || (tieneDoc && !albAprobado && !albRechazado);

  const tieneTelefono = Boolean(
    p.telefono &&
      p.telefono.trim() !== '' &&
      !['sin teléfono', 'sin telefono', 'sin datos'].includes(p.telefono.toLowerCase())
  );
  const tieneMatricula = Boolean(
    (p.remolque && p.remolque.trim() !== '' && p.remolque !== 'Sin Asignar') ||
      (p.matricula && p.matricula.trim() !== '') ||
      (p.matricula_tms && p.matricula_tms.trim() !== '')
  );

  const yaDescargo =
    albAprobado ||
    albRecibido ||
    p.contraste_descarga === 'Descargada' ||
    estPed.includes('descargado') ||
    estTr.includes('completado') ||
    est.includes('finaliz') ||
    est.includes('cerrad') ||
    estEM.includes('fin de descarga') ||
    estEM.includes('salida del lugar de descarga') ||
    estEM.includes('descargado');

  const enDescargaMuelle =
    !yaDescargo &&
    (p.contraste_descarga === 'Contrastada' ||
      est.includes('destino') ||
      est.includes('descargando') ||
      estPed.includes('destino') ||
      estPed.includes('descargando') ||
      estTr.includes('destino') ||
      estTr.includes('descargando') ||
      estEM.includes('llegada al lugar de descarga') ||
      estEM.includes('inicio de descarga') ||
      estEM.includes('descargando'));

  const yaCargo = !yaDescargo && !enDescargaMuelle && (regla.haCargado || haCargadoPedido(p));

  const destino = p.nombre_destino || p.lugar_destino || 'destino';

  // ─── 1. DETERMINAR ÚLTIMO ESTADO REAL (¿CARGÓ, EN RUTA, DESCARGANDO O DESCARGÓ?) ──
  const emRaw = (p.estado_event_management || '').trim();
  const emClean = emRaw && !['pendiente', 'disponible', '-', 'sin datos'].includes(emRaw.toLowerCase()) ? emRaw : '';

  let hitoCodigo = 'PENDIENTE_CARGA';
  let hitoLabel = emClean || 'Pendiente de carga';
  let hitoIcono = '⏳';
  let hitoClass =
    'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800';

  if (yaDescargo) {
    hitoCodigo = 'DESCARGO';
    hitoLabel = emClean && emClean.toLowerCase().includes('descarga') ? emClean : 'Ya descargó';
    hitoIcono = '✅';
    hitoClass =
      'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
  } else if (enDescargaMuelle) {
    hitoCodigo = 'DESCARGANDO';
    hitoLabel = emClean || 'Descargando en destino';
    hitoIcono = '🚛';
    hitoClass =
      'bg-cyan-50 text-cyan-800 border-cyan-300 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-800';
  } else if (yaCargo) {
    hitoCodigo = 'CARGO';
    hitoLabel = emClean ? `Ya cargó (${emClean})` : 'Ya cargó · En ruta';
    hitoIcono = '🏭';
    hitoClass =
      'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800';
  }

  // ─── 2. DETERMINAR "¿QUÉ HACER AHORA?" (PILOTO IA PARA GESTOR NUEVO) ────────
  // Caso A: Ya descargó y el albarán está validado -> Todo completado
  if (yaDescargo && albAprobado) {
    return {
      hitoCodigo,
      hitoLabel,
      hitoIcono,
      hitoClass,
      accionCodigo: 'COMPLETADO',
      accionLabel: 'Viaje completado',
      accionIcono: '✨',
      accionDetalle: 'Piloto IA: Carga, descarga y albarán completados correctamente.',
      accionClass:
        'bg-emerald-50/80 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70',
      mensajeSugeridoWA: '',
      tipoBoton: 'ficha',
    };
  }

  // Caso B: Albarán recibido pendiente de validar
  if (albRecibido) {
    return {
      hitoCodigo: 'DESCARGO',
      hitoLabel: 'Ya descargó',
      hitoIcono: '✅',
      hitoClass:
        'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
      accionCodigo: 'VALIDAR_ALBARAN',
      accionLabel: 'Validar albarán',
      accionIcono: '👁️',
      accionDetalle: 'Piloto IA: El chofer ya envió foto del albarán. Haz clic para revisarlo y aprobarlo.',
      accionClass:
        'bg-purple-100 text-purple-800 border-purple-300 hover:bg-purple-200 dark:bg-purple-950/70 dark:text-purple-200 dark:border-purple-700',
      mensajeSugeridoWA: '',
      tipoBoton: 'validar_albaran',
    };
  }

  // Caso C: Albarán rechazado -> Pedir nueva foto
  if (albRechazado) {
    return {
      hitoCodigo: 'DESCARGO',
      hitoLabel: 'Ya descargó',
      hitoIcono: '✅',
      hitoClass,
      accionCodigo: 'REPEDIR_ALBARAN',
      accionLabel: 'Pedir foto clara',
      accionIcono: '📸',
      accionDetalle: 'Piloto IA: El albarán anterior fue rechazado. Solicita una foto nítida al chofer.',
      accionClass:
        'bg-rose-100 text-rose-800 border-rose-300 hover:bg-rose-200 dark:bg-rose-950/70 dark:text-rose-200 dark:border-rose-700',
      mensajeSugeridoWA: `⚠️ Hola, la foto del albarán del pedido #${p.pedido} (${destino}) no se ve clara. ¿Nos puedes enviar una nueva foto enfocada y con sello? Gracias.`,
      tipoBoton: 'pedir_albaran',
    };
  }

  // Caso D: Ya descargó pero no tiene albarán -> Pedir albarán
  if (yaDescargo && !tieneDoc) {
    return {
      hitoCodigo,
      hitoLabel,
      hitoIcono,
      hitoClass,
      accionCodigo: 'PEDIR_ALBARAN',
      accionLabel: 'Pedir albarán',
      accionIcono: '📄',
      accionDetalle: 'Piloto IA: El camión ya descargó pero falta el albarán (POD). Pídelo por WhatsApp en 1 clic.',
      accionClass:
        'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-700',
      mensajeSugeridoWA: `📸 Hola, vemos que ya finalizaste la descarga del viaje #${p.pedido} en ${destino}. ¿Nos envías por aquí foto del albarán firmado? ¡Gracias!`,
      tipoBoton: 'pedir_albaran',
    };
  }

  // Caso E: Falta teléfono o matrícula (crítico antes de poder contactar por Bot IA)
  if (!tieneTelefono || !tieneMatricula) {
    const faltaQue = !tieneTelefono && !tieneMatricula ? 'matrícula y móvil' : !tieneTelefono ? 'móvil chofer' : 'matrícula';
    return {
      hitoCodigo,
      hitoLabel,
      hitoIcono,
      hitoClass,
      accionCodigo: 'COMPLETAR_DATOS',
      accionLabel: `Asignar ${faltaQue}`,
      accionIcono: '🚨',
      accionDetalle: `Piloto IA: Falta ${faltaQue}. Ábrelo o cópialo a Tráfico para que el Bot de WhatsApp pueda gestionar al conductor.`,
      accionClass:
        'bg-rose-100 text-rose-800 border-rose-300 hover:bg-rose-200 dark:bg-rose-950/70 dark:text-rose-200 dark:border-rose-800',
      mensajeSugeridoWA: '',
      tipoBoton: 'ficha',
    };
  }

  // Caso F: No ha cargado aún -> Verificar carga
  if (hitoCodigo === 'PENDIENTE_CARGA') {
    const urgente = regla.requiereContraste || viab.esAlertaCritica;
    return {
      hitoCodigo,
      hitoLabel,
      hitoIcono,
      hitoClass,
      accionCodigo: 'VERIFICAR_CARGA',
      accionLabel: urgente ? 'Verificar carga ahora' : 'Verificar carga',
      accionIcono: urgente ? '🚨' : '🏭',
      accionDetalle: urgente
        ? `Piloto IA: ${regla.motivoContraste || 'Cita próxima sin confirmar carga'}. Contacta al chofer o confirma si ya cargó.`
        : 'Piloto IA: Paso 1 — Confirmar con el conductor si ya cargó en planta de origen.',
      accionClass: urgente
        ? 'bg-rose-600 text-white border-rose-500 hover:bg-rose-500 shadow-2xs'
        : 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-700',
      mensajeSugeridoWA: `👋 Hola, te escribimos de OrderFlow Tráfico por el pedido #${p.pedido} hacia ${destino}. ¿Ya has cargado en origen o estás en planta?`,
      tipoBoton: 'verificar_carga',
    };
  }

  // Caso G: Ya cargó (en ruta) o está descargando -> Verificar descarga
  const conAlertaRuta = viab.esAlertaCritica;
  return {
    hitoCodigo,
    hitoLabel,
    hitoIcono,
    hitoClass,
    accionCodigo: 'VERIFICAR_DESCARGA',
    accionLabel: conAlertaRuta ? 'Verificar descarga (Urgente)' : 'Verificar descarga',
    accionIcono: conAlertaRuta ? '⚠️' : '📍',
    accionDetalle: conAlertaRuta
      ? `Piloto IA: ${viab.titulo}. Contacta al chofer para confirmar llegada a descarga.`
      : hitoCodigo === 'DESCARGANDO'
        ? 'Piloto IA: El camión está en muelle. Confirma cuando finalice la descarga y pide el albarán.'
        : 'Piloto IA: Paso 2 — El camión ya cargó. Verifica su llegada y descarga en el cliente.',
    accionClass: conAlertaRuta
      ? 'bg-rose-100 text-rose-800 border-rose-300 hover:bg-rose-200 dark:bg-rose-950/80 dark:text-rose-200 dark:border-rose-700'
      : 'bg-indigo-100 text-indigo-800 border-indigo-300 hover:bg-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-200 dark:border-indigo-700',
    mensajeSugeridoWA: `🚚 Hola, seguimiento OrderFlow del viaje #${p.pedido} hacia ${destino}. ¿Cómo vas para la descarga? Avísanos al llegar o descargar.`,
    tipoBoton: 'verificar_descarga',
  };
}
