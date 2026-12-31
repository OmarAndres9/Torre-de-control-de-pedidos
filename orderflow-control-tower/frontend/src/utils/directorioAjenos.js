// Directorio Maestro de Transportistas Externos / Colaboradores (Datos de Demostración)
// Mapea nombres de empresas ficticias o alias a teléfonos de demostración y contacto operativo.

export const DIRECTORIO_AJENOS = [
  {
    id: 'aurora',
    nombreEmpresa: 'Transportes Aurora',
    alias: ['AURORA', 'AURORA NORTE', 'AURORA SUR', 'FLOTA AURORA'],
    telefonoCentral: '900000101',
    telefonoFlota: '600000101',
    contacto: 'Tráfico Central Aurora',
    email: 'trafico@aurora-demo.example',
    horario: '06:00 - 22:00 (Guardia 24h)'
  },
  {
    id: 'horizonte',
    nombreEmpresa: 'Logística Horizonte',
    alias: ['HORIZONTE', 'LOGISTICA HORIZONTE'],
    telefonoCentral: '900000102',
    telefonoFlota: '600000102',
    contacto: 'Control de Tráfico Horizonte',
    email: 'trafico@horizonte-demo.example',
    horario: '24 Horas Operativo'
  },
  {
    id: 'iberica',
    nombreEmpresa: 'Rutas Ibéricas Express',
    alias: ['IBERICAS', 'RUTAS IBERICAS', 'EXPRESS IBERICA'],
    telefonoCentral: '900000103',
    telefonoFlota: '600000103',
    contacto: 'Coordinación Flota Ibérica',
    email: 'flota@iberica-demo.example',
    horario: '07:00 - 21:00'
  },
  {
    id: 'cargovia',
    nombreEmpresa: 'CargoVía Central',
    alias: ['CARGOVIA', 'CARGOVIA CENTRAL'],
    telefonoCentral: '900000104',
    telefonoFlota: '600000104',
    contacto: 'Operaciones CargoVía',
    email: 'operaciones@cargovia-demo.example',
    horario: '08:00 - 20:00'
  },
  {
    id: 'mediterraneo',
    nombreEmpresa: 'TransMediterráneo Sur',
    alias: ['TRANSMEDITERRANEO', 'MEDITERRANEO SUR'],
    telefonoCentral: '900000105',
    telefonoFlota: '600000105',
    contacto: 'Despacho Mediterráneo',
    email: 'despacho@mediterraneo-demo.example',
    horario: '07:00 - 21:00'
  },
  {
    id: 'norte_express',
    nombreEmpresa: 'Norte Express Logística',
    alias: ['NORTE EXPRESS', 'NORTE_EXPRESS'],
    telefonoCentral: '900000106',
    telefonoFlota: '600000106',
    contacto: 'Centro Tráfico Norte Express',
    email: 'trafico@norteexpress-demo.example',
    horario: '24 Horas'
  }
];

function normalizarTexto(texto) {
  if (!texto) return '';
  return String(texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

/**
 * Busca el contacto de un transportista externo a partir del texto del campo `ajeno`.
 * Soporta tanto el directorio en memoria como una lista dinámica proveniente de la base de datos.
 *
 * @param {string} ajenoTexto - El valor del campo ajeno (ej: "AURORA NORTE", "HORIZONTE")
 * @param {Array} listaDinamica - Opcional. Lista obtenida de la API /api/transportistas-ajenos
 * @returns {Object|null} El contacto encontrado o null
 */
export function buscarContactoAjeno(ajenoTexto, listaDinamica = []) {
  if (!ajenoTexto || typeof ajenoTexto !== 'string') return null;
  const limpio = normalizarTexto(ajenoTexto);
  if (!limpio) return null;

  const base = [...(listaDinamica || []), ...DIRECTORIO_AJENOS];

  for (const item of base) {
    const aliases = (item.alias_coincidencia || item.alias || []);
    const nombreEmp = normalizarTexto(item.nombre_empresa || item.nombreEmpresa || '');

    if (nombreEmp && (limpio.includes(nombreEmp) || nombreEmp.includes(limpio))) {
      return formatearResultadoAjeno(item, ajenoTexto);
    }

    for (const a of aliases) {
      const aliasNorm = normalizarTexto(a);
      if (aliasNorm && (limpio.includes(aliasNorm) || aliasNorm.includes(limpio))) {
        return formatearResultadoAjeno(item, ajenoTexto);
      }
    }
  }

  return null;
}

function formatearResultadoAjeno(item, textoOriginal) {
  const telPrincipal = item.telefono_flota || item.telefonoFlota || item.telefono_central || item.telefonoCentral || '';
  const telFijo = item.telefono_central || item.telefonoCentral || '';

  return {
    id: item.id,
    nombreEmpresa: item.nombre_empresa || item.nombreEmpresa,
    telefono: telPrincipal,
    telefonoFijo: telFijo,
    telefonoFlota: item.telefono_flota || item.telefonoFlota,
    contacto: item.contacto_responsable || item.contacto || 'Responsable de Flota / Tráfico',
    email: item.email,
    horario: item.horario,
    textoOriginal: textoOriginal
  };
}
