import React, { useMemo, useState, useEffect } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import { 
  getCoordinatesForPedido, 
  getCoordinatesForLugar, 
  getCoordinatesForOrigen,
  fetchRealRoadRoute,
  getAllStopsForPedido, 
  calculateDistanceKm, 
  calculateEstimatedTravel 
} from '../utils/geo';
import { Compass, ExternalLink } from 'lucide-react';

const MINI_ICON_CACHE = {};

function getMiniPin(iconText, bg) {
  const key = `mini-${iconText}-${bg}`;
  if (!MINI_ICON_CACHE[key]) {
    const html = `
      <div style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;">
        <div style="display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;border:2px solid #ffffff;background-color:${bg};box-shadow:0 2px 6px rgba(0,0,0,0.35);color:#ffffff;font-size:10px;font-weight:bold;">
          ${iconText}
        </div>
      </div>
    `;
    MINI_ICON_CACHE[key] = L.divIcon({
      html: html,
      className: 'custom-mini-marker',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -12]
    });
  }
  return MINI_ICON_CACHE[key];
}

function ChangeMiniView({ center, zoom }) {
  const map = useMap();
  const lat = center?.[0];
  const lng = center?.[1];
  useEffect(() => {
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      map.setView([lat, lng], zoom);
    }
  }, [map, lat, lng, zoom]);
  return null;
}

