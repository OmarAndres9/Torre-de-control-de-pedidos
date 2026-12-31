// ==============================================================================
// SISTEMA DE CÁLCULO DE ETA PARA TRANSPORTE PESADO (FTL 40 TONELADAS)
// Rutas nacionales (España) - Perfil de vehículo pesado con limitador a 85 km/h
// ==============================================================================

/**
 * Parámetros de configuración centralizados y calibrables.
 * Todos los valores pueden ser ajustados o sobreescritos vía options.customConfig.
 */
export const ETA_TRUCK_CONFIG = {
  // Corrección de distancia Haversine → carretera (si no se dispone de distancia real)
  FACTOR_RUTA: 1.25,

  // Kilómetros considerados urbanos/polígono en cada extremo (origen y destino)
  DIST_URBANA_POR_EXTREMO: 3.0,

  // Velocidades medias de camión articulado 40t (km/h)
  VEL_URBANA: 35.0,              // Tramo urbano / polígono industrial
  VEL_SECUNDARIA: 55.0,          // Carretera secundaria interurbana
  VEL_AUTOVIA_VALLE: 82.0,       // Autovía/autopista en hora valle (sin congestión)
  VEL_AUTOVIA_PUNTA: 65.0,       // Autovía/autopista en hora punta con tráfico

  // Factores multiplicadores por franja horaria
  FACTOR_HORA_VALLE: 0.95,       // Franja valle (22:00 - 07:00, festivos y fines de semana)
  FACTOR_HORA_NORMAL: 1.00,      // Franja normal diurna
  FACTOR_HORA_PUNTA: 1.20,       // Franja punta (07:00 - 10:00 y 17:00 - 20:00 laborables)

  // Tiempos fijos de maniobra y acceso a muelle (en minutos)
  TIEMPO_MANIOBRA_ORIGEN: 2.0,   // Acceso/salida en origen (control, báscula, giros)
  TIEMPO_MANIOBRA_DESTINO: 2.0,  // Acceso/llegada en destino (localización de muelle, estacionamiento)

  // Factor de compensación para APIs con perfil turismo (ej. OSRM driving)
  FACTOR_API_TURISMO: 1.20,

  // Tiempo máximo de espera a la API de rutas antes de activar fallback offline (ms)
  TIMEOUT_API_MS: 3500
};

/**
 * Clasifica una fecha dada en su franja horaria correspondiente ('valle', 'normal' o 'punta').
 * 
 * Reglas:
 * - Sábados y domingos: siempre 'valle'
 * - Días laborables (Lunes a Viernes):
 *   - 22:00 - 07:00 → 'valle'
 *   - 07:00 - 10:00 y 17:00 - 20:00 → 'punta'
 *   - Resto de horas → 'normal'
 * 
 * @param {Date|number|string} [fecha=new Date()]
 * @returns {'valle' | 'normal' | 'punta'}
 */
export function getFranjaHoraria(fecha = new Date()) {
  const d = fecha instanceof Date ? fecha : new Date(fecha);
  const day = d.getDay(); // 0 = Domingo, 6 = Sábado
  const hour = d.getHours();

  // Fines de semana siempre se consideran tráfico valle fluido
  if (day === 0 || day === 6) {
    return 'valle';
  }

  // Horario nocturno
  if (hour >= 22 || hour < 7) {
    return 'valle';
  }

  // Horas punta en días laborables
  if ((hour >= 7 && hour < 10) || (hour >= 17 && hour < 20)) {
    return 'punta';
  }

  // Horas normales diurnas
  return 'normal';
}

/**
 * Obtiene el multiplicador horario según la franja.
 * @param {'valle'|'normal'|'punta'} franja 
 * @param {Object} [config=ETA_TRUCK_CONFIG]
 * @returns {number}
 */
export function getFactorHorario(franja, config = ETA_TRUCK_CONFIG) {
  switch (franja) {
    case 'valle':
      return config.FACTOR_HORA_VALLE;
    case 'punta':
      return config.FACTOR_HORA_PUNTA;
    case 'normal':
    default:
      return config.FACTOR_HORA_NORMAL;
  }
}

