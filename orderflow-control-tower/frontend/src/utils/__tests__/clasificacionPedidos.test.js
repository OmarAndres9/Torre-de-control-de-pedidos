import assert from 'node:assert';
import {
  esPedidoCerradoOFinalizado,
  tieneSeguimientoActivo,
  esPedidoSinAsignar,
  esIncidenciaActiva,
  resolverContadoresSidebar,
} from '../clasificacionPedidos.js';

console.log('--- TEST 1: Partición disjunta exacta (sin doble conteo) ---');
const dataset = [
  // 1. Abierto sin gestor ni seguimiento (de TMS o pendiente limpio)
  { pedido: '1001', estado: 'Pendiente', gestor: '', responsable: '', conteo: 0, alerta: '' },
  // 2. Abierto con gestor de Excel (AP) y alerta CERRADO -> debe quedar abierto en Seguimiento, no finalizado
  { pedido: '1002', estado: 'Seguimiento 1', gestor: 'AP', responsable: '', conteo: 1, alerta: 'CERRADO' },
  // 3. Abierto tomado en web (responsable) sin gestor
  { pedido: '1003', estado: 'Disponible', gestor: '', responsable: 'operador@orderflow.demo', conteo: 0, alerta: 'PENDIENTE' },
  // 4. Abierto con estado "En seguimiento" sin gestor ni responsable
  { pedido: '1004', estado: 'En seguimiento', gestor: 'sin asignar', responsable: '', conteo: 0 },
  // 5. Finalizado por albarán (aunque conserve gestor y alerta)
  { pedido: '1005', estado: 'Seguimiento 1', gestor: 'JO', tiene_albaran: true, alerta: 'REVISAR', alerta2: true },
  // 6. Finalizado por estado
  { pedido: '1006', estado: 'Finalizado', gestor: 'NL', __status: 'partial_data' },
  // 7. Abierto liberado con contactos previos (conteo > 0) pero sin responsable/gestor ni estado de seguimiento
  { pedido: '1007', estado: 'Disponible', gestor: '', responsable: '', conteo: 2, alerta: 'OK' },
];

const sinAsignar = dataset.filter(esPedidoSinAsignar);
const seguimiento = dataset.filter(tieneSeguimientoActivo);
const finalizados = dataset.filter(esPedidoCerradoOFinalizado);

assert.deepStrictEqual(sinAsignar.map((p) => p.pedido), ['1001', '1007']);
assert.deepStrictEqual(seguimiento.map((p) => p.pedido), ['1002', '1003', '1004']);
assert.deepStrictEqual(finalizados.map((p) => p.pedido), ['1005', '1006']);
assert.strictEqual(sinAsignar.length + seguimiento.length + finalizados.length, dataset.length);

// Verificar cero solapamiento entre las tres bolsas
const todosClasificados = [...sinAsignar, ...seguimiento, ...finalizados].map((p) => p.pedido);
assert.strictEqual(new Set(todosClasificados).size, dataset.length);
console.log('✓ Partición disjunta OK');

console.log('--- TEST 2: esIncidenciaActiva ignora CERRADO/OK y finalizados ---');
// Finalizados nunca cuentan como incidencia activa aunque conserven flags
assert.strictEqual(esIncidenciaActiva({ pedido: '2001', tiene_albaran: true, alerta: 'REVISAR', alerta2: true, __status: 'partial_data' }), false);
assert.strictEqual(esIncidenciaActiva({ pedido: '2002', estado: 'Finalizado', __status: 'partial_data', alerta: 'PENDIENTE' }), false);

