// ==============================================================================
// ARCHIVO BARRIL: CONTRASTE Y TURNOS (FRONTEND)
// ==============================================================================

export { obtenerHoraActualEspana } from './horaEspana.js';
export { obtenerTurnoActual } from './turnoActual.js';
export { esDestinoTop, TOP_KEYWORDS, normalizarTexto } from './esTop.js';
export { haCargadoPedido } from './haCargado.js';
export { evaluarReglaMOM1, evaluarReglaMOM2, sumarDiasYYYYMMDD } from './reglasTurnos.js';
export { evaluarContrasteCarga } from './evaluarContraste.js';
export { 
  resolverEstadoDescargaVisual, 
  getVisualContrasteDescarga, 
  siguienteEstadoDescarga,
  getVisualModoVigilancia,
  siguienteModoVigilancia 
} from './visualDescarga.js';
export { resolverReglaHorariaCompleta } from './reglaCompleta.js';
