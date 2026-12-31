// ==============================================================================
// GESTOR CENTRALIZADO DE ZONAS LOGÍSTICAS Y JEFES DE TRÁFICO
// OrderFlow Control Tower - CLIENTE_A & CLIENTE_B
// ==============================================================================

export const ZONAS_VALIDAS = ['Centro', 'Levante', 'Sur', 'Norte', 'Cataluña', 'Intercompany'];

// Mapeo detallado de provincias, municipios y hubs logísticos por zona
const DICCIONARIO_ZONAS = [
  {
    zona: 'Levante',
    codigosPostales: ['03', '12', '46', '30', '02'],
    palabrasClave: [
      // Alicante
      'ALICANTE', 'ALACANT', 'SAN ISIDRO', 'ALBATERA', 'SAN ISIDRO DE ALBATERA', 
      'ELCHE', 'ELX', 'ORIHUELA', 'TORREVIEJA', 'BENIDORM', 'ALCOY', 'ALCOI', 
      'ELDA', 'PETRER', 'VILLENA', 'CREVILLENTE', 'GUARDAMAR', 'COX', 'CALLOSA',
      'VALLONGA', 'MONFORTE DEL CID', 'NOVELDA', 'ALTEA', 'CALPE', 'DENIA', 'JAVEA',
      // Valencia
      'VALENCIA', 'VALÈNCIA', 'PICASSENT', 'RIBA-ROJA', 'RIBARROJA', 'PATERNA', 
      'SILLA', 'CHESTE', 'CHIVA', 'TORRENT', 'QUART DE POBLET', 'SAGUNTO', 'SAGUNT',
      'GANDIA', 'ALZIRA', 'XATIVA', 'XIRIVELLA', 'ALAQUAS', 'MASSALFASSAR', 
      'ALMUSSAFES', 'ALGEMESI', 'PARC SAGUNT', 'EL OLIVERAL', 'MUSEROS', 'ALBUIXECH',
      // Castellón
      'CASTELLON', 'CASTELLÓ', 'VILA-REAL', 'VILLARREAL', 'ALMASSORA', 'BORRIANA',
      'BURRIANA', 'ONDA', 'BENICASSIM', 'VINAROS', 'TORREBLANCA',
      // Murcia
      'MURCIA', 'CARTAGENA', 'LORCA', 'MOLINA DE SEGURA', 'ALCANTARILLA',
      'LAS TORRES DE COTILLAS', 'SANGONERA', 'EL PALMAR', 'CIEZA', 'YECLA', 'TOTANA',
      // Albacete
      'ALBACETE', 'ALMANSA', 'HELLIN', 'LA RODA', 'VILLARROBLEDO', 'CAMPOLLANO'
    ]
  },
  {
    zona: 'Sur',
    codigosPostales: ['04', '11', '14', '18', '21', '23', '29', '41', '06', '10'],
    palabrasClave: [
      // Sevilla
      'SEVILLA', 'DOS HERMANAS', 'ALCALA DE GUADAIRA', 'LA RINCONADA', 'CARMONA',
      'UTRERA', 'ECIJA', 'MAIRENA', 'OSUNA', 'CAMAS', 
      // Málaga
      'MALAGA', 'MÁLAGA', 'ANTEQUERA', 'MARBELLA', 'FUENGIROLA', 'MIJAS',
      'VELEZ-MALAGA', 'TORREMOLINOS', 'ESTEPONA', 'RONDA',
      // Córdoba
      'CORDOBA', 'CÓRDOBA', 'LUCENA', 'PUENTE GENIL', 'MONTILLA', 'CABRA',
      // Cádiz
      'CADIZ', 'CÁDIZ', 'JEREZ', 'ALGECIRAS', 'SAN FERNANDO', 'PUERTO DE SANTA MARIA',
      'CHICLANA', 'PUERTO REAL', 'LOS BARRIOS', 'SAN ROQUE',
      // Granada
      'GRANADA', 'GUADIX', 'MOTRIL', 'BAZA', 'LOJA',
      // Huelva
      'HUELVA', 'PALOS DE LA FRONTERA', 'LEPE', 'ALMONTE',
      // Jaén
      'JAEN', 'JAÉN', 'LINARES', 'UBEDA', 'BAEZA', 'ANDUJAR', 'BAILEN', 'GUARROMAN',
      // Almería
      'ALMERIA', 'ALMERÍA', 'ROQUETAS', 'EL EJIDO', 'NIJAR', 'VICAR', 'ADRA',
      // Extremadura
      'BADAJOZ', 'MERIDA', 'MÉRIDA', 'DON BENITO', 'ALMENDRALEJO', 'ZAFRA',
      'CACERES', 'CÁCERES', 'PLASENCIA', 'NAVALMORAL'
    ]
  },
  {
    zona: 'Cataluña',
    codigosPostales: ['08', '17', '25', '43'],
    palabrasClave: [
      // Barcelona
      'BARCELONA', 'HOSPITALET', 'BADALONA', 'TERRASSA', 'SABADELL', 'MATARO',
      'MATARÓ', 'SANTA COLOMA', 'SANT CUGAT', 'CORNELLA', 'SANT BOI', 'RUBI',
      'MANRESA', 'VILANOVA', 'VILADECANS', 'CASTELLDEFELS', 'GRANOLLERS',
      'CERDANYOLA', 'MOLLET', 'MARTORELLES', 'PARETS', 'ZONA FRANCA',
      'PRAT DE LLOBREGAT', 'EL PRAT', 'SANT ANDREU DE LA BARCA', 'ABRERA',
      'MARTORELL', 'VIC', 'IGUALADA',  'BARBERA DEL VALLES',
      // Girona
      'GIRONA', 'GERONA', 'FIGUERES', 'BLANES', 'LLORET', 'OLOT', 'SALT',
      // Tarragona
      'TARRAGONA', 'REUS', 'TORTOSA', 'CAMBRILS', 'SALOU', 'VALLS', 'CONSTANTI',
      // Lleida
      'LLEIDA', 'LÉRIDA', 'TARREGA', 'BALAGUER', 'MOLLERUSSA'
    ]
  },
  {
    zona: 'Norte',
    codigosPostales: ['01', '09', '15', '20', '22', '24', '26', '27', '31', '32', '33', '34', '36', '39', '42', '44', '48', '49', '50'],
    palabrasClave: [
      // Euskadi
      'BILBAO', 'VIZCAYA', 'BIZKAIA', 'GALDAKAO', 'BARAKALDO', 'GETXO', 'BASAURI',
      'VITORIA', 'VITORIA-GASTEIZ', 'ARABA', 'ALAVA', 'ÁLAVA', 
      'DONOSTIA', 'SAN SEBASTIAN', 'GUIPUZCOA', 'GIPUZKOA', 'IRUN', 'EIBAR',
      // Cantabria & Asturias
      'SANTANDER', 'TORRELAVEGA', 'CANTABRIA',
      'OVIEDO', 'GIJON', 'GIJÓN', 'AVILES', 'ASTURIAS',
      // Navarra & La Rioja
      'NAVARRA', 'PAMPLONA', 'TUDELA', 'LOGROÑO', 'LA RIOJA', 'CALAHORRA',
      // Aragón
      'ZARAGOZA', 'PLAZA', 'CALATAYUD', 'HUESCA', 'TERUEL',
      // Galicia
      'CORUÑA', 'A CORUÑA', 'SANTIAGO DE COMPOSTELA', 'FERROL', 'VIGO', 'PONTEVEDRA',
      'LUGO', 'OURENSE',
      // Castilla y León Norte
      'BURGOS', 'MIRANDA DE EBRO', 'LEON', 'LEÓN', 'PONFERRADA', 'PALENCIA', 'ZAMORA'
    ]
  },
  {
    zona: 'Centro',
    codigosPostales: ['28', '45', '19', '16', '13', '05', '40', '47', '37'],
    palabrasClave: [
      // Madrid
      'MADRID', 'GETAFE', 'LEGANES', 'LEGANÉS', 'FUENLABRADA', 'ALCORCON', 'ALCORCÓN',
      'MOSTOLES', 'MÓSTOLES', 'ALCALA DE HENARES', 'TORREJON', 'TORREJÓN',
      'ALCOBENDAS', 'COSLADA', 'SAN FERNANDO DE HENARES', 'RIVAS', 'VALDEMORO',
      'PINTO', 'PARLA', 'DAGANZO', 'CIEMPOZUELOS', 'VILLAVERDE', 'VALLECAS',
      // Toledo
      'TOLEDO', 'TALAVERA', 'ILLESCAS', 'ONTIGOLA', 'ONTÍGOLA', 'SESEÑA', 'SESENA',
      'NUMANCIA DE LA SAGRA', 'TORRIJOS', 'BOROX',
      // Guadalajara
      'GUADALAJARA', 'AZUQUECA', 'CABANILLAS', 'ALOVERA', 'MARCHAMALO', 'TORIJA',
      // Castilla-La Mancha Centro
      'CUENCA', 'TARANCON', 'CIUDAD REAL', 'PUERTOLLANO', 'TOMELLOSO',
      'ALCAZAR DE SAN JUAN', 'VALDEPEÑAS', 'MANZANARES',
      // Castilla y León Centro
      'AVILA', 'ÁVILA', 'SEGOVIA', 'VALLADOLID', 'MEDINA DEL CAMPO', 'SALAMANCA'
    ]
  }
];

