// Plantillas dinámicas de mensajes de WhatsApp y utilidades de formateo

export const PLANTILLAS_WHATSAPP = [
  {
    id: 'despacho_confirmacion',
    nombre: '🚀 Despacho y Activación (CONFIRMO PEDIDO)',
    descripcion: 'Envía los detalles del viaje al conductor requiriendo la respuesta CONFIRMO PEDIDO para activar el bot de ruta.',
    generar: (p) => {
      const destino = p.nombre_destino || p.lugar_destino || 'Destino asignado';
      const lugar = p.lugar_destino ? `(${p.lugar_destino})` : '';
      const cita = p.periodo_descarga_tms || p.hora_entrega_drive || 'Según ventana';
      const fechaEnt = p.fecha_descarga_tms || p.fecha_entrega_drive || 'Hoy';
      const remolque = p.remolque || p.matricula_tms || 'Por confirmar';
      return (
        `🚚 *ASIGNACIÓN DE VIAJE - ORDERFLOW CONTROL TOWER*\n\n` +
        `Hola conductor,\n` +
        `Se te ha asignado el viaje *#${p.pedido}* (${p.cliente || 'Operativa'}):\n\n` +
        `📍 *Destino:* ${destino} ${lugar}\n` +
        `📅 *Fecha de Entrega:* ${fechaEnt}\n` +
        `⏰ *Ventana / Slot:* ${cita}\n` +
        `🚛 *Remolque:* ${remolque}\n` +
        `🔖 *Referencia:* ${p.referencia || 'N/D'}\n\n` +
        `👉 *IMPORTANTE:* Para confirmar tu asignación y activar tu seguimiento en ruta, por favor responde con:\n\n` +
        `*CONFIRMO PEDIDO*  (o escribe directamente *1* / *CARGA* si ya estás cargando)\n\n` +
        `📱 _También puedes responder con palabras clave durante tu ruta:_ \n` +
        `▫️ *1* o *CARGA* (Cargando)\n` +
        `▫️ *2* o *RUTA* (En carretera)\n` +
        `▫️ *3* o *DESCARGA* (Entregado)\n` +
        `▫️ *4* o *RETRASO* (Incidencia / Demora)`
      );
    }
  },
  {
    id: 'ficha_completa',
    nombre: '📋 Ficha Completa / General',
    descripcion: 'Mensaje estructurado con todos los datos operativos de la ficha.',
    generar: (p) => {
      const fecha = p.fecha_carga_tms || p.fecha_drive || p.fecha_base || 'No def.';
      const hora = p.hora_drive || '00:00';
      const fechaEnt = p.fecha_descarga_tms || p.fecha_entrega_drive || 'No def.';
      const horaEnt = p.periodo_descarga_tms || p.hora_entrega_drive || '00:00';
      const destino = p.nombre_destino || p.lugar_destino || 'No especificado';
      const lugar = p.lugar_destino ? `(${p.lugar_destino})` : '';
      const remolque = p.remolque || p.matricula_tms || 'Sin Asignar';
      const telefono = p.telefono || 'Sin Teléfono';
      const colaborador = p.ajeno || 'Propio / Sin Asignar';
      const comentario = p.comentario || p.comentario_final || 'Sin observaciones.';

      return (
        `*SEGUIMIENTO DE PEDIDO - ${p.cliente || 'LOGÍSTICA'}*\n` +
        `📦 *Pedido:* ${p.pedido || 'N/D'}\n` +
        `🔖 *Referencia:* ${p.referencia || 'N/D'}\n` +
        `🏢 *Destino:* ${destino} ${lugar}\n` +
        `📅 *Carga:* ${fecha} a las ${hora}\n` +
        `🎯 *Entrega:* ${fechaEnt} - ${horaEnt}\n` +
        `🚛 *Remolque / Matrícula:* ${remolque}\n` +
        `📞 *Teléfono Conductor:* ${telefono}\n` +
        `🤝 *Colaborador / Ajeno:* ${colaborador}\n` +
        `💬 *Observación:* ${comentario}\n` +
        `------------------------------------\n` +
        `_Generado desde Plataforma de Tráfico_`
      );
    }
  },
  {
    id: 'aviso_retraso',
    nombre: '🚨 Aviso de Retraso / Incidencia',
    descripcion: 'Solicitud urgente de estado y confirmación de nueva hora estimada de llegada.',
    generar: (p) => {
      const destino = p.nombre_destino || p.lugar_destino || 'destino';
      const chofer = p.telefono ? `al teléfono ${p.telefono}` : '';
      return (
        `🚨 *AVISO URGENTE DE TRÁFICO - RETRASO / INCIDENCIA*\n\n` +
        `Hola, nos ponemos en contacto respecto al pedido *#${p.pedido}* con destino *${destino}*.\n\n` +
        `⚠️ Nos consta un posible retraso o incidencia en la ventana pactada.\n` +
        `Por favor, indícanos a la mayor brevedad:\n` +
        `1️⃣ *Ubicación actual* del camión.\n` +
        `2️⃣ *Nueva Hora Estimada de Llegada (ETA)*.\n` +
        `3️⃣ Motivo del retraso (tráfico, retención en carga, etc.).\n\n` +
        `Remolque asignado: *${p.remolque || p.matricula_tms || 'N/D'}*\n` +
        `Muchas gracias por su colaboración y pronta respuesta.`
      );
    }
  },
  {
    id: 'confirmacion_carga',
    nombre: '🚛 Confirmación de Carga y Asignación',
    descripcion: 'Confirmación oficial para el transportista con origen, destino y remolque.',
    generar: (p) => {
      const fecha = p.fecha_carga_tms || p.fecha_drive || 'Hoy';
      const hora = p.hora_drive || 'pactada';
      const destino = p.nombre_destino || p.lugar_destino || 'No especificado';
      return (
        `🚚 *CONFIRMACIÓN DE ASIGNACIÓN DE TRANSPORTE*\n\n` +
        `Estimado colaborador (*${p.ajeno || 'Transportista'}*),\n` +
        `Le confirmamos la asignación del siguiente viaje:\n\n` +
        `📦 *Pedido:* ${p.pedido}\n` +
        `🔖 *Ref / Entrega:* ${p.referencia || 'N/D'}\n` +
        `📍 *Destino:* ${destino}\n` +
        `📅 *Fecha de Carga:* ${fecha} (${hora})\n` +
        `🚛 *Remolque:* ${p.remolque || p.matricula_tms || 'Por confirmar'}\n` +
        `⚖️ *Peso Aprox.:* ${p.peso ? `${p.peso} kg` : 'Estándar'}\n\n` +
        `Por favor confirme recepción de este mensaje y disponibilidad.`
      );
    }
  },
  {
    id: 'solicitud_matricula',
    nombre: '🔢 Solicitud de Matrícula y Conductor',
    descripcion: 'Petición formal para solicitar los datos del chofer antes de la carga.',
    generar: (p) => {
      const fecha = p.fecha_carga_tms || p.fecha_drive || 'la fecha prevista';
      const destino = p.nombre_destino || p.lugar_destino || 'destino';
      return (
        `🔢 *SOLICITUD URGENTE DE DATOS DE CONDUCTOR*\n\n` +
        `Buenas tardes,\n` +
        `Para gestionar la orden de carga del pedido *#${p.pedido}* con destino *${destino}* (${fecha}), necesitamos urgentemente que nos faciliten:\n\n` +
        `▫️ *Nombre y Apellidos del Conductor*\n` +
        `▫️ *Teléfono de contacto directo*\n` +
        `▫️ *Matrícula de la Tractora y Remolque*\n` +
        `▫️ *DNI / NIE del chofer*\n\n` +
        `Quedamos a la espera para emitir la autorización de acceso a planta.`
      );
    }
  },
  {
    id: 'ventana_descarga',
    nombre: '📦 Instrucciones y Ventana de Descarga',
    descripcion: 'Detalle de la cita de descarga, slot y requisitos de entrega.',
    generar: (p) => {
      const fechaEnt = p.fecha_descarga_tms || p.fecha_entrega_drive || 'Fecha pactada';
      const horaEnt = p.periodo_descarga_tms || p.hora_entrega_drive || 'Horario pactado';
      const destino = p.nombre_destino || p.lugar_destino || 'Cliente';
      const lugar = p.lugar_destino ? `(${p.lugar_destino})` : '';
      return (
        `📦 *INSTRUCCIONES Y CITA DE DESCARGA*\n\n` +
        `Atención Conductor,\n` +
        `Le recordamos los detalles para la entrega del pedido *#${p.pedido}*:\n\n` +
        `🏢 *Punto de Entrega:* ${destino} ${lugar}\n` +
        `📅 *Fecha de Cita:* ${fechaEnt}\n` +
        `⏰ *Slot / Horario:* ${horaEnt}\n` +
        `🔖 *Referencia / Albarán:* ${p.referencia || 'N/D'}\n\n` +
        `⚠️ *Importante:* Es obligatorio portar EPIs completos (chaleco, calzado de seguridad y casco si aplica) y entregar el albarán firmado y sellado.`
      );
    }
  },
  {
    id: 'solicitud_albaran',
    nombre: '📄 Solicitud de Albarán Firmado / Sellado',
    descripcion: 'Petición formal bajo demanda del administrador para que el conductor remita foto del albarán sellado tras descargar.',
    generar: (p) => {
      const destino = p.nombre_destino || p.lugar_destino || 'destino';
      return (
        `📄 *SOLICITUD DE ALBARÁN - ORDERFLOW CONTROL TOWER*\n\n` +
        `Hola, respecto al pedido *#${p.pedido}* con destino *${destino}*:\n\n` +
        `⚠️ Por favor, remítenos por este chat una *fotografía clara y legible del albarán firmado y sellado* por el cliente para completar el cierre del servicio.\n\n` +
        `🚛 Remolque / Matrícula: *${p.remolque || p.matricula_tms || 'N/D'}*\n` +
        `¡Muchas gracias por tu colaboración!`
      );
    }
  }
];

