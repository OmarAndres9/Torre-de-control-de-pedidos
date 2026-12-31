/**
 * Clasificación operativa única (single source of truth) para particionar pedidos
 * sin doble conteo entre Pedidos del Día, Seguimiento Activo y Finalizados, y para
 * evaluar incidencias reales sin falsos positivos por 'CERRADO' ni viajes finalizados.
 */

const ALERTAS_NO_INCIDENCIA = new Set([
  '',
  'CERRADO',
  'OK',
  'NINGUNA',
  'SIN ALERTA',
  'NONE',
  'NULL',
  '-',
]);

export function esPedidoCerradoOFinalizado(p) {
  if (!p) return false;
  const est = (p.estado || '').toLowerCase();
  const estEM = (p.estado_event_management || '').toLowerCase();
  const estPed = (p.estado_pedido || '').toLowerCase();
  const estGest = (p.estado_pedido_gestion || '').toLowerCase();
  const estTte = (p.estado_transporte || '').toLowerCase();
  const estAlb = (p.estado_albaran || '').toLowerCase().trim();

  // 1. Albarán aprobado/validado cierra el viaje
  if (['aprobado', 'validado'].includes(estAlb)) return true;

  // 2. Un albarán rechazado ('Requiere nueva foto' / 'Rechazado') mantiene el viaje abierto
  //    incluso si había un estado_pedido_gestion heredado como 'CERRADO' (salvo cierre explícito en estado)
  if (['requiere nueva foto', 'rechazado'].includes(estAlb)) {
    return est.includes('finaliz') || est.includes('cerrad');
  }

  // 3. Cierre explícito por estado operativo o salida de descarga (aunque estado_albaran sea Pendiente o vacío)
  const cerradoPorEstado =
    est.includes('finaliz') || est.includes('cerrad') ||
    estPed.includes('finaliz') || estPed.includes('cerrad') ||
    estGest.includes('cerrad') || estGest.includes('finaliz') || estGest.includes('entregad') ||
    estTte.includes('finaliz') || estTte.includes('completad') ||
    estEM.includes('salida del lugar de descarga') || estEM.includes('finaliz');
  if (cerradoPorEstado) return true;

  // 4. Albarán pendiente de revisión NO cierra el viaje (aunque tenga URL/tiene_albaran)
  if (estAlb === 'recibido') {
    return false;
  }

  // 4. Histórico heredado con albarán cargado y sin estado pendiente/rechazado
  return Boolean(
    p.tiene_albaran ||
    p.albaran_documento_url ||
    p.foto_albaran ||
    p.url_albaran
  );
}

export function tieneSeguimientoActivo(p) {
  if (!p || esPedidoCerradoOFinalizado(p)) return false;
  const tieneResponsable = Boolean(
    p.responsable &&
    p.responsable.trim() !== '' &&
    p.responsable.toLowerCase() !== 'sin asignar'
  );
  const tieneGestor = Boolean(
    p.gestor &&
    p.gestor.trim() !== '' &&
    p.gestor.toLowerCase() !== 'sin asignar'
  );
  const est = (p.estado || '').toLowerCase();
  const estEM = (p.estado_event_management || '').toLowerCase();
  const tieneEstado =
    est.includes('seguimiento') ||
    est.includes('curso') ||
    est.includes('asignado') ||
    estEM.includes('seguimiento') ||
    estEM.includes('gesti');
  return tieneResponsable || tieneGestor || tieneEstado;
}

export function esPedidoSinAsignar(p) {
  if (!p || esPedidoCerradoOFinalizado(p)) return false;
  return !tieneSeguimientoActivo(p);
}

export function esIncidenciaActiva(p) {
  if (!p || esPedidoCerradoOFinalizado(p)) return false;
  const alertaNorm = String(p.alerta || '').trim().toUpperCase();
  const tieneAlertaReal = Boolean(alertaNorm) && !ALERTAS_NO_INCIDENCIA.has(alertaNorm);
  const estLower = (p.estado || '').toLowerCase();
  return (
    p.__status === 'partial_data' ||
    p.alerta2 === true ||
    tieneAlertaReal ||
    estLower.includes('incidencia') ||
    estLower.includes('retraso')
  );
}

/**
 * Resuelve los contadores del menú lateral izquierdo y barra superior compacta
 * reflejando los filtros activos de la pestaña visible sin contaminar las demás.
 */
export function resolverContadoresSidebar({
  activeTab,
  totales = {},
  dashboardFiltrados = null,
  tabFiltrado = null,
} = {}) {
  const base = {
    hoy: typeof totales?.hoy === 'number' ? totales.hoy : 0,
    seguimiento: typeof totales?.seguimiento === 'number' ? totales.seguimiento : 0,
    finalizados: typeof totales?.finalizados === 'number' ? totales.finalizados : 0,
    alertas: typeof totales?.alertas === 'number' ? totales.alertas : 0,
  };
  const filtradoPorTab = {
    hoy: false,
    seguimiento: false,
    finalizados: false,
    alertas: false,
  };

  if (activeTab === 'dashboard' && dashboardFiltrados) {
    const hoy = typeof dashboardFiltrados.hoy === 'number' ? dashboardFiltrados.hoy : base.hoy;
    const seguimiento = typeof dashboardFiltrados.seguimiento === 'number' ? dashboardFiltrados.seguimiento : base.seguimiento;
    const finalizados = typeof dashboardFiltrados.finalizados === 'number' ? dashboardFiltrados.finalizados : base.finalizados;
    const alertas = typeof dashboardFiltrados.alertas === 'number' ? dashboardFiltrados.alertas : base.alertas;
    return {
      hoy,
      seguimiento,
      finalizados,
      alertas,
      filtradoPorTab: {
        hoy: hoy !== base.hoy,
        seguimiento: seguimiento !== base.seguimiento,
        finalizados: finalizados !== base.finalizados,
        alertas: alertas !== base.alertas,
      },
    };
  }

  if (
    (activeTab === 'hoy' || activeTab === 'seguimiento' || activeTab === 'finalizados') &&
    tabFiltrado &&
    tabFiltrado.tab === activeTab &&
    typeof tabFiltrado.count === 'number'
  ) {
    return {
      ...base,
      [activeTab]: tabFiltrado.count,
      filtradoPorTab: {
        ...filtradoPorTab,
        [activeTab]: tabFiltrado.count !== base[activeTab],
      },
    };
  }

  return { ...base, filtradoPorTab };
}
