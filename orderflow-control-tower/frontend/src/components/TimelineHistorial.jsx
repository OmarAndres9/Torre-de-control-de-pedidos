import React, { useState, useEffect } from 'react';
import { 
  Clock, 
  History, 
  User, 
  MessageSquare, 
  AlertTriangle, 
  CheckCircle, 
  Edit3, 
  RefreshCw,
  Share2,
  FileText
} from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || '';

function getEventIcon(tipo) {
  const t = (tipo || '').toUpperCase();
  if (t.includes('WHATSAPP')) return <MessageSquare className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />;
  if (t.includes('ALERTA')) return <AlertTriangle className="w-4 h-4 text-rose-500 dark:text-rose-400" />;
  if (t.includes('CREACION') || t.includes('ALTA')) return <CheckCircle className="w-4 h-4 text-blue-500 dark:text-blue-400" />;
  if (t.includes('CAMBIO_DATO') || t.includes('SOLICITUD')) return <FileText className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />;
  if (t.includes('ACTUALIZACION') || t.includes('EDICION') || t.includes('AJENO') || t.includes('SEGUIMIENTO')) return <Edit3 className="w-4 h-4 text-amber-500 dark:text-amber-400" />;
  return <History className="w-4 h-4 text-slate-400" />;
}

function getEventTexto(ev) {
  if (ev.detalle) return ev.detalle;
  if (ev.accion_realizada) return ev.accion_realizada;
  if (ev.resultado) {
    if (typeof ev.resultado === 'string' && ev.resultado.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(ev.resultado);
        if (parsed.cambios) {
          return Object.values(parsed.cambios)
            .map((c) => `${c.label || ''}: ${c.antes} → ${c.despues}`)
            .join(' | ');
        }
        return parsed.nota || ev.identificado || ev.resultado;
      } catch {
        return ev.resultado;
      }
    }
    return String(ev.resultado);
  }
  return ev.identificado || 'Evento registrado';
}

export default function TimelineHistorial({ pedido, session, role }) {
  const [historial, setHistorial] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchHistorial = async () => {
    if (!pedido?.pedido) return;
    setLoading(true);
    setError(null);

    try {
      const token = session?.access_token || '';
      const res = await fetch(`${API_BASE_URL}/api/pedidos/${pedido.pedido}/historial`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (res.ok) {
        const data = await res.json();
        setHistorial(data.historial || []);
      } else {
        setError('No se pudo cargar el historial desde el servidor');
      }
    } catch (e) {
      console.warn('Error fetching historial:', e);
      setError('Servidor backend no disponible o sin conexión');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistorial();
  }, [pedido?.pedido]);

  return (
    <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
      {/* Header del Timeline */}
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center space-x-2">
          <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
            Línea de Tiempo y Auditoría
          </h4>
        </div>
        <button
          onClick={fetchHistorial}
          disabled={loading}
          className="px-2.5 py-1 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 transition text-xs flex items-center space-x-1.5 shadow-2xs cursor-pointer"
          title="Recargar historial"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-indigo-500' : ''}`} />
          <span className="text-[11px] font-semibold">Actualizar</span>
        </button>
      </div>

      {/* Lista de eventos del Timeline */}
      <div className="space-y-4 relative before:absolute before:inset-0 before:left-3.5 before:w-0.5 before:bg-slate-200 dark:before:bg-slate-800">
        
        {/* Evento 1: Última actualización registrada en ficha */}
        <div className="relative flex items-start space-x-3 text-xs">
          <div className="relative z-10 flex items-center justify-center w-7 h-7 rounded-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 shadow-2xs shrink-0">
            <Clock className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />
          </div>
          <div className="flex-1 bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800/80 rounded-xl p-3 shadow-2xs">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="font-bold text-slate-800 dark:text-slate-200">Estado Actual de la Ficha</span>
              <span className="text-slate-400 dark:text-slate-500 font-mono text-[10px]">
                {pedido.actualizado_en ? new Date(pedido.actualizado_en).toLocaleString() : 'Reciente'}
              </span>
            </div>
            <div className="text-slate-600 dark:text-slate-300 text-[11px]">
              Estado: <span className="font-bold text-slate-900 dark:text-white">{pedido.estado || 'Pendiente'}</span>
              {pedido.gestor && <span> • Gestor: <strong className="text-indigo-600 dark:text-indigo-300">{pedido.gestor}</strong></span>}
            </div>
            {pedido.comentario && (
              <div className="mt-2 p-2 bg-slate-50 dark:bg-slate-950 rounded-lg text-slate-700 dark:text-slate-300 text-[11px] font-mono border border-slate-200 dark:border-slate-800/60 leading-relaxed">
                "{pedido.comentario}"
              </div>
            )}
          </div>
        </div>

        {/* Eventos registrados en el servidor */}
        {historial.map((ev, idx) => {
          const Icon = getEventIcon(ev.tipo_evento);
          const textoEvento = getEventTexto(ev);
          const actor = ev.usuario_email || ev.gestor;
          return (
            <div key={ev.id || idx} className="relative flex items-start space-x-3 text-xs">
              <div className="relative z-10 flex items-center justify-center w-7 h-7 rounded-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 shadow-2xs shrink-0">
                {Icon}
              </div>
              <div className="flex-1 bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800/80 rounded-xl p-3 shadow-2xs">
                <div className="flex items-center justify-between text-[11px] mb-1 gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wide">
                    {(ev.tipo_evento || 'EVENTO').replace(/_/g, ' ')}
                    {ev.identificado ? ` · ${ev.identificado}` : ''}
                  </span>
                  <span className="text-slate-400 dark:text-slate-500 font-mono text-[10px] shrink-0">
                    {ev.creado_en ? new Date(ev.creado_en).toLocaleString() : ''}
                  </span>
                </div>
                <div className="text-slate-600 dark:text-slate-300 text-[11px] leading-relaxed">{textoEvento}</div>
                {actor && (
                  <div className="mt-1.5 text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <User className="w-3 h-3" />
                    <span>{actor}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Evento Base: Creación / Ingesta inicial del Pedido */}
        <div className="relative flex items-start space-x-3 text-xs">
          <div className="relative z-10 flex items-center justify-center w-7 h-7 rounded-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 shadow-2xs shrink-0">
            <CheckCircle className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          </div>
          <div className="flex-1 bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800/80 rounded-xl p-3 shadow-2xs">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="font-bold text-slate-800 dark:text-slate-200">Ingesta y Creación Inicial</span>
              <span className="text-slate-400 dark:text-slate-500 font-mono text-[10px]">
                {pedido.creado_en ? new Date(pedido.creado_en).toLocaleString() : (pedido.fecha_base || 'Base de datos')}
              </span>
            </div>
            <div className="text-slate-500 dark:text-slate-400 text-[11px]">
              Pedido registrado desde fuente {pedido.archivo_origen ? `"${pedido.archivo_origen}"` : 'ETL Diario'} (Cliente: {pedido.cliente || 'CLIENTE_A'}).
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
