import assert from 'node:assert';
import {
  extraerCamposDeCambio,
  construirAlertaResumenPedido,
  agruparAlertasCambiosPorPedido,
  parseTimestampMs,
  esCambioNoLeido,
  clasificarCambiosPorEstado,
  marcarPedidoComoVisto,
  marcarTodosComoVistos,
  formatearTiempoRelativoCambio,
} from '../cambiosGlobales.js';

console.log('--- TEST 1: Agrupa múltiples eventos por pedido en una sola alerta ---');
const rawItems = [
  {
    id: '20',
    pedido: '28194502',
    tipo_evento: 'CAMBIO_DATO',
    origen_label: 'Excel · CONSOLIDADO_OPERATIVO.xlsx',
    autor: 'Equipo de Operaciones',
    creado_en: '2026-11-20T07:15:04Z',
    resumen:
      'Hora de carga: (vacío) → 26,4 | Fecha de carga: (vacío) → 2026-11-11 | Lugar de descarga: (vacío) → La Rinconada (Sevilla) | Nombre destino: (vacío) → Refrescos Envasados del Sur, S.L.U. | Periodo TMS: (vacío) → 00:01 - 23:59',
    cambios: {
      hora_drive: { label: 'Hora de carga', antes: '(vacío)', despues: '26,4' },
      fecha_drive: { label: 'Fecha de carga', antes: '(vacío)', despues: '2026-11-11' },
      lugar_destino: { label: 'Lugar de descarga', antes: '(vacío)', despues: 'La Rinconada (Sevilla)' },
      nombre_destino: { label: 'Nombre destino', antes: '(vacío)', despues: 'Refrescos Envasados del Sur, S.L.U.' },
      periodo_descarga_tms: { label: 'Periodo TMS', antes: '(vacío)', despues: '00:01 - 23:59' },
    },
  },
  {
    id: '19',
    pedido: '28194502',
    tipo_evento: 'CAMBIO_DATO',
    origen_label: 'Excel Zona Sur',
    autor: 'Ana',
    creado_en: '2026-11-20T06:00:00Z',
    resumen: 'Conductor: (vacío) → Pedro | Hora de carga: 08:00 → 09:00',
    cambios: {
      conductor: { label: 'Conductor', antes: '(vacío)', despues: 'Pedro' },
      hora_drive: { label: 'Hora de carga', antes: '08:00', despues: '09:00' },
    },
  },
  {
    id: '18',
    pedido: '28203220',
    tipo_evento: 'CAMBIO_DATO',
    origen_label: 'Excel · CONSOLIDADO_OPERATIVO.xlsx',
    resumen: 'Hora de carga: (vacío) → 07:30 - 17:45 | Fecha de carga: (vacío) → 2026-11-11',
  },
  {
    id: '17',
    pedido: '28199999',
    tipo_evento: 'SOLICITUD_CORRECCION',
    origen_label: 'Solicitud a Norte',
    resumen: 'Corrección solicitada (Hora de entrega)',
    campos_afectados: ['Hora de entrega'],
  },
  {
    id: '16',
    pedido: '   ',
    tipo_evento: 'CAMBIO_DATO',
    resumen: 'Campo: a → b',
  },
];

const agrupados = agruparAlertasCambiosPorPedido(rawItems);
assert.strictEqual(agrupados.length, 3);
assert.deepStrictEqual(agrupados.map((x) => x.pedido), ['28194502', '28203220', '28199999']);

const p1 = agrupados[0];
assert.strictEqual(p1.total_eventos, 2);
assert.strictEqual(p1.total_campos, 6);
assert.strictEqual(p1.autor, 'Equipo de Operaciones');
assert.strictEqual(
  p1.alerta_resumen,
  'Alerta de cambio · 6 campos modificados (Hora de carga, Fecha de carga, Lugar de descarga y 3 más)'
);
assert.strictEqual(p1.alerta_resumen.includes('26,4'), false);
assert.strictEqual(p1.alerta_resumen.includes('(vacío)'), false);

const p2 = agrupados[1];
assert.strictEqual(p2.total_eventos, 1);
assert.deepStrictEqual(p2.campos_afectados, ['Hora de carga', 'Fecha de carga']);
assert.strictEqual(
  p2.alerta_resumen,
  'Alerta de cambio · 2 campos modificados (Hora de carga, Fecha de carga)'
);
assert.strictEqual(p2.alerta_resumen.includes('07:30'), false);

const p3 = agrupados[2];
assert.strictEqual(p3.alerta_resumen, 'Solicitud de corrección · Hora de entrega');
console.log('✓ Agrupación por pedido OK');

console.log('--- TEST 2: Passthrough de elementos ya agrupados desde backend ---');
const preGrouped = [
  {
    id: '30',
    pedido: '28000001',
    tipo_evento: 'CAMBIO_DATO',
    total_eventos: 4,
    campos_afectados: ['Remolque'],
    alerta_resumen: 'Alerta de cambio · 1 campo modificado (Remolque)',
  },
];
const pass = agruparAlertasCambiosPorPedido(preGrouped);
assert.strictEqual(pass.length, 1);
assert.strictEqual(pass[0].total_eventos, 4);
assert.strictEqual(pass[0].alerta_resumen, 'Alerta de cambio · 1 campo modificado (Remolque)');
console.log('✓ Passthrough OK');

console.log('--- TEST 3: Fallback cuando no hay campos identificables ---');
assert.deepStrictEqual(extraerCamposDeCambio({ resumen: 'Sin separadores' }), []);
assert.strictEqual(
  construirAlertaResumenPedido({ tipo_evento: 'CAMBIO_DATO', resumen: 'Sin formato' }),
  'Alerta de cambio · Abre la ficha para ver todo lo que cambió'
);
assert.strictEqual(
  construirAlertaResumenPedido({ tipo_evento: 'SOLICITUD_CORRECCION' }),
  'Solicitud de corrección registrada · Abre la ficha para ver el detalle'
);
console.log('✓ Fallbacks OK');

