// Test suite for contrasteTurnos.js
import assert from 'node:assert';
import {
  TOP_KEYWORDS,
  esDestinoTop,
  obtenerTurnoActual,
  haCargadoPedido,
  evaluarContrasteCarga,
  siguienteEstadoDescarga,
  siguienteModoVigilancia
} from '../contrasteTurnos.js';

console.log('--- TEST 1: TOP Keywords Detection ---');
assert.strictEqual(esDestinoTop('CENTRO COMERCIAL HIPERMERCADO NORTE EL SALER'), true);
assert.strictEqual(esDestinoTop('SUPERCADENA CENTRAL BLOQUE LOGISTICO'), true);
assert.strictEqual(esDestinoTop('MERCADOS IBERICOS S.COOP.V.'), true);
assert.strictEqual(esDestinoTop('DISTRIBUIDORA SUR SUPERMERCADOS'), true);
assert.strictEqual(esDestinoTop('GRUPO COMERCIAL ESTE VALENCIA'), true);
assert.strictEqual(esDestinoTop('GRUPO COMERCIAL ESTE GOYA'), true);
assert.strictEqual(esDestinoTop('PLATAFORMA GCE MADRID'), true);
assert.strictEqual(esDestinoTop('SUPERMERCADOS CADENA GLOBAL'), true);
assert.strictEqual(esDestinoTop('TALLERES HERMANOS LOPEZ'), false);
console.log('✓ TOP Keywords Detection OK');

console.log('--- TEST 2: Turno Horario España ---');
// 08:30 (510 min) -> MOM1
assert.strictEqual(obtenerTurnoActual(510).codigo, 'MOM1');
// 15:00 (900 min) -> MOM2
assert.strictEqual(obtenerTurnoActual(900).codigo, 'MOM2');
// 23:30 (1410 min) -> NOCTURNO
assert.strictEqual(obtenerTurnoActual(1410).codigo, 'NOCTURNO');
// 03:00 (180 min) -> NOCTURNO
assert.strictEqual(obtenerTurnoActual(180).codigo, 'NOCTURNO');
console.log('✓ Turno Horario España OK');

console.log('--- TEST 3: Carga Efectuada ---');
assert.strictEqual(haCargadoPedido({ carga_confirmada_top: true }), true);
assert.strictEqual(haCargadoPedido({ estado_pedido: 'Recogido' }), true);
assert.strictEqual(haCargadoPedido({ estado_transporte: 'En ruta' }), true);
assert.strictEqual(haCargadoPedido({ estado: 'Finalizado' }), true);
assert.strictEqual(haCargadoPedido({ estado_pedido: 'Pendiente', carga_confirmada_top: false }), false);
console.log('✓ Carga Efectuada OK');

console.log('--- TEST 4: Evaluación de Franjas y Reglas ---');
// MOM1: 06:00 - 13:59. Ref: 2026-10-15 10:00:00 Madrid (minutos: 600)
// Pedido con descarga a las 14:00 (<= 17:59) -> Requiere Contraste Carga
const fechaMOM1 = new Date('2026-10-15T10:00:00+02:00');
const pedidoMOM1 = {
  fecha_descarga_tms: '2026-10-15',
  ventana_descarga_texto: '14:00 - 16:00',
  estado_pedido: 'Pendiente'
};
const resMOM1 = evaluarContrasteCarga(pedidoMOM1, fechaMOM1);
assert.strictEqual(resMOM1.requiereContraste, true);
assert.strictEqual(resMOM1.turno, 'MOM1');

// MOM2: 14:00 - 21:59. Ref: 2026-10-15 16:00:00 Madrid (minutos: 960)
// Pedido de mañana con descarga a las 09:00 (<= 11:59) -> Requiere Contraste Carga
const fechaMOM2 = new Date('2026-10-15T16:00:00+02:00');
const pedidoManana = {
  fecha_descarga_tms: '2026-10-16',
  ventana_descarga_texto: '08:00 - 10:00',
  estado_pedido: 'Pendiente'
};
const resMOM2 = evaluarContrasteCarga(pedidoManana, fechaMOM2);
assert.strictEqual(resMOM2.requiereContraste, true);
assert.strictEqual(resMOM2.turno, 'MOM2');

// Nocturno: 22:00 - 05:59. Ref: 2026-10-15 23:30:00 Madrid (minutos: 1410)
// Destino TOP: SUPERCADENA CENTRAL sin cargar -> Requiere Contraste Carga
const fechaNoc = new Date('2026-10-15T23:30:00+02:00');
const pedidoNoc = {
  nombre_destino: 'SUPERCADENA CENTRAL BLOQUE LOGISTICO ABRERA',
  estado_pedido: 'Pendiente'
};
const resNoc = evaluarContrasteCarga(pedidoNoc, fechaNoc);
assert.strictEqual(resNoc.requiereContraste, true);
assert.strictEqual(resNoc.esTop, true);

// Nocturno: pedido TOP antiguo (otro mes) NO debe saturar el contraste nocturno
const pedidoNocAntiguo = {
  nombre_destino: 'SUPERCADENA CENTRAL BLOQUE LOGISTICO ABRERA',
  fecha_descarga_tms: '2026-10-01',
  estado_pedido: 'Pendiente'
};
assert.strictEqual(evaluarContrasteCarga(pedidoNocAntiguo, fechaNoc, '2026-10-15').requiereContraste, false);

// Regla Crítica 1: Si confirma carga, desaparece contraste
const pedidoConfirmado = {
  ...pedidoNoc,
  carga_confirmada_top: true
};
assert.strictEqual(evaluarContrasteCarga(pedidoConfirmado, fechaNoc).requiereContraste, false);
console.log('✓ Evaluación de Franjas y Reglas OK');

console.log('--- TEST 5: Switches y Ciclos ---');
assert.strictEqual(siguienteEstadoDescarga('Pendiente'), 'Contrastada');
assert.strictEqual(siguienteEstadoDescarga('Contrastada'), 'Descargada');
assert.strictEqual(siguienteEstadoDescarga('Descargada'), 'Pendiente');

assert.strictEqual(siguienteModoVigilancia('NORMAL'), 'MINIMA');
assert.strictEqual(siguienteModoVigilancia('MINIMA'), 'SOLO_GESTOR');
assert.strictEqual(siguienteModoVigilancia('SOLO_GESTOR'), 'NORMAL');
console.log('✓ Switches y Ciclos OK');

console.log('¡TODOS LOS TESTS DE CONTRASTETURNOS PASARON CON ÉXITO!');
