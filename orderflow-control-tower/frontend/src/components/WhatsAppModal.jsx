import React, { useState, useEffect } from 'react';
import { 
  X, 
  MessageSquare, 
  Copy, 
  Check, 
  Send, 
  Phone, 
  FileText, 
  Sparkles,
  AlertCircle,
  AlertTriangle
} from 'lucide-react';
import { PLANTILLAS_WHATSAPP, buildWhatsAppLink, esPedidoFinalizado, MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO } from '../utils/whatsappTemplates';
import { copyToClipboard } from '../utils/clipboard';
import { normalizarSiglas } from '../utils/trazabilidadComunicaciones';

export default function WhatsAppModal({ 
  pedido, 
  isOpen, 
  onClose, 
  onLogAction, 
  transportistasAjenos = [],
  token = '',
  gestorIniciales = 'OP',
}) {
  const [selectedTemplateId, setSelectedTemplateId] = useState('despacho_confirmacion');
  const [recipientType, setRecipientType] = useState('conductor'); // 'conductor' | 'ajeno'
  const [customText, setCustomText] = useState('');
  const [targetPhone, setTargetPhone] = useState('');
  const [copied, setCopied] = useState(false);
  const [gwStatus, setGwStatus] = useState('disconnected');
  const [sendingDirect, setSendingDirect] = useState(false);

  // Resolver información del transportista ajeno vinculado
  const ajenoInfo = React.useMemo(() => {
    if (!pedido?.ajeno) return null;
    const ajenoName = String(pedido.ajeno).trim();
    if (!ajenoName || ajenoName.toLowerCase().includes('orderflow') || ajenoName.toLowerCase().includes('propia')) {
      return null;
    }
    const match = transportistasAjenos.find(a => {
      if (!a.nombre_empresa) return false;
      const n1 = a.nombre_empresa.toLowerCase();
      const n2 = ajenoName.toLowerCase();
      if (n1 === n2 || n1.includes(n2) || n2.includes(n1)) return true;
      if (Array.isArray(a.alias_coincidencia)) {
        return a.alias_coincidencia.some(al => al && (n2.includes(al.toLowerCase()) || al.toLowerCase().includes(n2)));
      }
      return false;
    });

    const phone = pedido.telefono_ajeno || match?.telefono_central || match?.telefono_flota || '';
    return {
      nombre: match?.nombre_empresa || ajenoName,
      telefono: phone,
      contacto: match?.contacto_responsable || ''
    };
  }, [pedido, transportistasAjenos]);

  const handleSelectRecipient = (type) => {
    setRecipientType(type);
    if (type === 'conductor') {
      setTargetPhone(pedido?.telefono || '');
    } else if (type === 'ajeno' && ajenoInfo) {
      setTargetPhone(ajenoInfo.telefono || '');
    }
  };

  // Inicializar o actualizar texto cuando cambia la plantilla o el pedido
  useEffect(() => {
    if (!pedido) return;
    const template = PLANTILLAS_WHATSAPP.find(t => t.id === selectedTemplateId) || PLANTILLAS_WHATSAPP[0];
    const generated = template.generar(pedido);
    setCustomText(generated);
    setTargetPhone(pedido.telefono || '');
    setRecipientType('conductor');
  }, [selectedTemplateId, pedido]);

  // Verificar estado del gateway a través del backend proxy (seguro para LAN y Cloud)
  useEffect(() => {
    if (!isOpen) return;

    const headers = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    fetch('/api/whatsapp/status', { headers })
      .then(res => {
        if (!res.ok) throw new Error('Not ok');
        return res.json();
      })
      .then(data => setGwStatus(data?.status || 'disconnected'))
      .catch(() => setGwStatus('disconnected'));
  }, [isOpen, token]);

  const checkFinalizadoConfirm = () => {
    if (pedido && esPedidoFinalizado(pedido)) {
      return window.confirm(MENSAJE_CONFIRMACION_PEDIDO_FINALIZADO);
    }
    return true;
  };

  const handleCopy = async () => {
    if (!checkFinalizadoConfirm()) return;
    await copyToClipboard(customText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);

    if (onLogAction && pedido) {
      const template = PLANTILLAS_WHATSAPP.find(t => t.id === selectedTemplateId);
      onLogAction(
        pedido.pedido,
        'WHATSAPP_COPIADO',
        `Mensaje copiado al portapapeles: [${template?.nombre || 'General'}]`
      );
    }
  };

  const handleOpenWhatsAppWeb = () => {
    if (!checkFinalizadoConfirm()) return;
    const url = buildWhatsAppLink(targetPhone, customText);
    window.open(url, '_blank', 'noopener,noreferrer');

    if (onLogAction && pedido) {
      const template = PLANTILLAS_WHATSAPP.find(t => t.id === selectedTemplateId);
      onLogAction(
        pedido.pedido,
        'WHATSAPP_ENVIADO',
        `Envío de WhatsApp a ${targetPhone || 'número no especificado'}: [${template?.nombre || 'General'}]`
      );
    }
  };

  const handleSendWhatsApp = handleOpenWhatsAppWeb;

  const handleSendDirect = async () => {
    if (sendingDirect) return;
    if (!checkFinalizadoConfirm()) return;
    if (!targetPhone) {
      alert("Por favor, introduce un teléfono de destino.");
      return;
    }
    setSendingDirect(true);
    const siglasLimpia = normalizarSiglas(gestorIniciales, 'OP');
    const payload = {
      phone: targetPhone,
      text: customText,
      pedido_id: pedido?.pedido,
      siglas: siglasLimpia,
    };

    let sent = false;
    let resData = null;
    let errDetail = null;
    const headers = {
      'Content-Type': 'application/json'
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const response = await fetch('/api/whatsapp/send-direct', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      if (response.ok) {
        sent = true;
        resData = await response.json().catch(() => null);
      } else {
        const errJson = await response.json().catch(() => null);
        errDetail = errJson?.detail || null;
      }
    } catch (_) {}

    setSendingDirect(false);
    if (sent) {
      if (onLogAction && pedido) {
        const template = PLANTILLAS_WHATSAPP.find(t => t.id === selectedTemplateId);
        onLogAction(
          pedido.pedido,
          'WHATSAPP_ENVIADO',
          `Envío DIRECTO de WhatsApp a ${targetPhone}: [${template?.nombre || 'General'}]`,
          {
            alreadyLoggedOnServer: Boolean(resData?.trazabilidad?.updated),
            trazaBackend: resData?.trazabilidad || null,
            siglas: siglasLimpia,
          }
        );
      }
      onClose();
    } else {
      alert(errDetail || "No se pudo conectar con el Gateway de WhatsApp ni con el servicio en la nube.");
    }
  };

  if (!isOpen || !pedido) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-xs animate-fade-in">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl w-full max-w-4xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh] transition-all">
        
        {/* Cabecera del Modal */}
        <div className="px-6 py-4.5 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white rounded-[18px] border border-slate-200/80 dark:border-slate-700/60">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2 tracking-tight">
                Asistente de WhatsApp & Mensajería
                <span className="text-xs px-2.5 py-0.5 rounded-[18px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono font-medium border border-slate-200 dark:border-slate-700">
                  Pedido #{pedido.pedido}
                </span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Plantillas dinámicas con variables inteligentes del pedido
              </p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 rounded-[18px] text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
            title="Cerrar ventana"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Banner de Advertencia: Pedido Finalizado */}
        {esPedidoFinalizado(pedido) && (
          <div className="mx-6 mt-4 p-3.5 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-2xl flex items-center justify-between gap-3 text-amber-900 dark:text-amber-200 text-xs">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              <div>
                <span className="font-bold text-amber-900 dark:text-amber-200 block">Este pedido ya fue finalizado</span>
                <p className="text-[11px] text-amber-800/90 dark:text-amber-300/80">
                  El viaje se encuentra cerrado en el sistema. Si envías un mensaje de confirmación nuevamente, requerirá confirmación explícita.
                </p>
              </div>
            </div>
            <span className="text-[10px] font-mono px-2.5 py-1 rounded-[18px] bg-amber-200/60 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-bold uppercase shrink-0 border border-amber-300 dark:border-amber-700">
              {pedido.estado || 'Finalizado'}
            </span>
          </div>
        )}

        {/* Contenido del Modal (2 Columnas) */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-12 gap-6 bg-[#fafafa]/50 dark:bg-slate-950/20">
          
          {/* Columna Izquierda: Selector de Plantillas y Destinatarios */}
          <div className="md:col-span-5 space-y-4">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider block">
              Selecciona Plantilla
            </label>
            <div className="space-y-2">
              {PLANTILLAS_WHATSAPP.map(tpl => {
                const isSelected = tpl.id === selectedTemplateId;
                return (
                  <button
                    key={tpl.id}
                    onClick={() => setSelectedTemplateId(tpl.id)}
                    className={`w-full text-left p-3.5 rounded-2xl border transition-all text-xs cursor-pointer ${
                      isSelected
                        ? 'bg-white dark:bg-slate-800 border-slate-900 dark:border-white shadow-xs text-slate-950 dark:text-white ring-1 ring-slate-900/10'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300 hover:shadow-xs'
                    }`}
                  >
                    <div className="font-bold text-slate-900 dark:text-white mb-0.5 flex items-center justify-between">
                      <span>{tpl.nombre}</span>
                      {isSelected && <Sparkles className="w-3.5 h-3.5 text-slate-900 dark:text-white" />}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed">
                      {tpl.descripcion}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Selector de Destinatario: Conductor vs Ajeno */}
            {ajenoInfo && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                  Destinatario del Mensaje
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectRecipient('conductor')}
                    className={`p-2.5 rounded-2xl border text-left transition-all text-xs flex flex-col gap-0.5 cursor-pointer ${
                      recipientType === 'conductor'
                        ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                    }`}
                  >
                    <span className="font-bold flex items-center gap-1 text-xs">
                      Conductor
                    </span>
                    <span className="font-mono text-xs font-bold truncate opacity-90">
                      {pedido.telefono || 'Sin teléfono'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectRecipient('ajeno')}
                    className={`p-2.5 rounded-2xl border text-left transition-all text-xs flex flex-col gap-0.5 cursor-pointer ${
                      recipientType === 'ajeno'
                        ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                    }`}
                  >
                    <span className="font-bold flex items-center gap-1 text-xs">
                      Ajeno ({ajenoInfo.nombre})
                    </span>
                    <span className="font-mono text-xs font-bold truncate opacity-90">
                      {ajenoInfo.telefono || 'Sin teléfono'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* Configuración de Teléfono Destino */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                <span>Teléfono Destino (WhatsApp)</span>
              </label>
              <input
                type="text"
                value={targetPhone}
                onChange={(e) => setTargetPhone(e.target.value)}
                placeholder="Ej. 612345678 o 34612345678"
                className="w-full bg-[#f5f5f5] dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 rounded-[18px] px-3.5 py-2 text-sm font-bold font-mono text-slate-900 dark:text-white focus:bg-white dark:focus:bg-slate-900 focus:ring-2 focus:ring-slate-900 dark:focus:ring-white focus:outline-none transition"
              />
              {!targetPhone && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  Sin teléfono asignado. Se abrirá selector de contacto en WhatsApp.
                </p>
              )}
            </div>

            {/* Peticiones Rápidas (1 Clic) */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
              <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
                Peticiones Rápidas (1 Clic)
              </label>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setCustomText(`Hola, te contactamos de OrderFlow Tráfico por tu viaje #${pedido.pedido} hacia ${pedido.nombre_destino || pedido.lugar_destino || 'destino'}. ¿Cómo vas de ruta? Por favor confírmanos si vas en hora o si prevés algún retraso.`)}
                  className="text-xs px-3 py-1.5 rounded-[18px] bg-[#f5f5f5] hover:bg-slate-200/80 text-slate-800 dark:bg-slate-800 dark:text-slate-200 font-medium border border-slate-200 dark:border-slate-700 transition flex items-center gap-1 cursor-pointer"
                >
                  Ping Estado
                </button>
                <button
                  type="button"
                  onClick={() => setCustomText(`Hola, te recordamos enviar la foto de tu albarán sellado para el viaje #${pedido.pedido} hacia ${pedido.nombre_destino || pedido.lugar_destino || 'destino'}. Muchas gracias.`)}
                  className="text-xs px-3 py-1.5 rounded-[18px] bg-[#f5f5f5] hover:bg-slate-200/80 text-slate-800 dark:bg-slate-800 dark:text-slate-200 font-medium border border-slate-200 dark:border-slate-700 transition flex items-center gap-1 cursor-pointer"
                >
                  Recordar Albarán
                </button>
                <button
                  type="button"
                  onClick={() => setCustomText(`Hola, la foto del albarán que nos enviaste para el viaje #${pedido.pedido} no se aprecia con nitidez o le falta el sello de recepción. Por favor, vuelve a enviarla bien enfocada y con buena iluminación.`)}
                  className="text-xs px-3 py-1.5 rounded-[18px] bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 font-medium border border-rose-200 dark:border-rose-900 transition flex items-center gap-1 cursor-pointer"
                >
                  Albarán Borroso
                </button>
              </div>
            </div>
          </div>

          {/* Columna Derecha: Vista Previa y Edición del Mensaje */}
          <div className="md:col-span-7 flex flex-col space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                <span>Vista Previa y Edición Directa</span>
              </label>
              <span className="text-[11px] text-slate-400">Puedes editar el texto libremente</span>
            </div>

            <textarea
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              rows={14}
              className="flex-1 w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-xs text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-white resize-none leading-relaxed shadow-2xs transition"
            />
          </div>
        </div>

        {/* Footer con Acciones */}
        <div className="px-6 py-4 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            {customText.length} caracteres
          </div>

          <div className="flex items-center space-x-2.5">
            {/* Botón Copiar Datos */}
            <button
              onClick={handleCopy}
              className="px-4 py-2 bg-[#f5f5f5] hover:bg-slate-200/80 text-slate-900 dark:bg-slate-800 dark:text-white rounded-[18px] text-xs font-semibold flex items-center space-x-2 border border-slate-200 dark:border-slate-700 transition cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-700 dark:text-emerald-300 font-bold">¡Copiado!</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 text-slate-500" />
                  <span>Copiar Texto</span>
                </>
              )}
            </button>

            {/* Botón Enviar WhatsApp */}
            {gwStatus === 'connected' ? (
              <button
                onClick={handleSendDirect}
                disabled={sendingDirect}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[18px] text-xs font-semibold flex items-center space-x-2 shadow-xs transition active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>{sendingDirect ? 'Enviando...' : 'Enviar Directo (Sin Confirmar)'}</span>
              </button>
            ) : (
              <button
                onClick={handleOpenWhatsAppWeb}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[18px] text-xs font-semibold flex items-center space-x-2 shadow-xs transition active:scale-95 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>Abrir en WhatsApp Web</span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