// Abiertos con marcadores neutros / cerrados no son incidencia
assert.strictEqual(esIncidenciaActiva({ pedido: '2003', estado: 'Seguimiento 1', alerta: 'CERRADO' }), false);
assert.strictEqual(esIncidenciaActiva({ pedido: '2004', estado: 'Seguimiento 1', alerta: 'cerrado' }), false);
assert.strictEqual(esIncidenciaActiva({ pedido: '2005', estado: 'Pendiente', alerta: 'OK' }), false);
assert.strictEqual(esIncidenciaActiva({ pedido: '2006', estado: 'Pendiente', alerta: '' }), false);
assert.strictEqual(esIncidenciaActiva({ pedido: '2007', estado: 'Pendiente', alerta: null }), false);

// Abiertos con incidencias reales sí son incidencia
assert.strictEqual(esIncidenciaActiva({ pedido: '2008', estado: 'Seguimiento 1', alerta: 'REVISAR' }), true);
assert.strictEqual(esIncidenciaActiva({ pedido: '2009', estado: 'Seguimiento 1', alerta: 'PENDIENTE' }), true);
assert.strictEqual(esIncidenciaActiva({ pedido: '2010', estado: 'Pendiente', alerta2: true, alerta: 'CERRADO' }), true);
assert.strictEqual(esIncidenciaActiva({ pedido: '2011', estado: 'Pendiente', __status: 'partial_data', alerta: 'CERRADO' }), true);
assert.strictEqual(esIncidenciaActiva({ pedido: '2012', estado: 'Incidencia en carga', alerta: '' }), true);
assert.strictEqual(esIncidenciaActiva({ pedido: '2013', estado: 'Retraso confirmado', alerta: 'OK' }), true);
console.log('✓ esIncidenciaActiva OK');

console.log('--- TEST 3: resolverContadoresSidebar refleja filtros activos ---');
const totalesBase = { hoy: 5972, seguimiento: 206, finalizados: 9367, alertas: 12 };

// 1. Pestaña finalizados con filtros (ej. 93 de 9367)
const resFinalizados = resolverContadoresSidebar({
  activeTab: 'finalizados',
  totales: totalesBase,
  tabFiltrado: { tab: 'finalizados', count: 93, total: 9367 },
});
assert.deepStrictEqual(resFinalizados, {
  hoy: 5972,
  seguimiento: 206,
  finalizados: 93,
  alertas: 12,
  filtradoPorTab: { hoy: false, seguimiento: false, finalizados: true, alertas: false },
});

// 2. Pestaña hoy con filtros (ej. 25 de 5972)
const resHoy = resolverContadoresSidebar({
  activeTab: 'hoy',
  totales: totalesBase,
  tabFiltrado: { tab: 'hoy', count: 25, total: 5972 },
});
assert.strictEqual(resHoy.hoy, 25);
assert.strictEqual(resHoy.filtradoPorTab.hoy, true);
assert.strictEqual(resHoy.finalizados, 9367);

// 3. Pestaña seguimiento con 0 resultados tras filtrar (NO debe caer al total 206)
const resCero = resolverContadoresSidebar({
  activeTab: 'seguimiento',
  totales: totalesBase,
  tabFiltrado: { tab: 'seguimiento', count: 0, total: 206 },
});
assert.strictEqual(resCero.seguimiento, 0);
assert.strictEqual(resCero.filtradoPorTab.seguimiento, true);

// 4. Cambio de pestaña con tabFiltrado desfasado no contamina la pestaña activa
const resDesfasado = resolverContadoresSidebar({
  activeTab: 'hoy',
  totales: totalesBase,
  tabFiltrado: { tab: 'finalizados', count: 93, total: 9367 },
});
assert.strictEqual(resDesfasado.hoy, 5972);
assert.strictEqual(resDesfasado.finalizados, 9367);
assert.strictEqual(resDesfasado.filtradoPorTab.hoy, false);
assert.strictEqual(resDesfasado.filtradoPorTab.finalizados, false);

// 5. Pestaña dashboard (Overview) aplica dashboardFiltrados a los 4 contadores
const resDash = resolverContadoresSidebar({
  activeTab: 'dashboard',
  totales: totalesBase,
  dashboardFiltrados: { hoy: 18, seguimiento: 9, finalizados: 44, alertas: 3 },
});
assert.deepStrictEqual(resDash, {
  hoy: 18,
  seguimiento: 9,
  finalizados: 44,
  alertas: 3,
  filtradoPorTab: { hoy: true, seguimiento: true, finalizados: true, alertas: true },
});

