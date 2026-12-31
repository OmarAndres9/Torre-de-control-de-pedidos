import assert from 'node:assert/strict';
import {
  normalizarSiglas,
  derivarSiglasUsuario,
  construirTrazabilidadWhatsApp,
  construirTrazabilidadTelefonia,
  normalizarTelefonoTelefonia,
  esMensajeAutomaticoBot,
  resolverEstadoLecturaConversacion,
} from '../trazabilidadComunicaciones.js';

const contieneEmoji = (str) => /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(String(str || ''));

console.log('--- TEST 1: Siglas y trazabilidad automática WhatsApp / Telefonía IP ---');
assert.strictEqual(normalizarSiglas(' cv '), 'CV');
assert.strictEqual(derivarSiglasUsuario({ email: 'admin@orderflow.demo' }), 'OM');
assert.strictEqual(derivarSiglasUsuario({ nombre: 'Carlos Vega', email: 'cvega@orderflow.demo' }), 'CV');
assert.strictEqual(derivarSiglasUsuario({ nombre: 'Laura Méndez' }), 'LM');

const fechaFija = new Date(2026, 10, 25, 11, 32, 0);
const trazaWa = construirTrazabilidadWhatsApp('cv', fechaFija);
assert.strictEqual(trazaWa, 'MENSAJE ENVIADO A LAS 11:32 POR CV VIA WHATSAPP');
assert.strictEqual(contieneEmoji(trazaWa), false);

const trazaTelefonia = construirTrazabilidadTelefonia('cv', fechaFija);
assert.strictEqual(trazaTelefonia, 'LLAMADA REALIZADA A LAS 11:32 POR CV VIA TELEFONIA_IP');
assert.strictEqual(contieneEmoji(trazaTelefonia), false);
console.log('✓ Siglas y trazabilidad automática OK');

console.log('--- TEST 2: Normalización teléfono Telefonía IP ---');
assert.deepStrictEqual(normalizarTelefonoTelefonia('600 00 01 01'), {
  dialUrl: 'tel:+34600000101',
  numeroLimpio: '+34600000101',
  valido: true,
});
assert.deepStrictEqual(normalizarTelefonoTelefonia('+34 600 000 102'), {
  dialUrl: 'tel:+34600000102',
  numeroLimpio: '+34600000102',
  valido: true,
});
assert.strictEqual(normalizarTelefonoTelefonia('Sin Teléfono').valido, false);
console.log('✓ Normalización Telefonía IP OK');

console.log('--- TEST 3: Máquina de estados de lectura y Chat a la espera (cero emojis) ---');
const estadoSinLeer = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'entrada',
  esperando_respuesta: true,
  creado_en: fechaFija.toISOString(),
});
assert.strictEqual(estadoSinLeer.codigo, 'SIN_LEER');
assert.strictEqual(estadoSinLeer.enEspera, true);
assert.strictEqual(estadoSinLeer.sinLeer, true);
assert.strictEqual(estadoSinLeer.etiquetaPrincipal, 'Sin leer');
assert.strictEqual(estadoSinLeer.etiquetaEspera, 'Chat a la espera');
assert.strictEqual(
  estadoSinLeer.textoVinetaTemporal,
  'Este chat no ha sido leído y el conductor está a la espera'
);
assert.strictEqual(contieneEmoji(estadoSinLeer.textoVinetaTemporal), false);

const estadoLeidoEnEspera = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'entrada',
  esperando_respuesta: true,
  leido_por_siglas: 'OM',
  leido_en: fechaFija.toISOString(),
  alerta_sin_respuesta: false,
});
assert.strictEqual(estadoLeidoEnEspera.codigo, 'LEIDO_EN_ESPERA');
assert.strictEqual(estadoLeidoEnEspera.enEspera, true);
assert.strictEqual(estadoLeidoEnEspera.etiquetaPrincipal, 'Leído por OM · 11:32');
assert.strictEqual(estadoLeidoEnEspera.etiquetaEspera, 'Chat a la espera');
assert.strictEqual(contieneEmoji(estadoLeidoEnEspera.etiquetaPrincipal), false);

