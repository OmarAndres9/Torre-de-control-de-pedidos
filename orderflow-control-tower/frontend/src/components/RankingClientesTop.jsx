import React, { useMemo, useState } from 'react';
import {
  Trophy,
  Star,
  AlertTriangle,
  FileWarning,
  Truck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Filter,
  X,
} from 'lucide-react';
import { normalizarTexto, esDestinoTop } from '../utils/contrasteTurnos';
import { esPedidoCerradoOFinalizado, esIncidenciaActiva } from '../utils/clasificacionPedidos';

const CADENAS_TOP_6 = [
  { id: 'SUPERCADENA CENTRAL', label: 'SuperCadena Central', regex: /\bSUPERCADENA CENTRAL\b/i },
  { id: 'HIPERMERCADO NORTE', label: 'HiperMercado Norte', regex: /\bHIPERMERCADO NORTE\b/i },
  { id: 'MERCADOS IBERICOS', label: 'Mercados Ibéricos', regex: /\bMERCADOS IBERICOS\b/i },
  { id: 'DISTRIBUIDORA SUR', label: 'Distribuidora Sur', regex: /\bDISTRIBUIDORA SUR\b/i },
  { id: 'ECI', label: 'Grupo Comercial Este', regex: /\b(GRUPO COMERCIAL ESTE|ECI)\b/i },
  { id: 'DIA', label: 'DIA', regex: /\bDIA\b/i },
];

// Otras grandes cadenas frecuentes en FTL España para agrupar plataformas dinámicas limpiamente
const OTRAS_CADENAS_RETAIL = [
  { id: 'ALMACENES DEL ESTE', label: 'Almacenes del Este', regex: /\bALMACENES DEL ESTE\b/i },
  { id: 'CADENA ATLANTICA', label: 'Cadena Atlántica', regex: /\bCADENA ATLANTICA\b/i },
  { id: 'ALDI', label: 'Aldi', regex: /\bALDI\b/i },
  { id: 'MAYORISTA GLOBAL', label: 'Mayorista Global', regex: /\bMAYORISTA GLOBAL\b/i },
  { id: 'AHORRAMAS', label: 'Ahorramás', regex: /\bAHORRAMAS\b/i },
  { id: 'GADISA', label: 'Gadisa', regex: /\bGADISA\b/i },
  { id: 'BONAREA', label: 'BonÀrea', regex: /\bBONAREA\b/i },
  { id: 'FROIZ', label: 'Froiz', regex: /\bFROIZ\b/i },
  { id: 'COVIRAN', label: 'Covirán', regex: /\bCOVIRAN\b/i },
  { id: 'DINO', label: 'HiperDino / DinoSol', regex: /\b(HIPERDINO|DINOSOL)\b/i },
  { id: 'BM', label: 'BM / Uvesco', regex: /\b(UVESCO|BM SUPERMERCADOS)\b/i },
  { id: 'LUPA', label: 'Lupa / Semark', regex: /\b(LUPA|SEMARK)\b/i },
];

function esPedidoEnRutaSimple(p) {
  if (!p) return false;
  const est = String(p.estado || '').toLowerCase();
  const estPed = String(p.estado_pedido || '').toLowerCase();
  const estTte = String(p.estado_transporte || '').toLowerCase();
  const estEM = String(p.estado_event_management || '').toLowerCase();
  return (
    est.includes('ruta') ||
    est.includes('transit') ||
    est.includes('tránsit') ||
    est.includes('curso') ||
    estPed.includes('ruta') ||
    estPed.includes('transit') ||
    estPed.includes('tránsit') ||
    estPed.includes('curso') ||
    estTte.includes('ruta') ||
    estTte.includes('curso') ||
    estEM.includes('carg') ||
    estEM.includes('ruta')
  );
}

function esSinAlbaran(p) {
  if (!p) return false;
  const estAlb = String(p.estado_albaran || '').toLowerCase().trim();
  const tiene = Boolean(
    p.tiene_albaran ||
    p.albaran_documento_url ||
    p.foto_albaran ||
    p.url_albaran ||
    ['aprobado', 'validado', 'recibido'].includes(estAlb)
  );
  return !tiene;
}

