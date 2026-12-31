// Directorio Maestro de Transportistas Fijos (Datos de Demostración)
// Permite autocompletar contactos cuando las hojas diarias no traen número telefónico.

export const DIRECTORIO_TRANSPORTISTAS_FIJOS = [
  {
    codigo: 'AURORA',
    nombre: 'Transportes Aurora',
    aliases: ['AURORA', 'TRANSPORTES AURORA', 'FLOTA AURORA'],
    telefonoCarga: '600000201',
    telefonoDescarga: '600000202',
    telefono: '600000201',
    contacto: 'Operaciones Aurora',
    zona: 'Sur'
  },
  {
    codigo: 'HORIZONTE',
    nombre: 'Logística Horizonte',
    aliases: ['HORIZONTE', 'LOGISTICA HORIZONTE'],
    telefonoCarga: '600000203',
    telefonoDescarga: '600000204',
    telefono: '600000203',
    contacto: 'Tráfico Horizonte',
    zona: 'Centro'
  },
  {
    codigo: 'IBERICA',
    nombre: 'Rutas Ibéricas Express',
    aliases: ['IBERICA', 'RUTAS IBERICAS'],
    telefono: '600000205',
    email: 'trafico@iberica-demo.example',
    contacto: 'Tráfico Ibérica',
    zona: 'Norte'
  },
  {
    codigo: 'FLOTA_PROPIA',
    nombre: 'Flota Propia OrderFlow',
    aliases: ['FLOTA PROPIA', 'ORDERFLOW', 'FLOTA ORDERFLOW'],
    telefono: '600000200',
    contacto: 'Tráfico Central OrderFlow',
    zona: 'Centro'
  }
];

export function buscarContactoFijo(nombreTransportista) {
  if (!nombreTransportista || typeof nombreTransportista !== 'string') return null;
  const busqueda = nombreTransportista.toUpperCase().trim();

  return DIRECTORIO_TRANSPORTISTAS_FIJOS.find(t =>
    t.codigo === busqueda ||
    t.aliases.some(alias => busqueda.includes(alias) || alias.includes(busqueda))
  ) || null;
}

export function sanitizarTelefonoEspana(rawPhone) {
  if (!rawPhone) return '';
  const str = String(rawPhone).trim();
  if (!str || str === '0' || str.toLowerCase().includes('sin') || str.toLowerCase().includes('null')) {
    return '';
  }
  let digits = str.replace(/\D/g, '');
  digits = digits.replace(/^0+/, '');
  if (digits.length === 9) {
    return `34${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('34')) {
    return digits;
  }
  return digits;
}

export function formatearTelefonoVisual(rawPhone) {
  const clean = sanitizarTelefonoEspana(rawPhone);
  if (!clean || clean.length < 9) return rawPhone || 'Sin teléfono';
  if (clean.startsWith('34') && clean.length === 11) {
    const num = clean.substring(2);
    return `+34 ${num.slice(0, 3)} ${num.slice(3, 6)} ${num.slice(6)}`;
  }
  return clean;
}