const estadoSinRespuesta = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'entrada',
  esperando_respuesta: true,
  leido_por_siglas: 'OM',
  leido_en: fechaFija.toISOString(),
  alerta_sin_respuesta: true,
});
assert.strictEqual(estadoSinRespuesta.codigo, 'LEIDO_SIN_RESPUESTA');
assert.strictEqual(estadoSinRespuesta.sinRespuestaAlerta, true);
assert.strictEqual(estadoSinRespuesta.etiquetaPrincipal, 'Leído por OM (11:32) · Sin respuesta');
assert.strictEqual(estadoSinRespuesta.etiquetaEspera, 'Chat a la espera');
assert.strictEqual(
  estadoSinRespuesta.textoVinetaTemporal,
  'Chat leído por OM a las 11:32 pero sin respuesta — conductor a la espera'
);

const fechaResp = new Date(2026, 10, 25, 11, 34, 0);
const estadoRespondido = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'salida',
  esperando_respuesta: false,
  leido_por_siglas: 'OM',
  leido_en: fechaFija.toISOString(),
  ultimo_msg_operador_siglas: 'OM',
  ultimo_msg_operador_en: fechaResp.toISOString(),
  alerta_sin_respuesta: false,
});
assert.strictEqual(estadoRespondido.codigo, 'RESPONDIDO');
assert.strictEqual(estadoRespondido.enEspera, false);
assert.strictEqual(estadoRespondido.etiquetaEspera, null);
assert.strictEqual(estadoRespondido.etiquetaPrincipal, 'Respondido por OM · 11:34');

assert.strictEqual(esMensajeAutomaticoBot('Hemos registrado tu entrega para el pedido #123.'), true);
assert.strictEqual(esMensajeAutomaticoBot('Hola chofer, ¿dónde estás?'), false);

console.log('--- TEST 4: El Bot NUNCA cuenta como leído hasta supervisión de gestor ---');
const estadoBotSinSupervisar = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'salida',
  texto: '¡Perfecto! Anotamos que llegas a tiempo a la descarga del viaje *#TEST-1*.',
  ultimo_msg_es_bot: true,
  ultimo_msg_operador_siglas: 'BOT',
  esperando_respuesta: false, // incluso si llegara false, el bot sin gestor humano DEBE ser sin leer
  leido_por_siglas: null,
  creado_en: fechaFija.toISOString(),
});
assert.strictEqual(estadoBotSinSupervisar.codigo, 'SIN_LEER');
assert.strictEqual(estadoBotSinSupervisar.sinLeer, true);
assert.strictEqual(estadoBotSinSupervisar.enEspera, true);
assert.strictEqual(estadoBotSinSupervisar.leidoPor, null);
assert.strictEqual(estadoBotSinSupervisar.botPendienteSupervision, true);
assert.strictEqual(contieneEmoji(estadoBotSinSupervisar.etiquetaPrincipal), false);

const estadoBotFalsoLeido = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'salida',
  texto: 'Marcamos el viaje *#TEST-1* como DESCARGADO.',
  ultimo_msg_es_bot: true,
  leido_por_siglas: 'BOT',
  leido_en: fechaFija.toISOString(),
});
assert.strictEqual(estadoBotFalsoLeido.codigo, 'SIN_LEER');
assert.strictEqual(estadoBotFalsoLeido.sinLeer, true);
assert.strictEqual(estadoBotFalsoLeido.leidoPor, null);

const estadoBotSupervisado = resolverEstadoLecturaConversacion({
  telefono: '34600112233',
  direccion: 'salida',
  texto: '¡Perfecto! Anotamos que llegas a tiempo a la descarga del viaje *#TEST-1*.',
  ultimo_msg_es_bot: true,
  ultimo_msg_operador_siglas: 'BOT',
  leido_por_siglas: 'OM',
  leido_en: fechaResp.toISOString(),
});
assert.strictEqual(estadoBotSupervisado.codigo, 'BOT_SUPERVISADO');
assert.strictEqual(estadoBotSupervisado.sinLeer, false);
assert.strictEqual(estadoBotSupervisado.enEspera, false);
assert.strictEqual(estadoBotSupervisado.leidoPor, 'OM');
assert.strictEqual(estadoBotSupervisado.etiquetaPrincipal, 'Supervisado por OM · 11:34');
console.log('✓ Máquina de estados de lectura + supervisión humana OK');
