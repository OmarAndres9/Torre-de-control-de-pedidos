import React, { useState, useMemo, useEffect } from 'react';
import {
  X, Send, CheckCircle2, AlertTriangle, Sparkles, Loader2, ShieldCheck, Calendar
} from 'lucide-react';
import { esPedidoDeFecha, resolverFechaOperativa } from '../utils/fechas';
import { esPedidoCerradoOFinalizado } from '../utils/clasificacionPedidos';
import { extraerHorarioCarga, extraerHorarioDescarga } from '../utils/alertasHorario';
import { resolverTransporteYConductor } from '../utils/transporteHelper';

const PLANTILLA_ACEPTAR_HOY =
  '🚚 *ASIGNACIÓN DE VIAJE #{pedido}* — OrderFlow Tráfico\n' +
  '🏁 Destino: {destino}\n' +
  '⏰ Horario: {hora}\n' +
  '🚛 Remolque: {remolque}\n\n' +
  'Por favor responde *CONFIRMO PEDIDO* o *SÍ* para confirmar tu asignación.';

const PLANTILLA_CONSULTAR_CARGA =
  'Buen día, te contactamos de OrderFlow Tráfico por el viaje *#{pedido}* hacia {destino} (cita {hora}).\n' +
  '¿Ya cargaste en origen?\n\n' +
  '✅ Si ya estás cargado y en ruta, responde *SÍ* o *YA CARGUÉ*.\n' +
  '⏳ Si sigues esperando muelle o tienes demora, cuéntanos cómo vas para avisar a Tráfico.';

const PLANTILLA_CONFIRMAR_CIERRE =
  '🚛 Hola, te contactamos de OrderFlow Tráfico por tu viaje *#{pedido}* hacia {destino} (cita {hora}).\n' +
  '¿Ya descargaste / cerraste el pedido?\n\n' +
  '✅ Si ya descargaste, responde *SÍ* y envíanos la foto del albarán sellado.\n' +
  '⏳ Si sigues en ruta o muelle, cuéntanos cómo vas para avisar a Tráfico.';

function extraerTelefonoValido(p, transportistasAjenos = []) {
  const infoTte = resolverTransporteYConductor(p, transportistasAjenos);
  const raw = String(infoTte?.telefono || p?.telefono || p?.telefono_tms || '').trim();
  if (!raw) return '';
  const low = raw.toLowerCase();
  if (low.includes('sin datos') || low.includes('sin tel')) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8) return '';
  if (digits.length === 9 && /^[6789]/.test(digits)) return `34${digits}`;
  if (digits.length === 10 && digits.startsWith('3')) return `57${digits}`;
  return digits;
}

function yaConfirmadoOCargado(p) {
  if (!p) return false;
  if (p.carga_confirmada_top) return true;
  const txt = [p.estado, p.estado_pedido, p.estado_transporte, p.estado_event_management]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(confirmad|cargad|en ruta|en destino|descarg|finaliz|cerrad|completad)/.test(txt);
}

function yaCargado(p) {
  if (!p) return false;
  if (p.carga_confirmada_top) return true;
  const txt = [p.estado, p.estado_pedido, p.estado_transporte, p.estado_event_management]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /(cargad|en ruta|en destino|descarg|finaliz|cerrad|completad)/.test(txt);
}

function renderMensajePedido(plantilla, p) {
  const hDesc = extraerHorarioDescarga(p)?.texto;
  const hCarg = extraerHorarioCarga(p)?.texto;
  const horaStr = hDesc || hCarg || 'Según cita';
  const destino = p.nombre_destino || p.lugar_destino || 'destino asignado';
  const remolque = p.remolque || p.matricula || p.matricula_tms || 'Por confirmar';
  return String(plantilla || '')
    .replace(/\{pedido\}/gi, String(p.pedido || 'S/N'))
    .replace(/\{destino\}/gi, destino)
    .replace(/\{hora\}/gi, horaStr)
    .replace(/\{remolque\}/gi, remolque);
}

