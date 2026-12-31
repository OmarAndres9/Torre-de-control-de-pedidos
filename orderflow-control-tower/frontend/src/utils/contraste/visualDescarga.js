// ==============================================================================
// VISUALIZACIÓN Y RESOLUCIÓN DE ESTADOS DE DESCARGA Y VIGILANCIA
// Strictly < 100 lines (SRP)
// ==============================================================================

const CONFIG_ESTADOS = {
  VALIDADO: {
    codigo: 'VALIDADO', label: 'Validado', badge: 'Validado', color: 'emerald',
    badgeClass: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
    colorClass: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
    dotColor: 'bg-emerald-500', tooltip: 'Albarán validado y firmado para facturación'
  },
  DESCARGADO: {
    codigo: 'DESCARGADO', label: 'Descargada', badge: 'Descargada', color: 'blue',
    badgeClass: 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-300 dark:border-blue-800',
    colorClass: 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-300 dark:border-blue-800',
    dotColor: 'bg-blue-500', tooltip: 'Descarga confirmada en destino'
  },
  CONTRASTADA: {
    codigo: 'CONTRASTADA', label: 'Contrastada', badge: 'Contrastada', color: 'amber',
    badgeClass: 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800',
    colorClass: 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800',
    dotColor: 'bg-amber-500', tooltip: 'Descarga contrastada telefónicamente en seguimiento'
  },
  PENDIENTE: {
    codigo: 'PENDIENTE', label: 'Pendiente', badge: 'Pendiente', color: 'slate',
    badgeClass: 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
    colorClass: 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
    dotColor: 'bg-slate-400', tooltip: 'Pendiente de contrastar o confirmar descarga'
  }
};

export function resolverEstadoDescargaVisual(item) {
  if (!item) return CONFIG_ESTADOS.PENDIENTE;
  if (item.badgeClass && item.label) return item;
  if (typeof item === 'string') {
    const s = item.toUpperCase().trim();
    if (['VALIDADO', 'APROBADO', 'FIRMADO'].includes(s)) return CONFIG_ESTADOS.VALIDADO;
    if (['DESCARGADO', 'DESCARGADA'].includes(s)) return CONFIG_ESTADOS.DESCARGADO;
    if (['CONTRASTADA', 'CONTRASTADO'].includes(s)) return CONFIG_ESTADOS.CONTRASTADA;
    return CONFIG_ESTADOS.PENDIENTE;
  }
  const estAlbaran = (item.estado_albaran || '').toLowerCase();
  if (['validado', 'aprobado'].includes(estAlbaran) || item.tiene_albaran) {
    return CONFIG_ESTADOS.VALIDADO;
  }
  const em = (item.estado_event_management || '').toLowerCase();
  if (em.includes('salida del lugar de descarga') || em.includes('fin de descarga') || em.includes('descargado')) {
    return CONFIG_ESTADOS.DESCARGADO;
  }
  const cd = (item.contraste_descarga || '').toUpperCase().trim();
  if (cd === 'DESCARGADA' || cd === 'DESCARGADO') return CONFIG_ESTADOS.DESCARGADO;
  if (cd === 'CONTRASTADA' || cd === 'CONTRASTADO') return CONFIG_ESTADOS.CONTRASTADA;
  return CONFIG_ESTADOS.PENDIENTE;
}

export function getVisualContrasteDescarga(param) {
  return resolverEstadoDescargaVisual(param);
}

export function siguienteEstadoDescarga(actual) {
  const norm = String(actual || 'PENDIENTE').toUpperCase().trim();
  if (norm === 'PENDIENTE') return 'Contrastada';
  if (norm === 'CONTRASTADA') return 'Descargada';
  if (norm === 'DESCARGADA' || norm === 'DESCARGADO') return 'Pendiente';
  return 'Contrastada';
}

const MODOS_VIGILANCIA = {
  NORMAL: {
    label: 'Normal', badge: 'Normal', tooltip: 'Vigilancia estándar automática por bot',
    badgeClass: 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
    colorClass: 'bg-slate-500/20 text-slate-400'
  },
  MINIMA: {
    label: 'Mínima', badge: 'Mínima', tooltip: 'Vigilancia mínima / silenciosa (anti-saturación)',
    badgeClass: 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800',
    colorClass: 'bg-amber-500/20 text-amber-400'
  },
  SOLO_GESTOR: {
    label: 'Solo Gestor', badge: 'Solo Gestor', tooltip: 'Bot pausado: solo gestión directa por operador',
    badgeClass: 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border-rose-300 dark:border-rose-800',
    colorClass: 'bg-rose-500/20 text-rose-400'
  }
};

export function getVisualModoVigilancia(modo) {
  const m = String(modo || 'NORMAL').toUpperCase().trim();
  return MODOS_VIGILANCIA[m] || MODOS_VIGILANCIA.NORMAL;
}

export function siguienteModoVigilancia(actual) {
  const m = String(actual || 'NORMAL').toUpperCase().trim();
  const flujo = { 'NORMAL': 'MINIMA', 'MINIMA': 'SOLO_GESTOR', 'SOLO_GESTOR': 'NORMAL' };
  return flujo[m] || 'MINIMA';
}
