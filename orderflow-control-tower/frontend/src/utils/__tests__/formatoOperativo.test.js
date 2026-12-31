import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  limpiarSegmentoHora,
  dividirVentanasHorarias,
  formatearVentanaHoraria,
  dividirParadasDestino,
  esPedidoMultiparadaTexto,
} from '../formatoOperativo.js';
import { extraerLimitesVentana } from '../viabilidadDescarga.js';

describe('formatoOperativo', () => {
  it('elimina prefijos 1899-12-31 y 31/12/1899 y normaliza horas', () => {
    assert.deepEqual(dividirVentanasHorarias('1899-12-31 06:00:00'), ['06:00']);
    assert.deepEqual(dividirVentanasHorarias('31/12/1899 6:00:00'), ['06:00']);
    assert.deepEqual(
      dividirVentanasHorarias('31/12/1899 6:00:00 / 31/12/1899 18:00:00'),
      ['06:00', '18:00']
    );
    assert.deepEqual(
      dividirVentanasHorarias('08:00 - 10:00 / 14:00 - 16:00'),
      ['08:00 - 10:00', '14:00 - 16:00']
    );
    assert.equal(limpiarSegmentoHora('1899-12-31 08:30:00 - 14:00:00'), '08:30 - 14:00');
    assert.equal(formatearVentanaHoraria('31/12/1899 6:00:00'), '06:00');
  });

  it('extrae límites de ventana limpia en viabilidadDescarga sin partir 31/12/1899', () => {
    const res = extraerLimitesVentana('31/12/1899 6:00:00', 1);
    assert.equal(res.minutosInicio, 360);
    assert.equal(res.textoLimpio, '06:00');
  });

  it('evita falsos splits multiparada en S/N y C/ pero sí divide destinos reales', () => {
    assert.deepEqual(
      dividirParadasDestino('SuperCadena Central S.A. Pqe Empresarial S/n Antequera 29200 ES'),
      ['SuperCadena Central S.A. Pqe Empresarial S/n Antequera 29200 ES']
    );
    assert.deepEqual(
      dividirParadasDestino('C/ Industria S/N Valencia'),
      ['C/ Industria S/N Valencia']
    );
    assert.deepEqual(
      dividirParadasDestino('SuperCadena Central S/n Antequera / HiperMercado Norte Sevilla'),
      ['SuperCadena Central S/n Antequera', 'HiperMercado Norte Sevilla']
    );
    assert.deepEqual(
      dividirParadasDestino('Alcorcón/Leganés'),
      ['Alcorcón', 'Leganés']
    );
    assert.equal(
      esPedidoMultiparadaTexto({
        lugar_destino: 'SuperCadena Central S.A. Pqe Empresarial S/n Antequera 29200 ES',
        hora_entrega_drive: '31/12/1899 6:00:00',
        referencia: '123456',
      }),
      false
    );
    assert.equal(
      esPedidoMultiparadaTexto({
        lugar_destino: 'SuperCadena Central S/n Antequera / HiperMercado Norte Sevilla',
        referencia: '123456',
      }),
      true
    );
  });
});
