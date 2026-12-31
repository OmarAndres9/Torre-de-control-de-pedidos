import React, { useState, useMemo, useEffect } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import { 
  getCoordinatesForPedido, 
  getCoordinatesForLugar, 
  getCoordinatesForOrigen,
  fetchRealRoadRoute,
  getAllStopsForPedido,
  calculateDistanceKm, 
  calculateEstimatedTravel, 
  getColorByEstado 
} from '../utils/geo';
import { resolverFechaOperativa, esPedidoDeFecha } from '../utils/fechas';
import { 
  Search, MapPin, Filter, Truck, AlertTriangle, CheckCircle, Clock, 
  ExternalLink, Navigation, Compass, Sparkles, RefreshCw, Zap,
  X, Route, Eye, ChevronRight, User, FileText, Phone, Layers
} from 'lucide-react';

// Caché estático de iconos Leaflet reutilizables
const ICON_CACHE = {};

function getCachedPin(color, hasAlert, isMultiStop = false) {
  const key = `${color}-${hasAlert ? 'alert' : 'normal'}-${isMultiStop ? 'multi' : 'single'}`;
  if (!ICON_CACHE[key]) {
    const iconContent = hasAlert ? '⚠️' : isMultiStop ? '📦' : '🚚';
    const borderStyle = isMultiStop ? 'border:2px solid #f59e0b;' : 'border:2px solid #ffffff;';
    const html = `
      <div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;">
        <div style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:9999px;${borderStyle}background-color:${color};box-shadow:0 4px 8px -1px rgba(0,0,0,0.5);color:#ffffff;font-size:11px;font-weight:bold;">
          ${iconContent}
        </div>
      </div>
    `;
    ICON_CACHE[key] = L.divIcon({
      html: html,
      className: 'custom-leaflet-marker',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  }
  return ICON_CACHE[key];
}

function getSpecialPin(iconText, bg) {
  const key = `special-${iconText}-${bg}`;
  if (!ICON_CACHE[key]) {
    const html = `
      <div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;">
        <div style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:8px;border:2px solid #ffffff;background-color:${bg};box-shadow:0 4px 8px rgba(0,0,0,0.4);color:#ffffff;font-size:11px;font-weight:bold;">
          ${iconText}
        </div>
      </div>
    `;
    ICON_CACHE[key] = L.divIcon({
      html: html,
      className: 'custom-leaflet-special-marker',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  }
  return ICON_CACHE[key];
}

function ChangeView({ center, zoom }) {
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

// Clasificador de estado operativo
function clasificarPedido(p) {
  const est = (p.estado || p.estado_pedido || p.estado_transporte || p.estado_event_management || '').toLowerCase().trim();
  const trans = (p.estado_transporte || '').toLowerCase().trim();
  const hasAlert = Boolean(p.alerta || p.alerta2 || est.includes('incidencia') || est.includes('retraso'));
  const hasPhone = Boolean(p.telefono && p.telefono.trim() !== '' && p.telefono !== 'SIN DATOS');

  const dateStr = resolverFechaOperativa(p);
  const tieneFecha = Boolean(dateStr);

  const isCerrado = est.includes('finaliz') || est.includes('cerrad') || est.includes('entregad') || trans.includes('completad');
  const isEnTransito = tieneFecha && !isCerrado && (
    est.includes('seguimiento') || 
    est.includes('curso') || 
    est.includes('transito') || 
    est.includes('tránsito') || 
    est.includes('carga') || 
    est.includes('ruta') ||
    trans.includes('ruta') ||
    trans.includes('transito') ||
    (Boolean(p.telefono || p.remolque || p.matricula || p.matricula_tms) && !est.includes('pendiente'))
  );

  const isPendiente = tieneFecha && !isCerrado && !isEnTransito;

  return { isCerrado, isEnTransito, isPendiente, hasAlert, tieneFecha, hasPhone };
}

export default function MapaTrafico({ 
  pedidos = [], 
  onSelectPedido, 
  isDark = false,
  initialFocusPedido = null,
  onClearFocus = null
}) {
  const [viewMode, setViewMode] = useState('transito');
  const [selectedFecha, setSelectedFecha] = useState('todas');
  const [selectedZona, setSelectedZona] = useState('todas');
  const [selectedCliente, setSelectedCliente] = useState('todos');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAlbaran, setSelectedAlbaran] = useState('todos');

  // Modo Focus / Selección Individual
  const [focusPedido, setFocusPedido] = useState(initialFocusPedido);
  const [focusRoadData, setFocusRoadData] = useState(null);

  // Sincronizar foco si cambia el pedido recibido por prop
  useEffect(() => {
    if (initialFocusPedido) {
      setFocusPedido(initialFocusPedido);
    }
  }, [initialFocusPedido]);

  // Obtener trazado vial real de carretera por autopista (AP-7 u otras) cuando hay pedido enfocado
  useEffect(() => {
    setFocusRoadData(null);
    if (!focusPedido) return;
    const origenInfo = getCoordinatesForOrigen(focusPedido);
    const coordsOrigen = origenInfo.coords || origenInfo;
    const stops = getAllStopsForPedido(focusPedido);
    const destCoords = stops.length > 0 
      ? stops[stops.length - 1].coords 
      : getCoordinatesForPedido(focusPedido).coords;

    let active = true;
    fetchRealRoadRoute(coordsOrigen, destCoords).then(res => {
      if (active && res && res.routePositions) {
        setFocusRoadData(res);
      }
    });
    return () => { active = false; };
  }, [focusPedido?.pedido]);

  const handleCerrarFocus = () => {
    setFocusPedido(null);
    setFocusRoadData(null);
    if (onClearFocus) onClearFocus();
  };

  // Cálculos de ruta para pedido enfocado (soporta multiparadas)
  const routeDetails = useMemo(() => {
    if (!focusPedido) return null;
    const origenInfo = getCoordinatesForOrigen(focusPedido);
    const coordsOrigen = origenInfo.coords || origenInfo;
    const stops = getAllStopsForPedido(focusPedido);
    const nombreOrigenDefault = (focusPedido.cliente || '').toUpperCase().includes('CLIENTE_B') 
      ? 'Fábrica CLIENTE_B' 
      : (origenInfo.lugar || 'Planta Embotelladora CLIENTE_A (Picassent)');

    let baseKm = 0;
    let fallbackPositions = [];
    let lugarDestino = '';

    if (stops.length === 0) {
      const destinoInfo = getCoordinatesForPedido(focusPedido);
      baseKm = calculateDistanceKm(coordsOrigen, destinoInfo.coords);
      fallbackPositions = [coordsOrigen, destinoInfo.coords];
      lugarDestino = destinoInfo.lugar;
    } else {
      baseKm = calculateDistanceKm(coordsOrigen, stops[0].coords);
      for (let i = 0; i < stops.length - 1; i++) {
        baseKm += calculateDistanceKm(stops[i].coords, stops[i + 1].coords);
      }
      fallbackPositions = [coordsOrigen, ...stops.map(s => s.coords)];
      lugarDestino = stops.map(s => s.lugar).join(' ➔ ');
    }

    // Utilizar distancia de carretera real si está disponible
    const finalKm = (focusRoadData && (focusRoadData.distanceKm >= 30 || Math.abs(focusRoadData.distanceKm - baseKm) < 15))
      ? focusRoadData.distanceKm
      : baseKm;

    const travelTime = focusRoadData?.travelTime || calculateEstimatedTravel(finalKm).texto;
    const minutes = focusRoadData?.minutes || calculateEstimatedTravel(finalKm).minutos;

    return {
      coordsOrigen,
      stops: stops.length > 0 ? stops : [{ index: 1, lugar: lugarDestino, referencia: focusPedido.referencia, coords: fallbackPositions[1] }],
      lugarOrigen: focusPedido.lugar_origen || origenInfo.lugar || nombreOrigenDefault,
      lugarDestino,
      distanceKm: finalKm,
      travelTime,
      minutes,
      routePositions: (focusRoadData && focusRoadData.routePositions) ? focusRoadData.routePositions : fallbackPositions,
      isMultiStop: stops.length > 1,
      metodo: focusRoadData?.metodo || 'offline'
    };
  }, [focusPedido, focusRoadData]);

  // Filtrado de pedidos
  const filteredPedidos = useMemo(() => {
    if (focusPedido) {
      // En modo Focus, aislamos y solo mostramos el pedido seleccionado
      return [focusPedido];
    }

    const hoyStr = new Date().toISOString().slice(0, 10);
    let fechaJornada = hoyStr;
    if (selectedFecha !== 'todas') {
      let maxFecha = '';
      for (let i = 0; i < pedidos.length; i++) {
        const f = resolverFechaOperativa(pedidos[i]);
        if (f && /^\d{4}-\d{2}-\d{2}/.test(f) && f > maxFecha) {
          maxFecha = f;
        }
      }
      if (maxFecha) fechaJornada = maxFecha;
    }

    return pedidos.filter(p => {
      const { isCerrado, isEnTransito, hasAlert, tieneFecha } = clasificarPedido(p);
      if (!tieneFecha || isCerrado) return false;

      if (viewMode === 'transito' && !isEnTransito) return false;
      if (viewMode === 'incidentes' && !hasAlert) return false;
      if (viewMode === 'multiparadas') {
        const esMulti = (p.referencia || '').includes(',') || 
                        (p.referencia || '').includes('/') || 
                        (p.lugar_destino || '').includes('/') || 
                        (p.nombre_destino || '').includes('/');
        if (!esMulti) return false;
      }

      if (selectedFecha !== 'todas') {
        const dateStr = resolverFechaOperativa(p);
        if (!dateStr) return false;

        if (selectedFecha === 'hoy') {
          if (dateStr !== hoyStr && dateStr !== fechaJornada) return false;
        } else if (selectedFecha === 'semana') {
          const d = new Date(dateStr);
          const base = new Date(fechaJornada || hoyStr);
          const diffDays = Math.abs((base.getTime() - d.getTime()) / (1000 * 3600 * 24));
          if (diffDays > 7) return false;
        } else if (selectedFecha === 'mes') {
          const d = new Date(dateStr);
          const base = new Date(fechaJornada || hoyStr);
          if (d.getMonth() !== base.getMonth() || d.getFullYear() !== base.getFullYear()) return false;
        }
      }

      if (selectedZona !== 'todas' && (p.zona || '').toLowerCase() !== selectedZona.toLowerCase()) return false;
      if (selectedCliente !== 'todos' && (p.cliente || '').toUpperCase() !== selectedCliente.toUpperCase()) return false;

      if (selectedAlbaran === 'recibido') {
        if (!p.tiene_albaran && p.estado_albaran !== 'Recibido') return false;
      } else if (selectedAlbaran === 'pendiente') {
        if (p.tiene_albaran || p.estado_albaran === 'Recibido') return false;
      }

      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase().trim();
        const termDigits = term.replace(/\D/g, '');

        let matchPhone = false;
        if (termDigits.length >= 4) {
          const telDigits = String(p.telefono || '').replace(/\D/g, '');
          const telTransDigits = String(p.telefono_tms || '').replace(/\D/g, '');
          const obsDigits = String(p.observaciones || '').replace(/\D/g, '');

          matchPhone = 
            telDigits.includes(termDigits) || 
            telTransDigits.includes(termDigits) || 
            obsDigits.includes(termDigits) ||
            (termDigits.startsWith('34') && termDigits.length >= 7 && telDigits.includes(termDigits.slice(2)));
        }

        const match = 
          matchPhone ||
          (p.pedido || '').toLowerCase().includes(term) ||
          (p.referencia || '').toLowerCase().includes(term) ||
          (p.nombre_destino || '').toLowerCase().includes(term) ||
          (p.lugar_destino || '').toLowerCase().includes(term) ||
          (p.matricula || p.matricula_tms || '').toLowerCase().includes(term) ||
          (p.remolque || '').toLowerCase().includes(term) ||
          (p.conductor || p.chofer || p.ajeno || '').toLowerCase().includes(term) ||
          (p.telefono || '').toLowerCase().includes(term) ||
          (p.responsable || p.gestor || '').toLowerCase().includes(term) ||
          (p.observaciones || '').toLowerCase().includes(term);
        if (!match) return false;
      }

      return true;
    }).slice(0, 100);
  }, [pedidos, viewMode, selectedZona, selectedCliente, selectedAlbaran, selectedFecha, searchTerm, focusPedido]);

  const zonasDisponibles = useMemo(() => {
    const set = new Set();
    pedidos.forEach(p => {
      if (p.zona) set.add(p.zona);
    });
    return Array.from(set);
  }, [pedidos]);

  const mapCenter = useMemo(() => {
    if (routeDetails && routeDetails.routePositions && routeDetails.routePositions.length > 0) {
      const allPts = routeDetails.routePositions;
      const avgLat = allPts.reduce((acc, p) => acc + p[0], 0) / allPts.length;
      const avgLng = allPts.reduce((acc, p) => acc + p[1], 0) / allPts.length;
      return [avgLat, avgLng];
    }
    return [40.4168, -3.7038];
  }, [routeDetails]);

  const mapZoom = routeDetails ? 7 : 6;

  return (
    <div className="space-y-4 font-body">
      {/* ── CABECERA AZUL REY DEL MAPA ── */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight">
              Mapa de Tráfico
            </h1>
            {focusPedido ? (
              <span className="px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 text-xs font-mono font-semibold">
                Ruta #{focusPedido.pedido}
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-md bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-xs font-mono font-semibold text-slate-muted dark:text-slate-300 tabular-nums">
                {filteredPedidos.length} activos
              </span>
            )}
          </div>
          <p className="text-sm text-slate-muted dark:text-slate-400">
            {focusPedido ? 'Visualizando trayecto, distancia y tiempo estimado del pedido seleccionado.' : 'Flota georreferenciada en carretera con estados operativos en vivo.'}
          </p>
        </div>
      </header>

      {/* ── BARRA DE HERRAMIENTAS Y MODOS DEL MAPA ── */}
      <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">

        {/* Acciones y Filtros */}
        <div className="flex flex-wrap items-center gap-2">
          {focusPedido ? (
            <button
              onClick={handleCerrarFocus}
              className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow-sm"
            >
              <X className="w-3.5 h-3.5" />
              <span>↩ Volver a Vista General</span>
            </button>
          ) : (
            <>
              {/* Selector de Modos */}
              <div className="flex bg-slate-100 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                <button
                  onClick={() => setViewMode('transito')}
                  className={`px-3 py-1 rounded-lg font-bold transition ${
                    viewMode === 'transito' ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  🚚 En Tránsito
                </button>
                <button
                  onClick={() => setViewMode('incidentes')}
                  className={`px-3 py-1 rounded-lg font-bold transition ${
                    viewMode === 'incidentes' ? 'bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-400 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  🚨 Incidentes
                </button>
                <button
                  onClick={() => setViewMode('multiparadas')}
                  className={`px-3 py-1 rounded-lg font-bold transition flex items-center space-x-1 ${
                    viewMode === 'multiparadas' ? 'bg-amber-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                  title="Mostrar transportes con más de una entrega o referencia"
                >
                  <Layers className="w-3 h-3 mr-1" />
                  <span>Multiparadas</span>
                </button>
                <button
                  onClick={() => setViewMode('todos_activos')}
                  className={`px-3 py-1 rounded-lg font-bold transition ${
                    viewMode === 'todos_activos' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  🌐 Todos
                </button>
              </div>

              {/* Filtro Fecha */}
              <select
                value={selectedFecha}
                onChange={(e) => setSelectedFecha(e.target.value)}
                className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs rounded-xl px-2.5 py-1.5 text-slate-700 dark:text-slate-300 font-medium"
              >
                <option value="todas">📅 Todas las Fechas</option>
                <option value="hoy">📅 Jornada de Hoy</option>
                <option value="semana">📅 Esta Semana</option>
                <option value="mes">📅 Este Mes</option>
              </select>

              {/* Filtro Zona */}
              <select
                value={selectedZona}
                onChange={(e) => setSelectedZona(e.target.value)}
                className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs rounded-xl px-2.5 py-1.5 text-slate-700 dark:text-slate-300"
              >
                <option value="todas">Todas las Zonas</option>
                {zonasDisponibles.map(z => <option key={z} value={z}>{z}</option>)}
              </select>

              {/* Filtro Cliente */}
              <select
                value={selectedCliente}
                onChange={(e) => setSelectedCliente(e.target.value)}
                className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs rounded-xl px-2.5 py-1.5 text-slate-700 dark:text-slate-300"
              >
                <option value="todos">Todos los Clientes</option>
                <option value="CLIENTE_A">CLIENTE_A</option>
                <option value="CLIENTE_B">CLIENTE_B</option>
              </select>
            </>
          )}
        </div>

        {/* Fila 2: Buscador Instantáneo del Mapa y Filtros Complementarios */}
        {!focusPedido && (
          <div className="w-full flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800/80">
            {/* Input de Búsqueda */}
            <div className="relative flex-1 min-w-[260px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Buscar por pedido, celular, chofer, matrícula, destino..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-100 placeholder-slate-400 font-medium"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                  title="Limpiar búsqueda"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filtro Albarán */}
            <select
              value={selectedAlbaran}
              onChange={(e) => setSelectedAlbaran(e.target.value)}
              className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs rounded-xl px-2.5 py-2 text-slate-700 dark:text-slate-300 font-medium"
            >
              <option value="todos">Albarán: Todos</option>
              <option value="recibido">✓ Albarán Recibido</option>
              <option value="pendiente">⚠️ Pendiente Albarán</option>
            </select>

            {/* Botón de Enfoque Rápido si hay coincidencia única */}
            {filteredPedidos.length === 1 && searchTerm && (
              <button
                onClick={() => setFocusPedido(filteredPedidos[0])}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                title="Centrar y trazar ruta de este pedido en el mapa"
              >
                <Navigation className="w-3.5 h-3.5" />
                <span>Enfocar #{filteredPedidos[0].pedido}</span>
              </button>
            )}

            {/* Botón Reestablecer Filtros si hay algo activo */}
            {(searchTerm || selectedFecha !== 'todas' || selectedZona !== 'todas' || selectedCliente !== 'todos' || viewMode !== 'transito' || selectedAlbaran !== 'todos') && (
              <button
                onClick={() => {
                  setSearchTerm('');
                  setSelectedFecha('todas');
                  setSelectedZona('todas');
                  setSelectedCliente('todos');
                  setSelectedAlbaran('todos');
                  setViewMode('transito');
                }}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-bold px-2 py-1"
              >
                ↺ Reestablecer
              </button>
            )}

            {/* Contador de resultados */}
            <span className="text-[11px] font-mono text-slate-400 pl-1">
              Mostrando <strong>{filteredPedidos.length}</strong> camiones en mapa
            </span>
          </div>
        )}
      </div>

      {/* ── CONTENEDOR DEL MAPA CON MINI HUD FLOTANTE ── */}
      <div className="relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm h-[620px]">
        <MapContainer
          center={mapCenter}
          zoom={mapZoom}
          scrollWheelZoom={true}
          preferCanvas={true}
          style={{ height: '100%', width: '100%', zIndex: 1 }}
        >
          <ChangeView center={mapCenter} zoom={mapZoom} />

          <TileLayer
            key={isDark ? 'dark-tiles' : 'light-tiles'}
            attribution='&copy; <a href="https://carto.com/">CARTO</a>'
            url={
              isDark
                ? "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
                : "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            }
          />

          {/* Si estamos en modo Focus, dibujar la ruta trazada entre Origen y TODAS las Paradas de Descarga */}
          {focusPedido && routeDetails && (
            <>
              {/* Marcador Origen */}
              <Marker
                position={routeDetails.coordsOrigen}
                icon={getSpecialPin('🏭', '#059669')}
              >
                <Popup>
                  <div className="p-1 font-sans text-xs">
                    <strong className="text-emerald-600 block">🏭 ORIGEN DE CARGA</strong>
                    <span>{routeDetails.lugarOrigen}</span>
                  </div>
                </Popup>
              </Marker>

              {/* Marcadores para CADA parada de descarga */}
              {routeDetails.stops.map((stop) => (
                <Marker
                  key={`stop-${stop.index}`}
                  position={stop.coords}
                  icon={getSpecialPin(`🏁 ${stop.index}`, stop.index === routeDetails.stops.length ? '#dc2626' : '#ea580c')}
                >
                  <Popup>
                    <div className="p-1.5 font-sans text-xs space-y-1">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-1">
                        <strong className="text-indigo-600 font-bold">
                          🏁 PARADA #{stop.index} {routeDetails.stops.length > 1 ? `de ${routeDetails.stops.length}` : ''}
                        </strong>
                        {stop.referencia && (
                          <span className="font-mono text-[10px] font-bold bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
                            Ref: {stop.referencia}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-800"><strong>Lugar:</strong> {stop.lugar}</p>
                      {stop.horario && (
                        <p className="text-slate-600"><strong>Horario:</strong> {stop.horario}</p>
                      )}
                    </div>
                  </Popup>
                </Marker>
              ))}

              {/* Línea de Ruta Multiparada */}
              <Polyline
                positions={routeDetails.routePositions}
                color="#4f46e5"
                weight={4}
                dashArray="8, 8"
              />
            </>
          )}

          {/* Marcadores de Pedidos / Camiones */}
          {filteredPedidos.map((p, idx) => {
            const stops = getAllStopsForPedido(p);
            const isMultiStop = stops.length > 1;
            const { coords, lugar } = getCoordinatesForPedido(p);
            const { hasAlert } = clasificarPedido(p);
            const color = getColorByEstado(p);
            const icon = getCachedPin(color, hasAlert, isMultiStop);

            return (
              <Marker
                key={p.id ? `${p.id}-${idx}` : (p.pedido ? `${p.pedido}-${idx}` : idx)}
                position={coords}
                icon={icon}
                eventHandlers={{
                  click: () => setFocusPedido(p)
                }}
              >
                <Popup className="custom-popup">
                  <div className="p-2 space-y-1.5 font-sans min-w-[220px] text-xs">
                    <div className="flex items-center justify-between font-bold border-b border-slate-200 pb-1">
                      <div className="flex items-center space-x-1.5">
                        <span className="text-indigo-600">#{p.pedido}</span>
                        {isMultiStop && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                            Multiparada ({stops.length} descargas)
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500">{p.cliente || 'CLIENTE_A'}</span>
                    </div>

                    {isMultiStop ? (
                      <div className="space-y-1 py-1">
                        <span className="text-[10px] font-bold text-slate-500 block uppercase">Lugares de descarga:</span>
                        {stops.map((s, sIdx) => (
                          <div key={sIdx} className="text-[11px] text-slate-700 flex items-center justify-between bg-slate-50 dark:bg-slate-800/60 p-1 rounded">
                            <span><strong>P{s.index}:</strong> {s.lugar}</span>
                            {s.referencia && <span className="font-mono text-[10px] text-indigo-600 font-bold">Ref: {s.referencia}</span>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-700"><strong>Destino:</strong> {p.lugar_destino || p.nombre_destino || lugar}</p>
                    )}

                    <p className="text-slate-700"><strong>Matrícula:</strong> {p.matricula || p.matricula_tms || 'Sin Matrícula'}</p>
                    <p className="text-slate-700"><strong>Estado:</strong> {p.estado || p.estado_pedido || 'Pendiente'}</p>
                    <div className="pt-2 flex gap-1">
                      <button
                        onClick={() => setFocusPedido(p)}
                        className="flex-1 bg-indigo-600 text-white text-[10px] font-bold py-1 px-2 rounded hover:bg-indigo-700 transition cursor-pointer"
                      >
                        {isMultiStop ? '🗺️ Ver Ruta Multiparada' : 'Enfocar Ruta'}
                      </button>
                      <button
                        onClick={() => onSelectPedido(p)}
                        className="bg-slate-100 text-slate-800 text-[10px] font-bold py-1 px-2 rounded hover:bg-slate-200 transition cursor-pointer"
                      >
                        Ficha
                      </button>
                    </div>
                  </div>
                </Popup>
              </Marker>
            );
          })}
        </MapContainer>

        {/* ── MINI VENTANA EMERGENTE (HUD) AL SELECCIONAR PEDIDO ── */}
        {focusPedido && routeDetails && (
          <div className="absolute top-4 right-4 z-20 w-88 max-w-[90vw] bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-4 text-xs font-sans space-y-3 animate-in fade-in slide-in-from-top-2">
            <div className="flex items-start justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                  {routeDetails.isMultiStop && <Layers className="w-3 h-3 text-amber-500" />}
                  {routeDetails.isMultiStop ? 'Ruta Multiparada Detallada' : 'Ficha Resumida de Ruta'}
                </span>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span>Pedido #{focusPedido.pedido}</span>
                  {routeDetails.isMultiStop && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold">
                      {routeDetails.stops.length} descargas
                    </span>
                  )}
                </h3>
              </div>
              <button
                onClick={handleCerrarFocus}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white p-1 rounded-lg"
                title="Cerrar ventana y ver todos"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Métricas de Distancia y Tiempo Estimado */}
            <div className="grid grid-cols-2 gap-2 bg-indigo-50/70 dark:bg-indigo-950/40 p-2.5 rounded-xl border border-indigo-100 dark:border-indigo-900/50">
              <div>
                <span className="text-[9px] font-bold uppercase text-indigo-500 block">Distancia Total</span>
                <span className="text-sm font-black text-indigo-950 dark:text-indigo-200 font-mono">
                  {routeDetails.distanceKm} km
                </span>
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-bold uppercase text-indigo-500 block">Tiempo Est. (ETA)</span>
                  <span 
                    className="text-[8px] font-semibold px-1 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/80 text-indigo-700 dark:text-indigo-300"
                    title={routeDetails.metodo === 'online' ? 'Cálculo de camión 40t con trazado OSRM' : 'Cálculo de camión 40t offline segmentado'}
                  >
                    40t {routeDetails.metodo === 'online' ? '• Con tráfico' : '• Sin tráfico'}
                  </span>
                </div>
                <span className="text-sm font-black text-indigo-950 dark:text-indigo-200 font-mono">
                  ~{routeDetails.travelTime}
                </span>
              </div>
            </div>

            {/* Trayecto Origen ➔ Destino (Soporte Multiparada) */}
            <div className="space-y-1.5 text-[11px]">
              <div className="flex items-center text-slate-700 dark:text-slate-300">
                <span className="w-2 h-2 rounded-full bg-emerald-500 mr-2 shrink-0"></span>
                <span className="truncate"><strong>Origen:</strong> {routeDetails.lugarOrigen}</span>
              </div>
              {routeDetails.isMultiStop ? (
                <div className="space-y-1.5 pt-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 block">
                    ⚡ Itinerario de Paradas ({routeDetails.stops.length} descargas):
                  </span>
                  {routeDetails.stops.map((stop) => (
                    <div key={stop.index} className="flex items-start text-slate-700 dark:text-slate-300 pl-1.5 border-l-2 border-indigo-400 dark:border-indigo-600 py-0.5">
                      <div className="space-y-0.5 w-full">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900 dark:text-white">
                            Parada #{stop.index}: {stop.lugar}
                          </span>
                          {stop.referencia && (
                            <span className="font-mono text-[9px] font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950 px-1 rounded">
                              Ref: {stop.referencia}
                            </span>
                          )}
                        </div>
                        {stop.horario && (
                          <span className="text-[10px] text-slate-500 block">Horario: {stop.horario}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center text-slate-700 dark:text-slate-300">
                  <span className="w-2 h-2 rounded-full bg-rose-500 mr-2 shrink-0"></span>
                  <span className="truncate"><strong>Destino:</strong> {routeDetails.lugarDestino}</span>
                </div>
              )}
            </div>

            {/* Información Operativa y Chofer */}
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-[11px]">
              <div>
                <span className="text-slate-400 block text-[9px] uppercase font-bold">Transporte / Matrícula</span>
                <span className="font-bold font-mono text-slate-800 dark:text-slate-200">
                  {focusPedido.matricula || focusPedido.matricula_tms || 'Sin Matrícula'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[9px] uppercase font-bold">Transportista / Chofer</span>
                <span className="text-slate-800 dark:text-slate-200 truncate block font-medium">
                  {focusPedido.ajeno ? `${focusPedido.ajeno} ${focusPedido.conductor && focusPedido.conductor !== focusPedido.ajeno ? `(${focusPedido.conductor})` : ''}` : (focusPedido.conductor || 'Flota Propia')}
                </span>
                {focusPedido.telefono && (
                  <span className="font-mono text-xs font-bold text-indigo-600 dark:text-indigo-400 block mt-0.5">
                    📞 {focusPedido.telefono}
                  </span>
                )}
              </div>
              <div>
                <span className="text-slate-400 block text-[9px] uppercase font-bold">Ventana Descarga</span>
                <span className="text-slate-800 dark:text-slate-200 font-semibold">
                  {focusPedido.ventana_descarga_texto || focusPedido.periodo_descarga || '00:00 - 23:59'}
                </span>
              </div>
              <div>
                <span className={`font-semibold ${
                  focusPedido.tiene_albaran || focusPedido.estado_albaran === 'Recibido' ? 'text-emerald-600' : 'text-rose-600'
                }`}>
                  {focusPedido.tiene_albaran || focusPedido.estado_albaran === 'Recibido' ? '✓ Recibido' : '⚠️ Pendiente'}
                </span>
              </div>
            </div>

            {/* Botón Ver Ficha Completa */}
            <div className="pt-2 flex gap-2">
              <button
                onClick={() => onSelectPedido(focusPedido)}
                className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 rounded-xl text-xs transition shadow-sm flex items-center justify-center gap-1.5"
              >
                <span>Ver Ficha Completa</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
