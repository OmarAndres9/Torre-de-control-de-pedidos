// ==============================================================================
// OBTENCIÓN DE HORA Y FECHA OPERATIVA EN ESPAÑA (EUROPE/MADRID)
// ==============================================================================

export function obtenerHoraActualEspana(fechaRef = new Date()) {
  try {
    const formatter = new Intl.DateTimeFormat('es-ES', {
      timeZone: 'Europe/Madrid',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      hourCycle: 'h23'
    });

    const parts = formatter.formatToParts(fechaRef);
    const p = {};
    for (const part of parts) {
      p[part.type] = part.value;
    }

    const rawHora = parseInt(p.hour, 10) || 0;
    const hora = rawHora === 24 ? 0 : rawHora;
    const minutos = parseInt(p.minute, 10) || 0;
    const minutosDia = hora * 60 + minutos;
    const fechaYYYYMMDD = `${p.year}-${p.month}-${p.day}`;

    return {
      hora,
      minutos,
      minutosDia,
      fechaYYYYMMDD,
      horaStr: `${String(hora).padStart(2, '0')}:${String(minutos).padStart(2, '0')}`
    };
  } catch {
    const h = fechaRef.getHours();
    const m = fechaRef.getMinutes();
    const Y = fechaRef.getFullYear();
    const M = String(fechaRef.getMonth() + 1).padStart(2, '0');
    const D = String(fechaRef.getDate()).padStart(2, '0');
    return {
      hora: h,
      minutos: m,
      minutosDia: h * 60 + m,
      fechaYYYYMMDD: `${Y}-${M}-${D}`,
      horaStr: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    };
  }
}
