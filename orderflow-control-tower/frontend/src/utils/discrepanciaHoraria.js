import { resolverZonaPedido } from './zonas.js';
import { formatearVentanaHoraria } from './formatoOperativo.js';

// Utilidad para Deteccion de Discrepancia Horaria y Avisos de Demora
// Regla demostrada por Operador: Si la hora prevista (Drive/Conductor) es posterior
// a la hora contractual de TMS, se emite aviso de Demora en llegada al cliente.

export function parsearMinutos(horaTexto) {
  if (!horaTexto || typeof horaTexto !== 'string') return null;
  const match = horaTexto.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

/**
 * Extrae rango [inicioMin, finMin] de una ventana horaria (ej. "00:01 - 23:59" o "08:00 - 14:00").
 * Si solo hay una hora puntual ("08:00"), inicio y fin coinciden.
 */
export function parsearRangoMinutos(horaTexto) {
  if (!horaTexto || typeof horaTexto !== 'string') return null;
  const matches = [...horaTexto.matchAll(/(\d{1,2}):(\d{2})/g)];
  if (matches.length === 0) return null;
  const inicio = parseInt(matches[0][1], 10) * 60 + parseInt(matches[0][2], 10);
  const fin = matches.length >= 2
    ? parseInt(matches[matches.length - 1][1], 10) * 60 + parseInt(matches[matches.length - 1][2], 10)
    : inicio;
  return { inicio, fin, esVentana: matches.length >= 2 && fin > inicio };
}

/**
 * Evalua si existe retraso entre la cita/ventana pactada en TMS y la hora prevista en Drive/Ruta.
 * Si TMS es una ventana horaria (ej. "00:01 - 23:59" o "08:00 - 14:00"),
 * NO hay demora mientras la llegada prevista en Drive caiga dentro de la ventana;
 * solo hay demora cuando supera la hora límite de cierre (fin) por más de 15 minutos.
 * @returns {{ esDemora: boolean, minutosDemora: number, horaTMSStr: string, horaDriveStr: string }}
 */
export function evaluarDiscrepanciaHoraria(pedido) {
  if (!pedido) return { esDemora: false, minutosDemora: 0, horaTMSStr: '', horaDriveStr: '' };

  const rawTMS = formatearVentanaHoraria(pedido.periodo_descarga_tms || pedido.ventana_descarga_texto || '', '');
  const rawDrive = formatearVentanaHoraria(pedido.hora_entrega_drive || pedido.hora_drive || '', '');

  const rangoTMS = parsearRangoMinutos(rawTMS);
  const minDrive = parsearMinutos(rawDrive);

  if (!rangoTMS || minDrive === null) {
    return { esDemora: false, minutosDemora: 0, horaTMSStr: rawTMS, horaDriveStr: rawDrive };
  }

  // Ventana abierta de día completo (ej. 00:00-23:59 o 00:01-23:59): cualquier hora del mismo día está en plazo
  if (rangoTMS.esVentana && rangoTMS.inicio <= 5 && rangoTMS.fin >= 23 * 60 + 50) {
    return { esDemora: false, minutosDemora: 0, horaTMSStr: rawTMS, horaDriveStr: rawDrive };
  }

  // Comparar contra el fin de la ventana contractual (o la hora puntual si no hay rango)
  const limiteContractual = rangoTMS.esVentana ? rangoTMS.fin : rangoTMS.inicio;
  const dif = minDrive - limiteContractual;

  return {
    esDemora: dif > 15, // Considerar demora solo si supera el límite contractual por más de 15 minutos
    minutosDemora: dif > 0 ? dif : 0,
    horaTMSStr: rawTMS,
    horaDriveStr: rawDrive
  };
}

/**
 * Genera el cuerpo de correo/mensaje para notificar Demora en Llegada al Cliente
 */
export function generarPlantillaAvisoDemora(pedido) {
  if (!pedido) return '';
  const { minutosDemora, horaTMSStr, horaDriveStr } = evaluarDiscrepanciaHoraria(pedido);
  const horas = Math.floor(minutosDemora / 60);
  const mins = minutosDemora % 60;
  const tiempoDemoraStr = horas > 0 ? `${horas}h ${mins}min` : `${mins} minutos`;

  return [
    `🚨 AVISO DE DEMORA EN LLEGADA A DESTINO`,
    `----------------------------------------------------`,
    `PEDIDO / TRANSPORTE: #${pedido.pedido || 'S/N'}`,
    `CLIENTE: ${pedido.cliente || 'CLIENTE_B'} | ZONA: ${resolverZonaPedido(pedido)}`,
    `DESTINO: ${pedido.nombre_destino || pedido.lugar_destino || '-'} (${pedido.lugar_destino || ''})`,
    `MATRÍCULA / REMOLQUE: ${pedido.remolque || pedido.matricula || pedido.matricula_tms || 'Sin Matrícula'}`,
    `CONDUCTOR: ${pedido.conductor || pedido.ajeno || 'No Asignado'} (Tel: ${pedido.telefono || 'Sin teléfono'})`,
    `----------------------------------------------------`,
    `HORA PACTADA EN TMS: ${horaTMSStr || 'No indicada'}`,
    `HORA PREVISTA DE LLEGADA: ${horaDriveStr || 'No indicada'}`,
    `DEMORA ESTIMADA: +${tiempoDemoraStr}`,
    `----------------------------------------------------`,
    `MOTIVO / OBSERVACIÓN: Retraso en tránsito / descarga previa. Se solicita comunicación con punto de recepción para habilitar descarga fuera de horario.`
  ].join('\n');
}
