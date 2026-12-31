// ==============================================================================
// UTILIDADES PARA SEPARACIÓN RIGUROSA: EMPRESA TRANSPORTISTA (AJENO) VS CONDUCTOR
// ==============================================================================

import { DIRECTORIO_TRANSPORTISTAS_FIJOS, formatearTelefonoVisual, sanitizarTelefonoEspana } from './directorioFijos';
import { DIRECTORIO_AJENOS, buscarContactoAjeno } from './directorioAjenos';

const PALABRAS_CLAVE_EMPRESA = [
  ' S.L', ' SL', ' S.A', ' SA', ' S.L.U', ' SLU', ' S.C', ' SC',
  'TRANS', 'TRANSPORTES', 'TRANSPORTE', 'LOGISTIC', 'LOGISTICA', 'LOGÍSTICA',
  'EXPRESS', 'HERMANOS', 'HNOS', 'HIJOS', 'FLOTA', 'ORDERFLOW', 'CARRIERS',
  'CARGO', 'FORWARDING', 'DISTRIB', 'AGENCIA', 'COOP', 'COOPERATIVA',
  'AURORA', 'HORIZONTE', 'IBERICA', 'CARGOVIA', 'TRANSMEDITERRANEO', 'NORTE_EXPRESS',
  'ATLANTICO', 'CENTRAL_CARGO', 'RUTA_SUR', 'EXPRESO_ESTE',
  'FLOTA_PROPIA', 'LOGI_NORTE', 'TRANS_VALLE'
];

/**
 * Determina si una cadena representa típicamente a una empresa de transporte externa
 * en vez de una persona física (conductor individual / autónomo).
 */
export function esNombreEmpresa(nombre) {
  if (!nombre || typeof nombre !== 'string') return false;
  const upper = nombre.trim().toUpperCase();

  // Si contiene alguna palabra o sufijo empresarial
  for (const kw of PALABRAS_CLAVE_EMPRESA) {
    if (upper.includes(kw)) return true;
  }

  return false;
}

/**
 * Limpia y extrae el nombre del conductor cuando el campo ajeno trae
 * tanto el conductor como la empresa (ej: "CARLOS VEGA AURORA" -> "CARLOS VEGA").
 */
export function extraerChoferDeCadenaCompuesta(rawTexto, terminosEmpresa = []) {
  if (!rawTexto || typeof rawTexto !== 'string') return '';
  let limpio = rawTexto.trim();

  // Eliminar cada término o alias de la empresa
  for (const t of terminosEmpresa) {
    if (!t || typeof t !== 'string' || t.length < 2) continue;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'gi');
    limpio = limpio.replace(regex, ' ');
  }

  // Eliminar formas jurídicas y palabras de transporte residuales
  limpio = limpio.replace(/\b(S\.?L\.?U?|S\.?A\.?|S\.?C\.?|TRANS|TRANSPORTES|TRANSPORTE|LOGISTICA|LOGÍSTICA)\b/gi, ' ');
  limpio = limpio.replace(/\s+/g, ' ').trim();

  // Si lo que queda tiene al menos 3 letras, es el nombre del chofer
  return limpio.length >= 3 ? limpio : '';
}

/**
 * Resuelve y separa limpiamente la Empresa Transportista (Ajeno) y el Conductor (persona física)
 * para cualquier pedido, evitando sobrescribir o confundir ambas entidades.
 */