// 6. Otras pestañas (mapa, chat, buscador) usan totales sin flags de filtrado
for (const tab of ['mapa', 'chat', 'buscador']) {
  const resOtro = resolverContadoresSidebar({
    activeTab: tab,
    totales: totalesBase,
    dashboardFiltrados: { hoy: 18, seguimiento: 9, finalizados: 44, alertas: 3 },
    tabFiltrado: { tab: 'finalizados', count: 93, total: 9367 },
  });
  assert.deepStrictEqual(resOtro, {
    ...totalesBase,
    filtradoPorTab: { hoy: false, seguimiento: false, finalizados: false, alertas: false },
  });
}
console.log('✓ resolverContadoresSidebar OK');

console.log('--- TEST 4: Regla de albarán, estados cerrados con Pendiente e históricos ---');
// Cerrados por estado operativo aunque estado_albaran sea Pendiente o vacío
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3001', estado: 'Finalizado', estado_albaran: 'Pendiente' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3002', estado: 'En seguimiento', estado_pedido: 'Finalizado', estado_albaran: 'Pendiente' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3003', estado: 'En seguimiento', estado_pedido: 'Cerrado', estado_albaran: '' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3004', estado: 'En seguimiento', estado_pedido_gestion: 'Entregado', estado_albaran: 'Pendiente' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3005', estado: 'En seguimiento', estado_transporte: 'Completado', estado_albaran: 'Pendiente' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3006', estado: 'En seguimiento', estado_event_management: 'Salida del lugar de descarga', estado_albaran: 'Pendiente' }), true);

// Cerrados por albarán aprobado/validado o histórico heredado sin estado pendiente
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3007', estado: 'En seguimiento', estado_albaran: 'Validado' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3008', estado: 'En seguimiento', estado_albaran: 'Aprobado' }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3009', estado: 'Seguimiento 1', tiene_albaran: true }), true);
assert.strictEqual(esPedidoCerradoOFinalizado({ pedido: '3010', estado: 'Seguimiento 1', albaran_documento_url: 'https://old.local/pod.jpg' }), true);

// Abiertos: albarán pendiente de revisión, rechazado (incluso con URL vieja) o descargado sin cerrar
assert.strictEqual(
  esPedidoCerradoOFinalizado({
    pedido: '3011',
    estado: 'En seguimiento',
    estado_pedido: 'Descargado',
    estado_transporte: 'En destino',
    estado_event_management: 'Fin de descarga',
    estado_albaran: 'Recibido',
    tiene_albaran: true,
    albaran_documento_url: 'https://storage.local/pendiente.jpg',
  }),
  false
);
assert.strictEqual(
  esPedidoCerradoOFinalizado({
    pedido: '3012',
    estado: 'En seguimiento',
    estado_pedido: 'Descargado',
    estado_albaran: 'Requiere nueva foto',
    tiene_albaran: false,
    albaran_documento_url: 'https://storage.local/borrosa_vieja.jpg',
  }),
  false
);
assert.strictEqual(
  esPedidoCerradoOFinalizado({
    pedido: '3013',
    estado: 'En seguimiento',
    estado_pedido: 'Descargado',
    estado_event_management: 'Fin de descarga',
    estado_albaran: 'Pendiente',
  }),
  false
);
assert.strictEqual(
  esPedidoCerradoOFinalizado({
    pedido: '3014',
    estado: 'En seguimiento',
    estado_pedido: 'Descargado',
    estado_pedido_gestion: 'CERRADO',
    estado_albaran: 'Requiere nueva foto',
    tiene_albaran: false,
  }),
  false
);
console.log('✓ Regla de albarán e históricos OK');