/**
 * Formatea una duración en segundos a una representación legible en texto.
 * Redondeo: Math.ceil sobre los minutos para no subestimar la hora de llegada.
 * 
 * Ejemplos:
 * - < 60 min: "45 min"
 * - >= 60 min: "1 h 15 min" o "1 h 0 min"
 * 
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatEtaSeconds(totalSeconds) {
  if (!totalSeconds || totalSeconds <= 0) {
    return '0 min';
  }

  const minutosTotales = Math.ceil(totalSeconds / 60);
  if (minutosTotales < 60) {
    return `${minutosTotales} min`;
  }

  const horas = Math.floor(minutosTotales / 60);
  const minutosRestantes = minutosTotales % 60;
  return `${horas} h ${minutosRestantes} min`;
}

/**
 * CÁLCULO OFFLINE DETERMINISTA (FALLBACK SEGMENTADO):
 * Segmenta la ruta según la distancia total y distribuye entre tramos urbanos,
 * secundarios y de autovía, aplicando tiempos de maniobra y factor horario.
 * 
 * @param {number} distanceKm - Distancia por carretera en kilómetros
 * @param {Object} [options={}] - Opciones adicionales
 * @param {Date} [options.fecha=new Date()] - Fecha/hora para determinar franja horaria
 * @param {Object} [options.customConfig] - Sobreescritura opcional de parámetros
 * @returns {number} Tiempo total en segundos (entero redondeado al final con Math.round)
 */
export function calculateTruckEtaOffline(distanceKm, options = {}) {
  const km = Math.max(0, Number(distanceKm) || 0);
  if (km === 0) return 0;

  const config = { ...ETA_TRUCK_CONFIG, ...(options.customConfig || {}) };
  const fecha = options.fecha || new Date();
  const franja = getFranjaHoraria(fecha);
  const factorHorario = getFactorHorario(franja, config);

  // 1. Determinar distribución de tramos
  let distUrbanaTotal = 0;
  let distSecundaria = 0;
  let distAutovia = 0;

  const limiteExtremos = 2 * config.DIST_URBANA_POR_EXTREMO; // 6.0 km por defecto

  if (km <= limiteExtremos) {
    // Toda la distancia se considera urbana
    distUrbanaTotal = km;
    distSecundaria = 0;
    distAutovia = 0;
  } else {
    // Tramo urbano: extremo origen + extremo destino
    distUrbanaTotal = limiteExtremos;
    const tramoRestante = km - limiteExtremos;

    if (km <= 50.0) {
      // Rutas metropolitanas: 70% autovía y 30% secundaria
      distAutovia = tramoRestante * 0.70;
      distSecundaria = tramoRestante * 0.30;
    } else {
      // Rutas de media/larga distancia: 85% autovía y 15% secundaria
      distAutovia = tramoRestante * 0.85;
      distSecundaria = tramoRestante * 0.15;
    }
  }

  // 2. Velocidad de autovía según franja
  let velocidadAutovia = config.VEL_AUTOVIA_VALLE;
  if (franja === 'punta') {
    velocidadAutovia = config.VEL_AUTOVIA_PUNTA;
  } else if (franja === 'normal') {
    velocidadAutovia = (config.VEL_AUTOVIA_VALLE + config.VEL_AUTOVIA_PUNTA) / 2; // 73.5 km/h
  }

  // 3. Tiempos de cada tramo en segundos
  const tiempoUrbano = (distUrbanaTotal / config.VEL_URBANA) * 3600;
  const tiempoSecundaria = (distSecundaria / config.VEL_SECUNDARIA) * 3600;
  const tiempoAutovia = distAutovia > 0 ? (distAutovia / velocidadAutovia) * 3600 : 0;

  // 4. Tiempos fijos de maniobra en origen y destino (en segundos)
  const tiempoManiobras = (config.TIEMPO_MANIOBRA_ORIGEN + config.TIEMPO_MANIOBRA_DESTINO) * 60;

  // 5. Aplicar factor horario a la suma
  const subtotal = tiempoUrbano + tiempoSecundaria + tiempoAutovia + tiempoManiobras;
  const tiempoTotal = subtotal * factorHorario;

  const totalSegundos = Math.round(tiempoTotal);

  console.log(
    `[ETA Truck 40t] Método: offline | Distancia: ${km} km | Franja: ${franja} (Factor: ${factorHorario}) | Duración: ${totalSegundos} seg (${formatEtaSeconds(totalSegundos)})`
  );

  return totalSegundos;
}