function normalizarTextoBusqueda(texto) {
  if (!texto) return '';
  return texto
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Quitar tildes
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim();
}

// Precompilar RegExp a nivel de módulo con límite de palabra estricto (rendimiento + cero falsos positivos tipo VIC/SERVICIO u ONDA/RONDA)
let _ZONAS_REGEX_CACHE = null;
function getZonasRegexList() {
  if (!_ZONAS_REGEX_CACHE) {
    _ZONAS_REGEX_CACHE = DICCIONARIO_ZONAS.map((item) => ({
      zona: item.zona,
      regexes: [...item.palabrasClave]
        .map((kw) => normalizarTextoBusqueda(kw))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length)
        .map((kwNorm) => new RegExp(`\\b${kwNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')),
    }));
  }
  return _ZONAS_REGEX_CACHE;
}

/**
 * Detecta la zona logística a partir de un texto libre (ciudad, provincia, dirección o CP).
 */
export function detectarZonaPorTexto(textoLibre) {
  if (!textoLibre) return null;
  const textoNorm = normalizarTextoBusqueda(textoLibre);

  // 1. Detección por Código Postal (2 primeros dígitos)
  const cpMatch = textoNorm.match(/\b(0[1-9]|[1-4][0-9]|5[0-2])\d{3}\b/);
  if (cpMatch) {
    const cpPrefix = cpMatch[1];
    for (const item of DICCIONARIO_ZONAS) {
      if (item.codigosPostales.includes(cpPrefix)) {
        return item.zona;
      }
    }
  }

  // 2. Detección por coincidencia de palabras clave (límite de palabra estricto precompilado)
  for (const entry of getZonasRegexList()) {
    if (entry.regexes.some((rx) => rx.test(textoNorm))) {
      return entry.zona;
    }
  }

  return null;
}

/**
 * Resuelve la zona definitiva de un pedido.
 * 1. Respeta la zona explícita si existe y es válida.
 * 2. Si no viene zona o es vacía/genérica, la infiere automáticamente del destino.
 * 3. Si aún no se deduce, busca en el origen.
 * 4. Fallback final unificado: 'Centro'.
 */
export function resolverZonaPedido(pedido) {
  if (!pedido) return 'Centro';

  // Si ya tiene una zona válida asignada en BD
  const rawZona = (pedido.zona || '').trim();
  if (rawZona && !['sin zona', 'sin asignar', 'null', 'none', '-', ''].includes(rawZona.toLowerCase())) {
    const norm = rawZona.toLowerCase();
    if (norm.includes('oeste')) return 'Centro';
    for (const zv of ZONAS_VALIDAS) {
      if (zv.toLowerCase() === norm || norm.includes(zv.toLowerCase())) {
        return zv;
      }
    }
    // Nunca devolver nombres de archivos Excel (.xlsx/.xls) ni textos largos como zona
    if (!/\.xlsx?|\.csv|\b20\d{2}\b/i.test(rawZona) && rawZona.length <= 24) {
      return rawZona.charAt(0).toUpperCase() + rawZona.slice(1);
    }
  }

  // 2. Si proviene de un archivo de zona (archivo_origen)
  const archivo = (pedido.archivo_origen || '').toUpperCase();
  if (archivo.includes('INTERCOMPANY')) return 'Intercompany';
  if (archivo.includes('SUR')) return 'Sur';
  if (archivo.includes('NORTE')) return 'Norte';
  if (archivo.includes('CENTRO')) return 'Centro';
  if (archivo.includes('OESTE')) return 'Centro';
  if (archivo.includes('LEVANTE')) return 'Levante';
  if (archivo.includes('CATALU')) return 'Cataluña';

  // 3. Fallback: Si solo proviene de TMS (sin archivo de zona), inferir por destino (sin referencia ni observaciones libres)
  const textoDestino = [
    pedido.lugar_destino,
    pedido.nombre_destino,
    pedido.destino,
    pedido.poblacion_destino,
  ].filter(Boolean).join(' ');

  const zonaDetectadaDestino = detectarZonaPorTexto(textoDestino);
  if (zonaDetectadaDestino) {
    return zonaDetectadaDestino;
  }

  // Intentar inferir por origen
  const textoOrigen = [
    pedido.lugar_origen,
    pedido.cargador,
    pedido.origen
  ].filter(Boolean).join(' ');

  const zonaDetectadaOrigen = detectarZonaPorTexto(textoOrigen);
  if (zonaDetectadaOrigen) {
    return zonaDetectadaOrigen;
  }

  return 'Centro';
}

/**
 * Encuentra el Jefe de Tráfico correspondiente para la zona indicada.
 * Evita emparejamientos erróneos cuando la zona no coincide.
 */
export function buscarJefeTrafico(zona, listaJefes) {
  if (!zona || !Array.isArray(listaJefes) || listaJefes.length === 0) return null;
  const zNorm = normalizarTextoBusqueda(zona);

  return listaJefes.find(j => {
    const jz = normalizarTextoBusqueda(j.zona);
    return jz === zNorm || jz.includes(zNorm) || zNorm.includes(jz);
  }) || null;
}
