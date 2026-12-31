// ==============================================================================
// DETECCIÓN ROBUSTA DE CARGA DE PEDIDO
// ==============================================================================

export function haCargadoPedido(pedido) {
  if (!pedido) return false;

  // 1. Confirmación explícita TOP o registro de hora
  if (pedido.carga_confirmada_top === true) return true;
  if (Boolean(pedido.hora_cargue)) return true;
  if (pedido.haRecogido === true) return true;

  // 2. Albarán o comprobante
  const estAlbaran = (pedido.estado_albaran || '').toLowerCase();
  if (pedido.tiene_albaran || pedido.albaran_documento_url || pedido.foto_albaran || ['validado', 'aprobado', 'recibido'].includes(estAlbaran)) {
    return true;
  }

  // 3. Estado de pedido
  const ep = (pedido.estado_pedido || '').toLowerCase().trim();
  const estadosCargado = ['recogido', 'en tránsito', 'en transito', 'en destino', 'descargando', 'descargado', 'fin de descarga', 'finalizado'];
  if (estadosCargado.some(st => ep.includes(st))) return true;

  // 4. Estado de transporte
  const et = (pedido.estado_transporte || '').toLowerCase().trim();
  if (['en ruta', 'en transito', 'en tránsito', 'llegando', 'en destino', 'descargando', 'completado', 'finalizado'].some(st => et.includes(st))) {
    return true;
  }

  // 5. Estado general de gestión
  const eg = (pedido.estado || '').toLowerCase().trim();
  if (['cargado', 'recogido', 'en ruta', 'en transito', 'en tránsito', 'finalizado', 'cerrado'].some(st => eg.includes(st))) {
    return true;
  }

  // 6. TMS Event Management
  const em = (pedido.estado_event_management || '').toLowerCase().trim();
  const hitosCarga = ['fin de carga', 'salida del lugar de carga', 'salida de carga', 'en transito', 'en tránsito', 'llegada al lugar de descarga', 'descargando', 'descargado', 'finalizado'];
  if (hitosCarga.some(st => em.includes(st))) return true;

  // 7. Observaciones del pedido
  const obs = ((pedido.observaciones || '') + ' ' + (pedido.comentario_transporte_interno || '')).toLowerCase();
  if (obs.includes('pedido cargado') || obs.includes('cargado, en tránsito') || obs.includes('cargado y en ruta') || obs.includes('salida de carga')) {
    return true;
  }

  return false;
}
