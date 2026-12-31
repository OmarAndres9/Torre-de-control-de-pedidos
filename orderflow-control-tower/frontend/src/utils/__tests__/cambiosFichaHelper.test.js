import test from 'node:test';
import assert from 'node:assert/strict';
import { indexarCambiosPorCampo, resolverCambiosDeBloque } from '../cambiosFichaHelper.js';

test('indexarCambiosPorCampo extrae valor anterior, actual y origen desde por_campo', () => {
  const mapa = indexarCambiosPorCampo({
    por_campo: [
      {
        campo: 'remolque',
        label: 'Remolque',
        total_cambios: 2,
        periodos: [
          { valor: 'R-0001-AAA', es_actual: false, origen_label: 'Registro previo' },
          { valor: 'R-0810-BCY', es_actual: true, desde: '2026-12-31T08:15:00Z', origen_label: 'Excel Zona Sur' },
        ],
      },
      {
        campo: 'hora_entrega_drive',
        label: 'Hora de entrega',
        total_cambios: 1,
        periodos: [
          { valor: '08:00 - 12:00', es_actual: false },
          { valor: '07:30 - 17:45', es_actual: true, origen_label: 'TMS' },
        ],
      },
    ],
  });

  assert.equal(mapa.remolque.anterior, 'R-0001-AAA');
  assert.equal(mapa.remolque.actual, 'R-0810-BCY');
  assert.equal(mapa.remolque.origen, 'Excel Zona Sur');
  assert.equal(mapa.hora_entrega_drive.anterior, '08:00 - 12:00');
});

test('resolverCambiosDeBloque detecta cambios en un bloque multi-campo y genera resumen', () => {
  const mapa = indexarCambiosPorCampo({
    por_campo: [
      {
        campo: 'remolque',
        label: 'Remolque',
        total_cambios: 1,
        periodos: [
          { valor: 'R-1111-BBB', es_actual: false },
          { valor: 'R-0810-BCY', es_actual: true, origen_label: 'Excel Zonas' },
        ],
      },
    ],
  });

  const bloqueEmpresa = resolverCambiosDeBloque(mapa, ['ajeno', 'matricula', 'remolque']);
  assert.equal(bloqueEmpresa.changed, true);
  assert.equal(bloqueEmpresa.items.length, 1);
  assert.match(bloqueEmpresa.previewText, /R-1111-BBB/);
  assert.match(bloqueEmpresa.summaryTooltip, /Remolque: "R-1111-BBB" → "R-0810-BCY"/);

  const bloqueConductor = resolverCambiosDeBloque(mapa, ['conductor', 'telefono']);
  assert.equal(bloqueConductor.changed, false);
  assert.equal(bloqueConductor.items.length, 0);
});