function clasificarDestino(p) {
  const rawNombre = String(p?.nombre_destino || '').trim();
  const rawLugar = String(p?.lugar_destino || '').trim();
  const combinado = normalizarTexto(`${rawNombre} ${rawLugar}`);

  for (const c of CADENAS_TOP_6) {
    if (c.regex.test(combinado)) {
      return {
        key: `TOP:${c.id}`,
        label: c.label,
        searchTerm: c.id === 'ECI' ? 'CORTE INGL' : c.id,
        esTopContractual: true,
        cadenaTopId: c.id,
      };
    }
  }

  for (const c of OTRAS_CADENAS_RETAIL) {
    if (c.regex.test(combinado)) {
      return {
        key: `RETAIL:${c.id}`,
        label: c.label,
        searchTerm: c.id,
        esTopContractual: false,
        cadenaTopId: null,
      };
    }
  }

  const base = rawNombre || rawLugar || 'Sin destino asignado';
  const normBase = normalizarTexto(base).replace(/\s+/g, ' ').slice(0, 42);
  return {
    key: `DEST:${normBase || 'SIN_DESTINO'}`,
    label: base.length > 38 ? `${base.slice(0, 38)}…` : base,
    searchTerm: rawNombre || rawLugar || '',
    esTopContractual: esDestinoTop(combinado),
    cadenaTopId: null,
  };
}

