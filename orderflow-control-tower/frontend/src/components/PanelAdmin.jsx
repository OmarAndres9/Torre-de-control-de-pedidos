import React, { useState, useEffect, useMemo } from 'react';
import { 
  ShieldCheck, Users,
  Settings, UserPlus, ToggleLeft, ToggleRight, CheckCircle, 
  AlertTriangle, RefreshCw, Lock, Link as LinkIcon, Database, Layers,
  Phone, Trash2, Mail, Clock, Plus, Sparkles, Key, FileText,
  BarChart3, Award, TrendingUp, Truck, CalendarDays, Calendar, Edit3, X, RotateCcw
} from 'lucide-react';
import { resolverFechaOperativa, esPedidoDeFecha } from '../utils/fechas';
import { copyToClipboard } from '../utils/clipboard';
import { tieneSeguimientoActivo } from '../utils/clasificacionPedidos';
import ModalLiberarSeguimientos from './ModalLiberarSeguimientos';

export default function PanelAdmin({ session, role, pedidos = [], fechaOperativaHoyProp = null, onRefresh = null }) {
  const [modalLiberarTodosOpen, setModalLiberarTodosOpen] = useState(false);
  const [usuarios, setUsuarios] = useState([]);
  const [loadingUsuarios, setLoadingUsuarios] = useState(false);
  const [nuevoEmail, setNuevoEmail] = useState('');
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevoRol, setNuevoRol] = useState('operador');
  const [creatingUser, setCreatingUser] = useState(false);
  const [msgUser, setMsgUser] = useState('');

  // Modal para asignación directa de contraseña (sin depender de enlaces de email quemados por Outlook)
  const [modalPwdOpen, setModalPwdOpen] = useState(false);
  const [targetUserPwd, setTargetUserPwd] = useState(null);
  const [newPasswordVal, setNewPasswordVal] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdMsg, setPwdMsg] = useState('');








  // Directorio de Jefes de Tráfico / Responsables por Zona
  const [jefes, setJefes] = useState([]);
  const [loadingJefes, setLoadingJefes] = useState(false);
  const [nuevaZona, setNuevaZona] = useState('Sur');
  const [nuevoNombreJefe, setNuevoNombreJefe] = useState('');
  const [nuevoTelefonoJefe, setNuevoTelefonoJefe] = useState('');
  const [nuevoEmailJefe, setNuevoEmailJefe] = useState('');
  const [nuevoCargoJefe, setNuevoCargoJefe] = useState('Jefe de Tráfico');
  const [nuevoHorarioJefe, setNuevoHorarioJefe] = useState('06:00 - 22:00 (Guardia 24h)');
  const [creatingJefe, setCreatingJefe] = useState(false);
  const [msgJefe, setMsgJefe] = useState('');

  // Directorio de Transportistas Ajenos / Colaboradores
  const [transportistas, setTransportistas] = useState([]);
  const [loadingTransportistas, setLoadingTransportistas] = useState(false);
  const [nuevoNombreTrans, setNuevoNombreTrans] = useState('');
  const [nuevoAliasTrans, setNuevoAliasTrans] = useState('');
  const [nuevoTelCentralTrans, setNuevoTelCentralTrans] = useState('');
  const [nuevoTelFlotaTrans, setNuevoTelFlotaTrans] = useState('');
  const [nuevoContactoTrans, setNuevoContactoTrans] = useState('');
  const [nuevoEmailTrans, setNuevoEmailTrans] = useState('');
  const [nuevoHorarioTrans, setNuevoHorarioTrans] = useState('');
  const [creatingTrans, setCreatingTrans] = useState(false);
  const [msgTrans, setMsgTrans] = useState('');

  // Estado para Edición de Transportistas Ajenos
  const [modalEditTransOpen, setModalEditTransOpen] = useState(false);
  const [editingTrans, setEditingTrans] = useState(null);
  const [savingEditTrans, setSavingEditTrans] = useState(false);
  const [msgEditTrans, setMsgEditTrans] = useState('');

  // Cargar usuarios del sistema
  const fetchUsuarios = async () => {
    setLoadingUsuarios(true);
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/admin/usuarios', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setUsuarios(data.usuarios || []);
      }
    } catch (e) {
      console.error("Error al cargar usuarios:", e);
    } finally {
      setLoadingUsuarios(false);
    }
  };

  // Cargar jefes de tráfico y responsables
  const fetchJefes = async () => {
    setLoadingJefes(true);
    try {
      const token = session?.access_token || '';
      const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
      const res = await fetch('/api/jefes-trafico', { headers });
      if (res.ok) {
        const data = await res.json();
        setJefes(data.jefes || []);
      }
    } catch (e) {
      console.error("Error al cargar jefes de tráfico:", e);
    } finally {
      setLoadingJefes(false);
    }
  };

  // Cargar transportistas ajenos
  const fetchTransportistas = async () => {
    setLoadingTransportistas(true);
    try {
      const token = session?.access_token || '';
      const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
      const res = await fetch('/api/transportistas-ajenos', { headers });
      if (res.ok) {
        const data = await res.json();
        setTransportistas(data.transportistas || []);
      }
    } catch (e) {
      console.error("Error al cargar transportistas ajenos:", e);
    } finally {
      setLoadingTransportistas(false);
    }
  };


  useEffect(() => {
    fetchUsuarios();
    fetchJefes();
    fetchTransportistas();

  }, []);

  const handleCrearJefe = async (e) => {
    e.preventDefault();
    if (!nuevaZona || !nuevoNombreJefe || !nuevoTelefonoJefe) {
      setMsgJefe('⚠️ Zona, Nombre y Teléfono son obligatorios.');
      return;
    }
    setCreatingJefe(true);
    setMsgJefe('');
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/admin/jefes-trafico', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          zona: nuevaZona,
          nombre: nuevoNombreJefe,
          telefono: nuevoTelefonoJefe,
          email: nuevoEmailJefe,
          cargo: nuevoCargoJefe,
          horario_guardia: nuevoHorarioJefe
        })
      });
      if (res.ok) {
        setMsgJefe('✅ Responsable de Tráfico registrado correctamente.');
        setNuevoNombreJefe('');
        setNuevoTelefonoJefe('');
        setNuevoEmailJefe('');
        fetchJefes();
      } else {
        const err = await res.json();
        setMsgJefe(`⚠️ Error: ${err.detail || 'No se pudo registrar'}`);
      }
    } catch (e) {
      setMsgJefe('⚠️ Error de conexión.');
    } finally {
      setCreatingJefe(false);
    }
  };

  const handleEliminarJefe = async (jefeId) => {
    if (!window.confirm("¿Seguro que deseas eliminar este responsable de tráfico?")) return;
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/jefes-trafico/${jefeId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        setJefes(prev => prev.filter(j => j.id !== jefeId));
      }
    } catch (e) {
      console.error("Error al eliminar:", e);
    }
  };

  const handleCrearTransportista = async (e) => {
    e.preventDefault();
    if (!nuevoNombreTrans || !nuevoTelCentralTrans) {
      setMsgTrans('⚠️ Nombre de la Empresa y Teléfono Central son obligatorios.');
      return;
    }
    setCreatingTrans(true);
    setMsgTrans('');
    try {
      const token = session?.access_token || '';
      const aliasesList = nuevoAliasTrans
        ? nuevoAliasTrans.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
        : [nuevoNombreTrans.trim().toUpperCase()];

      const res = await fetch('/api/admin/transportistas-ajenos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          nombre_empresa: nuevoNombreTrans,
          alias_coincidencia: aliasesList,
          telefono_central: nuevoTelCentralTrans,
          telefono_flota: nuevoTelFlotaTrans || null,
          contacto_responsable: nuevoContactoTrans || null,
          email: nuevoEmailTrans || null,
          horario: nuevoHorarioTrans || null
        })
      });
      if (res.ok) {
        setMsgTrans('✅ Transportista ajeno registrado correctamente.');
        setNuevoNombreTrans('');
        setNuevoAliasTrans('');
        setNuevoTelCentralTrans('');
        setNuevoTelFlotaTrans('');
        setNuevoContactoTrans('');
        setNuevoEmailTrans('');
        setNuevoHorarioTrans('');
        fetchTransportistas();
      } else {
        const err = await res.json();
        setMsgTrans(`⚠️ Error: ${err.detail || 'No se pudo registrar'}`);
      }
    } catch (e) {
      setMsgTrans('⚠️ Error de conexión.');
    } finally {
      setCreatingTrans(false);
    }
  };

  const handleEliminarTransportista = async (transId) => {
    if (!window.confirm("¿Seguro que deseas eliminar este transportista ajeno?")) return;
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/transportistas-ajenos/${transId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        setTransportistas(prev => prev.filter(t => t.id !== transId));
      }
    } catch (e) {
      console.error("Error al eliminar transportista:", e);
    }
  };

  const handleAbrirEditarTransportista = (t) => {
    setEditingTrans({
      id: t.id,
      nombre_empresa: t.nombre_empresa || '',
      alias_coincidencia: Array.isArray(t.alias_coincidencia) ? t.alias_coincidencia.join(', ') : (t.alias_coincidencia || ''),
      telefono_central: t.telefono_central || '',
      telefono_flota: t.telefono_flota || '',
      contacto_responsable: t.contacto_responsable || '',
      email: t.email || '',
      horario: t.horario || '',
      observaciones: t.observaciones || ''
    });
    setMsgEditTrans('');
    setModalEditTransOpen(true);
  };

  const handleGuardarEdicionTransportista = async (e) => {
    e.preventDefault();
    if (!editingTrans?.nombre_empresa || !editingTrans?.telefono_central) {
      setMsgEditTrans('⚠️ Nombre de la Empresa y Teléfono Central son obligatorios.');
      return;
    }
    setSavingEditTrans(true);
    setMsgEditTrans('');
    try {
      const token = session?.access_token || '';
      const aliasesList = editingTrans.alias_coincidencia
        ? editingTrans.alias_coincidencia.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
        : [editingTrans.nombre_empresa.trim().toUpperCase()];

      const res = await fetch(`/api/admin/transportistas-ajenos/${editingTrans.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          nombre_empresa: editingTrans.nombre_empresa.trim(),
          alias_coincidencia: aliasesList,
          telefono_central: editingTrans.telefono_central.trim(),
          telefono_flota: editingTrans.telefono_flota?.trim() || null,
          contacto_responsable: editingTrans.contacto_responsable?.trim() || null,
          email: editingTrans.email?.trim() || null,
          horario: editingTrans.horario?.trim() || null,
          observaciones: editingTrans.observaciones?.trim() || null
        })
      });
      if (res.ok) {
        const data = await res.json();
        const updated = data.transportista;
        setTransportistas(prev => prev.map(t => t.id === editingTrans.id ? { ...t, ...updated } : t));
        setModalEditTransOpen(false);
      } else {
        const err = await res.json();
        setMsgEditTrans(`⚠️ Error: ${err.detail || 'No se pudo actualizar el transportista'}`);
      }
    } catch (e) {
      setMsgEditTrans('⚠️ Error de conexión.');
    } finally {
      setSavingEditTrans(false);
    }
  };

  const handleCrearUsuario = async (e) => {
    e.preventDefault();
    if (!nuevoEmail || !nuevoNombre) return;
    const cleanEmail = nuevoEmail.trim().toLowerCase();
    const orderflowEmailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
    if (!orderflowEmailRegex.test(cleanEmail)) {
      setMsgUser('⚠️ Solo se permite registrar usuarios con correo corporativo terminado en @orderflow.demo.');
      return;
    }
    setCreatingUser(true);
    setMsgUser('');
    try {
      const token = session?.access_token || '';
      const res = await fetch('/api/admin/usuarios', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          email: cleanEmail,
          nombre: nuevoNombre.trim(),
          rol: nuevoRol
        })
      });
      if (res.ok) {
        setMsgUser('✅ Usuario creado y correo de invitación enviado para definir contraseña.');
        setNuevoEmail('');
        setNuevoNombre('');
        fetchUsuarios();
      } else {
        const err = await res.json();
        const detailMsg = Array.isArray(err.detail)
          ? (err.detail[0]?.msg || 'Correo inválido (@orderflow.demo requerido)')
          : (err.detail || 'No se pudo crear el usuario');
        setMsgUser(`⚠️ Error: ${detailMsg}`);
      }
    } catch (e) {
      setMsgUser('⚠️ Error de conexión.');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleReenviarInvitacion = async (userId, email) => {
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/usuarios/${userId}/reenviar-invitacion`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok) {
        alert(`✅ Correo de invitación / activación enviado exitosamente a ${email}.`);
      } else {
        alert(`⚠️ ${data.detail || 'Error al enviar invitación.'}`);
      }
    } catch (err) {
      alert('⚠️ Error de red al enviar invitación.');
    }
  };

  const handleCopiarEnlace = async (userId, email) => {
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/usuarios/${userId}/generar-enlace`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (res.ok && data.action_link) {
        await copyToClipboard(data.action_link);
        alert(`🔗 ¡Enlace de activación/restablecimiento copiado para ${email}!\n\nPuedes pegárselo directamente por Teams, WhatsApp o enviárselo directamente.`);
      } else {
        alert(`⚠️ ${data.detail || 'No se pudo generar el enlace. Verifica que el usuario esté registrado en Auth.'}`);
      }
    } catch (err) {
      alert('⚠️ Error de red al generar enlace.');
    }
  };

  const defaultInitPwd = (typeof window !== 'undefined' && window.__ENV__?.VITE_DEFAULT_INITIAL_PASSWORD) || '';

  const handleAbrirModalPwd = (u) => {
    setTargetUserPwd(u);
    setNewPasswordVal(defaultInitPwd);
    setPwdMsg('');
    setModalPwdOpen(true);
  };

  const handleGuardarPasswordDirecto = async (e) => {
    e.preventDefault();
    if (!targetUserPwd || newPasswordVal.trim().length < 6) {
      setPwdMsg('⚠️ La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    setSavingPwd(true);
    setPwdMsg('');
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/usuarios/${targetUserPwd.id}/establecer-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ password: newPasswordVal.trim() })
      });
      const data = await res.json();
      if (res.ok) {
        setPwdMsg(`✅ ¡Contraseña asignada con éxito a ${targetUserPwd.email}! Ya puede entrar.`);
        setTimeout(() => {
          setModalPwdOpen(false);
          setPwdMsg('');
        }, 2200);
      } else {
        setPwdMsg(`⚠️ ${data.detail || 'Error al guardar contraseña'}`);
      }
    } catch (err) {
      setPwdMsg('⚠️ Error de conexión.');
    } finally {
      setSavingPwd(false);
    }
  };

  const handleToggleActivo = async (userId, estadoActual) => {
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/usuarios/${userId}/toggle-activo`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ activo: !estadoActual })
      });
      if (res.ok) {
        setUsuarios(prev => prev.map(u => u.id === userId ? { ...u, activo: !estadoActual } : u));
      }
    } catch (e) {
      console.error("Error al cambiar estado:", e);
    }
  };

  const handleEliminarUsuario = async (userId, email) => {
    if (email?.toLowerCase() === 'admin@orderflow.demo') {
      alert('⚠️ No es posible eliminar la cuenta del administrador principal.');
      return;
    }
    if (!window.confirm(`¿Estás seguro de que deseas eliminar permanentemente a "${email}" del sistema?`)) {
      return;
    }
    try {
      const token = session?.access_token || '';
      const res = await fetch(`/api/admin/usuarios/${userId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        setUsuarios(prev => prev.filter(u => u.id !== userId));
      } else {
        const err = await res.json();
        alert(`⚠️ ${err.detail || 'Error al eliminar usuario'}`);
      }
    } catch (e) {
      console.error("Error al eliminar usuario:", e);
      alert('⚠️ Error de conexión al eliminar usuario.');
    }
  };

  // ─── FILTRO DE FECHA PARA CONTROL DE PRODUCTIVIDAD (Hoy, Ayer, Elegir Fecha) ───
  const [filtroFechaModo, setFiltroFechaModo] = useState('HOY'); // 'HOY', 'AYER', 'ESPECIFICA', 'TODAS'
  const [fechaElegida, setFechaElegida] = useState('');

  const hoyRealStr = useMemo(() => new Date().toISOString().split('T')[0], []);

  // Fecha operativa base: usa la pasada por prop o calcula la jornada más representativa
  const fechaBase = useMemo(() => {
    if (fechaOperativaHoyProp) return fechaOperativaHoyProp;
    const tieneHoy = pedidos.some(p => {
      const f = resolverFechaOperativa(p);
      return f === hoyRealStr;
    });
    if (tieneHoy) return hoyRealStr;

    const conteoFechas = {};
    pedidos.forEach(p => {
      const f = resolverFechaOperativa(p);
      if (/^\d{4}-\d{2}-\d{2}$/.test(f)) {
        conteoFechas[f] = (conteoFechas[f] || 0) + 1;
      }
    });
    const fechasOrdenadas = Object.keys(conteoFechas).sort((a, b) => b.localeCompare(a));
    return fechasOrdenadas.length ? fechasOrdenadas[0] : hoyRealStr;
  }, [fechaOperativaHoyProp, pedidos, hoyRealStr]);

  const fechaAyer = useMemo(() => {
    try {
      const d = new Date(fechaBase + 'T12:00:00');
      d.setDate(d.getDate() - 1);
      return d.toISOString().split('T')[0];
    } catch {
      return '';
    }
  }, [fechaBase]);

  useEffect(() => {
    if (!fechaElegida && fechaBase) {
      setFechaElegida(fechaBase);
    }
  }, [fechaBase]);

  const fechaActiva = useMemo(() => {
    if (filtroFechaModo === 'HOY') return fechaBase;
    if (filtroFechaModo === 'AYER') return fechaAyer;
    if (filtroFechaModo === 'ESPECIFICA') return fechaElegida || fechaBase;
    return null; // 'TODAS'
  }, [filtroFechaModo, fechaBase, fechaAyer, fechaElegida]);

  const etiquetaFecha = useMemo(() => {
    if (filtroFechaModo === 'HOY') return `Hoy: ${fechaBase}`;
    if (filtroFechaModo === 'AYER') return `Ayer: ${fechaAyer}`;
    if (filtroFechaModo === 'ESPECIFICA') return `Fecha: ${fechaElegida || fechaBase}`;
    return 'Todas las fechas';
  }, [filtroFechaModo, fechaBase, fechaAyer, fechaElegida]);

  const pedidosFiltradosPorFecha = useMemo(() => {
    if (filtroFechaModo === 'TODAS' || !fechaActiva) return pedidos;

    return pedidos.filter(p => esPedidoDeFecha(p, fechaActiva));
  }, [pedidos, filtroFechaModo, fechaActiva]);

  // Cálculo de Productividad por Gestor (Regla 14 de OrderFlow: 2 Contactos Mínimos) (Punto 7)
  const productividadGestores = useMemo(() => {
    const mapa = new Map();

    usuarios.forEach(u => {
      const em = String(u.email || '').toLowerCase();
      if (!em) return;
      mapa.set(em, {
        email: u.email,
        nombre: u.nombre || u.email.split('@')[0],
        rol: u.rol,
        activo: u.activo,
        asignados: 0,
        contactosTotal: 0,
        cuotaCumplida: 0,
        cuotaPendiente: 0,
        albaranesOk: 0,
        cerrados: 0
      });
    });

    pedidosFiltradosPorFecha.forEach(p => {
      const g = (p.responsable || p.gestor || '').trim().toLowerCase();
      if (!g || g === 'sin asignar') return;

      if (!mapa.has(g)) {
        mapa.set(g, {
          email: g,
          nombre: g.split('@')[0],
          rol: 'operador',
          activo: true,
          asignados: 0,
          contactosTotal: 0,
          cuotaCumplida: 0,
          cuotaPendiente: 0,
          albaranesOk: 0,
          cerrados: 0
        });
      }

      const item = mapa.get(g);
      item.asignados += 1;
      const cnt = parseInt(p.conteo || 0, 10);
      item.contactosTotal += cnt;

      const esCerrado = (p.estado || '').toLowerCase().includes('cerrad') || (p.estado || '').toLowerCase().includes('finaliz');
      if (esCerrado) item.cerrados += 1;

      if (cnt >= 2 || esCerrado) {
        item.cuotaCumplida += 1;
      } else {
        item.cuotaPendiente += 1;
      }

      if (p.tiene_albaran || p.estado_albaran === 'Recibido') {
        item.albaranesOk += 1;
      }
    });

    return Array.from(mapa.values())
      .filter(item => item.asignados > 0 || item.rol === 'operador')
      .sort((a, b) => b.contactosTotal - a.contactosTotal);
  }, [usuarios, pedidosFiltradosPorFecha]);

  const totalPedidosAsignados = useMemo(() => {
    return productividadGestores.reduce((acc, curr) => acc + curr.asignados, 0);
  }, [productividadGestores]);

  const totalContactosGlobales = useMemo(() => {
    return productividadGestores.reduce((acc, curr) => acc + curr.contactosTotal, 0);
  }, [productividadGestores]);

  const totalEnSeguimiento = useMemo(() => {
    return pedidos.filter(tieneSeguimientoActivo).length;
  }, [pedidos]);

  return (
    <div className="space-y-4 font-body">
      {/* Cabecera Azul Rey del Panel */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display font-bold text-2xl text-navy dark:text-white tracking-tight">
              Administración
            </h1>
            <span className="px-2 py-0.5 rounded-md bg-indigo-soft dark:bg-blue-950 text-indigo-brand dark:text-blue-300 text-xs font-semibold">
              Exclusivo Administrador
            </span>
          </div>
          <p className="text-sm text-slate-muted dark:text-slate-400">
            Gestión centralizada de accesos, directorio operativo y productividad de gestores (Regla 14).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {role === 'administrator' && (
            <button
              type="button"
              onClick={() => setModalLiberarTodosOpen(true)}
              disabled={totalEnSeguimiento === 0}
              className="px-3.5 py-1.5 rounded-lg bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-700 text-rose-ink dark:text-rose-400 hover:bg-rose-soft dark:hover:bg-rose-950/40 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title="Exclusivo Administrador: liberar todos los pedidos en seguimiento conservando en el historial quién los gestionó"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Liberar Seguimientos ({totalEnSeguimiento})</span>
            </button>
          )}
        </div>
      </header>

      {/* ── SECCIÓN DE PRODUCTIVIDAD Y CUOTAS DE GESTIÓN (REGLA 14 ORDERFLOW) (Punto 7) ── */}
      <div className="rounded-xl bg-paper dark:bg-slate-900 border border-slate-border dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-col gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Award className="w-4 h-4 text-amber-500" />
                <span>Control de Productividad por Gestor (Regla 14 de OrderFlow: 2 Contactos Mínimos)</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Seguimiento en vivo de cuotas operativas (0/2, 1/2, 2/2) y cierres registrados por cada operador.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs px-3 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800 shadow-2xs">
                📊 {totalPedidosAsignados} Asignados · {totalContactosGlobales} Contactos · <span className="font-mono text-indigo-800 dark:text-indigo-200">{etiquetaFecha}</span>
              </span>
            </div>
          </div>

          {/* Barra de Filtros de Jornada (Hoy, Ayer, Elegir Fecha, Todas) */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-1 mr-1">
              <CalendarDays className="w-3.5 h-3.5 text-indigo-500" />
              <span>Jornada:</span>
            </span>

            {/* Botón HOY */}
            <button
              type="button"
              onClick={() => setFiltroFechaModo('HOY')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                filtroFechaModo === 'HOY'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
              title={`Ver productividad de la jornada de hoy (${fechaBase})`}
            >
              <span>📅 Hoy ({fechaBase})</span>
            </button>

            {/* Botón AYER */}
            <button
              type="button"
              onClick={() => setFiltroFechaModo('AYER')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                filtroFechaModo === 'AYER'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
              title={`Ver productividad de la jornada de ayer (${fechaAyer})`}
            >
              <span>⏮️ Ayer ({fechaAyer})</span>
            </button>

            {/* Selector ELEGIR FECHA */}
            <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl border transition ${
              filtroFechaModo === 'ESPECIFICA'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-400 dark:border-indigo-600 shadow-xs'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
            }`}>
              <Calendar className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Elegir fecha:</label>
              <input
                type="date"
                value={fechaElegida || fechaBase}
                onChange={(e) => {
                  setFechaElegida(e.target.value);
                  setFiltroFechaModo('ESPECIFICA');
                }}
                className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-0.5 text-xs font-mono font-bold text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
              />
            </div>

            {/* Botón TODAS LAS FECHAS */}
            <button
              type="button"
              onClick={() => setFiltroFechaModo('TODAS')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                filtroFechaModo === 'TODAS'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
              title="Ver productividad acumulada en todo el historial"
            >
              <span>🌐 Todas las fechas</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="p-3">GESTOR / OPERADOR</th>
                <th className="p-3 text-center">PEDIDOS ASIGNADOS</th>
                <th className="p-3 text-center">CONTACTOS REGISTRADOS</th>
                <th className="p-3 text-center">CUOTA CUMPLIDA (2/2)</th>
                <th className="p-3 text-center">PENDIENTES (&lt;2)</th>
                <th className="p-3 text-center">CIERRES / ALBARÁN</th>
                <th className="p-3 text-center">CUMPLIMIENTO REGLA 14</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-mono text-[11px]">
              {productividadGestores.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-8 text-slate-400 font-sans space-y-1">
                    <p className="font-bold text-xs text-slate-600 dark:text-slate-300">
                      No hay asignaciones ni pedidos registrados para {etiquetaFecha.toLowerCase()}.
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Puedes seleccionar otra fecha en el filtro superior o pulsar "Todas las fechas".
                    </p>
                  </td>
                </tr>
              ) : (
                productividadGestores.map((g, idx) => {
                  const pctCumplimiento = g.asignados > 0 ? Math.round((g.cuotaCumplida / g.asignados) * 100) : 0;
                  const esTop = idx === 0 && g.contactosTotal > 0;

                  return (
                    <tr key={g.email} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition">
                      <td className="p-3 font-sans">
                        <div className="flex items-center space-x-2">
                          {esTop && <Award className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
                          <div>
                            <span className="font-bold text-slate-900 dark:text-white block">
                              {g.nombre}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono block truncate max-w-[180px]">
                              {g.email}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="p-3 text-center font-bold text-slate-800 dark:text-slate-200">
                        {g.asignados}
                      </td>

                      <td className="p-3 text-center">
                        <span className="px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800">
                          {g.contactosTotal} contactos
                        </span>
                      </td>

                      <td className="p-3 text-center">
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold border border-emerald-200 dark:border-emerald-800">
                          {g.cuotaCumplida} pedidos
                        </span>
                      </td>

                      <td className="p-3 text-center">
                        <span className={`px-2 py-0.5 rounded-lg font-bold border ${
                          g.cuotaPendiente > 0 
                            ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800' 
                            : 'bg-slate-50 dark:bg-slate-900 text-slate-400 border-slate-200 dark:border-slate-800'
                        }`}>
                          {g.cuotaPendiente} pendientes
                        </span>
                      </td>

                      <td className="p-3 text-center">
                        <span className="text-slate-700 dark:text-slate-300">
                          {g.cerrados} finalizados ({g.albaranesOk} con albarán)
                        </span>
                      </td>

                      <td className="p-3 text-center">
                        <div className="flex items-center justify-center gap-2 font-sans">
                          <div className="w-16 bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden">
                            <div 
                              className={`h-full rounded-full transition-all ${
                                pctCumplimiento >= 80 ? 'bg-emerald-500' : pctCumplimiento >= 50 ? 'bg-amber-500' : 'bg-rose-500'
                              }`}
                              style={{ width: `${pctCumplimiento}%` }}
                            ></div>
                          </div>
                          <span className={`text-[10px] font-bold font-mono ${
                            pctCumplimiento >= 80 ? 'text-emerald-600' : pctCumplimiento >= 50 ? 'text-amber-600' : 'text-rose-600'
                          }`}>
                            {pctCumplimiento}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* ── 1. DIRECTORIO DE JEFES DE TRÁFICO Y RESPONSABLES POR ZONA ── */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Phone className="w-4 h-4 text-emerald-500" />
                <span>Directorio de Jefes de Tráfico y Responsables por Zona</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Contactos directos, teléfonos territoriales y guardias para la operativa de los pedidos.
              </p>
            </div>
            <button 
              type="button"
              onClick={fetchJefes} 
              className="text-slate-400 hover:text-slate-600 text-xs flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingJefes ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>

          {/* Formulario para Agregar Nuevo Responsable */}
          <form onSubmit={handleCrearJefe} className="bg-slate-50 dark:bg-slate-950 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
              + Agregar Nuevo Responsable / Jefe de Tráfico
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Zona Operativa</label>
                <select
                  value={nuevaZona}
                  onChange={(e) => setNuevaZona(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                >
                  <option value="Sur">Zona Sur (Sevilla / Málaga / Murcia / Alicante)</option>
                  <option value="Centro">Zona Centro (Madrid / Toledo / Castilla)</option>
                  <option value="Norte">Zona Norte (Bilbao / Santander / Zaragoza)</option>
                  <option value="Cataluña">Zona Cataluña (Barcelona / Gerona)</option>
                  <option value="Noroeste">Zona Noroeste (Galicia / Asturias)</option>
                </select>
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Nombre y Apellidos</label>
                <input
                  type="text"
                  placeholder="Ej: Carlos Gómez"
                  value={nuevoNombreJefe}
                  onChange={(e) => setNuevoNombreJefe(e.target.value)}
                  required
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Teléfono Directo / Móvil</label>
                <input
                  type="text"
                  placeholder="Ej: 608955800"
                  value={nuevoTelefonoJefe}
                  onChange={(e) => setNuevoTelefonoJefe(e.target.value)}
                  required
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 font-mono"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Cargo / Función</label>
                <input
                  type="text"
                  placeholder="Ej: Jefe de Tráfico FTL Sur"
                  value={nuevoCargoJefe}
                  onChange={(e) => setNuevoCargoJefe(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Email Corporativo</label>
                <input
                  type="email"
                  placeholder="Ej: trafico.sur@orderflow.demo"
                  value={nuevoEmailJefe}
                  onChange={(e) => setNuevoEmailJefe(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Horario / Turno de Guardia</label>
                <input
                  type="text"
                  placeholder="Ej: 06:00 - 22:00 (Guardia 24h)"
                  value={nuevoHorarioJefe}
                  onChange={(e) => setNuevoHorarioJefe(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 dark:border-slate-800">
              {msgJefe ? (
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">{msgJefe}</p>
              ) : <div></div>}
              <button
                type="submit"
                disabled={creatingJefe}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-5 py-2 rounded-lg font-bold text-xs transition flex items-center gap-1.5 shadow-xs cursor-pointer ml-auto"
              >
                <Plus className="w-4 h-4" />
                <span>{creatingJefe ? 'Guardando...' : 'Agregar Responsable'}</span>
              </button>
            </div>
          </form>

          {/* Listado de Jefes de Tráfico */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {jefes.map((j) => (
              <div 
                key={j.id} 
                className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 shadow-2xs hover:border-indigo-200 dark:hover:border-indigo-900 transition"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-[10px] px-2 py-0.5 rounded-md font-bold uppercase tracking-wider bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                      Zona {j.zona}
                    </span>
                    <h4 className="font-bold text-xs text-slate-900 dark:text-white mt-1">
                      {j.nombre}
                    </h4>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                      {j.cargo || 'Jefe de Tráfico'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleEliminarJefe(j.id)}
                    className="text-slate-300 hover:text-rose-500 p-1 transition cursor-pointer"
                    title="Eliminar contacto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Teléfono:</span>
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                      {j.telefono}
                    </span>
                  </div>
                  {j.email && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Email:</span>
                      <span className="font-mono text-[10px] text-slate-600 dark:text-slate-400 truncate max-w-[150px]">
                        {j.email}
                      </span>
                    </div>
                  )}
                  {j.horario_guardia && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Horario:</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        {j.horario_guardia}
                      </span>
                    </div>
                  )}
                </div>

                {/* Acciones Rápidas */}
                <div className="flex items-center gap-1.5 pt-1.5">
                  <a
                    href={`tel:${j.telefono}`}
                    className="flex-1 text-center py-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition flex items-center justify-center gap-1"
                  >
                    <Phone className="w-3 h-3 text-emerald-500" />
                    <span>Llamar</span>
                  </a>
                  {j.telefono && (
                  <a
                    href={`https://wa.me/${String(j.telefono).replace(/\D/g, '').length === 9 ? '34' + String(j.telefono).replace(/\D/g, '') : String(j.telefono).replace(/\D/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 text-center py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold transition flex items-center justify-center gap-1"
                  >
                    <Sparkles className="w-3 h-3 text-emerald-500" />
                    <span>WhatsApp</span>
                  </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── 2. DIRECTORIO DE TRANSPORTISTAS AJENOS / COLABORADORES ── */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Truck className="w-4 h-4 text-indigo-500" />
                <span>Directorio de Transportistas Ajenos / Colaboradores</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Contactos centrales, teléfonos directos de flota y guardias de transportistas subcontratados.
              </p>
            </div>
            <button 
              type="button"
              onClick={fetchTransportistas} 
              className="text-slate-400 hover:text-slate-600 text-xs flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingTransportistas ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>

          {/* Formulario para Agregar Nuevo Transportista Ajeno */}
          <form onSubmit={handleCrearTransportista} className="bg-slate-50 dark:bg-slate-950 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
              + Registrar Nuevo Transportista Ajeno / Colaborador
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-xs">
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Nombre de la Empresa</label>
                <input
                  type="text"
                  placeholder="Ej: Transportes Aurora"
                  value={nuevoNombreTrans}
                  onChange={(e) => setNuevoNombreTrans(e.target.value)}
                  required
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Alias / Coincidencias (coma)</label>
                <input
                  type="text"
                  placeholder="Ej: AURORA, AURORA NORTE, FLOTA AURORA"
                  value={nuevoAliasTrans}
                  onChange={(e) => setNuevoAliasTrans(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Teléfono Centralita / Fijo</label>
                <input
                  type="text"
                  placeholder="Ej: 961539000"
                  value={nuevoTelCentralTrans}
                  onChange={(e) => setNuevoTelCentralTrans(e.target.value)}
                  required
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 font-mono"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Móvil Flota / WhatsApp Directo</label>
                <input
                  type="text"
                  placeholder="Ej: 626953269"
                  value={nuevoTelFlotaTrans}
                  onChange={(e) => setNuevoTelFlotaTrans(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200 font-mono"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Responsable / Contacto</label>
                <input
                  type="text"
                  placeholder="Ej: Tráfico Central / Guardia"
                  value={nuevoContactoTrans}
                  onChange={(e) => setNuevoContactoTrans(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Horario de Guardia</label>
                <input
                  type="text"
                  placeholder="Ej: 06:00 - 22:00 (Guardia 24h)"
                  value={nuevoHorarioTrans}
                  onChange={(e) => setNuevoHorarioTrans(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-slate-800 dark:text-slate-200"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-200/80 dark:border-slate-800">
              {msgTrans ? (
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">{msgTrans}</p>
              ) : <div></div>}
              <button
                type="submit"
                disabled={creatingTrans}
                className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-5 py-2 rounded-lg font-bold text-xs transition flex items-center gap-1.5 shadow-xs cursor-pointer ml-auto"
              >
                <Plus className="w-4 h-4" />
                <span>{creatingTrans ? 'Guardando...' : 'Registrar Transportista'}</span>
              </button>
            </div>
          </form>

          {/* Listado de Transportistas Ajenos */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {transportistas.map((t) => (
              <div 
                key={t.id} 
                className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 shadow-2xs hover:border-indigo-200 dark:hover:border-indigo-900 transition"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-[10px] px-2 py-0.5 rounded-md font-bold uppercase tracking-wider bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                      Transportista Ajeno
                    </span>
                    <h4 className="font-bold text-xs text-slate-900 dark:text-white mt-1">
                      {t.nombre_empresa}
                    </h4>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 block">
                      {t.contacto_responsable || 'Responsable de Flota'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleAbrirEditarTransportista(t)}
                      className="p-1.5 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 rounded-lg hover:bg-indigo-50 dark:hover:bg-indigo-950 transition cursor-pointer"
                      title="Editar transportista ajeno"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEliminarTransportista(t.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950 transition cursor-pointer"
                      title="Eliminar transportista ajeno"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Móvil / Flota:</span>
                    <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300">
                      {t.telefono_flota || t.telefono_central}
                    </span>
                  </div>
                  {t.telefono_central && t.telefono_central !== t.telefono_flota && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Centralita:</span>
                      <span className="font-mono text-slate-600 dark:text-slate-300">
                        {t.telefono_central}
                      </span>
                    </div>
                  )}
                  {t.horario && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Horario:</span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        {t.horario}
                      </span>
                    </div>
                  )}
                  {t.alias_coincidencia && t.alias_coincidencia.length > 0 && (
                    <div className="pt-0.5">
                      <span className="text-[10px] text-slate-400 block mb-0.5">Alias de detección:</span>
                      <div className="flex flex-wrap gap-1">
                        {t.alias_coincidencia.slice(0, 3).map((al, idx) => (
                          <span key={idx} className="text-[9px] font-mono px-1 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                            {al}
                          </span>
                        ))}
                        {t.alias_coincidencia.length > 3 && (
                          <span className="text-[9px] text-slate-400">+{t.alias_coincidencia.length - 3}</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Acciones Rápidas */}
                <div className="flex items-center gap-1.5 pt-1.5">
                  <a
                    href={`tel:${t.telefono_flota || t.telefono_central}`}
                    className="flex-1 text-center py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold transition flex items-center justify-center gap-1"
                  >
                    <Phone className="w-3 h-3 text-indigo-500" />
                    <span>Llamar</span>
                  </a>
                  <a
                    href={`https://wa.me/34${(t.telefono_flota || t.telefono_central || '').replace(/\D/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 text-center py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold transition flex items-center justify-center gap-1"
                  >
                    <Sparkles className="w-3 h-3 text-emerald-500" />
                    <span>WhatsApp</span>
                  </a>
                </div>
              </div>
            ))}
          </div>

          {/* Modal para Editar Transportista Ajeno */}
          {modalEditTransOpen && editingTrans && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-in fade-in">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden text-xs">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                      <Edit3 className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-sm font-black text-slate-900 dark:text-white">
                        Editar Transportista Ajeno
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        {editingTrans.nombre_empresa}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalEditTransOpen(false)}
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-white p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <form onSubmit={handleGuardarEdicionTransportista} className="p-5 space-y-3">
                  {msgEditTrans && (
                    <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                      {msgEditTrans}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Nombre de la Empresa</label>
                      <input
                        type="text"
                        value={editingTrans.nombre_empresa}
                        onChange={(e) => setEditingTrans(prev => ({ ...prev, nombre_empresa: e.target.value }))}
                        required
                        className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white font-medium"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Alias / Coincidencias (separados por coma)</label>
                      <input
                        type="text"
                        value={editingTrans.alias_coincidencia}
                        onChange={(e) => setEditingTrans(prev => ({ ...prev, alias_coincidencia: e.target.value }))}
                        className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg font-mono text-[11px]"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Teléfono Central / Fijo</label>
                        <input
                          type="text"
                          value={editingTrans.telefono_central}
                          onChange={(e) => setEditingTrans(prev => ({ ...prev, telefono_central: e.target.value }))}
                          required
                          className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Móvil Flota / WhatsApp</label>
                        <input
                          type="text"
                          value={editingTrans.telefono_flota}
                          onChange={(e) => setEditingTrans(prev => ({ ...prev, telefono_flota: e.target.value }))}
                          className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Responsable / Contacto</label>
                        <input
                          type="text"
                          value={editingTrans.contacto_responsable}
                          onChange={(e) => setEditingTrans(prev => ({ ...prev, contacto_responsable: e.target.value }))}
                          className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Horario de Guardia</label>
                        <input
                          type="text"
                          value={editingTrans.horario}
                          onChange={(e) => setEditingTrans(prev => ({ ...prev, horario: e.target.value }))}
                          className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Observaciones Operativas</label>
                      <input
                        type="text"
                        value={editingTrans.observaciones}
                        onChange={(e) => setEditingTrans(prev => ({ ...prev, observaciones: e.target.value }))}
                        placeholder="Detalles sobre rutas, disponibilidad o vehículos"
                        className="w-full p-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setModalEditTransOpen(false)}
                      className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingEditTrans}
                      className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                    >
                      {savingEditTrans ? 'Guardando...' : 'Guardar Cambios'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>

        {/* ── 3. GESTIÓN DE USUARIOS Y ROLES ── */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-500" />
              <span>Control de Usuarios y Accesos</span>
            </h3>
            <button 
              onClick={fetchUsuarios} 
              className="text-slate-400 hover:text-slate-600 text-xs flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingUsuarios ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Formulario Crear Usuario */}
          <form onSubmit={handleCrearUsuario} className="p-3 bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 rounded-xl space-y-2">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Registrar Nuevo Usuario (Exclusivo @orderflow.demo)</span>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <input 
                type="email"
                placeholder="usuario@orderflow.demo"
                pattern="^[a-zA-Z0-9._%+\-]+@[oO][nN][tT][iI][mM][eE]\.[eE][sS]$"
                title="El correo debe pertenecer al dominio corporativo @orderflow.demo"
                value={nuevoEmail}
                onChange={(e) => setNuevoEmail(e.target.value)}
                required
                className="p-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
              />
              <input 
                type="text"
                placeholder="Nombre Completo"
                value={nuevoNombre}
                onChange={(e) => setNuevoNombre(e.target.value)}
                required
                className="p-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
              />
              <select 
                value={nuevoRol}
                onChange={(e) => setNuevoRol(e.target.value)}
                className="p-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-800 dark:text-slate-200"
              >
                <option value="operador">Operador</option>
                <option value="administrator">Administrador</option>
              </select>
            </div>
            <div className="flex items-center justify-between pt-1">
              {msgUser && <span className="text-[11px] font-semibold">{msgUser}</span>}
              <button
                type="submit"
                disabled={creatingUser}
                className="ml-auto bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Agregar Usuario</span>
              </button>
            </div>
          </form>

          {/* Listado de Usuarios */}
          <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
            {usuarios.length === 0 ? (
              <p className="text-center text-xs text-slate-400 py-6">No hay usuarios registrados.</p>
            ) : (
              usuarios.map(u => (
                <div 
                  key={u.id}
                  className="p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40 transition"
                >
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>{u.nombre}</span>
                      <span className={`text-[9px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider font-mono ${
                        u.rol === 'administrator' 
                          ? 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300 border border-purple-200 dark:border-purple-800' 
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}>
                        {u.rol === 'administrator' ? '👑 Administrador' : '👤 Operador'}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">{u.email}</div>
                  </div>

                  {/* Toggle Activo / Deshabilitado */}
                  <div className="flex items-center gap-2">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      u.activo 
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800' 
                        : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                    }`}>
                      {u.activo ? '● Activo' : '○ Deshabilitado'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleToggleActivo(u.id, u.activo)}
                      className={`p-1 rounded-lg transition cursor-pointer ${u.activo ? 'text-emerald-600 hover:text-emerald-700' : 'text-rose-600 hover:text-rose-700'}`}
                      title={u.activo ? "Deshabilitar usuario" : "Habilitar usuario"}
                    >
                      {u.activo ? <ToggleRight className="w-6 h-6" /> : <ToggleLeft className="w-6 h-6" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleReenviarInvitacion(u.id, u.email)}
                      className="p-1 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition cursor-pointer"
                      title={`Enviar correo para definir / restablecer contraseña a ${u.email}`}
                    >
                      <Mail className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopiarEnlace(u.id, u.email)}
                      className="p-1 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition cursor-pointer"
                      title={`Copiar enlace directo de activación/restablecimiento para ${u.email}`}
                    >
                      <LinkIcon className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleAbrirModalPwd(u)}
                      className="p-1 rounded-lg text-amber-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/50 transition cursor-pointer ml-0.5"
                      title={`Asignar o cambiar contraseña directamente a ${u.email} (Sin depender de correos ni links)`}
                    >
                      <Key className="w-4 h-4" />
                    </button>

                    {u.email?.toLowerCase() !== 'admin@orderflow.demo' && (
                      <button
                        type="button"
                        onClick={() => handleEliminarUsuario(u.id, u.email)}
                        className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer ml-1"
                        title={`Eliminar usuario ${u.email}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ── 3. ADAPTACIÓN DE DATOS DE CLIENTE_B & CLIENTE_A ── */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-3">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
          <Layers className="w-4 h-4 text-amber-500" />
          <span>Matriz de Adaptación Multi-Cliente (CLIENTE_A & CLIENTE_B)</span>
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Normalización de esquemas para evitar dependencia exclusiva de una sola estructura de datos.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <span className="font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-500"></span>
              Estructura CLIENTE_A (29 Columnas Estándar)
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Integrado con Event Management, comentarios de transporte interno, canal de gestión, fórmulas de WhatsApp y alertas de demora.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <span className="font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500"></span>
              Estructura CLIENTE_B (17 Columnas Estándar)
            </span>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Mapeo polimórfico de Pedido CLIENTE_B (#3831...), fechas con formato serial Excel, colaboradores ajenos y teléfonos de chofer.
            </p>
          </div>
        </div>
      </div>

      {/* Modal para Definir Contraseña Directamente (Sin depender de links de Outlook) */}
      {modalPwdOpen && targetUserPwd && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                  <Key className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    Asignar Contraseña Directa
                  </h4>
                  <span className="text-[11px] text-slate-400 font-mono">
                    {targetUserPwd.email}
                  </span>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setModalPwdOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Asigna una contraseña de acceso directo para el usuario. Esta opción <strong>omite los correos y no caduca</strong>, evitando que los filtros de seguridad de Outlook/Teams quemen el enlace de activación.
            </p>

            <form onSubmit={handleGuardarPasswordDirecto} className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Nueva Contraseña</label>
                  {defaultInitPwd && (
                    <button
                      type="button"
                      onClick={() => setNewPasswordVal(defaultInitPwd)}
                      className="text-[10px] text-indigo-500 hover:text-indigo-600 font-semibold cursor-pointer"
                    >
                      Usar contraseña por defecto
                    </button>
                  )}
                </div>
                <input 
                  type="text" 
                  value={newPasswordVal}
                  onChange={(e) => setNewPasswordVal(e.target.value)}
                  required
                  placeholder="Mínimo 6 caracteres"
                  className="w-full p-2.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl font-mono text-slate-800 dark:text-slate-200 focus:ring-2 focus:ring-amber-500 outline-none"
                />
              </div>

              {pwdMsg && (
                <div className={`p-2.5 rounded-xl text-xs font-semibold ${
                  pwdMsg.startsWith('✅') 
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800' 
                    : 'bg-rose-50 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200 border border-rose-200 dark:border-rose-800'
                }`}>
                  {pwdMsg}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalPwdOpen(false)}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingPwd}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-slate-950 transition flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50"
                >
                  {savingPwd ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <>
                      <Key className="w-3.5 h-3.5" />
                      <span>Guardar y Confirmar Usuario</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ModalLiberarSeguimientos
        isOpen={modalLiberarTodosOpen}
        onClose={() => setModalLiberarTodosOpen(false)}
        totalEnSeguimiento={totalEnSeguimiento}
        session={session}
        role={role}
        onSuccess={() => {
          if (onRefresh) onRefresh();
        }}
      />
    </div>
  );
}
