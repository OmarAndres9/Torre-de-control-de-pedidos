import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluarAlertaHorariaPedido,
  coincideHorarioManual,
} from '../alertasHorario.js';

function fechaMadrid(hora, minuto) {
  // 2026-12-02 en Madrid es CET (UTC+1)
  return new Date(Date.UTC(2026, 11, 2, hora - 1, minuto, 0));
}

test('alertasHorario — pre-alerta 30m antes y alertas cada 15m (0m, 15m, 30m)', async (t) => {
  const basePedido = {
    pedido: '100500',
    nombre_destino: 'SuperCadena Central Getafe',
    fecha_descarga_tms: '2026-12-02',
    periodo_descarga_tms: '18:00',
    estado: 'En ruta',
    carga_confirmada_top: true,
  };

  await t.test('NO dispara alerta a las 17:20 (40 min antes)', () => {
    const r = evaluarAlertaHorariaPedido(basePedido, fechaMadrid(17, 20), '2026-12-02');
    assert.equal(r.tieneAlerta, false);
  });

  await t.test('Dispara Pre-alerta exactamente 30 min antes (17:30)', () => {
    const r = evaluarAlertaHorariaPedido(basePedido, fechaMadrid(17, 30), '2026-12-02');
    assert.equal(r.tieneAlerta, true);
    assert.equal(r.esPreventiva, true);
    assert.equal(r.hito, 'DESCARGA');
    assert.equal(r.minutosRestantes, 30);
    assert.equal(r.numeroAlerta, 0);
  });

  await t.test('Dispara Alerta #1 apenas se venció (18:00)', () => {
    const r = evaluarAlertaHorariaPedido(basePedido, fechaMadrid(18, 0), '2026-12-02');
    assert.equal(r.tieneAlerta, true);
    assert.equal(r.esPreventiva, false);
    assert.equal(r.numeroAlerta, 1);
    assert.equal(r.minutosVencidos, 0);
  });

  await t.test('Dispara Alerta #2 a los +15 minutos (18:15)', () => {
    const r = evaluarAlertaHorariaPedido(basePedido, fechaMadrid(18, 15), '2026-12-02');
    assert.equal(r.tieneAlerta, true);
    assert.equal(r.numeroAlerta, 2);
    assert.equal(r.minutosVencidos, 15);
  });

  await t.test('Dispara Alerta #3 a los +30 minutos (18:30)', () => {
    const r = evaluarAlertaHorariaPedido(basePedido, fechaMadrid(18, 30), '2026-12-02');
    assert.equal(r.tieneAlerta, true);
    assert.equal(r.numeroAlerta, 3);
    assert.equal(r.minutosVencidos, 30);
  });

  await t.test('Prioriza alerta de CARGA si no está cargado y venció su hora de carga', () => {
    const pedCarga = {
      pedido: '100501',
      lugar_origen: 'Fábrica Guadalajara',
      nombre_destino: 'CLIENTE_A Sevilla',
      fecha_carga_tms: '2026-12-02',
      hora_carga_drive: '10:00',
      fecha_descarga_tms: '2026-12-02',
      periodo_descarga_tms: '18:00',
      estado: 'Pendiente',
      carga_confirmada_top: false,
    };
    const r = evaluarAlertaHorariaPedido(pedCarga, fechaMadrid(10, 16), '2026-12-02');
    assert.equal(r.tieneAlerta, true);
    assert.equal(r.hito, 'CARGA');
    assert.equal(r.numeroAlerta, 2);
  });

  await t.test('Filtro horario manual "18:00" devuelve pedidos con cita o ventana a las 18:00 y excluye 00:01-23:59', () => {
    const p18 = { periodo_descarga_tms: '18:00' };
    const pVentana = { periodo_descarga_tms: '17:00 - 19:00' };
    const pAbierta = { periodo_descarga_tms: '00:01 - 23:59' };
    const p10 = { periodo_descarga_tms: '10:00' };

    assert.equal(coincideHorarioManual(p18, '18:00', 'DESCARGA'), true);
    assert.equal(coincideHorarioManual(pVentana, '18:00', 'DESCARGA'), true);
    assert.equal(coincideHorarioManual(pAbierta, '18:00', 'DESCARGA'), false);
    assert.equal(coincideHorarioManual(p10, '18:00', 'DESCARGA'), false);
  });

  await t.test('Filtro horario manual estilo Excel "-18:30" y "17:30-" encuentra parte de hora de carga/descarga', () => {
    const pCarga = { hora_carga_drive: '17:30 - 18:30', periodo_descarga_tms: '22:00' };
    const pCargaOtra = { hora_carga_drive: '16:00 - 17:00', periodo_descarga_tms: '22:00' };
    const pDesc = { periodo_descarga_tms: '17:30 - 18:30' };
    const pAbierta = { periodo_descarga_tms: '00:01 - 23:59' };

    assert.equal(coincideHorarioManual(pCarga, '-18:30', 'CARGA'), true);
    assert.equal(coincideHorarioManual(pCarga, '17:30-', 'CARGA'), true);
    assert.equal(coincideHorarioManual(pCargaOtra, '-18:30', 'CARGA'), false);
    assert.equal(coincideHorarioManual(pDesc, '-18:30', 'DESCARGA'), true);
    assert.equal(coincideHorarioManual(pCarga, '-18:30', 'AMBAS'), true);
    assert.equal(coincideHorarioManual(pAbierta, '-18:30', 'AMBAS'), false);
  });
});