export default function ModalEnvioMasivoWhatsApp({
  isOpen,
  onClose,
  modo = 'aceptar_hoy', // 'aceptar_hoy' | 'consultar_carga' | 'confirmar_cierre'
  allPedidos = [],
  filteredPedidos = [],
  selectedPedidos = [],
  fechaOperativaHoy = '',
  fechaManana = '',
  fechaAyer = '',
  transportistasAjenos = [],
  session,
  gestorIniciales = 'OP',
  excludedPhonesItems = [],
  esTelefonoExcluido = null,
  onToggleTelefonoExcluido = null,
  onCompleted,
}) {
  const esAceptarHoy = modo === 'aceptar_hoy';
  const esConsultarCarga = modo === 'consultar_carga';
  const [mostrarListaExcluidos, setMostrarListaExcluidos] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(120);

  const checkTelExcluido = (tel) => {
    if (typeof esTelefonoExcluido === 'function') return esTelefonoExcluido(tel);
    const d = String(tel || '').replace(/\D/g, '');
    const tail = d.length >= 9 ? d.slice(-9) : d;
    if (!tail) return false;
    return excludedPhonesItems.some((it) => {
      const id = String(it?.phone || it || '').replace(/\D/g, '');
      return (id.length >= 9 ? id.slice(-9) : id) === tail;
    });
  };

  // Alcance ajustable para "Confirmar si ya cerró" y "¿Ya cargó?".
  // En "Aceptar Pedido", SIEMPRE es estrictamente HOY.
  const [alcance, setAlcance] = useState('HOY'); // 'HOY' | 'HOY_MANANA' | 'AYER' | 'VISTA' | 'SELECCION'
  const [incluirYaConfirmados, setIncluirYaConfirmados] = useState(false);
  const [plantilla, setPlantilla] = useState(
    esAceptarHoy ? PLANTILLA_ACEPTAR_HOY : (esConsultarCarga ? PLANTILLA_CONSULTAR_CARGA : PLANTILLA_CONFIRMAR_CIERRE)
  );
  const [checkedIds, setCheckedIds] = useState(() => new Set());
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0, ok: 0, fail: 0, errors: [] });

  useEffect(() => {
    if (!isOpen) return;
    setAlcance(!esAceptarHoy && selectedPedidos.length > 0 ? 'SELECCION' : 'HOY');
    setIncluirYaConfirmados(false);
    setPlantilla(
      modo === 'aceptar_hoy'
        ? PLANTILLA_ACEPTAR_HOY
        : (modo === 'consultar_carga' ? PLANTILLA_CONSULTAR_CARGA : PLANTILLA_CONFIRMAR_CIERRE)
    );
    setSending(false);
    setVisibleLimit(120);
    setProgress({ current: 0, total: 0, ok: 0, fail: 0, errors: [] });
  }, [isOpen, modo, esAceptarHoy, selectedPedidos.length]);

  // Base de pedidos elegibles según modo y alcance
  const { elegibles, descartadosSinTel, descartadosOtroDia } = useMemo(() => {
    if (!isOpen) return { elegibles: [], descartadosSinTel: 0, descartadosOtroDia: 0 };

    let basePool = allPedidos;
    let otroDia = 0;

    if (esAceptarHoy) {
      // Regla estricta: SOLO pedidos de HOY (si había selección manual, se filtran solo los de hoy)
      const source = selectedPedidos.length > 0 ? selectedPedidos : allPedidos;
      basePool = source.filter((p) => {
        const esHoy = esPedidoDeFecha(p, fechaOperativaHoy);
        if (!esHoy) otroDia += 1;
        return esHoy;
      });
    } else {
      // Confirmar si ya cerró / Consultar si ya cargó: ajustable
      if (alcance === 'HOY') {
        basePool = allPedidos.filter((p) => esPedidoDeFecha(p, fechaOperativaHoy));
      } else if (alcance === 'HOY_MANANA') {
        basePool = allPedidos.filter((p) => esPedidoDeFecha(p, fechaOperativaHoy) || esPedidoDeFecha(p, fechaManana));
      } else if (alcance === 'AYER') {
        basePool = allPedidos.filter((p) => esPedidoDeFecha(p, fechaAyer));
      } else if (alcance === 'VISTA') {
        basePool = filteredPedidos;
      } else if (alcance === 'SELECCION') {
        basePool = selectedPedidos;
      }
    }

    let sinTel = 0;
    const seen = new Set();
    const list = [];

    for (const p of basePool) {
      const key = String(p.pedido || '');
      if (!key || seen.has(key)) continue;
      if (esPedidoCerradoOFinalizado(p)) continue;
      if (esAceptarHoy && !incluirYaConfirmados && yaConfirmadoOCargado(p)) continue;
      if (esConsultarCarga && !incluirYaConfirmados && alcance !== 'SELECCION' && yaCargado(p)) continue;

      const tel = extraerTelefonoValido(p, transportistasAjenos);
      if (!tel) {
        sinTel += 1;
        continue;
      }
      seen.add(key);
      list.push({ pedidoObj: p, telefono: tel });
    }

    return { elegibles: list, descartadosSinTel: sinTel, descartadosOtroDia: otroDia };
  }, [
    isOpen, esAceptarHoy, esConsultarCarga, alcance, incluirYaConfirmados,
    allPedidos, filteredPedidos, selectedPedidos,
    fechaOperativaHoy, fechaManana, fechaAyer, transportistasAjenos,
  ]);

  // Preseleccionar automáticamente solo los elegibles CUYO NÚMERO NO ESTÉ EXCLUIDO
  useEffect(() => {
    if (!isOpen) return;
    setCheckedIds(
      new Set(
        elegibles
          .filter((it) => !checkTelExcluido(it.telefono))
          .map((it) => String(it.pedidoObj.pedido))
      )
    );
  }, [isOpen, elegibles, excludedPhonesItems]);

  if (!isOpen) return null;

  const excluidosEnVista = elegibles.filter((it) => checkTelExcluido(it.telefono));
  const elegiblesEnviables = elegibles.filter((it) => !checkTelExcluido(it.telefono));
  const seleccionadosEnviar = elegiblesEnviables.filter((it) => checkedIds.has(String(it.pedidoObj.pedido)));
  const previewPedido = seleccionadosEnviar[0]?.pedidoObj || elegiblesEnviables[0]?.pedidoObj || null;

  const toggleOne = (pedId) => {
    const k = String(pedId);
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const toggleAll = () => {
    if (checkedIds.size === elegiblesEnviables.length) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(elegiblesEnviables.map((it) => String(it.pedidoObj.pedido))));
    }
  };

  const handleEjecutarEnvioMasivo = async () => {
    if (sending || seleccionadosEnviar.length === 0 || !plantilla.trim()) return;
    setSending(true);
    const total = seleccionadosEnviar.length;
    let ok = 0;
    let fail = 0;
    const errors = [];
    setProgress({ current: 0, total, ok: 0, fail: 0, errors: [] });

    const headers = { 'Content-Type': 'application/json' };
    if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;

    for (let i = 0; i < seleccionadosEnviar.length; i += 1) {
      const { pedidoObj, telefono } = seleccionadosEnviar[i];
      const texto = renderMensajePedido(plantilla, pedidoObj);

      try {
        const res = await fetch('/api/whatsapp/send-direct', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            phone: telefono,
            text: texto,
            pedido_id: String(pedidoObj.pedido),
            from_bot: false,
            // Clave: NO pausar y activar el bot para que la IA procese automáticamente la respuesta ("SÍ" / "YA CARGUÉ" / "CONFIRMO" / "YA DESCARGUÉ" / foto)
            pause_bot: false,
            activate_bot: true,
            siglas: gestorIniciales,
          }),
        });
        if (res.ok) {
          ok += 1;
        } else {
          const errData = await res.json().catch(() => ({}));
          fail += 1;
          errors.push(`#${pedidoObj.pedido}: ${errData?.detail || `HTTP ${res.status}`}`);
        }
      } catch (_) {
        fail += 1;
        errors.push(`#${pedidoObj.pedido}: Error de red`);
      }

      setProgress({ current: i + 1, total, ok, fail, errors: [...errors] });
      if (i + 1 < seleccionadosEnviar.length) {
        await new Promise((r) => setTimeout(r, 450));
      }
    }

    setSending(false);
    if (onCompleted) onCompleted({ ok, fail, total });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={
        esAceptarHoy
          ? 'Envío masivo: Aceptar pedido (Hoy)'
          : (esConsultarCarga ? 'Envío masivo: Consultar si ya cargó' : 'Envío masivo: Confirmar si ya cerró')
      }
      onClick={() => { if (!sending) onClose(); }}
      className="fixed inset-0 z-50 bg-navy/65 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] rounded-2xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header Azul Rey */}
        <div className="px-5 py-3.5 bg-royal text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-royal-soft flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-blue-100" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display font-bold text-sm leading-tight truncate">
                {esAceptarHoy
                  ? `Envío Masivo · Aceptar Pedido (Solo Hoy ${fechaOperativaHoy})`
                  : (esConsultarCarga
                    ? 'Envío Masivo · Preguntar por WhatsApp si ya cargó'
                    : 'Envío Masivo · Confirmar si ya cerró / descargó')}
              </h3>
              <p className="text-[11px] text-blue-200 truncate">
                {esAceptarHoy
                  ? 'Bot IA activo: al responder "SÍ" o "CONFIRMO", el viaje se confirma automáticamente.'
                  : (esConsultarCarga
                    ? 'Bot IA activo: al responder "SÍ" o "YA CARGUÉ", el viaje se marca como Cargado y en ruta.'
                    : 'Bot IA activo: al responder "SÍ", la IA marca Descargado y solicita el albarán automáticamente.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={sending}
            onClick={onClose}
            className="p-1 rounded-md hover:bg-white/15 disabled:opacity-40 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {/* Candado Hoy vs Selector Ajustable */}
          {esAceptarHoy ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-indigo-soft/80 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800">
              <div className="flex items-center gap-2 text-indigo-brand dark:text-blue-300 font-semibold">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Protección activa: solo pedidos de HOY ({fechaOperativaHoy})</span>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-navy dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={incluirYaConfirmados}
                  onChange={(e) => setIncluirYaConfirmados(e.target.checked)}
                  className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand"
                />
                <span>Incluir ya confirmados/cargados</span>
              </label>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800">
              <div className="flex items-center gap-2 font-semibold text-navy dark:text-white">
                <Calendar className="w-4 h-4 text-indigo-brand dark:text-blue-400" />
                <span>Alcance ajustable:</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'HOY', label: `Hoy (${fechaOperativaHoy})` },
                  { id: 'HOY_MANANA', label: 'Hoy + Mañana' },
                  { id: 'AYER', label: `Ayer (${fechaAyer})` },
                  { id: 'VISTA', label: `Vista actual (${filteredPedidos.length})` },
                  ...(selectedPedidos.length > 0 ? [{ id: 'SELECCION', label: `Seleccionados (${selectedPedidos.length})` }] : []),
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={sending}
                    onClick={() => setAlcance(opt.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
                      alcance === opt.id
                        ? 'bg-indigo-brand text-white'
                        : 'bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-slate-muted hover:text-navy dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(descartadosOtroDia > 0 || descartadosSinTel > 0 || excluidosEnVista.length > 0 || excludedPhonesItems.length > 0) && (
            <div className="space-y-1.5">
              {(descartadosOtroDia > 0 || descartadosSinTel > 0) && (
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-lg px-3 py-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  {descartadosOtroDia > 0 && <span>{descartadosOtroDia} descartado(s) por no ser de hoy.</span>}
                  {descartadosSinTel > 0 && <span>{descartadosSinTel} sin teléfono válido (omitidos).</span>}
                </div>
              )}
              {(excluidosEnVista.length > 0 || excludedPhonesItems.length > 0) && (
                <div className="rounded-lg px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 text-[11px] text-emerald-800 dark:text-emerald-300">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      {excluidosEnVista.length > 0
                        ? `${excluidosEnVista.length} pedido(s) excluidos automáticamente por número de confianza (no se enviará mensaje).`
                        : `${excludedPhonesItems.length} número(s) de confianza guardados como excluidos.`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMostrarListaExcluidos((v) => !v)}
                      className="underline font-bold cursor-pointer"
                    >
                      {mostrarListaExcluidos ? 'Ocultar lista' : `Ver excluidos (${excludedPhonesItems.length})`}
                    </button>
                  </div>
                  {mostrarListaExcluidos && excludedPhonesItems.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-emerald-200/70 dark:border-emerald-800/60 flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {excludedPhonesItems.map((it) => (
                        <span
                          key={it.phone}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-[10px] font-mono text-slate-700 dark:text-slate-200"
                        >
                          +{it.phone}{it.nombre ? ` (${it.nombre})` : ''}
                          {onToggleTelefonoExcluido && (
                            <button
                              type="button"
                              onClick={(e) => onToggleTelefonoExcluido(it.phone, it.nombre || '', e)}
                              className="text-rose-600 hover:text-rose-800 font-bold cursor-pointer"
                              title="Quitar de excluidos"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Lista de destinatarios con checkboxes */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-navy dark:text-white">
                Destinatarios elegibles ({seleccionadosEnviar.length} de {elegiblesEnviables.length} para enviar{excluidosEnVista.length > 0 ? ` · ${excluidosEnVista.length} excluidos` : ''})
              </span>
              {elegiblesEnviables.length > 0 && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={toggleAll}
                  className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {checkedIds.size === elegiblesEnviables.length ? 'Desmarcar todos' : 'Marcar todos'}
                </button>
              )}
            </div>

            <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-border dark:border-slate-800 divide-y divide-slate-border/60 dark:divide-slate-800 bg-mist/40 dark:bg-slate-950/50">
              {elegibles.length > 0 ? (
                <>
                {elegibles.slice(0, visibleLimit).map(({ pedidoObj: p, telefono }) => {
                  const idStr = String(p.pedido);
                  const esExcluido = checkTelExcluido(telefono);
                  const isChecked = !esExcluido && checkedIds.has(idStr);
                  const hDesc = extraerHorarioDescarga(p)?.texto || '—';
                  const fOp = resolverFechaOperativa(p);
                  return (
                    <div
                      key={idStr}
                      className={`px-3 py-2 flex items-center gap-2.5 ${
                        esExcluido
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20 opacity-80'
                          : 'hover:bg-paper/80 dark:hover:bg-slate-900/70'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={sending || esExcluido}
                        checked={isChecked}
                        onChange={() => toggleOne(idStr)}
                        className="rounded border-slate-border text-indigo-brand focus:ring-indigo-brand cursor-pointer disabled:opacity-40"
                        title={esExcluido ? 'Número excluido permanentemente' : 'Incluir en este envío'}
                      />
                      <span className="font-mono font-bold text-indigo-brand dark:text-blue-400 w-20 shrink-0">#{idStr}</span>
                      <span className={`truncate flex-1 font-medium ${esExcluido ? 'line-through text-slate-400' : 'text-navy dark:text-slate-100'}`}>
                        {p.nombre_destino || p.lugar_destino || 'Sin destino'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-muted shrink-0">{fOp} · {hDesc}</span>
                      <span className="font-mono text-[11px] text-teal-dot dark:text-emerald-400 shrink-0">+{telefono}</span>
                      {onToggleTelefonoExcluido && (
                        <label
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 cursor-pointer select-none transition-colors ${
                            esExcluido
                              ? 'bg-emerald-100 dark:bg-emerald-900/60 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                              : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                          }`}
                          title="Excluir este número de teléfono en TODOS los pedidos (actuales y futuros)"
                        >
                          <input
                            type="checkbox"
                            disabled={sending}
                            checked={esExcluido}
                            onChange={(e) => onToggleTelefonoExcluido(telefono, p.conductor || p.ajeno || '', e)}
                            className="w-3 h-3 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                          />
                          <span>{esExcluido ? 'No enviar' : 'Excluir nº'}</span>
                        </label>
                      )}
                    </div>
                  );
                })}
                {elegibles.length > visibleLimit && (
                  <div className="px-3 py-2 text-center bg-paper/70 dark:bg-slate-900/70">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((n) => n + 200)}
                      className="text-[11px] font-semibold text-indigo-brand dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Mostrar 200 más ({elegibles.length - visibleLimit} restantes; todos los marcados se envían igualmente)
                    </button>
                  </div>
                )}
                </>
              ) : (
                <div className="p-6 text-center text-slate-muted">
                  No hay pedidos elegibles con teléfono válido para este filtro.
                </div>
              )}
            </div>
          </div>

          {/* Plantilla editable + vista previa real */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block">
                Mensaje a enviar (variables: {'{pedido}'}, {'{destino}'}, {'{hora}'}, {'{remolque}'})
              </label>
              <textarea
                rows={5}
                disabled={sending}
                value={plantilla}
                onChange={(e) => setPlantilla(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-700 text-xs text-navy dark:text-white focus:border-indigo-brand focus:ring-1 focus:ring-indigo-brand focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-muted block">
                Vista previa {previewPedido ? `(#${previewPedido.pedido})` : ''}
              </span>
              <div className="h-[118px] overflow-y-auto p-3 rounded-lg bg-indigo-soft/50 dark:bg-blue-950/35 border border-blue-200/80 dark:border-blue-800/60 text-xs whitespace-pre-line text-navy dark:text-slate-100">
                {previewPedido ? renderMensajePedido(plantilla, previewPedido) : 'Selecciona al menos un pedido para ver la vista previa.'}
              </div>
            </div>
          </div>

          {/* Progreso en vivo */}
          {progress.total > 0 && (
            <div className="rounded-xl bg-mist dark:bg-slate-950 border border-slate-border dark:border-slate-800 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-navy dark:text-white">
                  {sending ? `Enviando ${progress.current} de ${progress.total}...` : `Envío completado (${progress.current}/${progress.total})`}
                </span>
                <span className="font-mono tabular-nums">
                  <span className="text-teal-dot">{progress.ok} enviados</span>
                  {progress.fail > 0 && <span className="text-rose-ink ml-2">{progress.fail} fallidos</span>}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-brand transition-all duration-300"
                  style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
                />
              </div>
              {progress.errors.length > 0 && (
                <div className="text-[11px] text-rose-ink dark:text-rose-400 space-y-0.5 max-h-20 overflow-y-auto">
                  {progress.errors.map((err, i) => <div key={i}>• {err}</div>)}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-mist/60 dark:bg-slate-950 border-t border-slate-border dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-slate-muted">
            {sending ? 'No cierres esta ventana mientras termina el envío...' : 'El Bot IA seguirá activo para actualizar cada pedido según la respuesta del conductor.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg bg-paper dark:bg-slate-800 border border-slate-border dark:border-slate-700 text-xs font-semibold text-navy dark:text-slate-200 cursor-pointer disabled:opacity-50"
            >
              {progress.total > 0 && !sending ? 'Cerrar' : 'Cancelar'}
            </button>
            <button
              type="button"
              disabled={sending || seleccionadosEnviar.length === 0 || !plantilla.trim()}
              onClick={handleEjecutarEnvioMasivo}
              className="px-4 py-1.5 rounded-lg bg-indigo-brand hover:bg-royal disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>
                {sending
                  ? `Enviando (${progress.current}/${progress.total})...`
                  : `Enviar a ${seleccionadosEnviar.length} conductor${seleccionadosEnviar.length === 1 ? '' : 'es'}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
