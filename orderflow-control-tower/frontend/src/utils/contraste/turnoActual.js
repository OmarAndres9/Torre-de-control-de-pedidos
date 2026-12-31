// ==============================================================================
// DETECCIÓN DE TURNOS HORARIOS: MOM1, MOM2 Y NOCTURNO
// ==============================================================================

export function obtenerTurnoActual(minutosDia) {
  if (minutosDia >= 360 && minutosDia < 840) {
    return {
      codigo: 'MOM1',
      nombre: 'MOM1 / Turno Mañana',
      franja: '06:00 – 13:59 HE'
    };
  }
  if (minutosDia >= 840 && minutosDia < 1320) {
    return {
      codigo: 'MOM2',
      nombre: 'MOM2 / Turno Tarde',
      franja: '14:00 – 21:59 HE'
    };
  }
  return {
    codigo: 'NOCTURNO',
    nombre: 'Nocturno / TOP',
    franja: '22:00 – 05:59 HE'
  };
}
