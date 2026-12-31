// ==============================================================================
// EVALUADOR PRINCIPAL DE CONTRASTE DE CARGA (FRONTEND)
// ==============================================================================

import { resolverFechaOperativa } from '../fechas.js';
import { extraerLimitesVentana } from '../viabilidadDescarga.js';
import { obtenerHoraActualEspana } from './horaEspana.js';
import { obtenerTurnoActual } from './turnoActual.js';
import { esDestinoTop } from './esTop.js';
import { haCargadoPedido } from './haCargado.js';
import { evaluarReglaMOM1, evaluarReglaMOM2, sumarDiasYYYYMMDD } from './reglasTurnos.js';

export function evaluarContrasteCarga(pedido, fechaRef = new Date(), fechaHoyOperativa = null) {
  if (!pedido) {
    return { requiereContraste: false, turno: 'DESCONOCIDO', motivo: '', esTop: false, haCargado: false };
  }

  const haCargado = haCargadoPedido(pedido);
  const nombreDestino = pedido.nombre_destino || pedido.lugar_destino || '';
  const esTop = esDestinoTop(nombreDestino);

  if (haCargado) {
    return { requiereContraste: false, turno: '', motivo: 'Carga ya efectuada', esTop, haCargado: true };
  }

  const estAlbaran = (pedido.estado_albaran || '').toLowerCase();
  if (['validado', 'aprobado'].includes(estAlbaran)) {
    return { requiereContraste: false, turno: '', motivo: 'Albarán ya validado', esTop, haCargado: false };
  }

  const { minutosDia, fechaYYYYMMDD } = obtenerHoraActualEspana(fechaRef || new Date());
  const turno = obtenerTurnoActual(minutosDia);

  const baseHoy = fechaHoyOperativa || fechaYYYYMMDD;
  const fechaManana = sumarDiasYYYYMMDD(baseHoy, 1);
  const fechaPed = resolverFechaOperativa(pedido);

  // VALIDACIÓN PRIORITARIA TOP: Hoy, Mañana o sin fecha programada
  if (esTop && (!fechaPed || fechaPed === baseHoy || fechaPed === fechaManana)) {
    return {
      requiereContraste: true,
      turno: turno.codigo,
      etiquetaTurno: `⭐ TOP (${turno.nombre})`,
      motivo: `Gran Cuenta TOP (${nombreDestino}) sin confirmación de carga`,
      esTop: true,
      haCargado: false
    };
  }

  const textoVentana = pedido.ventana_descarga_texto || pedido.hora_entrega_drive || pedido.periodo_descarga_tms || '';
  const limites = extraerLimitesVentana(textoVentana);
  const minFinDescarga = limites.minutosFin;

  let resRegla = null;
  if (turno.codigo === 'MOM1') {
    resRegla = evaluarReglaMOM1(fechaPed, baseHoy, minFinDescarga);
  } else if (turno.codigo === 'MOM2') {
    resRegla = evaluarReglaMOM2(fechaPed, baseHoy, fechaManana, minFinDescarga, limites.esDiaCompleto);
  }

  if (resRegla) {
    return { ...resRegla, esTop: false, haCargado: false };
  }

  return { requiereContraste: false, turno: turno.codigo, motivo: '', esTop: false, haCargado: false };
}