console.log('--- TEST 4: Cambios entre turnos, sin conexión y marcado como visto ---');
const ahora = Date.parse('2026-11-25T08:00:00Z');
const finTurnoAyer = Date.parse('2026-11-24T18:00:00Z');
const estadoTurnoAyer = { lastSeenAt: finTurnoAyer, seenByPedido: {} };

const cambioAntesCerrarAyer = { pedido: '28000010', creado_en: '2026-11-24T17:30:00Z', alerta_resumen: 'Remolque' };
const cambioMananaHoy = { pedido: '28000020', creado_en: '2026-11-25T07:15:00Z', alerta_resumen: 'Hora de entrega' };
const cambioHace3Dias = { pedido: '28000030', creado_en: '2026-11-22T06:00:00Z', alerta_resumen: 'Teléfono' };

assert.strictEqual(parseTimestampMs('2026-11-25T08:00:00Z'), ahora);
assert.strictEqual(parseTimestampMs('invalid'), null);

// Con lastSeenAt de ayer al terminar turno: el cambio de esta mañana SÍ es no leído, el de antes de salir NO
assert.strictEqual(esCambioNoLeido(cambioMananaHoy, estadoTurnoAyer, ahora), true);
assert.strictEqual(esCambioNoLeido(cambioAntesCerrarAyer, estadoTurnoAyer, ahora), false);

// Sin lastSeenAt previo (navegador/sesión nueva): detecta últimas 24h e ignora cambios de hace 3 días (> 48h)
assert.strictEqual(esCambioNoLeido(cambioMananaHoy, null, ahora, 24), true);
assert.strictEqual(esCambioNoLeido(cambioAntesCerrarAyer, null, ahora, 24), true);
assert.strictEqual(esCambioNoLeido(cambioHace3Dias, null, ahora, 24), false);

// Incluso con lastSeenAt antiguo, un cambio de hace 50h rota automáticamente fuera de Sin revisar (> 48h)
const cambio50h = { pedido: '28000040', creado_en: '2026-11-23T05:00:00Z', alerta_resumen: 'Destino' };
assert.strictEqual(esCambioNoLeido(cambio50h, { lastSeenAt: Date.parse('2026-11-20T00:00:00Z'), seenByPedido: {} }, ahora), false);

// Clasificación completa + mapaModificadosPorPedido permanente
const clasif = clasificarCambiosPorEstado(
  [cambioMananaHoy, cambioAntesCerrarAyer, cambioHace3Dias],
  estadoTurnoAyer,
  ahora,
  24
);
assert.strictEqual(clasif.todos.length, 3);
assert.deepStrictEqual(clasif.noLeidos.map((x) => x.pedido), ['28000020']);
assert.deepStrictEqual(clasif.ultimas24h.map((x) => x.pedido), ['28000020', '28000010']);
assert.strictEqual(Boolean(clasif.mapaNoLeidosPorPedido['28000020']), true);
assert.strictEqual(Boolean(clasif.mapaNoLeidosPorPedido['28000010']), false);
assert.strictEqual(Boolean(clasif.mapaModificadosPorPedido['28000020']), true);
assert.strictEqual(Boolean(clasif.mapaModificadosPorPedido['28000010']), true);

// Marcar un pedido individual como visto -> deja de estar no leído, pero si vuelve a cambiar más tarde vuelve a avisar
const estadoTrasVerUno = marcarPedidoComoVisto(estadoTurnoAyer, '28000020', cambioMananaHoy.creado_en, ahora);
assert.strictEqual(esCambioNoLeido(cambioMananaHoy, estadoTrasVerUno, ahora), false);
const cambioPosteriorMismoPedido = { pedido: '28000020', creado_en: '2026-11-25T09:00:00Z' };
assert.strictEqual(esCambioNoLeido(cambioPosteriorMismoPedido, estadoTrasVerUno, ahora + 3600000), true);

// Marcar todos como vistos -> deja noLeidos en 0, pero mapaModificadosPorPedido conserva la marca permanente y un cambio nuevo vuelve a avisar
const estadoTodoVisto = marcarTodosComoVistos(estadoTurnoAyer, [cambioMananaHoy, cambioAntesCerrarAyer], ahora);
const clasifVisto = clasificarCambiosPorEstado([cambioMananaHoy, cambioAntesCerrarAyer], estadoTodoVisto, ahora);
assert.strictEqual(clasifVisto.noLeidos.length, 0);
assert.strictEqual(Boolean(clasifVisto.mapaModificadosPorPedido['28000020']), true);
assert.strictEqual(Boolean(clasifVisto.mapaModificadosPorPedido['28000010']), true);
assert.strictEqual(esCambioNoLeido(cambioPosteriorMismoPedido, estadoTodoVisto, ahora + 3600000), true);

// Tiempo relativo
assert.strictEqual(formatearTiempoRelativoCambio('2026-11-25T07:59:40Z', ahora), 'ahora');
assert.strictEqual(formatearTiempoRelativoCambio('2026-11-25T07:45:00Z', ahora), 'hace 15 min');
assert.strictEqual(formatearTiempoRelativoCambio('2026-11-25T05:00:00Z', ahora), 'hace 3 h');
assert.match(formatearTiempoRelativoCambio('2026-11-22T06:00:00Z', ahora), /^\d{2}\/\d{2} \d{2}:\d{2}$/);
console.log('✓ Cambios entre turnos y marcado como visto OK');