/**
 * CÁLCULO EN LÍNEA CON API DE RUTAS (CON PERFIL DE CAMIÓN O CORRECCIÓN TURISMO):
 * Llama a la API de enrutamiento con timeout de 3500 ms.
 * Si responde con perfil turismo, aplica FACTOR_API_TURISMO (1.20) más factor horario y maniobras.
 * Si falla o supera el tiempo límite, recurre a calculateTruckEtaOffline.
 * 
 * @param {{ lat: number, lng: number } | Array<number>} origin
 * @param {{ lat: number, lng: number } | Array<number>} dest
 * @param {Object} [options={}]
 * @param {Date} [options.fecha=new Date()]
 * @param {boolean} [options.usarPerfilTruck=false]
 * @param {Object} [options.customConfig]
 * @returns {Promise<{ totalSeconds: number, distanceKm: number, routePositions: Array<[number, number]>, metodo: string, texto: string }>}
 */
export async function calculateTruckEtaOnline(origin, dest, options = {}) {
  const config = { ...ETA_TRUCK_CONFIG, ...(options.customConfig || {}) };
  const fecha = options.fecha || new Date();
  const franja = getFranjaHoraria(fecha);
  const factorHorario = getFactorHorario(franja, config);

  const lat1 = origin.lat !== undefined ? origin.lat : origin[0];
  const lon1 = origin.lng !== undefined ? origin.lng : origin[1];
  const lat2 = dest.lat !== undefined ? dest.lat : dest[0];
  const lon2 = dest.lng !== undefined ? dest.lng : dest[1];

  if (lat1 === undefined || lon1 === undefined || lat2 === undefined || lon2 === undefined) {
    return null;
  }

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${Number(lon1).toFixed(5)},${Number(lat1).toFixed(5)};${Number(lon2).toFixed(5)},${Number(lat2).toFixed(5)}?overview=full&geometries=geojson`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.TIMEOUT_API_MS);

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
        const route = data.routes[0];
        const distanceKm = Math.round(route.distance / 1000);
        const durationSeconds = route.duration; // Duración base OSRM (perfil turismo)

        // Advertencia en logs si se usa perfil turismo
        if (!options.usarPerfilTruck) {
          console.warn(
            '[ETA Truck 40t] Advertencia: API con perfil turismo utilizada. Aplicando factor 1.20x; la ruta no valida restricciones de gálibo, peso ni ZBE.'
          );
        }

        const baseFactor = options.usarPerfilTruck ? 1.0 : config.FACTOR_API_TURISMO;
        const duracionCamion = durationSeconds * baseFactor * factorHorario;
        const tiempoManiobras = (config.TIEMPO_MANIOBRA_ORIGEN + config.TIEMPO_MANIOBRA_DESTINO) * 60;
        const totalSeconds = Math.round(duracionCamion + tiempoManiobras);

        const routePositions = route.geometry.coordinates.map(pt => [pt[1], pt[0]]);

        console.log(
          `[ETA Truck 40t] Método: online | Distancia: ${distanceKm} km | Factor horario: ${factorHorario} | Duración: ${totalSeconds} seg (${formatEtaSeconds(totalSeconds)})`
        );

        return {
          totalSeconds,
          distanceKm,
          routePositions,
          metodo: 'online',
          texto: formatEtaSeconds(totalSeconds),
          minutos: Math.ceil(totalSeconds / 60)
        };
      }
    }
  } catch (err) {
    console.warn('[ETA Truck 40t] Fallo o timeout en API de rutas, activando fallback offline:', err.message);
  }

  // Fallback offline: calcular distancia estimada y ejecutar calculateTruckEtaOffline
  const toRad = (x) => (x * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const haversineKm = R * c;
  const distanciaEstimada = Math.round(haversineKm * config.FACTOR_RUTA);

  const totalSeconds = calculateTruckEtaOffline(distanciaEstimada, { fecha, customConfig: config });

  return {
    totalSeconds,
    distanceKm: distanciaEstimada,
    routePositions: [[lat1, lon1], [lat2, lon2]],
    metodo: 'offline',
    texto: formatEtaSeconds(totalSeconds),
    minutos: Math.ceil(totalSeconds / 60)
  };
}