export function resolverTransporteYConductor(pedido, transportistasAjenos = []) {
  if (!pedido) {
    return {
      empresa: 'Sin Asignar',
      conductor: '',
      esMismoConductor: false,
      esFlotaPropia: true,
      telefono: '',
      telefonoFormateado: 'Sin Teléfono',
      telefonoEmpresa: '',
      contactoEmpresa: '',
      matricula: 'Sin Matrícula',
      remolque: ''
    };
  }

  const rawAjeno = (pedido.ajeno || '').trim();
  const rawConductor = (pedido.conductor || '').trim();
  const rawTelefono = (pedido.telefono || '').trim();

  // 1. Identificar si es Flota Propia OrderFlow
  const ajenoLower = rawAjeno.toLowerCase();
  const esFlotaPropia = !rawAjeno || 
    ajenoLower.includes('orderflow') || 
    ajenoLower.includes('propia') || 
    ajenoLower === 'sin asignar' || 
    ajenoLower === 'sin datos' ||
    ajenoLower === 'n/a';

  if (esFlotaPropia) {
    const tieneTel = Boolean(rawTelefono && !['sin teléfono', 'sin telefono', 'sin datos'].includes(rawTelefono.toLowerCase()));
    return {
      empresa: 'Flota Propia OrderFlow',
      rawAjeno,
      conductor: rawConductor && !['sin conductor', 'sin chofer', 'sin datos'].includes(rawConductor.toLowerCase()) ? rawConductor : 'Conductor OrderFlow',
      esMismoConductor: false,
      esFlotaPropia: true,
      telefono: tieneTel ? rawTelefono : '',
      telefonoFormateado: tieneTel ? formatearTelefonoVisual(rawTelefono) : 'Sin Teléfono',
      telefonoEmpresa: '',
      contactoEmpresa: 'Base OrderFlow',
      matricula: (pedido.remolque || pedido.matricula || pedido.matricula_tms || '').trim() || 'Sin Matrícula',
      remolque: (pedido.remolque || '').trim()
    };
  }

  // 2. Buscar datos de la empresa externa en:
  //    a) transportistasAjenos dinámicos
  //    b) buscarContactoAjeno (DIRECTORIO_AJENOS)
  //    c) DIRECTORIO_TRANSPORTISTAS_FIJOS
  let matchAjeno = null;
  const terminosDetectados = [];

  if (transportistasAjenos && transportistasAjenos.length > 0) {
    matchAjeno = transportistasAjenos.find(a => {
      if (!a.nombre_empresa) return false;
      const n1 = a.nombre_empresa.toLowerCase();
      if (n1 === ajenoLower || ajenoLower.includes(n1) || n1.includes(ajenoLower)) return true;
      if (Array.isArray(a.alias_coincidencia)) {
        return a.alias_coincidencia.some(al => al && (ajenoLower.includes(al.toLowerCase()) || al.toLowerCase().includes(ajenoLower)));
      }
      return false;
    });
    if (matchAjeno) {
      terminosDetectados.push(matchAjeno.nombre_empresa, ...(matchAjeno.alias_coincidencia || []));
    }
  }

  // Si no se encontró en la lista dinámica, buscar en DIRECTORIO_AJENOS
  let matchDirectorio = null;
  if (!matchAjeno) {
    matchDirectorio = buscarContactoAjeno(rawAjeno, transportistasAjenos);
    if (matchDirectorio) {
      terminosDetectados.push(matchDirectorio.nombreEmpresa, matchDirectorio.textoOriginal);
    }
  }

  // Si no, buscar en CLIENTE_B
  let matchCLIENTE_B = null;
  if (!matchAjeno && !matchDirectorio) {
    matchCLIENTE_B = DIRECTORIO_TRANSPORTISTAS_FIJOS.find(t => 
      t.aliases.some(al => ajenoLower.includes(al.toLowerCase()) || al.toLowerCase().includes(ajenoLower))
    );
    if (matchCLIENTE_B) {
      terminosDetectados.push(matchCLIENTE_B.nombre, ...matchCLIENTE_B.aliases);
    }
  }

  // Extraer el nombre formal de la Empresa
  let nombreEmpresa = '';
  if (matchAjeno) {
    nombreEmpresa = matchAjeno.nombre_empresa;
  } else if (matchDirectorio) {
    nombreEmpresa = matchDirectorio.nombreEmpresa;
  } else if (matchCLIENTE_B) {
    nombreEmpresa = matchCLIENTE_B.nombre;
  } else {
    // Si no está en directorios pero tiene palabras clave empresariales
    if (esNombreEmpresa(rawAjeno)) {
      nombreEmpresa = rawAjeno;
    } else {
      // Si parece persona física (ej: "CARLOS SIERRA"), es un autónomo
      nombreEmpresa = rawAjeno;
    }
  }

  const telefonoEmpresa = matchAjeno?.telefono_flota || 
                          matchAjeno?.telefono_central || 
                          matchDirectorio?.telefonoFijo || 
                          matchDirectorio?.telefono || 
                          matchCLIENTE_B?.telefono || '';

  const contactoEmpresa = matchAjeno?.contacto_responsable || 
                          matchDirectorio?.contacto || 
                          matchCLIENTE_B?.contacto || '';

  // 3. Resolver Conductor (desacoplando si venía incrustado en el campo ajeno)
  let conductorFinal = '';
  let esMismo = false;

  const tieneConductorExplicito = Boolean(
    rawConductor && 
    !['sin conductor', 'sin chofer', 'sin datos', 'n/a'].includes(rawConductor.toLowerCase())
  );

  if (tieneConductorExplicito) {
    conductorFinal = rawConductor;
    if (rawAjeno && rawConductor.toLowerCase() === rawAjeno.toLowerCase()) {
      esMismo = true;
    }
  } else {
    // Si no hay conductor explícito, intentar extraerlo si venía junto con la empresa
    // Ej: "CARLOS VEGA AURORA" -> Chofer: "CARLOS VEGA"
    const choferExtraido = extraerChoferDeCadenaCompuesta(rawAjeno, [nombreEmpresa, ...terminosDetectados]);
    if (choferExtraido) {
      conductorFinal = choferExtraido;
      esMismo = false;
    } else if (!esNombreEmpresa(rawAjeno) && !matchAjeno && !matchDirectorio && !matchCLIENTE_B) {
      // Es un transportista autónomo persona física (ej: "CARLOS SIERRA")
      conductorFinal = rawAjeno;
      esMismo = true;
    }
  }

  // 4. Matrícula y Remolque
  const matricula = (pedido.remolque || pedido.matricula || pedido.matricula_tms || '').trim();
  const remolque = (pedido.remolque || '').trim();

  // 5. Teléfono del Conductor (Móvil personal en cabina)
  // Si rawTelefono coincide con el teléfono de oficina/tráfico de la empresa ajena,
  // NO debe mostrarse como móvil personal del chofer.
  const telEmpresaLimpio = (telefonoEmpresa || '').replace(/\D/g, '');
  const telFijoLimpio = (matchDirectorio?.telefonoFijo || '').replace(/\D/g, '');
  const rawTelLimpio = (rawTelefono || '').replace(/\D/g, '');

  const coincideConEmpresa = Boolean(
    !esFlotaPropia &&
    !esMismo &&
    rawTelLimpio &&
    ((telEmpresaLimpio && rawTelLimpio === telEmpresaLimpio) || (telFijoLimpio && rawTelLimpio === telFijoLimpio))
  );

  const tieneTelChofer = Boolean(
    rawTelefono &&
    !coincideConEmpresa &&
    !['sin teléfono', 'sin telefono', 'sin datos', 'n/a'].includes(rawTelefono.toLowerCase())
  );

  const telefonoChofer = tieneTelChofer ? rawTelefono : '';
  const telefonoChoferFormateado = tieneTelChofer ? formatearTelefonoVisual(rawTelefono) : 'Sin Teléfono';

  return {
    empresa: nombreEmpresa || rawAjeno,
    rawAjeno,
    conductor: conductorFinal,
    esMismoConductor: esMismo,
    esFlotaPropia: false,
    telefono: telefonoChofer,
    telefonoFormateado: telefonoChoferFormateado,
    telefonoEmpresa,
    contactoEmpresa,
    matricula: matricula || 'Sin Matrícula',
    remolque
  };
}
