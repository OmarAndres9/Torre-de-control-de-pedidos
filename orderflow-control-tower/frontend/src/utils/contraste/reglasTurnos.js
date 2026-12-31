// ==============================================================================
// REGLAS ESPECÍFICAS DE CONTRASTE POR TURNO (FRONTEND)
// ==============================================================================

export function evaluarReglaMOM1(fechaPed, baseHoy, minFinDescarga) {
  if (fechaPed === baseHoy && minFinDescarga >= 720 && minFinDescarga <= 1079) {
    return {
      requiereContraste: true,
      turno: 'MOM1',
      etiquetaTurno: 'MOM1 (Mañana)',
      motivo: 'MOM1: Descarga hoy entre 12:00 y 17:59 HE sin cargar'
    };
  }
  return null;
}

export function evaluarReglaMOM2(fechaPed, baseHoy, fechaManana, minFinDescarga, esDiaCompleto) {
  if (fechaPed === baseHoy) {
    return {
      requiereContraste: true,
      turno: 'MOM2',
      etiquetaTurno: 'MOM2 (Tarde)',
      motivo: 'MOM2: Pendiente del día de hoy sin cargar'
    };
  }
  if (fechaPed === fechaManana && minFinDescarga <= 719 && !esDiaCompleto) {
    return {
      requiereContraste: true,
      turno: 'MOM2',
      etiquetaTurno: 'MOM2 (Tarde)',
      motivo: 'MOM2: Entrega mañana hasta 11:59 HE sin cargar'
    };
  }
  return null;
}

export function sumarDiasYYYYMMDD(fechaStr, dias) {
  try {
    const [y, m, d] = fechaStr.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    date.setDate(date.getDate() + dias);
    const ny = date.getFullYear();
    const nm = String(date.getMonth() + 1).padStart(2, '0');
    const nd = String(date.getDate()).padStart(2, '0');
    return `${ny}-${nm}-${nd}`;
  } catch {
    return fechaStr;
  }
}
