import React, { useState, useEffect } from 'react';
import { X, Save, Edit3, Truck, MapPin, Calendar, Clock, User, Phone, Layers, AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { buscarContactoFijo, sanitizarTelefonoEspana, formatearTelefonoVisual } from '../utils/directorioFijos';
import { resolverTransporteYConductor } from '../utils/transporteHelper';
import { resolverZonaPedido } from '../utils/zonas';
import CheckboxExcluirTelefono from './CheckboxExcluirTelefono';

const INITIAL_FORM_DATA = {
  pedido: '',
  cliente: 'CLIENTE_A',
  zona: 'Centro',
  referencia: '',
  cargador: '',
  lugar_origen: '',
  nombre_destino: '',
  lugar_destino: '',
  conductor: '',
  ajeno: '',
  telefono: '',
  remolque: '',
  matricula_tms: '',
  alias: '',
  peso: '',
  periodo_descarga_tms: '',
  fecha_carga_tms: '',
  fecha_descarga_tms: '',
  estado: 'Pendiente',
  estado_transporte: 'Disponible',
  estado_pedido: 'Pendiente',
  responsable: ''
};

export default function ModalEditarPedido({ 
  isOpen, 
  onClose, 
  pedido, 
  onSave, 
  isDark = false,
  transportistasAjenos = [],
  onAjenoCreated = null,
  token = ''
}) {
  const [formData, setFormData] = useState(INITIAL_FORM_DATA);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Estados para creación rápida e inline de transportista ajeno
  const [creandoAjenoInline, setCreandoAjenoInline] = useState(false);
  const [inlineNombreEmpresa, setInlineNombreEmpresa] = useState('');
  const [inlineTelCentral, setInlineTelCentral] = useState('');
  const [inlineTelFlota, setInlineTelFlota] = useState('');
  const [savingAjenoInline, setSavingAjenoInline] = useState(false);
  const [msgAjenoInline, setMsgAjenoInline] = useState('');

  useEffect(() => {
    if (pedido && isOpen) {
      const infoTte = resolverTransporteYConductor(pedido, transportistasAjenos);
      setFormData({
        pedido: pedido.pedido || '',
        cliente: pedido.cliente || 'CLIENTE_A',
        zona: resolverZonaPedido(pedido) || 'Centro',
        referencia: pedido.referencia || '',
        cargador: pedido.cargador || '',
        lugar_origen: pedido.lugar_origen || '',
        nombre_destino: pedido.nombre_destino || '',
        lugar_destino: pedido.lugar_destino || '',
        conductor: pedido.conductor || (infoTte.esMismoConductor ? infoTte.conductor : ''),
        ajeno: pedido.ajeno || '',
        telefono: pedido.telefono || '',
        remolque: pedido.remolque || '',
        matricula_tms: pedido.matricula_tms || pedido.remolque || '',
        alias: pedido.alias || '',
        peso: (pedido.peso !== null && pedido.peso !== undefined) ? String(pedido.peso) : '',
        periodo_descarga_tms: pedido.periodo_descarga_tms || pedido.hora_entrega_drive || '',
        fecha_carga_tms: pedido.fecha_carga_tms ? String(pedido.fecha_carga_tms).substring(0, 10) : '',
        fecha_descarga_tms: pedido.fecha_descarga_tms ? String(pedido.fecha_descarga_tms).substring(0, 10) : '',
        estado: pedido.estado || 'Pendiente',
        estado_transporte: pedido.estado_transporte || 'Disponible',
        estado_pedido: pedido.estado_pedido || 'Pendiente',
        responsable: pedido.responsable || pedido.gestor || ''
      });
      setErrorMsg('');
    } else if (!isOpen) {
      setFormData(INITIAL_FORM_DATA);
    }
  }, [pedido?.pedido, isOpen]);

  const handleChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  const handleSelectAjeno = (transId) => {
    if (!transId) return;
    const found = transportistasAjenos.find(t => String(t.id) === String(transId));
    if (found) {
      handleChange('ajeno', found.nombre_empresa);
    }
  };

  const handleCrearAjenoInline = async (e) => {
    e.preventDefault();
    if (!inlineNombreEmpresa.trim() || !inlineTelCentral.trim()) {
      setMsgAjenoInline('⚠️ Empresa y Teléfono Central son requeridos.');
      return;
    }
    setSavingAjenoInline(true);
    setMsgAjenoInline('');
    try {
      const headers = {
        'Content-Type': 'application/json'
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      const res = await fetch('/api/admin/transportistas-ajenos', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          nombre_empresa: inlineNombreEmpresa.trim(),
          telefono_central: inlineTelCentral.trim(),
          telefono_flota: inlineTelFlota.trim() || null
        })
      });
      if (res.ok) {
        const data = await res.json();
        const nuevo = data.transportista;
        handleChange('ajeno', nuevo.nombre_empresa);
        if (!formData.telefono && (nuevo.telefono_flota || nuevo.telefono_central)) {
          handleChange('telefono', nuevo.telefono_flota || nuevo.telefono_central);
        }
        if (onAjenoCreated) onAjenoCreated(nuevo);
        setCreandoAjenoInline(false);
        setInlineNombreEmpresa('');
        setInlineTelCentral('');
        setInlineTelFlota('');
      } else {
        const err = await res.json();
        setMsgAjenoInline(`⚠️ ${err.detail || 'Error al registrar transportista'}`);
      }
    } catch (err) {
      setMsgAjenoInline('⚠️ Error de conexión');
    } finally {
      setSavingAjenoInline(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const esCerradoManual = (est, tte, pedEst) => {
      const s = `${est || ''} ${tte || ''} ${pedEst || ''}`.toLowerCase();
      return s.includes('finaliz') || s.includes('cerrad') || s.includes('completad');
    };
    const yaEstabaCerrado = esCerradoManual(pedido?.estado, pedido?.estado_transporte, pedido?.estado_pedido);
    const quiereCerrar = esCerradoManual(formData.estado, formData.estado_transporte, formData.estado_pedido);
    let motivoCierreManual = '';
    if (!yaEstabaCerrado && quiereCerrar) {
      const ok = window.confirm(`¿Confirmas marcar el pedido #${formData.pedido} como FINALIZADO manualmente desde edición?`);
      if (!ok) return;
      const motivoRaw = window.prompt(`Indica el motivo obligatorio del cierre manual para el pedido #${formData.pedido}:`, '');
      if (motivoRaw === null || !motivoRaw.trim()) {
        setErrorMsg('Debes indicar un motivo obligatorio para registrar el cierre manual en el historial.');
        return;
      }
      motivoCierreManual = motivoRaw.trim();
    }

    setSaving(true);
    setErrorMsg('');
    try {
      const telSanitizado = sanitizarTelefonoEspana(formData.telefono);
      const payload = {
        cliente: formData.cliente,
        zona: formData.zona,
        referencia: formData.referencia,
        lugar_origen: formData.lugar_origen,
        cargador: formData.cargador || formData.lugar_origen,
        nombre_destino: formData.nombre_destino,
        lugar_destino: formData.lugar_destino,
        ajeno: formData.ajeno || '',
        conductor: formData.conductor || '',
        telefono: telSanitizado || formData.telefono,
        remolque: formData.remolque,
        matricula_tms: formData.matricula_tms || formData.remolque,
        alias: formData.alias,
        peso: formData.peso ? parseFloat(formData.peso) : null,
        periodo_descarga_tms: formData.periodo_descarga_tms,
        fecha_carga_tms: formData.fecha_carga_tms || null,
        fecha_descarga_tms: formData.fecha_descarga_tms || null,
        estado: formData.estado,
        estado_transporte: formData.estado_transporte,
        estado_pedido: formData.estado_pedido,
        responsable: formData.responsable,
        gestor: formData.responsable,
        ...(motivoCierreManual
          ? {
              comentario: `Cierre manual desde edición — Motivo: ${motivoCierreManual}`,
            }
          : {}),
      };

      await onSave(formData.pedido, payload);
      onClose();
    } catch (err) {
      console.error('Error guardando pedido:', err);
      setErrorMsg(err.message || 'Error al guardar los cambios del pedido.');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !pedido) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden text-xs">
        
        {/* Cabecera del Modal */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
              <Edit3 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                <span>Editar Pedido #{formData.pedido}</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-bold">
                  {formData.cliente}
                </span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Modificación manual de parámetros logísticos, transportista, destinos y horarios.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-white p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Formulario con Secciones */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 1. Datos Principales */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              1. Identificación y Referencia
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Número Pedido / TTE</label>
                <input
                  type="text"
                  disabled
                  value={formData.pedido ?? ''}
                  className="w-full p-2 bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg font-mono font-bold text-slate-500 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Cliente</label>
                <select
                  value={formData.cliente ?? 'CLIENTE_A'}
                  onChange={(e) => handleChange('cliente', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="CLIENTE_A">CLIENTE_A (Cliente Corporativo A)</option>
                  <option value="CLIENTE_B">CLIENTE_B</option>
                  <option value="OTRO">Otro</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Zona de Tráfico</label>
                <select
                  value={formData.zona ?? 'Centro'}
                  onChange={(e) => handleChange('zona', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="Centro">Centro (Madrid / CLM)</option>
                  <option value="Levante">Levante (Valencia / Alicante / Murcia)</option>
                  <option value="Sur">Sur (Andalucía / Extremadura)</option>
                  <option value="Norte">Norte (Euskadi / Cantabria / CyL)</option>
                  <option value="Cataluña">Cataluña</option>
                  <option value="Oeste">Oeste</option>
                  <option value="Intercompany">Intercompany</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Referencia / Entrega</label>
                <input
                  type="text"
                  value={formData.referencia ?? ''}
                  onChange={(e) => handleChange('referencia', e.target.value)}
                  placeholder="Ej: 8681043501 o REF1, REF2 (multiparada)"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Cargador / Empresa</label>
                <input
                  type="text"
                  value={formData.cargador ?? ''}
                  onChange={(e) => handleChange('cargador', e.target.value)}
                  placeholder="Cliente Corporativo A Iberian Partners"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>
            </div>
          </div>

          {/* 2. Ruta y Destinos */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                2. Origen, Destino y Puntos de Descarga
              </span>
            </div>

            {/* Visual Route Badge */}
            <div className="p-2.5 rounded-xl bg-indigo-50/70 dark:bg-slate-900/90 border border-indigo-100 dark:border-indigo-950 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 truncate">
                <MapPin className="w-4 h-4 text-emerald-500 shrink-0" />
                <span className="text-[10px] uppercase font-bold text-slate-400">Origen:</span>
                <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                  {formData.lugar_origen || formData.cargador || 'Sin especificar'}
                </span>
              </div>
              <span className="text-indigo-400 font-bold px-1">➔</span>
              <div className="flex items-center gap-1.5 truncate">
                <MapPin className="w-4 h-4 text-rose-500 shrink-0" />
                <span className="text-[10px] uppercase font-bold text-slate-400">Destino:</span>
                <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                  {formData.nombre_destino || formData.lugar_destino || 'Sin especificar'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Origen / Planta de Carga</label>
                <input
                  type="text"
                  value={formData.lugar_origen ?? ''}
                  onChange={(e) => handleChange('lugar_origen', e.target.value)}
                  placeholder="Planta Embotelladora CLIENTE_A (Picassent / Fuenlabrada)"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Nombre Destino / Empresa</label>
                <input
                  type="text"
                  value={formData.nombre_destino ?? ''}
                  onChange={(e) => handleChange('nombre_destino', e.target.value)}
                  placeholder="SUPERCADENA CENTRAL / HIPERMERCADO NORTE / PLATAFORMA"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold text-slate-500 mb-1">
                  Lugar Destino / Población / Dirección de Entrega (Ubicación en Mapa)
                </label>
                <input
                  type="text"
                  value={formData.lugar_destino ?? ''}
                  onChange={(e) => handleChange('lugar_destino', e.target.value)}
                  placeholder="Ej: SAN FERNANDO DE HENARES, RIBA-ROJA DE TURIA (separar con / si es multiparada)"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-medium"
                />
              </div>
            </div>
          </div>

          {/* 3. Conductor y Vehículo */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                3. Transporte, Conductor y Vehículo
              </span>
              <button
                type="button"
                onClick={() => setCreandoAjenoInline(prev => !prev)}
                className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 flex items-center gap-1 transition cursor-pointer"
              >
                <span>{creandoAjenoInline ? 'Cerrar Registro Rápido' : '➕ Registrar Nuevo Ajeno'}</span>
              </button>
            </div>

            {/* Asignador de Ajeno Existente */}
            {transportistasAjenos && transportistasAjenos.length > 0 && (
              <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                <label className="block text-[10px] font-bold text-slate-500 uppercase">
                  Asignar Transportista Ajeno Registrado
                </label>
                <select
                  onChange={(e) => handleSelectAjeno(e.target.value)}
                  defaultValue=""
                  className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-medium"
                >
                  <option value="">-- Seleccionar transportista de la lista para auto-rellenar --</option>
                  {transportistasAjenos.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.nombre_empresa} {t.telefono_flota || t.telefono_central ? `(📞 ${t.telefono_flota || t.telefono_central})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Formulario Inline de Registro Rápido de Ajeno */}
            {creandoAjenoInline && (
              <div className="p-3 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 space-y-2 animate-in fade-in">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1">
                    <Truck className="w-3.5 h-3.5" />
                    <span>Registrar y Vincular Nuevo Colaborador</span>
                  </span>
                  <button 
                    type="button" 
                    onClick={() => setCreandoAjenoInline(false)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {msgAjenoInline && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold">{msgAjenoInline}</p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 block mb-0.5">Empresa / Conductor *</label>
                    <input
                      type="text"
                      placeholder="Ej: Transportes Aurora"
                      value={inlineNombreEmpresa}
                      onChange={(e) => setInlineNombreEmpresa(e.target.value)}
                      className="w-full p-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 block mb-0.5">Teléfono Central *</label>
                    <input
                      type="text"
                      placeholder="Ej: 961539000"
                      value={inlineTelCentral}
                      onChange={(e) => setInlineTelCentral(e.target.value)}
                      className="w-full p-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 block mb-0.5">Móvil / WhatsApp</label>
                    <input
                      type="text"
                      placeholder="Ej: 626953269"
                      value={inlineTelFlota}
                      onChange={(e) => setInlineTelFlota(e.target.value)}
                      className="w-full p-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={savingAjenoInline}
                    onClick={handleCrearAjenoInline}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition flex items-center gap-1 shadow-xs disabled:opacity-50 cursor-pointer"
                  >
                    {savingAjenoInline ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    <span>Guardar y Asignar a este Pedido</span>
                  </button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* 1. Empresa Transportista (Ajeno) */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <span>🏢 Empresa Transportista / Ajeno</span>
                </label>
                <input
                  type="text"
                  value={formData.ajeno ?? ''}
                  onChange={(e) => handleChange('ajeno', e.target.value)}
                  placeholder="Ej: Transportes Aurora, CargoVía, Flota Propia"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none text-xs font-semibold"
                />
                <span className="text-[10px] text-slate-400 block mt-0.5">Empresa externa o flota subcontratada</span>
              </div>

              {/* 2. Conductor al volante (Persona física) */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <span>👤 Conductor al Volante (Chofer)</span>
                </label>
                <input
                  type="text"
                  value={formData.conductor ?? ''}
                  onChange={(e) => handleChange('conductor', e.target.value)}
                  placeholder="Nombre del chofer (ej: Juan Pérez)"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none text-xs font-semibold"
                />
                {formData.ajeno && formData.ajeno !== formData.conductor && (
                  <button
                    type="button"
                    onClick={() => handleChange('conductor', formData.ajeno)}
                    className="mt-0.5 text-[10px] text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 font-medium text-left"
                    title="Hacer clic si el chofer es el mismo titular del transporte (autónomo)"
                  >
                    <span>↳ Es autónomo (conduce el mismo titular)</span>
                  </button>
                )}
              </div>

              {/* 3. Teléfono Móvil Conductor (Grande y Legible) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                    <span>📞 Teléfono Móvil Conductor</span>
                  </label>
                  {formData.telefono && (
                    <span className="font-mono text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                      {formatearTelefonoVisual(formData.telefono)}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={formData.telefono ?? ''}
                  onChange={(e) => handleChange('telefono', e.target.value)}
                  placeholder="Ej: 600123456"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-900/60 rounded-lg text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono text-sm font-bold"
                />
                <CheckboxExcluirTelefono
                  phone={formData.telefono}
                  nombre={formData.conductor || formData.ajeno}
                  token={token}
                />
                {(() => {
                  const matchCLIENTE_B = buscarContactoFijo(formData.conductor || formData.ajeno);
                  if (matchCLIENTE_B && (!formData.telefono || formData.telefono.trim() === '')) {
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          handleChange('telefono', matchCLIENTE_B.telefono);
                        }}
                        className="mt-1 text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                      >
                        <Sparkles className="w-3 h-3 text-amber-500" />
                        <span>Autocompletar {matchCLIENTE_B.nombre}: {matchCLIENTE_B.telefono}</span>
                      </button>
                    );
                  }
                  return null;
                })()}
              </div>

              {/* 4. Remolque */}
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Remolque / Semirremolque</label>
                <input
                  type="text"
                  value={formData.remolque ?? ''}
                  onChange={(e) => handleChange('remolque', e.target.value)}
                  placeholder="Ej: R-0066-BCG o 9999-BOT"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono uppercase text-xs"
                />
              </div>

              {/* 5. Matrícula Tractora */}
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Matrícula Tractora / Camión</label>
                <input
                  type="text"
                  value={formData.matricula_tms ?? ''}
                  onChange={(e) => handleChange('matricula_tms', e.target.value)}
                  placeholder="Ej: 1234-BBB"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono uppercase text-xs"
                />
              </div>

              {/* 6. Alias */}
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Alias / Código Interno</label>
                <input
                  type="text"
                  value={formData.alias ?? ''}
                  onChange={(e) => handleChange('alias', e.target.value)}
                  placeholder="Alias"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none text-xs"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Peso Bruto (kg)</label>
                <input
                  type="number"
                  step="0.1"
                  value={formData.peso ?? ''}
                  onChange={(e) => handleChange('peso', e.target.value)}
                  placeholder="24000"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                />
              </div>
            </div>
          </div>

          {/* 4. Fechas y Horarios */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              4. Fechas y Ventanas Horarias
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Fecha de Carga</label>
                <input
                  type="date"
                  value={formData.fecha_carga_tms ?? ''}
                  onChange={(e) => handleChange('fecha_carga_tms', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Fecha de Descarga / Cita</label>
                <input
                  type="date"
                  value={formData.fecha_descarga_tms ?? ''}
                  onChange={(e) => handleChange('fecha_descarga_tms', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Ventana / Horario Descarga</label>
                <input
                  type="text"
                  value={formData.periodo_descarga_tms ?? ''}
                  onChange={(e) => handleChange('periodo_descarga_tms', e.target.value)}
                  placeholder="08:00 - 10:00"
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none font-mono"
                />
              </div>
            </div>
          </div>

          {/* 5. Estados Operativos */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              5. Estados Operativos y Responsable
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Estado General</label>
                <select
                  value={formData.estado ?? 'Pendiente'}
                  onChange={(e) => handleChange('estado', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="Pendiente">Pendiente</option>
                  <option value="Disponible">Disponible</option>
                  <option value="Confirmado">Confirmado</option>
                  <option value="En seguimiento">En seguimiento</option>
                  <option value="Seguimiento 1">Seguimiento 1</option>
                  <option value="Seguimiento 2">Seguimiento 2</option>
                  <option value="Pedido cargado">Pedido cargado</option>
                  <option value="En tránsito">En tránsito</option>
                  <option value="En curso">En curso</option>
                  <option value="En destino">En destino</option>
                  <option value="Descargando">Descargando</option>
                  <option value="Incidencia en carga">Incidencia en carga</option>
                  <option value="Incidencia / Rechazo">Incidencia / Rechazo</option>
                  <option value="Finalizado">Finalizado</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Estado de Transporte</label>
                <select
                  value={formData.estado_transporte ?? 'Disponible'}
                  onChange={(e) => handleChange('estado_transporte', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="Disponible">Disponible</option>
                  <option value="Asignado">Asignado</option>
                  <option value="En ruta">En ruta</option>
                  <option value="En destino">En destino</option>
                  <option value="Descargando">Descargando</option>
                  <option value="Incidencia en muelle">Incidencia en muelle</option>
                  <option value="Detenido">Detenido</option>
                  <option value="Llegando">Llegando</option>
                  <option value="Finalizado">Finalizado</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Estado del Pedido</label>
                <select
                  value={formData.estado_pedido ?? 'Pendiente'}
                  onChange={(e) => handleChange('estado_pedido', e.target.value)}
                  className="w-full p-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="Pendiente">Pendiente</option>
                  <option value="Asignado">Asignado</option>
                  <option value="Recogido">Recogido</option>
                  <option value="En tránsito">En tránsito</option>
                  <option value="En destino">En destino</option>
                  <option value="Descargando">Descargando</option>
                  <option value="Descargado">Descargado</option>
                  <option value="Finalizado">Finalizado</option>
                </select>
              </div>
            </div>
          </div>
        </form>

        {/* Pie del Modal con Acciones */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50 dark:bg-slate-950">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 font-bold transition cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving}
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold transition flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Guardando...</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                <span>Guardar Cambios</span>
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  );
}
