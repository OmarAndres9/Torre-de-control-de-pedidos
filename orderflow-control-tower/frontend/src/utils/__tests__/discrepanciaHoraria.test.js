import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluarDiscrepanciaHoraria } from '../discrepanciaHoraria.js';

test('discrepanciaHoraria', async (t) => {
  await t.test('NO marca demora en ventana abierta 00:01 - 23:59 cuando Drive es 09:00', () => {
    const res = evaluarDiscrepanciaHoraria({
      periodo_descarga_tms: '00:01 - 23:59',
      hora_entrega_drive: '09:00',
    });
    assert.equal(res.esDemora, false);
    assert.equal(res.minutosDemora, 0);
  });

  await t.test('NO marca demora cuando Drive cae dentro de la ventana contractual (08:00 - 14:00 vs 11:30)', () => {
    const res = evaluarDiscrepanciaHoraria({
      periodo_descarga_tms: '08:00 - 14:00',
      hora_entrega_drive: '11:30',
    });
    assert.equal(res.esDemora, false);
    assert.equal(res.minutosDemora, 0);
  });

  await t.test('SI marca demora cuando Drive supera el fin de la ventana por más de 15 min (08:00 - 10:00 vs 11:00)', () => {
    const res = evaluarDiscrepanciaHoraria({
      periodo_descarga_tms: '08:00 - 10:00',
      hora_entrega_drive: '11:00',
    });
    assert.equal(res.esDemora, true);
    assert.equal(res.minutosDemora, 60);
  });

  await t.test('SI marca demora en cita puntual fija (08:00 vs 09:00)', () => {
    const res = evaluarDiscrepanciaHoraria({
      periodo_descarga_tms: '08:00',
      hora_entrega_drive: '09:00',
    });
    assert.equal(res.esDemora, true);
    assert.equal(res.minutosDemora, 60);
  });
});
