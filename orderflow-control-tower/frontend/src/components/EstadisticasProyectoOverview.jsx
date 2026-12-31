import React, { useMemo } from 'react';
import {
  Layers,
  CheckCircle2,
  FileCheck2,
  AlertTriangle,
  Activity,
  BarChart3,
  Truck,
  Building2,
  MapPin,
  TrendingUp,
} from 'lucide-react';
import { resolverZonaPedido } from '../utils/zonas';
import { resolverFechaOperativa } from '../utils/fechas';
import { esDestinoTop } from '../utils/contrasteTurnos';
import { esPedidoCerradoOFinalizado, esIncidenciaActiva } from '../utils/clasificacionPedidos';
import RankingClientesTop from './RankingClientesTop';

function esEnRuta(p) {
  const est = String(p?.estado || '').toLowerCase();
  const estPed = String(p?.estado_pedido || '').toLowerCase();
  const estTte = String(p?.estado_transporte || '').toLowerCase();
  const estEM = String(p?.estado_event_management || '').toLowerCase();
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

function tieneAlbaranValidado(p) {
  const estAlb = String(p?.estado_albaran || '').toLowerCase().trim();
  return Boolean(
    p?.tiene_albaran ||
    p?.albaran_documento_url ||
    p?.foto_albaran ||
    p?.url_albaran ||
    ['aprobado', 'validado', 'recibido'].includes(estAlb)
  );
}

function extraerFechaIso(p) {
  const raw =
    p?.fecha_descarga_tms ||
    p?.fecha_entrega_drive ||
    p?.fecha_descarga ||
    p?.fecha_base ||
    resolverFechaOperativa(p) ||
    '';
  const s = String(raw).trim();
  const mIso = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
  const mLat = s.match(/(\d{2})[/-](\d{2})[/-](\d{4})/);
  if (mLat) return `${mLat[3]}-${mLat[2]}-${mLat[1]}`;
  return '';
}

function formatearDiaCorto(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}` : iso;
}

function clasificarFlota(p) {
  const rawAjeno = String(p?.ajeno || p?.transportista || '').trim();
  const low = rawAjeno.toLowerCase();
  if (!rawAjeno || low === 'sin asignar' || low === 'sin datos' || low === 'n/a') {
    const mat = String(p?.remolque || p?.matricula || p?.matricula_tms || '').trim();
    return mat ? { tipo: 'propia', nombre: 'Flota Propia OrderFlow' } : { tipo: 'sin_asignar', nombre: 'Sin asignar' };
  }
  if (low.includes('orderflow') || low.includes('propia')) {
    return { tipo: 'propia', nombre: 'Flota Propia OrderFlow' };
  }
  return { tipo: 'ajeno', nombre: rawAjeno.toUpperCase() };
}

function pct(num, den) {
  if (!den || den <= 0) return 0;
  return Math.round((num / den) * 1000) / 10;
}

export default function EstadisticasProyectoOverview({
  pedidosFiltrados = [],
  allPedidos = [],
  onOpenIncidencias = null,
  onSelectClienteRanking = null,
}) {
  // Un solo recorrido O(N) para calcular todos los KPIs estándar FTL del proyecto CLIENTE_A & CLIENTE_B
  const analytics = useMemo(() => {
    const total = pedidosFiltrados.length;
    let finalizados = 0;
    let enRuta = 0;
    let pendientes = 0;
    let incidencias = 0;
    let conAlbaranTotal = 0;
    let finalizadosConAlbaran = 0;
    let sinAlbaranTotal = 0;
    let conTelefono = 0;
    let conMatricula = 0;
    let datosCompletos = 0;

    // Cuentas del proyecto: CLIENTE_A vs CLIENTE_B
    const cuentas = {
      CLIENTE_A: { nombre: 'CLIENTE_A (Cliente Corporativo A)', total: 0, finalizados: 0, enRuta: 0, incidencias: 0, finConAlb: 0, sinAlb: 0, top: 0 },
      CLIENTE_B: { nombre: 'CLIENTE_B', total: 0, finalizados: 0, enRuta: 0, incidencias: 0, finConAlb: 0, sinAlb: 0, top: 0 },
    };

    // Mix de flota + Top transportistas ajenos
    const flota = { propia: 0, ajeno: 0, sin_asignar: 0 };
    const ajenosMap = new Map();

    // Zonas operativas
    const zonasMap = new Map();

    // Serie temporal diaria
    const diasMap = new Map();

    for (const p of pedidosFiltrados) {
      if (!p) continue;
      const isFin = esPedidoCerradoOFinalizado(p);
      const isRuta = !isFin && esEnRuta(p);
      const isInc = esIncidenciaActiva(p);
      const hasAlb = tieneAlbaranValidado(p);

      const telClean = String(p.telefono || '').trim();
      const hasTel = Boolean(telClean && !['sin datos', 'sin teléfono', 'sin telefono', 'n/a'].includes(telClean.toLowerCase()));
      const matClean = String(p.remolque || p.matricula || p.matricula_tms || '').trim();
      const hasMat = Boolean(matClean && !['sin datos', 'sin matrícula', 'sin matricula', 'n/a'].includes(matClean.toLowerCase()));

      if (isFin) {
        finalizados += 1;
        if (hasAlb) finalizadosConAlbaran += 1;
      } else if (isRuta) {
        enRuta += 1;
      } else {
        pendientes += 1;
      }

      if (isInc) incidencias += 1;
      if (hasAlb) conAlbaranTotal += 1;
      else sinAlbaranTotal += 1;
      if (hasTel) conTelefono += 1;
      if (hasMat) conMatricula += 1;
      if (hasTel && hasMat) datosCompletos += 1;

      // Cuenta (CLIENTE_A vs CLIENTE_B)
      const cliStr = String(p.cliente || 'CLIENTE_A').toUpperCase();
      const ctaKey = cliStr.includes('CLIENTE_B') ? 'CLIENTE_B' : 'CLIENTE_A';
      const cta = cuentas[ctaKey];
      cta.total += 1;
      if (isFin) {
        cta.finalizados += 1;
        if (hasAlb) cta.finConAlb += 1;
      } else if (isRuta) {
        cta.enRuta += 1;
      }
      if (isInc) cta.incidencias += 1;
      if (!hasAlb) cta.sinAlb += 1;
      if (esDestinoTop(`${p.nombre_destino || ''} ${p.lugar_destino || ''}`)) {
        cta.top += 1;
      }

      // Flota Propia vs Ajeno
      const fl = clasificarFlota(p);
      flota[fl.tipo] += 1;
      if (fl.tipo === 'ajeno') {
        let aj = ajenosMap.get(fl.nombre);
        if (!aj) {
          aj = { nombre: fl.nombre, total: 0, sinAlb: 0, incidencias: 0, finalizados: 0 };
          ajenosMap.set(fl.nombre, aj);
        }
        aj.total += 1;
        if (!hasAlb) aj.sinAlb += 1;
        if (isInc) aj.incidencias += 1;
        if (isFin) aj.finalizados += 1;
      }

      // Zona operativa
      const zName = resolverZonaPedido(p) || 'Sin zona';
      let zb = zonasMap.get(zName);
      if (!zb) {
        zb = { zona: zName, total: 0, enRuta: 0, finalizados: 0, pendientes: 0, sinAlb: 0, incidencias: 0 };
        zonasMap.set(zName, zb);
      }
      zb.total += 1;
      if (isFin) zb.finalizados += 1;
      else if (isRuta) zb.enRuta += 1;
      else zb.pendientes += 1;
      if (!hasAlb) zb.sinAlb += 1;
      if (isInc) zb.incidencias += 1;

      // Serie diaria
      const fIso = extraerFechaIso(p);
      if (fIso) {
        let db = diasMap.get(fIso);
        if (!db) {
          db = { fecha: fIso, label: formatearDiaCorto(fIso), total: 0, finalizados: 0, enCurso: 0, incidencias: 0 };
          diasMap.set(fIso, db);
        }
        db.total += 1;
        if (isFin) db.finalizados += 1;
        else db.enCurso += 1;
        if (isInc) db.incidencias += 1;
      }
    }

    const serieDiaria = Array.from(diasMap.values())
      .sort((a, b) => (a.fecha < b.fecha ? -1 : 1))
      .slice(-14);
    const maxDia = Math.max(1, ...serieDiaria.map((d) => d.total));
    const promedioDiario = serieDiaria.length > 0 ? Math.round((serieDiaria.reduce((s, d) => s + d.total, 0) / serieDiaria.length) * 10) / 10 : 0;
    const diaPico = serieDiaria.reduce((best, d) => (!best || d.total > best.total ? d : best), null);

    const zonasRanking = Array.from(zonasMap.values()).sort((a, b) => b.total - a.total);
    const topAjenos = Array.from(ajenosMap.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);

    const podBase = finalizados > 0 ? finalizados : total;
    const podRate = finalizados > 0 ? pct(finalizadosConAlbaran, finalizados) : pct(conAlbaranTotal, total);

    return {
      total,
      finalizados,
      enRuta,
      pendientes,
      incidencias,
      sinAlbaranTotal,
      conAlbaranTotal,
      finalizadosConAlbaran,
      completionRate: pct(finalizados, total),
      incidentRate: pct(incidencias, total),
      podRate,
      podBaseLabel: finalizados > 0 ? `${finalizadosConAlbaran}/${finalizados} finalizados` : `${conAlbaranTotal}/${total} totales`,
      dataReadinessRate: pct(datosCompletos, total),
      telRate: pct(conTelefono, total),
      matRate: pct(conMatricula, total),
      cuentasLista: [cuentas.CLIENTE_A, cuentas.CLIENTE_B],
      flota: {
        ...flota,
        pctPropia: pct(flota.propia, total),
        pctAjeno: pct(flota.ajeno, total),
        pctSinAsignar: pct(flota.sin_asignar, total),
      },
      topAjenos,
      zonasRanking,
      serieDiaria,
      maxDia,
      promedioDiario,
      diaPico,
    };
  }, [pedidosFiltrados]);

  const incidentStatusColor =
    analytics.incidentRate <= 5
      ? 'text-teal-dot dark:text-emerald-400'
      : analytics.incidentRate <= 10
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-ink dark:text-rose-400';

  const podStatusColor =
    analytics.podRate >= 90
      ? 'text-teal-dot dark:text-emerald-400'
      : analytics.podRate >= 70
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-ink dark:text-rose-400';

  return (
    <div className="space-y-4">
      {/* 1. 5 KPIs ESTÁNDAR DE INDUSTRIA LOGÍSTICA FTL (SCOR / CONTROL TOWER) */}
      <section aria-label="Indicadores estándar del proyecto FTL" className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {/* KPI 1: Volumen del Proyecto */}
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted dark:text-slate-400">
              Volumen Proyecto
            </span>
            <Layers className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
          </div>
          <div className="font-display font-bold text-2xl text-navy dark:text-white tabular-nums">
            {analytics.total.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-muted dark:text-slate-400 tabular-nums">
            CLIENTE_A {pct(analytics.cuentasLista[0].total, analytics.total)}% · CLIENTE_B {pct(analytics.cuentasLista[1].total, analytics.total)}%
          </div>
        </div>

        {/* KPI 2: Tasa de Cierre (Completion Rate) */}
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted dark:text-slate-400">
              Tasa de Cierre
            </span>
            <CheckCircle2 className="w-4 h-4 text-teal-dot" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="font-display font-bold text-2xl text-navy dark:text-white tabular-nums">
              {analytics.completionRate}%
            </span>
            <span className="text-[11px] font-mono text-slate-muted tabular-nums">
              ({analytics.finalizados.toLocaleString()})
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div className="h-full bg-teal-dot rounded-full" style={{ width: `${Math.min(100, analytics.completionRate)}%` }} />
          </div>
          <div className="text-[10px] text-slate-muted tabular-nums">
            {analytics.enRuta} en ruta · {analytics.pendientes} pendientes
          </div>
        </div>

        {/* KPI 3: Cumplimiento Documental POD / Albarán */}
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted dark:text-slate-400">
              Cumplimiento POD
            </span>
            <FileCheck2 className="w-4 h-4 text-[#135D7A] dark:text-cyan-400" />
          </div>
          <div className={`font-display font-bold text-2xl tabular-nums ${podStatusColor}`}>
            {analytics.podRate}%
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div className="h-full bg-[#135D7A] dark:bg-cyan-500 rounded-full" style={{ width: `${Math.min(100, analytics.podRate)}%` }} />
          </div>
          <div className="text-[10px] text-slate-muted tabular-nums">
            {analytics.podBaseLabel} · Meta ≥ 95%
          </div>
        </div>

        {/* KPI 4: Tasa de Incidencias (Incident Rate) */}
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted dark:text-slate-400">
              Tasa Incidencias
            </span>
            <AlertTriangle className={`w-4 h-4 ${analytics.incidencias > 0 ? 'text-rose-dot' : 'text-teal-dot'}`} />
          </div>
          <div className="flex items-baseline gap-2">
            <span className={`font-display font-bold text-2xl tabular-nums ${incidentStatusColor}`}>
              {analytics.incidentRate}%
            </span>
            <span className="text-[11px] font-mono text-slate-muted tabular-nums">
              ({analytics.incidencias.toLocaleString()})
            </span>
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-muted">
            <span>Estándar FTL: &lt; 5%</span>
            {analytics.incidencias > 0 && onOpenIncidencias && (
              <button
                type="button"
                onClick={onOpenIncidencias}
                className="font-bold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
              >
                Revisar →
              </button>
            )}
          </div>
        </div>

        {/* KPI 5: Trazabilidad / Salud de Datos (Data Readiness) */}
        <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted dark:text-slate-400">
              Trazabilidad Datos
            </span>
            <Activity className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
          </div>
          <div className="font-display font-bold text-2xl text-navy dark:text-white tabular-nums">
            {analytics.dataReadinessRate}%
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div className="h-full bg-indigo-brand rounded-full" style={{ width: `${Math.min(100, analytics.dataReadinessRate)}%` }} />
          </div>
          <div className="text-[10px] text-slate-muted tabular-nums">
            Tel: {analytics.telRate}% · Matrícula: {analytics.matRate}%
          </div>
        </div>
      </section>

      {/* 2. EVOLUCIÓN DIARIA DE VOLUMEN Y ESTADO DEL PROYECTO */}
      <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
            <div>
              <h2 className="font-display font-bold text-sm text-navy dark:text-white leading-tight">
                Evolución Diaria de Operaciones (Últimos {analytics.serieDiaria.length} días con actividad)
              </h2>
              <p className="text-[11px] text-slate-muted dark:text-slate-400">
                Promedio diario: <strong className="font-mono text-navy dark:text-slate-200">{analytics.promedioDiario}</strong> pedidos
                {analytics.diaPico ? ` · Pico máximo: ${analytics.diaPico.total} (${analytics.diaPico.label})` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-slate-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-teal-dot" />
              Finalizados
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-indigo-brand" />
              En curso / Pend.
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-dot" />
              Con incidencia
            </span>
          </div>
        </div>

        {analytics.serieDiaria.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-muted">
            Sin datos diarios en el filtro seleccionado. Cambia a "Esta semana", "Este mes" o "Todas las fechas" para ver la tendencia.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-[520px] h-44 flex items-end gap-2 pt-5 pb-1 px-1">
              {analytics.serieDiaria.map((d) => {
                const hTotal = Math.max(8, Math.round((d.total / analytics.maxDia) * 100));
                const pctFin = d.total > 0 ? (d.finalizados / d.total) * 100 : 0;
                const pctCurso = 100 - pctFin;
                return (
                  <div
                    key={d.fecha}
                    className="flex-1 flex flex-col items-center justify-end h-full group"
                    title={`${d.label}: ${d.total} pedidos (${d.finalizados} finalizados · ${d.enCurso} en curso · ${d.incidencias} incidencias)`}
                  >
                    <span className="text-[10px] font-mono font-bold text-navy dark:text-slate-200 mb-1 tabular-nums">
                      {d.total}
                    </span>
                    <div
                      className="w-full max-w-[38px] rounded-t-md overflow-hidden flex flex-col justify-end bg-slate-200/70 dark:bg-slate-800 transition-all group-hover:opacity-90"
                      style={{ height: `${hTotal}%` }}
                    >
                      {pctCurso > 0 && (
                        <div className="w-full bg-indigo-brand" style={{ height: `${pctCurso}%` }} />
                      )}
                      {pctFin > 0 && (
                        <div className="w-full bg-teal-dot" style={{ height: `${pctFin}%` }} />
                      )}
                    </div>
                    {d.incidencias > 0 && (
                      <span className="mt-1 px-1 rounded bg-rose-soft dark:bg-rose-950/70 text-rose-ink dark:text-rose-300 font-mono text-[9px] font-bold tabular-nums">
                        {d.incidencias}!
                      </span>
                    )}
                    <span className="mt-1 text-[10px] font-mono text-slate-muted tabular-nums">
                      {d.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 3. COMPARATIVA CUENTAS (CLIENTE_A vs CLIENTE_B) + MIX DE FLOTA (PROPIA vs AJENOS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Izquierda: Comparativa CLIENTE_A vs CLIENTE_B */}
        <section className="lg:col-span-6 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
            <h2 className="font-display font-bold text-sm text-navy dark:text-white">
              Desempeño por Cuenta del Proyecto (CLIENTE_A vs CLIENTE_B)
            </h2>
          </div>

          {/* Barra comparativa de cuota */}
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-semibold tabular-nums">
              <span className="text-indigo-brand dark:text-blue-400">
                CLIENTE_A: {analytics.cuentasLista[0].total.toLocaleString()} ({pct(analytics.cuentasLista[0].total, analytics.total)}%)
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                CLIENTE_B: {analytics.cuentasLista[1].total.toLocaleString()} ({pct(analytics.cuentasLista[1].total, analytics.total)}%)
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
              <div
                className="h-full bg-indigo-brand"
                style={{ width: `${pct(analytics.cuentasLista[0].total, analytics.total)}%` }}
              />
              <div
                className="h-full bg-amber-500"
                style={{ width: `${pct(analytics.cuentasLista[1].total, analytics.total)}%` }}
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-border dark:border-slate-800 text-[10px] uppercase tracking-wider text-slate-muted">
                  <th className="py-2 pr-2">Cuenta</th>
                  <th className="py-2 px-2 text-right">Vol.</th>
                  <th className="py-2 px-2 text-right">Cierre %</th>
                  <th className="py-2 px-2 text-right">POD %</th>
                  <th className="py-2 px-2 text-right">Inc. %</th>
                  <th className="py-2 pl-2 text-right">TOP %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-border/60 dark:divide-slate-800 tabular-nums font-mono">
                {analytics.cuentasLista.map((c) => {
                  const cierre = pct(c.finalizados, c.total);
                  const pod = c.finalizados > 0 ? pct(c.finConAlb, c.finalizados) : pct(c.total - c.sinAlb, c.total);
                  const inc = pct(c.incidencias, c.total);
                  const topP = pct(c.top, c.total);
                  return (
                    <tr key={c.nombre} className="hover:bg-mist/50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-2 font-sans font-semibold text-navy dark:text-white">{c.nombre}</td>
                      <td className="py-2.5 px-2 text-right font-bold text-navy dark:text-slate-100">{c.total.toLocaleString()}</td>
                      <td className="py-2.5 px-2 text-right text-teal-dot font-semibold">{cierre}%</td>
                      <td className="py-2.5 px-2 text-right text-[#135D7A] dark:text-cyan-400 font-semibold">{pod}%</td>
                      <td className={`py-2.5 px-2 text-right font-semibold ${inc > 5 ? 'text-rose-ink dark:text-rose-400' : 'text-slate-muted'}`}>{inc}%</td>
                      <td className="py-2.5 pl-2 text-right text-amber-600 dark:text-amber-400 font-semibold">{topP}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Derecha: Mix de Flota Propia vs Subcontratada (Ajenos) */}
        <section className="lg:col-span-6 rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
              <h2 className="font-display font-bold text-sm text-navy dark:text-white">
                Mix de Flota (Propia vs Subcontratada)
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-muted tabular-nums">
              Ajenos: {analytics.flota.pctAjeno}%
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
              <div className="h-full bg-indigo-brand" style={{ width: `${analytics.flota.pctPropia}%` }} title={`Flota Propia: ${analytics.flota.pctPropia}%`} />
              <div className="h-full bg-[#135D7A]" style={{ width: `${analytics.flota.pctAjeno}%` }} title={`Ajenos: ${analytics.flota.pctAjeno}%`} />
              <div className="h-full bg-amber-400" style={{ width: `${analytics.flota.pctSinAsignar}%` }} title={`Sin asignar: ${analytics.flota.pctSinAsignar}%`} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-muted tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-indigo-brand" />
                Propia OrderFlow: <strong className="text-navy dark:text-slate-200">{analytics.flota.propia.toLocaleString()}</strong> ({analytics.flota.pctPropia}%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#135D7A]" />
                Ajenos: <strong className="text-navy dark:text-slate-200">{analytics.flota.ajeno.toLocaleString()}</strong> ({analytics.flota.pctAjeno}%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                Sin asignar: <strong className="text-navy dark:text-slate-200">{analytics.flota.sin_asignar.toLocaleString()}</strong> ({analytics.flota.pctSinAsignar}%)
              </span>
            </div>
          </div>

          {analytics.topAjenos.length > 0 && (
            <div className="pt-2 border-t border-slate-border/60 dark:border-slate-800 space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-muted">
                Top Transportistas Ajenos por Volumen
              </div>
              <div className="space-y-1">
                {analytics.topAjenos.map((aj, i) => (
                  <div
                    key={aj.nombre}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-mist/60 dark:bg-slate-950 border border-slate-border/60 dark:border-slate-800 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[10px] font-bold text-slate-muted w-4">#{i + 1}</span>
                      <span className="font-semibold text-navy dark:text-slate-200 truncate">{aj.nombre}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono text-[11px] tabular-nums">
                      <span className="font-bold text-navy dark:text-white">{aj.total}</span>
                      <span className={aj.sinAlb > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-muted'}>
                        {aj.sinAlb} s/alb
                      </span>
                      <span className={aj.incidencias > 0 ? 'text-rose-ink dark:text-rose-400 font-bold' : 'text-slate-muted'}>
                        {aj.incidencias} inc
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 4. RANKING DE CLIENTES TOP (DINÁMICO TOP 10 + TOP 6 SLA) */}
      <RankingClientesTop
        pedidosFiltrados={pedidosFiltrados}
        allPedidos={allPedidos}
        onSelectCliente={onSelectClienteRanking}
      />

      {/* 5. SCORECARD POR ZONA OPERATIVA */}
      <section className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
            <div>
              <h2 className="font-display font-bold text-sm text-navy dark:text-white leading-tight">
                Scorecard Operativo por Zona
              </h2>
              <p className="text-[11px] text-slate-muted dark:text-slate-400">
                Volumen, cumplimiento de cierre, deuda de albaranes y tasa de incidencias por cada delegación.
              </p>
            </div>
          </div>
          <BarChart3 className="w-4 h-4 text-slate-muted" />
        </div>

        {analytics.zonasRanking.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-muted">
            Sin zonas con pedidos en el filtro activo.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-border dark:border-slate-800 text-[10px] uppercase tracking-wider text-slate-muted">
                  <th className="py-2 pr-3">Zona</th>
                  <th className="py-2 px-2 text-right">Pedidos</th>
                  <th className="py-2 px-2 text-right">% Proyecto</th>
                  <th className="py-2 px-2 text-right">En ruta</th>
                  <th className="py-2 px-2 text-right">Finalizados</th>
                  <th className="py-2 px-2 text-right">Sin albarán</th>
                  <th className="py-2 px-2 text-right">Incidencias</th>
                  <th className="py-2 pl-3 w-36">Salud Cierre</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-border/60 dark:divide-slate-800 tabular-nums">
                {analytics.zonasRanking.map((z) => {
                  const share = pct(z.total, analytics.total);
                  const cierre = pct(z.finalizados, z.total);
                  const incP = pct(z.incidencias, z.total);
                  return (
                    <tr key={z.zona} className="hover:bg-mist/50 dark:hover:bg-slate-800/40 transition">
                      <td className="py-2.5 pr-3 font-semibold text-navy dark:text-white">Zona {z.zona}</td>
                      <td className="py-2.5 px-2 text-right font-mono font-bold text-navy dark:text-slate-100">{z.total.toLocaleString()}</td>
                      <td className="py-2.5 px-2 text-right font-mono text-slate-muted">{share}%</td>
                      <td className="py-2.5 px-2 text-right font-mono text-indigo-brand dark:text-blue-400">{z.enRuta.toLocaleString()}</td>
                      <td className="py-2.5 px-2 text-right font-mono text-teal-dot font-semibold">
                        {z.finalizados.toLocaleString()} <span className="text-[10px] opacity-80">({cierre}%)</span>
                      </td>
                      <td className={`py-2.5 px-2 text-right font-mono ${z.sinAlb > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-muted'}`}>
                        {z.sinAlb.toLocaleString()}
                      </td>
                      <td className={`py-2.5 px-2 text-right font-mono ${incP > 5 ? 'text-rose-ink dark:text-rose-400 font-bold' : 'text-slate-muted'}`}>
                        {z.incidencias.toLocaleString()} <span className="text-[10px]">({incP}%)</span>
                      </td>
                      <td className="py-2.5 pl-3">
                        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div className="h-full bg-teal-dot rounded-full" style={{ width: `${Math.min(100, cierre)}%` }} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
