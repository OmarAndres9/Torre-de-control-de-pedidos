import { evaluarContrasteCarga } from './evaluarContraste.js';
import { haCargadoPedido } from './haCargado.js';
import { esDestinoTop } from './esTop.js';
import { obtenerTurnoActual } from './turnoActual.js';
import { obtenerHoraActualEspana } from './horaEspana.js';

/**
 * Resuelve la regla horaria completa para SeguimientoExcel.jsx (<100 líneas)
 * Provee: requiereContraste, haCargado, esTop, motivoContraste, turnoCodigo, etiquetaBadge, badgeClass, tooltip
 */
export function resolverReglaHorariaCompleta(pedido, fechaRef = new Date(), fechaHoyOperativa = null) {
  if (!pedido) {
    return {
      requiereContraste: false,
      haCargado: false,
      esTop: false,
      motivoContraste: '',
      turnoCodigo: 'DESCONOCIDO',
      etiquetaBadge: 'Sin Turno',
      badgeClass: 'bg-slate-100 text-slate-500 border-slate-300',
      tooltip: ''
    };
  }

  const evalCarga = evaluarContrasteCarga(pedido, fechaRef, fechaHoyOperativa);
  const { minutosDia } = obtenerHoraActualEspana(fechaRef || new Date());
  const turno = obtenerTurnoActual(minutosDia);

  const nombreDestino = pedido.nombre_destino || pedido.lugar_destino || '';
  const esTop = evalCarga.esTop ?? esDestinoTop(nombreDestino);
  const haCargado = evalCarga.haCargado ?? haCargadoPedido(pedido);

  let etiquetaBadge = turno.nombre;
  let badgeClass = 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300';
  let tooltip = `${turno.nombre} (${turno.franja})`;

  if (esTop) {
    etiquetaBadge = `⭐ TOP ${turno.codigo}`;
    badgeClass = 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 border-amber-300 animate-pulse';
    tooltip = `Cuenta TOP Prioritaria: ${nombreDestino} - ${turno.nombre}`;
  } else if (turno.codigo === 'MOM1') {
    etiquetaBadge = 'MOM1 (Mañana)';
    badgeClass = 'bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-200 border-sky-300';
  } else if (turno.codigo === 'MOM2') {
    etiquetaBadge = 'MOM2 (Tarde)';
    badgeClass = 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-200 border-orange-300';
  } else if (turno.codigo === 'NOCTURNO') {
    etiquetaBadge = 'Nocturno';
    badgeClass = 'bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-200 border-purple-300';
  }

  return {
    requiereContraste: Boolean(evalCarga.requiereContraste),
    haCargado: Boolean(haCargado),
    esTop: Boolean(esTop),
    motivoContraste: evalCarga.motivo || (evalCarga.requiereContraste ? 'Pendiente de contrastar carga' : ''),
    turnoCodigo: evalCarga.turno || turno.codigo,
    etiquetaBadge,
    badgeClass,
    tooltip
  };
}