export default function RankingClientesTop({
  pedidosFiltrados = [],
  allPedidos = [],
  selectedFilterTerm = '',
  onSelectCliente = null,
}) {
  const [modoVista, setModoVista] = useState('dinamico'); // 'top6' | 'dinamico'
  const [ordenPor, setOrdenPor] = useState('total'); // 'total' | 'sin_albaran' | 'incidencias' | 'en_ruta'
  const [alcance, setAlcance] = useState('overview'); // 'overview' | 'historico'
  const [colapsado, setColapsado] = useState(false);

  const fuentePedidos = alcance === 'historico' ? allPedidos : pedidosFiltrados;

  const { filasRanking, resumenGlobal } = useMemo(() => {
    const totalGlobal = fuentePedidos.length;
    const mapGrupos = new Map();

    // Si el modo es TOP 6 contractuales, pre-sembrar las 6 cadenas para que siempre se vean incluso con 0
    if (modoVista === 'top6') {
      for (const c of CADENAS_TOP_6) {
        mapGrupos.set(`TOP:${c.id}`, {
          key: `TOP:${c.id}`,
          label: c.label,
          searchTerm: c.id === 'ECI' ? 'CORTE INGL' : c.id,
          esTopContractual: true,
          total: 0,
          enRuta: 0,
          finalizados: 0,
          sinAlbaran: 0,
          incidencias: 0,
        });
      }
    }

    let totalPedidosTop = 0;
    let sinAlbaranTop = 0;
    let incidenciasTop = 0;

    for (const p of fuentePedidos) {
      if (!p) continue;
      const cls = clasificarDestino(p);
      const cerrado = esPedidoCerradoOFinalizado(p);
      const ruta = !cerrado && esPedidoEnRutaSimple(p);
      const faltaAlb = esSinAlbaran(p);
      const inc = esIncidenciaActiva(p);

      if (cls.esTopContractual) {
        totalPedidosTop += 1;
        if (faltaAlb) sinAlbaranTop += 1;
        if (inc) incidenciasTop += 1;
      }

      if (modoVista === 'top6' && !cls.cadenaTopId) {
        continue;
      }

      let bucket = mapGrupos.get(cls.key);
      if (!bucket) {
        bucket = {
          key: cls.key,
          label: cls.label,
          searchTerm: cls.searchTerm,
          esTopContractual: cls.esTopContractual,
          total: 0,
          enRuta: 0,
          finalizados: 0,
          sinAlbaran: 0,
          incidencias: 0,
        };
        mapGrupos.set(cls.key, bucket);
      }

      bucket.total += 1;
      if (cerrado) bucket.finalizados += 1;
      else if (ruta) bucket.enRuta += 1;
      if (faltaAlb) bucket.sinAlbaran += 1;
      if (inc) bucket.incidencias += 1;
    }

    const lista = Array.from(mapGrupos.values());
    lista.sort((a, b) => {
      if (ordenPor === 'sin_albaran' && b.sinAlbaran !== a.sinAlbaran) return b.sinAlbaran - a.sinAlbaran;
      if (ordenPor === 'incidencias' && b.incidencias !== a.incidencias) return b.incidencias - a.incidencias;
      if (ordenPor === 'en_ruta' && b.enRuta !== a.enRuta) return b.enRuta - a.enRuta;
      if (b.total !== a.total) return b.total - a.total;
      return a.label.localeCompare(b.label);
    });

    const limitados = modoVista === 'top6' ? lista : lista.slice(0, 10);
    const maxValorBarra = Math.max(
      1,
      ...limitados.map((x) => {
        if (ordenPor === 'sin_albaran') return x.sinAlbaran;
        if (ordenPor === 'incidencias') return x.incidencias;
        if (ordenPor === 'en_ruta') return x.enRuta;
        return x.total;
      })
    );

    const enriquecidos = limitados.map((item) => {
      const pctTotal = totalGlobal > 0 ? Math.round((item.total / totalGlobal) * 1000) / 10 : 0;
      const valorBarra =
        ordenPor === 'sin_albaran'
          ? item.sinAlbaran
          : ordenPor === 'incidencias'
            ? item.incidencias
            : ordenPor === 'en_ruta'
              ? item.enRuta
              : item.total;
      const pctBarra = Math.max(valorBarra > 0 ? 4 : 0, Math.round((valorBarra / maxValorBarra) * 100));
      return { ...item, pctTotal, pctBarra };
    });

    return {
      filasRanking: enriquecidos,
      resumenGlobal: {
        totalGlobal,
        totalPedidosTop,
        pctPesoTop: totalGlobal > 0 ? Math.round((totalPedidosTop / totalGlobal) * 1000) / 10 : 0,
        sinAlbaranTop,
        incidenciasTop,
      },
    };
  }, [fuentePedidos, modoVista, ordenPor]);

  const activeTermUpper = String(selectedFilterTerm || '').trim().toUpperCase();

  return (
    <section
      aria-label="Ranking de Clientes TOP"
      className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 overflow-hidden"
    >
      {/* Cabecera */}
      <div className="px-4 py-3 bg-mist dark:bg-slate-950 border-b border-slate-border dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <Trophy className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display font-bold text-sm text-navy dark:text-white leading-tight">
                Ranking de Clientes TOP
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300/80 dark:border-amber-800 text-[10px] font-bold tabular-nums">
                <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                <span>
                  TOP 6 = {resumenGlobal.pctPesoTop}% ({resumenGlobal.totalPedidosTop.toLocaleString()} / {resumenGlobal.totalGlobal.toLocaleString()})
                </span>
              </span>
              {activeTermUpper && onSelectCliente && (
                <button
                  type="button"
                  onClick={() => onSelectCliente('')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-soft dark:bg-blue-950/70 text-indigo-brand dark:text-blue-300 border border-indigo-brand/30 text-[10px] font-bold cursor-pointer hover:opacity-85 transition"
                  title="Quitar filtro de cliente en la tabla de Overview"
                >
                  <Filter className="w-2.5 h-2.5" />
                  <span>Filtrado: {activeTermUpper}</span>
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-muted dark:text-slate-400 mt-0.5">
              Peso por volumen, albaranes pendientes e incidencias{onSelectCliente ? ' · Haz clic en un cliente para consultar sus pedidos.' : '.'}
            </p>
          </div>
        </div>

        {/* Controles compactos */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Modo: Dinámico Top 10 vs TOP 6 SLA */}
          <div className="inline-flex rounded-lg border border-slate-border dark:border-slate-700 overflow-hidden bg-paper dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setModoVista('dinamico')}
              className={`px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition ${
                modoVista === 'dinamico'
                  ? 'bg-indigo-brand text-white'
                  : 'text-navy dark:text-slate-300 hover:bg-mist dark:hover:bg-slate-800'
              }`}
            >
              Top 10 Dinámico
            </button>
            <button
              type="button"
              onClick={() => setModoVista('top6')}
              className={`px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition ${
                modoVista === 'top6'
                  ? 'bg-amber-500 text-white'
                  : 'text-navy dark:text-slate-300 hover:bg-mist dark:hover:bg-slate-800'
              }`}
            >
              TOP 6 SLA
            </button>
          </div>

          {/* Orden */}
          <select
            value={ordenPor}
            onChange={(e) => setOrdenPor(e.target.value)}
            aria-label="Ordenar ranking por"
            className="px-2 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-navy dark:text-slate-200 cursor-pointer"
          >
            <option value="total">Orden: Volumen</option>
            <option value="sin_albaran">Orden: Sin albarán</option>
            <option value="incidencias">Orden: Incidencias</option>
            <option value="en_ruta">Orden: En ruta</option>
          </select>

          {/* Alcance */}
          <select
            value={alcance}
            onChange={(e) => setAlcance(e.target.value)}
            aria-label="Alcance temporal del ranking"
            className="px-2 py-1 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-[11px] font-semibold text-navy dark:text-slate-200 cursor-pointer"
          >
            <option value="overview">Filtro Overview ({pedidosFiltrados.length})</option>
            <option value="historico">Histórico total ({allPedidos.length})</option>
          </select>

          <button
            type="button"
            onClick={() => setColapsado((v) => !v)}
            className="p-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white cursor-pointer transition"
            title={colapsado ? 'Expandir Ranking TOP' : 'Minimizar Ranking TOP'}
          >
            {colapsado ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!colapsado && (
        <div className="p-4 space-y-3">
          {/* Mini KPIs ejecutivos de clientes TOP */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-lg bg-mist/70 dark:bg-slate-950 border border-slate-border/70 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-muted">Pedidos Clientes TOP</span>
              <span className="font-mono font-bold text-sm text-navy dark:text-white tabular-nums">
                {resumenGlobal.totalPedidosTop.toLocaleString()} <span className="text-[11px] text-amber-600 dark:text-amber-400">({resumenGlobal.pctPesoTop}%)</span>
              </span>
            </div>
            <div className="rounded-lg bg-mist/70 dark:bg-slate-950 border border-slate-border/70 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-muted">TOP sin Albarán</span>
              <span className={`font-mono font-bold text-sm tabular-nums ${resumenGlobal.sinAlbaranTop > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-teal-dot'}`}>
                {resumenGlobal.sinAlbaranTop.toLocaleString()}
              </span>
            </div>
            <div className="rounded-lg bg-mist/70 dark:bg-slate-950 border border-slate-border/70 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-muted">Incidencias en TOP</span>
              <span className={`font-mono font-bold text-sm tabular-nums ${resumenGlobal.incidenciasTop > 0 ? 'text-rose-ink dark:text-rose-400' : 'text-teal-dot'}`}>
                {resumenGlobal.incidenciasTop.toLocaleString()}
              </span>
            </div>
          </div>

          {filasRanking.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-muted">
              No hay pedidos en este filtro para calcular el ranking de clientes.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
              {filasRanking.map((item, idx) => {
                const isSelected = Boolean(activeTermUpper && item.searchTerm && activeTermUpper === item.searchTerm.toUpperCase());
                const barColor =
                  ordenPor === 'incidencias'
                    ? 'bg-rose-500'
                    : ordenPor === 'sin_albaran'
                      ? 'bg-amber-500'
                      : item.esTopContractual
                        ? 'bg-amber-500'
                        : 'bg-indigo-brand';

                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      if (!onSelectCliente || !item.searchTerm) return;
                      onSelectCliente(isSelected ? '' : item.searchTerm);
                    }}
                    className={`w-full text-left rounded-xl px-3 py-2.5 border transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-soft/70 dark:bg-blue-950/50 border-indigo-brand ring-1 ring-indigo-brand/30'
                        : 'bg-mist/40 dark:bg-slate-950/60 border-slate-border/70 dark:border-slate-800 hover:border-indigo-brand/60 hover:bg-mist/80 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-5 h-5 rounded-md font-mono text-[11px] font-extrabold flex items-center justify-center shrink-0 ${
                            idx === 0
                              ? 'bg-amber-500 text-white'
                              : idx === 1
                                ? 'bg-slate-400 dark:bg-slate-600 text-white'
                                : idx === 2
                                  ? 'bg-amber-700/80 text-white'
                                  : 'bg-paper dark:bg-slate-800 text-slate-muted border border-slate-border dark:border-slate-700'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="font-semibold text-xs text-navy dark:text-white truncate">
                          {item.label}
                        </span>
                        {item.esTopContractual && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300/70 dark:border-amber-800 text-[9px] font-extrabold uppercase shrink-0">
                            <Star className="w-2.5 h-2.5 fill-amber-500 text-amber-500" />
                            <span>TOP</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                        <span className="text-xs font-extrabold text-navy dark:text-white">
                          {item.total.toLocaleString()}
                        </span>
                        <span className="text-[10px] text-slate-muted">
                          ({item.pctTotal}%)
                        </span>
                      </div>
                    </div>

                    {/* Barra proporcional */}
                    <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden mb-1.5">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                        style={{ width: `${item.pctBarra}%` }}
                      />
                    </div>

                    {/* Desglose operativo en 1 línea */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-medium text-slate-muted dark:text-slate-400 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Truck className="w-3 h-3 text-indigo-brand dark:text-blue-400" />
                        <span>{item.enRuta} ruta</span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3 text-teal-dot" />
                        <span>{item.finalizados} fin.</span>
                      </span>
                      <span className={`inline-flex items-center gap-1 ${item.sinAlbaran > 0 ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}`}>
                        <FileWarning className="w-3 h-3" />
                        <span>{item.sinAlbaran} sin alb.</span>
                      </span>
                      <span className={`inline-flex items-center gap-1 ${item.incidencias > 0 ? 'text-rose-ink dark:text-rose-400 font-semibold' : ''}`}>
                        <AlertTriangle className="w-3 h-3" />
                        <span>{item.incidencias} inc.</span>
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