export function buildWhatsAppLink(telefono, mensaje = '') {
  const cleanPhone = String(telefono || '').replace(/[^0-9]/g, '');
  const safeMsg = mensaje != null && String(mensaje).trim() !== '' ? String(mensaje).trim() : '';
  const query = safeMsg ? `?text=${encodeURIComponent(safeMsg)}` : '';
  if (cleanPhone.length >= 9) {
    // Si no tiene prefijo de país y tiene 9 dígitos (ej. España), añadir 34
    const fullPhone = cleanPhone.length === 9 ? `34${cleanPhone}` : cleanPhone;
    return `https://wa.me/${fullPhone}${query}`;
  }
  return `https://wa.me/${query}`;
}

export const MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO =
  'Este pedido ya fue finalizado, ¿estás seguro de mandar este mensaje nuevamente?';

export function esPedidoFinalizado(p) {
  if (!p) return false;
  const est = (p.estado || '').toLowerCase();
  const estEM = (p.estado_event_management || '').toLowerCase();
  const estPed = (p.estado_pedido || '').toLowerCase();
  const estTte = (p.estado_transporte || '').toLowerCase();
  const estAlb = (p.estado_albaran || '').toLowerCase();

  const tieneAlbaranCompletado = Boolean(
    p.tiene_albaran || 
    p.albaran_documento_url || 
    p.foto_albaran || 
    p.url_albaran || 
    ['aprobado', 'validado', 'recibido'].includes(estAlb)
  );

  return (
    tieneAlbaranCompletado ||
    est.includes('finaliz') || est.includes('cerrad') ||
    estEM.includes('fin de descarga') || estEM.includes('salida del lugar de descarga') ||
    estPed.includes('finaliz') || estPed.includes('cerrad') || estPed.includes('descargad') ||
    estTte.includes('finaliz') || estTte.includes('completad')
  );
}
