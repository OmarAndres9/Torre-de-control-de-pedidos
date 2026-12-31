// Utilidades puras para trazabilidad automática de WhatsApp/Telefonía IP,
// derivación de siglas de gestor y estado de lectura/espera de chats.
// Sin emojis, manteniendo formato corporativo sobrio.

const CONOCIDOS_EMAIL_SIGLAS = {
  admin: 'OM',
  admin: 'OM',
  operador1: 'YO',
  operador1: 'YO',
  operador2: 'JB',
  cvega: 'AP',
  lmendez: 'NL',
  dnavarro: 'JO',
  mruiz: 'DH',
  sfernandez: 'LL',
};

const PATRONES_MENSAJE_BOT = [
  'asistente virtual',
  'hemos registrado',
  'respuesta no reconocida',
  'incidencia al operador',
  'albarán recibido para viaje',
  'albaran recibido para viaje',
  'hola, tienes varios viajes',
  'por favor envía la foto',
  'por favor envia la foto',
  'menú:',
  'menu:',
  'marcamos el viaje',
  'anotamos que llegas a tiempo',
  'anotado para el viaje',
  'avisamos a tráfico de la posible demora',
  'avisamos a trafico de la posible demora',
  'no he entendido bien tu mensaje',
  'te paso con un compañero de tráfico',
  'te paso con un companero de trafico',
  'ya dejamos confirmado tu viaje',
  'avísanos por aquí en cuanto cargues',
  'avisamos a tráfico',
];

export function normalizarSiglas(rawSiglas, fallback = 'OP') {
  const cleaned = String(rawSiglas || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!cleaned) {
    return String(fallback || 'OP')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4) || 'OP';
  }
  return cleaned.slice(0, 4);
}

export function derivarSiglasUsuario(userOrEmail, fallback = 'OP') {
  if (!userOrEmail) return normalizarSiglas('', fallback);

  const isObj = typeof userOrEmail === 'object';
  const nombre = isObj
    ? String(userOrEmail.nombre || userOrEmail.full_name || userOrEmail.user_metadata?.nombre || userOrEmail.user_metadata?.full_name || '').trim()
    : '';
  const email = isObj ? String(userOrEmail.email || '').trim() : String(userOrEmail).trim();

  if (nombre) {
    const palabras = nombre
      .split(/\s+/)
      .map((w) => w.replace(/[^a-zA-Z0-9ÁÉÍÓÚÜÑáéíóúüñ]/g, ''))
      .filter(Boolean);
    if (palabras.length >= 2) {
      return normalizarSiglas(`${palabras[0][0]}${palabras[1][0]}`, fallback);
    }
    if (palabras.length === 1 && palabras[0].length >= 2) {
      return normalizarSiglas(palabras[0].slice(0, 2), fallback);
    }
  }

  if (email) {
    const localPart = email.split('@')[0].toLowerCase().trim();
    if (CONOCIDOS_EMAIL_SIGLAS[localPart]) {
      return CONOCIDOS_EMAIL_SIGLAS[localPart];
    }
    const partes = localPart.split(/[._-]+/).filter(Boolean);
    if (partes.length >= 2) {
      return normalizarSiglas(`${partes[0][0]}${partes[1][0]}`, fallback);
    }
    if (localPart.length >= 2) {
      return normalizarSiglas(localPart.slice(0, 2), fallback);
    }
  }

  return normalizarSiglas('', fallback);
}

export function formatearHoraCorta(dateInput = new Date()) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  if (Number.isNaN(dt.getTime())) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

export function construirTrazabilidadWhatsApp(siglas, dateInput = new Date()) {
  const siglasLimpia = normalizarSiglas(siglas, 'OP');
  const hora = formatearHoraCorta(dateInput);
  return `MENSAJE ENVIADO A LAS ${hora} POR ${siglasLimpia} VIA WHATSAPP`;
}

export function construirTrazabilidadTelefonia(siglas, dateInput = new Date()) {
  const siglasLimpia = normalizarSiglas(siglas, 'OP');
  const hora = formatearHoraCorta(dateInput);
  return `LLAMADA REALIZADA A LAS ${hora} POR ${siglasLimpia} VIA TELEFONIA_IP`;
}

export function normalizarTelefonoTelefonia(telefono) {
  const raw = String(telefono || '').trim();
  if (!raw) {
    return { dialUrl: '', numeroLimpio: '', valido: false };
  }
  const lower = raw.toLowerCase();
  if (['sin teléfono', 'sin telefono', 'sin datos', 'n/a', 's/d'].includes(lower)) {
    return { dialUrl: '', numeroLimpio: '', valido: false };
  }

  let digits = raw.replace(/\D/g, '');
  if (!digits || digits.length < 6) {
    return { dialUrl: '', numeroLimpio: '', valido: false };
  }

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length === 9 && /^[6789]/.test(digits)) {
    digits = `34${digits}`;
  }

  const numeroLimpio = `+${digits}`;
  return {
    dialUrl: `tel:${numeroLimpio}`,
    numeroLimpio,
    valido: true,
  };
}

export function esMensajeAutomaticoBot(texto, meta = {}) {
  if (meta && (meta.from_bot === true || String(meta.autor_siglas || '').toUpperCase() === 'BOT')) {
    return true;
  }
  const txt = String(texto || '').toLowerCase();
  if (!txt) return false;
  return PATRONES_MENSAJE_BOT.some((patron) => txt.includes(patron));
}

