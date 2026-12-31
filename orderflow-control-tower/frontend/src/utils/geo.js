// ==============================================================================
// SISTEMA DE GEOCODIFICACIÓN Y GEOLOCALIZACIÓN OPERATIVA ORDERFLOW CONTROL TOWER
// Catálogo exhaustivo de plataformas logísticas, fábricas CLIENTE_A/CLIENTE_B y destinos
// ==============================================================================

import {
  ETA_TRUCK_CONFIG,
  getFranjaHoraria,
  formatEtaSeconds,
  calculateTruckEtaOffline,
  calculateTruckEtaOnline
} from './etaTruck.js';
import { dividirParadasDestino, dividirVentanasHorarias } from './formatoOperativo.js';

export {
  ETA_TRUCK_CONFIG,
  getFranjaHoraria,
  formatEtaSeconds,
  calculateTruckEtaOffline,
  calculateTruckEtaOnline
};

/**
 * Normaliza cualquier texto para geocodificación:
 * Elimina acentos, convierte a minúsculas, reemplaza caracteres especiales por espacios
 */
export function normalizeGeoText(text) {
  if (!text) return '';
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Catálogo exhaustivo de coordenadas [latitud, longitud] para centros logísticos,
 * polígonos industriales y municipios de España y Portugal.
 */
export const CIUDADES_COORDS = {
  // ── Madrid y Corredor del Henares ──
  'san fernando de henares': [40.4253, -3.5350],
  'poligono de san fernando de henares': [40.4253, -3.5350],
  'san fernando henares': [40.4253, -3.5350],
  'azuqueca de henares': [40.5694, -3.2683],
  'azuqueca': [40.5694, -3.2683],
  'miralcampo': [40.5694, -3.2683],
  'alovera': [40.5960, -3.2486],
  'cabanillas del campo': [40.6380, -3.2380],
  'cabanillas': [40.6380, -3.2380],
  'marchamalo': [40.6694, -3.2039],
  'torija': [40.7431, -3.0319],
  'guadalajara': [40.6337, -3.1674],
  'alcala de henares': [40.4820, -3.3596],
  'alcala henares': [40.4820, -3.3596],
  'torrejon de ardoz': [40.4578, -3.4797],
  'torrejon': [40.4578, -3.4797],
  'coslada': [40.4260, -3.5654],
  'meco': [40.5528, -3.3283],
  'san sebastian de los reyes': [40.5472, -3.6264],
  'alcobendas': [40.5369, -3.6369],
  'fuenlabrada': [40.2842, -3.7942],
  'getafe': [40.3083, -3.7328],
  'leganes': [40.3282, -3.7635],
  'alcorcon': [40.3458, -3.8249],
  'mostoles': [40.3225, -3.8647],
  'valdemoro': [40.1912, -3.6764],
  'pinto': [40.2411, -3.7003],
  'parla': [40.2372, -3.7744],
  'arroyomolinos': [40.2747, -3.9214],
  'ciempozuelos': [40.1586, -3.6167],
  'arganda del rey': [40.3008, -3.4389],
  'rivas vaciamadrid': [40.3528, -3.5367],
  'villaverde': [40.3475, -3.7125],
  'vallecas': [40.3800, -3.6200],
  'vicalvaro': [40.4042, -3.6067],
  'madrid': [40.4168, -3.7038],

  // ── Toledo y La Mancha ──
  'illescas': [40.1264, -3.8475],
  'olias del rey': [39.9439, -3.9878],
  'toledo': [39.8628, -4.0273],
  'sesena': [40.1047, -3.6989],
  'ocana': [39.9578, -3.4989],
  'ontigola': [40.0078, -3.5722],
  'talavera de la reina': [39.9635, -4.8308],
  'tarancon': [40.0078, -3.0075],
  'cuenca': [40.0704, -2.1374],
  'bacariza': [38.9667, -1.8500],
  'campollano': [38.9989, -1.8847],
  'albacete': [38.9943, -1.8585],
  'hellin': [38.5103, -1.7011],
  'la roda': [39.2081, -2.1583],
  'villarrobledo': [39.2689, -2.6028],
  'almansa': [38.8689, -1.0967],
  'ciudad real': [38.9861, -3.9272],
  'alcazar de san juan': [39.3906, -3.2081],
  'tomelloso': [39.1589, -3.0233],
  'valdepenas': [38.7611, -3.3853],
  'manzanares': [38.9972, -3.3719],
  'puertollano': [38.6869, -4.1075],

  // ── Valencia y Zona Levante ──
  'quart de poblet': [39.4833, -0.4431],
  'riba-roja del turia': [39.5539, -0.5653],
  'riba-roja de turia': [39.5539, -0.5653],
  'roja del turia': [39.5539, -0.5653],
  'roja de turia': [39.5539, -0.5653],
  'ribarroja': [39.5539, -0.5653],
  'el oliveral': [39.5539, -0.5653],
  'paterna': [39.5017, -0.4406],
  'silla': [39.3639, -0.4117],
  'parc sagunt': [39.6797, -0.2783],
  'sagunto-sagunt': [39.6797, -0.2783],
  'sagunto': [39.6797, -0.2783],
  'sagunt': [39.6797, -0.2783],
  'cheste': [39.4950, -0.6830],
  'chiva': [39.4719, -0.7189],
  'massalfasar': [39.5583, -0.3250],
  'massalfassar': [39.5583, -0.3250],
  'albuixech': [39.5447, -0.3236],
  'museros': [39.5658, -0.3422],
  'xirivella': [39.4642, -0.4267],
  'alaquas': [39.4578, -0.4628],
  'torrent': [39.4356, -0.4667],
  'picassent': [39.3619, -0.4606],
  'almussafes': [39.2947, -0.4158],
  'algemesi': [39.2197, -0.4350],
  'alzira': [39.1517, -0.4339],
  'xativa': [38.9892, -0.5206],
  'lliria': [39.6253, -0.5958],
  'aielo de malferit': [38.8789, -0.5917],
  'ontinyent': [38.8228, -0.6078],
  'real de gandia': [38.9489, -0.1914],
  'gandia': [38.9672, -0.1806],
  'rotova': [38.9328, -0.2581],
  'xeresa': [39.0117, -0.2181],
  'oliva': [38.9197, -0.1192],
  'valencia': [39.4699, -0.3763],

  // ── Castellón ──
  'castellon de la plana': [39.9864, -0.0513],
  'castellon': [39.9864, -0.0513],
  'borriana-burriana': [39.9016, -0.0844],
  'burriana': [39.9016, -0.0844],
  'borriana': [39.9016, -0.0844],
  'vila-real': [39.9378, -0.1006],
  'villarreal': [39.9378, -0.1006],
  'onda': [39.9622, -0.2614],
  'almassora': [39.9486, -0.0633],
  'benicassim': [40.0547, 0.0639],
  'torreblanca': [40.2208, 0.1961],
  'vinaros': [40.4706, 0.4750],

  // ── Alicante ──
  'partida de vallonga': [38.3581, -0.5478],
  'vallonga': [38.3581, -0.5478],
  'las atalayas': [38.3581, -0.5478],
  'rebolledo': [38.3497, -0.5986],
  'el rebolledo': [38.3497, -0.5986],
  'elche-elx': [38.2669, -0.6983],
  'elche': [38.2669, -0.6983],
  'elx': [38.2669, -0.6983],
  'san vicente del raspeig': [38.3967, -0.5256],
  'villajoyosa-la vila joiosa': [38.5086, -0.2325],
  'la vila joiosa': [38.5086, -0.2325],
  'villajoyosa': [38.5086, -0.2325],
  'finestrat': [38.5392, -0.2131],
  'la cala': [38.5392, -0.2131],
  'benidorm': [38.5411, -0.1225],
  'alfas del pi': [38.5806, -0.0758],
  'l alfas del pi': [38.5806, -0.0758],
  'altea': [38.5989, -0.0489],
  'calpe': [38.6447, 0.0445],
  'benissa': [38.7183, 0.0506],
  'teulada': [38.7289, 0.1039],
  'pedreguer': [38.7936, 0.0353],
  'denia': [38.8406, 0.1058],
  'xabia': [38.7892, 0.1661],
  'javea': [38.7892, 0.1661],
  'alcoy-alcoi': [38.6989, -0.4736],
  'alcoy': [38.6989, -0.4736],
  'alcoi': [38.6989, -0.4736],
  'novelda': [38.3847, -0.7667],
  'monforte del cid': [38.3794, -0.7289],
  'elda': [38.4778, -0.7967],
  'petrer': [38.4842, -0.7719],
  'villena': [38.6369, -0.8653],
  'poligono industrial puente alto': [38.0772, -0.9658],
  'puente alto': [38.0772, -0.9658],
  'orihuela': [38.0853, -0.9442],
  'san isidro de albatera': [38.1717, -0.8389],
  'albatera': [38.1789, -0.8697],
  'cox': [38.1408, -0.8847],
  'callosa de segura': [38.1256, -0.8789],
  'guardamar del segura': [38.0894, -0.6558],
  'torrevieja': [37.9781, -0.6831],
  'crevillente': [38.2489, -0.8122],
  'la hoya': [38.2431, -0.6433],
  'alicante': [38.3452, -0.4810],

  // ── Región de Murcia ──
  'churra': [38.0089, -1.1481],
  'el esparragal': [38.0069, -1.0850],
  'el palmar': [37.9406, -1.1611],
  'sangonera la seca': [37.9547, -1.2386],
  'molina de segura': [38.0531, -1.2136],
  'alcantarilla': [37.9725, -1.2158],
  'las torres de cotillas': [38.0278, -1.2433],
  'archena': [38.1167, -1.3000],
  'cehegin': [38.0934, -1.7997],
  'caravaca': [38.1064, -1.8628],
  'torreciega': [37.6206, -0.9639],
  'cartagena': [37.6257, -0.9966],
  'fuente alamo': [37.7208, -1.1733],
  'lorca': [37.6712, -1.7017],
  'aguilas': [37.4064, -1.5833],
  'cieza': [38.2408, -1.4239],
  'yecla': [38.6139, -1.1167],
  'jumilla': [38.4778, -1.3253],
  'totana': [37.7719, -1.5000],
  'alhama de murcia': [37.8514, -1.4267],
  'san javier': [37.8039, -0.8350],
  'murcia': [37.9922, -1.1307],

  // ── Andalucía ──
  'la rinconada': [37.4878, -5.9814],
  'alcala de guadaira': [37.3333, -5.8500],
  'dos hermanas': [37.2829, -5.9209],
  'camas': [37.4022, -6.0333],
  'sevilla': [37.3891, -5.9845],
  'antequera': [37.0184, -4.5612],
  'malaga': [36.7213, -4.4214],
  'marbella': [36.5101, -4.8825] ,
  'lucena': [37.4097, -4.4853],
  'cordoba': [37.8882, -4.7794],
  'jerez de la frontera': [36.6850, -6.1261],
  'jerez': [36.6850, -6.1261],
  'puerto de santa maria': [36.5997, -6.2311],
  'puerto real': [36.5297, -6.1911],
  'cadiz': [36.5271, -6.2886],
  'algeciras': [36.1408, -5.4561],
  'los barrios': [36.1856, -5.4925],
  'palos de la frontera': [37.2289, -6.8928],
  'huelva': [37.2614, -6.9447],
  'atarfe': [37.2228, -3.6872],
  'peligros': [37.2319, -3.6289],
  'guadix': [37.3000, -3.1361],
  'granada': [37.1773, -3.5986],
  'linares': [38.0967, -3.6367],
  'bailen': [38.0969, -3.7764],
  'andujar': [38.0406, -4.0506],
  'ubeda': [38.0125, -3.3714],
  'jaen': [37.7796, -3.7849],
  'el ejido': [36.7761, -2.8139],
  'roquetas de mar': [36.7642, -2.6147],
  'almeria': [36.8381, -2.4597],

  // ── Cataluña ──
  'martorelles': [41.5283, 2.2356],
  'el prat de llobregat': [41.3283, 2.0961],
  'el prat': [41.3283, 2.0961],
  'sant boi de llobregat': [41.3461, 2.0361],
  'sant boi': [41.3461, 2.0361],
  'viladecans': [41.3150, 2.0189],
  'cornella': [41.3564, 2.0722],
  'l hospitalet': [41.3597, 2.0997],
  'parets del valles': [41.5739, 2.2333],
  'granollers': [41.6078, 2.2878],
  'montcada i reixac': [41.4869, 2.1869],
  'sant sadurni d anoia': [41.4244, 1.7856],
  'sant sadurni': [41.4244, 1.7856],
  'castellbisbal': [41.4764, 1.9819],
  'abrera': [41.5167, 1.9028],
  'terrassa': [41.5632, 2.0089],
  'sabadell': [41.5463, 2.1086],
  'rubi': [41.4925, 2.0331],
  'santa perpetua de mogoda': [41.5333, 2.1833],
  'polinya': [41.5583, 2.1583],
  'barcelona': [41.3874, 2.1686],
  'riudellots de la selva': [41.8953, 2.8058],
  'girona': [41.9794, 2.8214],
  'constanti': [41.1539, 1.2136],
  'reus': [41.1561, 1.1069],
  'tarragona': [41.1189, 1.2445],
  'guissona': [41.7847, 1.2889],
  'lleida': [41.6176, 0.6200],

  // ── Aragón ──
  'plaza': [41.6312, -0.9856],
  'plataforma logistica plaza': [41.6312, -0.9856],
  'utebo': [41.7139, -0.9944],
  'cuarte de huerva': [41.5947, -0.9333],
  'la muela': [41.5833, -1.1167],
  'zaragoza': [41.6488, -0.8891],
  'fraga': [41.5222, 0.3489],
  'huesca': [42.1362, -0.4087],
  'teruel': [40.3456, -1.1072],

  // ── Norte y Euskadi ──
  'galdakao': [43.2307, -2.8443],
  'galdacano': [43.2307, -2.8443],
  'barakaldo': [43.2972, -2.9861],
  'sestao': [43.3089, -3.0078],
  'basauri': [43.2369, -2.8878],
  'arrigorriaga': [43.2056, -2.8897],
  'amorebieta': [43.2189, -2.7333],
  'bilbao': [43.2630, -2.9350],
  'jundiz': [42.8458, -2.7389],
  'vitoria-gasteiz': [42.8467, -2.6716],
  'vitoria': [42.8467, -2.6716],
  'irun': [43.3378, -1.7889],
  'oiartzun': [43.3000, -1.8600],
  'san sebastian': [43.3183, -1.9812],
  'donostia': [43.3183, -1.9812],
  'pamplona': [42.8125, -1.6458],
  'iruna': [42.8125, -1.6458],
  'noain': [42.7667, -1.6333],
  'tudela': [42.0644, -1.6067],
  'calahorra': [42.3028, -1.9647],
  'logrono': [42.4658, -2.4497],

  // ── Cantabria, Asturias y Galicia ──
  'la penilla': [43.3211, -3.9012],
  'torrelavega': [43.3494, -4.0478],
  'castro urdiales': [43.3833, -3.2167],
  'santander': [43.4623, -3.8099],
  'sebares': [43.3512, -5.2891],
  'llanera': [43.4419, -5.8500],
  'aviles': [43.5547, -5.9247],
  'gijon': [43.5322, -5.6611],
  'oviedo': [43.3619, -5.8494],
  'a coruna': [43.3623, -8.4115],
  'arteixo': [43.3042, -8.5083],
  'santiago de compostela': [42.8782, -8.5448],
  'santiago': [42.8782, -8.5448],
  'porrino': [42.1611, -8.6200],
  'vigo': [42.2406, -8.7207],
  'pontevedra': [42.4310, -8.6444],
  'ourense': [42.3358, -7.8639],
  'lugo': [43.0125, -7.5558],

  // ── Castilla y León y Extremadura ──
  'valladolid': [41.6523, -4.7245],
  'miranda de ebro': [42.6869, -2.9469],
  'aranda de duero': [41.6706, -3.6892],
  'burgos': [42.3440, -3.6969],
  'leon': [42.5987, -5.5671],
  'palencia': [42.0094, -4.5286],
  'salamanca': [40.9701, -5.6635],
  'benavente': [42.0028, -5.6781],
  'zamora': [41.5036, -5.7444],
  'segovia': [40.9429, -4.1088],
  'avila': [40.6567, -4.6814],
  'soria': [41.7640, -2.4688],
  'miajadas': [39.1517, -5.9083],
  'merida': [38.9161, -6.3437],
  'don benito': [38.9561, -5.8617],
  'badajoz': [38.8794, -6.9707],
  'caceres': [39.4753, -6.3722],

  // ── Portugal e Islas ──
  'lisboa': [38.7223, -9.1393],
  'porto': [41.1579, -8.6291],
  'palma': [39.5696, 2.6502],
  'las palmas': [28.1235, -15.4363],
  'santa cruz': [28.4636, -16.2518]
};

// Claves ordenadas de mayor a menor longitud para priorizar coincidencias compuestas
const SORTED_CIUDADES_KEYS = Object.keys(CIUDADES_COORDS).sort((a, b) => b.length - a.length);

const ZONAS_COORDS = {
  'centro': [40.4168, -3.7038],
  'madrid': [40.4168, -3.7038],
  'sur': [37.3891, -5.9845],
  'norte': [43.2630, -2.9350],
  'este': [39.4699, -0.3763],
  'levante': [39.4699, -0.3763],
  'cataluna': [41.3874, 2.1686],
  'cataluña': [41.3874, 2.1686],
  'portugal': [38.7223, -9.1393]
};

/**
 * Dispersión hiper-fina basada en el hash del pedido:
 * Máximo ~80-120 metros para que varios camiones en un mismo polígono o plataforma
 * no se solapen totalmente, pero se mantengan exactamente en la misma ubicación real.
 */
function hashCoordsJitter(str, index = 0) {
  let hash = 0;
  const s = String(str || '0000') + '-' + index;
  for (let i = 0; i < s.length; i++) {
    hash = (hash << 5) - hash + s.charCodeAt(i);
    hash |= 0;
  }
  const factorLat = (((hash % 100) - 50) / 1000) * 0.015;
  const factorLng = (((((hash >> 2) % 100) - 50)) / 1000) * 0.015;
  return [factorLat, factorLng];
}

/**
 * Determina las coordenadas [lat, lng] exactas de un pedido según destino, nombre o código postal
 */
export function getCoordinatesForPedido(pedido) {
  if (!pedido) {
    return { coords: [40.4168, -3.7038], lugar: 'DESTINO', esAproximado: true };
  }

  const pedidoId = pedido.pedido || '0000';
  const normDestino = normalizeGeoText(pedido.lugar_destino);
  const normNombre = normalizeGeoText(pedido.nombre_destino);
  const normZona = normalizeGeoText(pedido.zona);
  const combinedText = `${normDestino} ${normNombre} ${normZona}`;

  // 1. Coincidencia exacta o parcial con catálogo de centros logísticos (priorizando nombres más específicos)
  for (const ciudad of SORTED_CIUDADES_KEYS) {
    if (combinedText.includes(ciudad)) {
      const [baseLat, baseLng] = CIUDADES_COORDS[ciudad];
      const [jitterLat, jitterLng] = hashCoordsJitter(pedidoId);
      return {
        coords: [baseLat + jitterLat, baseLng + jitterLng],
        lugar: pedido.lugar_destino ? pedido.lugar_destino.toUpperCase() : ciudad.toUpperCase(),
        ciudadDetectada: ciudad.toUpperCase(),
        esAproximado: false
      };
    }
  }

  // 2. Búsqueda por Código Postal español de 5 dígitos en el texto
  const cpMatch = combinedText.match(/\b(0[1-9]|[1-4][0-9]|5[0-2])\d{3}\b/);
  if (cpMatch) {
    const cpPrefix = cpMatch[1];
    const CP_PROVINCIAS = {
      '01': [42.8467, -2.6716], // Álava
      '02': [38.9943, -1.8585], // Albacete
      '03': [38.3452, -0.4810], // Alicante
      '04': [36.8381, -2.4597], // Almería
      '05': [40.6567, -4.6814], // Ávila
      '06': [38.8794, -6.9707], // Badajoz
      '07': [39.5696, 2.6502],  // Baleares
      '08': [41.3874, 2.1686],  // Barcelona
      '09': [42.3440, -3.6969], // Burgos
      '10': [39.4753, -6.3722], // Cáceres
      '11': [36.5271, -6.2886], // Cádiz
      '12': [39.9864, -0.0513], // Castellón
      '13': [38.9861, -3.9272], // Ciudad Real
      '14': [37.8882, -4.7794], // Córdoba
      '15': [43.3623, -8.4115], // A Coruña
      '16': [40.0704, -2.1374], // Cuenca
      '17': [41.9794, 2.8214],  // Girona
      '18': [37.1773, -3.5986], // Granada
      '19': [40.6337, -3.1674], // Guadalajara
      '20': [43.3183, -1.9812], // Gipuzkoa
      '21': [37.2614, -6.9447], // Huelva
      '22': [42.1362, -0.4087], // Huesca
      '23': [37.7796, -3.7849], // Jaén
      '24': [42.5987, -5.5671], // León
      '25': [41.6176, 0.6200],  // Lleida
      '26': [42.4658, -2.4497], // La Rioja
      '27': [43.0125, -7.5558], // Lugo
      '28': [40.4168, -3.7038], // Madrid
      '29': [36.7213, -4.4214], // Málaga
      '30': [37.9922, -1.1307], // Murcia
      '31': [42.8125, -1.6458], // Navarra
      '32': [42.3358, -7.8639], // Ourense
      '33': [43.3619, -5.8494], // Asturias
      '34': [42.0094, -4.5286], // Palencia
      '35': [28.1235, -15.4363],// Las Palmas
      '36': [42.2406, -8.7207], // Pontevedra
      '37': [40.9701, -5.6635], // Salamanca
      '38': [28.4636, -16.2518],// Santa Cruz Tenerife
      '39': [43.4623, -3.8099], // Cantabria
      '40': [40.9429, -4.1088], // Segovia
      '41': [37.3891, -5.9845], // Sevilla
      '42': [41.7640, -2.4688], // Soria
      '43': [41.1189, 1.2445],  // Tarragona
      '44': [40.3456, -1.1072], // Teruel
      '45': [39.8628, -4.0273], // Toledo
      '46': [39.4699, -0.3763], // Valencia
      '47': [41.6523, -4.7245], // Valladolid
      '48': [43.2630, -2.9350], // Bizkaia
      '49': [41.5036, -5.7444], // Zamora
      '50': [41.6488, -0.8891]  // Zaragoza
    };

    if (CP_PROVINCIAS[cpPrefix]) {
      const [baseLat, baseLng] = CP_PROVINCIAS[cpPrefix];
      const [jitterLat, jitterLng] = hashCoordsJitter(pedidoId);
      return {
        coords: [baseLat + jitterLat, baseLng + jitterLng],
        lugar: pedido.lugar_destino || `CP ${cpMatch[0]}`,
        esAproximado: true
      };
    }
  }

  // 3. Búsqueda por Zona Geográfica declarada
  for (const [zonaKey, coords] of Object.entries(ZONAS_COORDS)) {
    if (normZona.includes(zonaKey)) {
      const [jitterLat, jitterLng] = hashCoordsJitter(pedidoId);
      return {
        coords: [coords[0] + jitterLat, coords[1] + jitterLng],
        lugar: `ZONA ${zonaKey.toUpperCase()}`,
        esAproximado: true
      };
    }
  }

  // 4. Fallback Centro peninsular
  const [jitterLat, jitterLng] = hashCoordsJitter(pedidoId);
  return {
    coords: [40.4168 + jitterLat, -3.7038 + jitterLng],
    lugar: pedido.lugar_destino || 'DESTINO SIN DETERMINAR',
    esAproximado: true
  };
}

/**
 * Obtiene coordenadas para cualquier texto libre de ubicación (origen, parada, etc.)
 */
export function getCoordinatesForLugar(lugarTexto) {
  if (!lugarTexto) return [40.4168, -3.7038];
  const norm = normalizeGeoText(lugarTexto);

  for (const ciudad of SORTED_CIUDADES_KEYS) {
    if (norm.includes(ciudad)) {
      return CIUDADES_COORDS[ciudad];
    }
  }

  for (const [zonaKey, coords] of Object.entries(ZONAS_COORDS)) {
    if (norm.includes(zonaKey)) {
      return coords;
    }
  }

  return [40.4168, -3.7038];
}

/**
 * Resuelve inteligentemente el centro de origen de la expedición:
 * Si no viene especificado en el pedido, deduce la fábrica o base logística real de CLIENTE_A o CLIENTE_B
 * según la zona o región de descarga.
 */
export function getCoordinatesForOrigen(pedido) {
  const result = (() => {
    if (!pedido) {
      return {
        coords: [39.3550, -0.4550],
        lugar: 'Planta Embotelladora CLIENTE_A (Picassent)'
      };
    }

    // 1. Si tiene un lugar de origen explícito
    if (pedido.lugar_origen && String(pedido.lugar_origen).trim() !== '' && pedido.lugar_origen !== '-') {
      return {
        coords: getCoordinatesForLugar(pedido.lugar_origen),
        lugar: pedido.lugar_origen
      };
    }

    const cliente = (pedido.cliente || '').toUpperCase();
    const cargador = (pedido.cargador || '').toLowerCase();
    const zona = (pedido.zona || '').toLowerCase();
    const destInfo = getCoordinatesForPedido(pedido);
    const destLat = destInfo.coords[0];
    const destLng = destInfo.coords[1];

    // 2. Orígenes CLIENTE_A (Cliente Corporativo A)
    if (cliente.includes('CLIENTE_A') || cargador.includes('cliente_a') || (!cliente && !cargador)) {
      // Fábrica y Centro Logístico CLIENTE_A Picassent (Valencia) para Levante / Valencia / Alicante / Castellón / Murcia
      if (zona.includes('levante') || zona.includes('este') || (destLng > -1.8 && destLat < 41.0 && destLat > 37.0)) {
        return {
          coords: [39.3550, -0.4550],
          lugar: 'Planta Embotelladora CLIENTE_A (Picassent)'
        };
      }
      // Fábrica Planta Logística Sur La Rinconada (Sevilla) para Andalucía / Sur
      if (zona.includes('sur') || (destLat < 38.6 && destLng < -2.0)) {
        return {
          coords: [37.4878, -5.9814],
          lugar: 'Planta Embotelladora CLIENTE_A (La Rinconada)'
        };
      }
      // Fábrica Planta Logística Norte Galdakao (Bizkaia) para Euskadi / Norte
      if (zona.includes('norte') || destLat > 42.5) {
        return {
          coords: [43.2307, -2.8443],
          lugar: 'Planta Embotelladora CLIENTE_A (Galdakao)'
        };
      }
      // Fábrica Planta Logística Este Martorelles (Barcelona) para Cataluña
      if (zona.includes('cat') || (destLng > 1.2 && destLat > 41.0)) {
        return {
          coords: [41.5283, 2.2356],
          lugar: 'Planta Embotelladora CLIENTE_A (Martorelles)'
        };
      }
      // Fábrica Casbega Fuenlabrada (Madrid) para Centro peninsular
      return {
        coords: [40.2842, -3.7942],
        lugar: 'Planta Embotelladora CLIENTE_A (Fuenlabrada)'
      };
    }

    // 3. Orígenes CLIENTE_B
    if (cliente.includes('CLIENTE_B')) {
      if (zona.includes('norte') || destLat > 42.5) {
        return {
          coords: [43.3211, -3.9012],
          lugar: 'Fábrica CLIENTE_B (La Penilla)'
        };
      }
      if (zona.includes('sur') || zona.includes('extremadura')) {
        return {
          coords: [39.1517, -5.9083],
          lugar: 'Fábrica CLIENTE_B (Miajadas)'
        };
      }
      return {
        coords: [43.3211, -3.9012],
        lugar: 'Fábrica CLIENTE_B (La Penilla)'
      };
    }

    // Default: Planta Embotelladora CLIENTE_A (Picassent)
    return {
      coords: [39.3550, -0.4550],
      lugar: 'Planta Embotelladora CLIENTE_A (Picassent)'
    };
  })();

  // Envoltorio compatible tanto como Array [lat, lng] como objeto { coords, lugar }
  const wrapper = [result.coords[0], result.coords[1]];
  wrapper.coords = result.coords;
  wrapper.lugar = result.lugar;
  return wrapper;
}

/**
 * Calcula la distancia en kilómetros usando la fórmula de Haversine con curvatura vial
 * y trazado real por autovía/autopista para vehículos de transporte de mercancías.
 */
export function calculateDistanceKm(coordsA, coordsB) {
  if (!coordsA || !coordsB) return 0;
  const toRad = (x) => (x * Math.PI) / 180;
  const R = 6371; // Radio de la Tierra en km
  const dLat = toRad(coordsB[0] - coordsA[0]);
  const dLon = toRad(coordsB[1] - coordsA[1]);
  const lat1 = toRad(coordsA[0]);
  const lat2 = toRad(coordsB[0]);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const directKm = R * c;

  // Factor de trazado y curvatura vial real para transporte pesado en España:
  // - Enlaces metropolitanos y circunvalaciones (ej. By-pass AP-7 / M-50 / A-7 entre polígonos):
  //   la distancia por carretera sobre la línea geodésica tiene un coeficiente real de ~1.62.
  // - Para Picassent -> Riba-roja: 24.1 km directo * 1.62 = ~39 km exactos por AP-7.
  let factorCurvatura = 1.30;
  if (directKm < 15) {
    factorCurvatura = 1.45;
  } else if (directKm <= 60) {
    factorCurvatura = 1.62;
  } else if (directKm <= 150) {
    factorCurvatura = 1.38;
  } else {
    factorCurvatura = 1.28;
  }

  return Math.round(directKm * factorCurvatura);
}

/**
 * Calcula el tiempo estimado de viaje en minutos y texto para vehículos de transporte pesado (camión 40t),
 * utilizando el modelo segmentado y calibrable de etaTruck.js (offline determinista).
 * 
 * @param {number} distanceKm - Distancia en kilómetros
 * @param {Object} [options={}] - Opciones adicionales (fecha, etc.)
 * @returns {{ minutos: number, texto: string, totalSeconds: number }}
 */
export function calculateEstimatedTravel(distanceKm, options = {}) {
  const km = Math.max(0, Number(distanceKm) || 0);
  if (km <= 0) return { minutos: 0, texto: '0 min', totalSeconds: 0 };

  const totalSeconds = calculateTruckEtaOffline(km, options);
  const minutos = Math.ceil(totalSeconds / 60);
  const texto = formatEtaSeconds(totalSeconds);

  return { minutos, texto, totalSeconds };
}

/**
 * Consulta la ruta de carretera real para transporte pesado FTL 40t
 * combinando el trazado OSRM con el motor calculateTruckEtaOnline de etaTruck.js.
 * 
 * @param {Array<number>|Object} coordsOrigin - Coordenadas de origen
 * @param {Array<number>|Object} coordsDest - Coordenadas de destino
 * @param {Object} [options={}] - Opciones de cálculo
 * @returns {Promise<{ distanceKm: number, travelTime: string, minutes: number, totalSeconds: number, routePositions: Array, metodo: string }>}
 */
export async function fetchRealRoadRoute(coordsOrigin, coordsDest, options = {}) {
  if (!coordsOrigin || !coordsDest) return null;
  const result = await calculateTruckEtaOnline(coordsOrigin, coordsDest, options);
  if (!result) return null;

  return {
    distanceKm: result.distanceKm,
    travelTime: result.texto,
    minutes: result.minutos,
    totalSeconds: result.totalSeconds,
    routePositions: result.routePositions,
    metodo: result.metodo
  };
}

/**
 * Color semafórico del transporte según su estado operativo real
 */
export function getColorByEstado(pedido) {
  const est = (pedido.estado || pedido.estado_pedido || '').toLowerCase();
  const trans = (pedido.estado_transporte || '').toLowerCase();
  const alerta = Boolean(pedido.alerta || pedido.alerta2 || est.includes('incidencia') || est.includes('retraso'));
  const hasPhone = Boolean(pedido.telefono && pedido.telefono.trim() !== '' && pedido.telefono !== 'SIN DATOS');

  // 🟢 Verde: cerrado / completado / entregado
  if (est.includes('finaliz') || est.includes('cerrad') || est.includes('entregad')) {
    return '#10b981';
  }
  // 🔴 Rojo: crítico (alerta / falta teléfono / retraso)
  if (alerta || !hasPhone || trans === 'detenido') {
    return '#ef4444';
  }
  // 🟡 Amarillo: atención / seguimiento / llegando
  if (est.includes('seguimiento') || est.includes('curso') || trans === 'llegando') {
    return '#f59e0b';
  }
  // 🔵 Azul: en ruta / en tránsito
  return '#3b82f6';
}

/**
 * Extrae todas las paradas/lugares de descarga de un pedido multiparada con sus referencias y coordenadas exactas
 */
export function getAllStopsForPedido(pedido) {
  if (!pedido) return [];
  const pedidoId = pedido.pedido || '0000';
  const rawDestinos = dividirParadasDestino(pedido.lugar_destino || pedido.nombre_destino || '');
  const rawRefs = (pedido.referencia || '').split(/[,/]+/).map(s => s.trim()).filter(Boolean);
  const rawHoras = dividirVentanasHorarias(pedido.hora_entrega_drive || pedido.ventana_descarga_texto || pedido.periodo_descarga_tms || '');

  const maxLen = Math.max(rawDestinos.length, rawRefs.length, 1);
  const stops = [];

  for (let i = 0; i < maxLen; i++) {
    const destStr = rawDestinos[i] || rawDestinos[0] || (pedido.zona ? `ZONA ${pedido.zona.toUpperCase()}` : 'DESTINO');
    const refStr = rawRefs[i] || (rawRefs.length === 1 ? rawRefs[0] : null);
    const horaStr = rawHoras[i] || (rawHoras.length === 1 ? rawHoras[0] : null);

    // Búsqueda inteligente por parada individual
    const stopPedidoDummy = {
      pedido: `${pedidoId}-${i}`,
      lugar_destino: destStr,
      nombre_destino: pedido.nombre_destino,
      zona: pedido.zona
    };
    const coordInfo = getCoordinatesForPedido(stopPedidoDummy);

    stops.push({
      index: i + 1,
      lugar: destStr,
      referencia: refStr,
      horario: horaStr,
      coords: coordInfo.coords
    });
  }

  return stops;
}