export default function MiniMapaRuta({ pedido, onOpenFullMap, isDark = false }) {
  const [roadRoute, setRoadRoute] = useState(null);

  useEffect(() => {
    setRoadRoute(null);
  }, [pedido?.pedido]);

  const baseRoute = useMemo(() => {
    if (!pedido) return null;

    const origenInfo = getCoordinatesForOrigen(pedido);
    const coordsOrigen = origenInfo.coords || origenInfo;
    const lugarOrigen = pedido.lugar_origen || origenInfo.lugar || 'Planta Embotelladora CLIENTE_A (Picassent)';
    const stops = getAllStopsForPedido(pedido);

    let totalKm = 0;
    let routePositions = [];

    if (stops.length === 0) {
      const destinoInfo = getCoordinatesForPedido(pedido);
      totalKm = calculateDistanceKm(coordsOrigen, destinoInfo.coords);
      routePositions = [coordsOrigen, destinoInfo.coords];
    } else {
      totalKm = calculateDistanceKm(coordsOrigen, stops[0].coords);
      for (let i = 0; i < stops.length - 1; i++) {
        totalKm += calculateDistanceKm(stops[i].coords, stops[i + 1].coords);
      }
      routePositions = [coordsOrigen, ...stops.map(s => s.coords)];
    }

    const travel = calculateEstimatedTravel(totalKm);

    // Calcular hora estimada de llegada (ETA)
    const now = new Date();
    const etaDate = new Date(now.getTime() + travel.minutos * 60000);
    const horaLlegadaAprox = etaDate.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

    // Centro del mapa
    const avgLat = routePositions.reduce((acc, p) => acc + p[0], 0) / routePositions.length;
    const avgLng = routePositions.reduce((acc, p) => acc + p[1], 0) / routePositions.length;

    return {
      coordsOrigen,
      stops: stops.length > 0 ? stops : [{ index: 1, lugar: pedido.lugar_destino || 'Destino', coords: routePositions[1] }],
      lugarOrigen,
      totalKm,
      travelTime: travel.texto,
      travelMinutes: travel.minutos,
      horaLlegadaAprox,
      routePositions,
      center: [avgLat, avgLng]
    };
  }, [pedido]);

  // Consulta asíncrona del trazado vial real por autopista
  useEffect(() => {
    if (!baseRoute) return;
    let active = true;
    const destCoords = baseRoute.stops[baseRoute.stops.length - 1].coords;
    fetchRealRoadRoute(baseRoute.coordsOrigen, destCoords).then(res => {
      if (active && res && res.routePositions) {
        setRoadRoute(res);
      }
    });
    return () => { active = false; };
  }, [baseRoute]);

  const route = useMemo(() => {
    if (!baseRoute) return null;
    if (!roadRoute) return { ...baseRoute, metodo: 'offline' };

    // Si OSRM devuelve geometría real, la utilizamos conservando la estimación comercial de camión
    const finalKm = (roadRoute.distanceKm >= 30 || Math.abs(roadRoute.distanceKm - baseRoute.totalKm) < 15)
      ? roadRoute.distanceKm
      : baseRoute.totalKm;
    const travelTime = roadRoute.travelTime || calculateEstimatedTravel(finalKm).texto;
    const travelMinutes = roadRoute.minutes || calculateEstimatedTravel(finalKm).minutos;
    const now = new Date();
    const etaDate = new Date(now.getTime() + travelMinutes * 60000);
    const horaLlegadaAprox = etaDate.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

    return {
      ...baseRoute,
      totalKm: finalKm,
      travelTime,
      travelMinutes,
      horaLlegadaAprox,
      routePositions: roadRoute.routePositions || baseRoute.routePositions,
      metodo: roadRoute.metodo || 'online'
    };
  }, [baseRoute, roadRoute]);

  if (!pedido || !route) return null;

  return (
    <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col shadow-xs">
      {/* Cabecera del Minimapa con Métricas */}
      <div className="p-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
            <Compass className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
              Minimapa de Recorrido
            </span>
            <span 
              className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-semibold"
              title={route.metodo === 'online' ? 'Cálculo de camión 40t con trazado OSRM' : 'Cálculo de camión 40t offline segmentado'}
            >
              Camión 40t {route.metodo === 'online' ? '• Con tráfico' : '• Sin tráfico'}
            </span>
          </div>
          {onOpenFullMap && (
            <button
              onClick={() => onOpenFullMap(pedido)}
              className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center space-x-1 cursor-pointer"
            >
              <span>Ver en Grande</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 3 Métricas clave: Km, Tiempo Est., Hora Aprox. Llegada */}
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <span className="text-[9px] font-semibold text-slate-400 block uppercase">Kilómetros</span>
            <span className="text-xs font-black font-mono text-slate-800 dark:text-slate-100">
              {route.totalKm} km
            </span>
          </div>
          <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <span className="text-[9px] font-semibold text-slate-400 block uppercase">Tiempo Est.</span>
            <span className="text-xs font-black font-mono text-indigo-600 dark:text-indigo-400">
              ~{route.travelTime}
            </span>
          </div>
          <div className="p-1.5 rounded-lg bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-200/60 dark:border-indigo-900/50">
            <span className="text-[9px] font-bold text-indigo-500 block uppercase">Llegada Aprox.</span>
            <span className="text-xs font-black font-mono text-emerald-600 dark:text-emerald-400">
              {route.horaLlegadaAprox}
            </span>
          </div>
        </div>
      </div>

      {/* Contenedor Leaflet del Minimapa */}
      <div className="h-[200px] w-full relative z-0">
        <MapContainer
          center={route.center}
          zoom={6}
          zoomControl={false}
          attributionControl={false}
          scrollWheelZoom={false}
          dragging={true}
          style={{ height: '100%', width: '100%' }}
        >
          <ChangeMiniView center={route.center} zoom={6} />
          <TileLayer 
            key={isDark ? 'mini-dark-tiles' : 'mini-light-tiles'}
            url={
              isDark
                ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
                : "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            } 
          />

          {/* Marcador Origen */}
          <Marker position={route.coordsOrigen} icon={getMiniPin('🏭', '#059669')}>
            <Popup>
              <span className="text-xs font-bold">🏭 Origen: {route.lugarOrigen}</span>
            </Popup>
          </Marker>

          {/* Marcadores Paradas de Descarga */}
          {route.stops.map((stop) => (
            <Marker
              key={`mini-stop-${stop.index}`}
              position={stop.coords}
              icon={getMiniPin(`🏁${stop.index}`, stop.index === route.stops.length ? '#dc2626' : '#ea580c')}
            >
              <Popup>
                <div className="text-xs space-y-0.5">
                  <span className="font-bold text-indigo-600 block">Parada #{stop.index}</span>
                  <span>{stop.lugar}</span>
                  {stop.referencia && <span className="text-slate-400 block font-mono text-[10px]">Ref: {stop.referencia}</span>}
                </div>
              </Popup>
            </Marker>
          ))}

          {/* Polilínea del Recorrido */}
          <Polyline
            positions={route.routePositions}
            color="#4f46e5"
            weight={3.5}
            dashArray="6, 6"
          />
        </MapContainer>
      </div>

      {/* Trayecto resumido al pie */}
      <div className="p-2.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
        <div className="flex items-center space-x-1 truncate" title={`${route.lugarOrigen} ➔ ${route.stops.map(s => s.lugar).join(' ➔ ')}`}>
          <span className="font-bold text-emerald-600 shrink-0">🏭 {route.lugarOrigen}</span>
          <span className="text-slate-400 shrink-0">➔</span>
          <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
            {route.stops.map(s => s.lugar).join(' ➔ ')}
          </span>
        </div>
      </div>
    </div>
  );
}