export function resolverEstadoLecturaConversacion(conv = {}) {
  const esGrupo = Boolean(conv.es_grupo) || String(conv.telefono || '').toLowerCase().endsWith('@g.us');
  if (esGrupo) {
    return {
      codigo: 'GRUPO',
      enEspera: false,
      sinLeer: false,
      sinRespuestaAlerta: false,
      leidoPor: null,
      leidoHora: null,
      etiquetaPrincipal: 'Solo lectura IA',
      etiquetaEspera: null,
      textoVinetaTemporal: null,
    };
  }

  const esBotSalida = conv.direccion === 'salida' && esMensajeAutomaticoBot(conv.texto, {
    from_bot: conv.ultimo_msg_es_bot || conv.from_bot,
    autor_siglas: conv.ultimo_msg_operador_siglas,
  });

  // Regla operativa: el BOT jamás cuenta como leído; debe supervisar un gestor humano.
  const leidoPorRaw = conv.leido_por_siglas || conv.leido_por || '';
  const leidoPor = leidoPorRaw && String(leidoPorRaw).trim().toUpperCase() !== 'BOT'
    ? normalizarSiglas(leidoPorRaw, '')
    : '';
  const leidoHora = conv.leido_en ? formatearHoraCorta(conv.leido_en) : '';

  // Si el último mensaje fue del Bot y ningún gestor humano lo ha leído/supervisado,
  // SIEMPRE cuenta como "Sin leer" (pendiente de supervisión humana).
  if (esBotSalida && !leidoPor) {
    return {
      codigo: 'SIN_LEER',
      enEspera: true,
      sinLeer: true,
      sinRespuestaAlerta: false,
      leidoPor: null,
      leidoHora: null,
      botPendienteSupervision: true,
      etiquetaPrincipal: 'Sin leer · Bot respondió',
      etiquetaEspera: 'Pendiente supervisión',
      textoVinetaTemporal: 'El Bot respondió pero ningún gestor ha supervisado este chat',
    };
  }

  // Si el Bot respondió y un gestor humano ya abrió y supervisó el chat, pasa a supervisado sin falsa alerta roja.
  if (esBotSalida && leidoPor) {
    return {
      codigo: 'BOT_SUPERVISADO',
      enEspera: false,
      sinLeer: false,
      sinRespuestaAlerta: false,
      leidoPor,
      leidoHora: leidoHora || null,
      botPendienteSupervision: false,
      etiquetaPrincipal: leidoHora ? `Supervisado por ${leidoPor} · ${leidoHora}` : `Supervisado por ${leidoPor}`,
      etiquetaEspera: null,
      textoVinetaTemporal: null,
    };
  }

  const enEspera =
    conv.esperando_respuesta !== undefined && conv.esperando_respuesta !== null
      ? Boolean(conv.esperando_respuesta)
      : conv.direccion === 'entrada';

  const sinRespuestaAlerta = Boolean(enEspera && conv.alerta_sin_respuesta);

  if (enEspera && !leidoPor) {
    return {
      codigo: 'SIN_LEER',
      enEspera: true,
      sinLeer: true,
      sinRespuestaAlerta: false,
      leidoPor: null,
      leidoHora: null,
      etiquetaPrincipal: 'Sin leer',
      etiquetaEspera: 'Chat a la espera',
      textoVinetaTemporal: 'Este chat no ha sido leído y el conductor está a la espera',
    };
  }

  if (enEspera && leidoPor && sinRespuestaAlerta) {
    return {
      codigo: 'LEIDO_SIN_RESPUESTA',
      enEspera: true,
      sinLeer: false,
      sinRespuestaAlerta: true,
      leidoPor,
      leidoHora: leidoHora || null,
      etiquetaPrincipal: leidoHora
        ? `Leído por ${leidoPor} (${leidoHora}) · Sin respuesta`
        : `Leído por ${leidoPor} · Sin respuesta`,
      etiquetaEspera: 'Chat a la espera',
      textoVinetaTemporal: leidoHora
        ? `Chat leído por ${leidoPor} a las ${leidoHora} pero sin respuesta — conductor a la espera`
        : `Chat leído por ${leidoPor} pero sin respuesta — conductor a la espera`,
    };
  }

  if (enEspera && leidoPor) {
    return {
      codigo: 'LEIDO_EN_ESPERA',
      enEspera: true,
      sinLeer: false,
      sinRespuestaAlerta: false,
      leidoPor,
      leidoHora: leidoHora || null,
      etiquetaPrincipal: leidoHora ? `Leído por ${leidoPor} · ${leidoHora}` : `Leído por ${leidoPor}`,
      etiquetaEspera: 'Chat a la espera',
      textoVinetaTemporal: null,
    };
  }

  const opSiglasRaw = conv.ultimo_msg_operador_siglas || (!esBotSalida ? leidoPor : '');
  const opSiglas = opSiglasRaw && String(opSiglasRaw).toUpperCase() !== 'BOT'
    ? normalizarSiglas(opSiglasRaw, '')
    : '';
  const opHoraSource = conv.ultimo_msg_operador_en || conv.creado_en;
  const opHora = opHoraSource ? formatearHoraCorta(opHoraSource) : '';

  if (opSiglas) {
    return {
      codigo: 'RESPONDIDO',
      enEspera: false,
      sinLeer: false,
      sinRespuestaAlerta: false,
      leidoPor: leidoPor || opSiglas,
      leidoHora: leidoHora || opHora || null,
      etiquetaPrincipal: opHora ? `Respondido por ${opSiglas} · ${opHora}` : `Respondido por ${opSiglas}`,
      etiquetaEspera: null,
      textoVinetaTemporal: null,
    };
  }

  return {
    codigo: 'SALIDA_BOT',
    enEspera: false,
    sinLeer: false,
    sinRespuestaAlerta: false,
    leidoPor: leidoPor || null,
    leidoHora: leidoHora || null,
    etiquetaPrincipal: esBotSalida ? 'Bot automático' : 'Atendido',
    etiquetaEspera: null,
    textoVinetaTemporal: null,
  };
}
