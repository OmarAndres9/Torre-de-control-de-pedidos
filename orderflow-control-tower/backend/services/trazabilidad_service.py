# ==============================================================================
# SERVICIO DE TRAZABILIDAD AUTOMÁTICA DE COMUNICACIONES (WHATSAPP / TELEFONIA_IP)
# Registra automáticamente cada mensaje enviado o llamada realizada con siglas y hora
# ==============================================================================

import re
from typing import Optional, Dict, Any, List

from backend import config
from backend.events import broadcast_chat_event
from backend.facades.buscador_facade import BuscadorPedidosFacade
from backend.http_client import get_http_client
from backend.repositories.chat_repo import (
    ahora_operativa_madrid,
    normalizar_siglas_py,
    normalizar_telefono_chat,
)
from backend.repositories.pedido_repo import PedidoRepository

_pedido_repo = PedidoRepository()
_facade = BuscadorPedidosFacade()


def _es_pedido_cerrado(ped: Optional[Dict[str, Any]]) -> bool:
    if not ped:
        return False
    est = str(ped.get("estado") or "").lower()
    est_ped = str(ped.get("estado_pedido") or "").lower()
    return (
        bool(ped.get("tiene_albaran"))
        or "finaliz" in est
        or "cerrad" in est
        or "finaliz" in est_ped
        or "cerrad" in est_ped
    )


def construir_texto_trazabilidad(siglas: Optional[str], canal: str = "WHATSAPP") -> Dict[str, str]:
    ahora = ahora_operativa_madrid()
    hora_actual = ahora.strftime("%H:%M")
    fecha_tp = f"{ahora.day:02d}/{ahora.month:02d}/{ahora.year}"
    hora_tp = f"{ahora.hour}:{ahora.minute:02d}"
    siglas_limpias = normalizar_siglas_py(siglas, "OP")
    canal_up = str(canal or "WHATSAPP").strip().upper()

    if canal_up == "TELEFONIA_IP":
        traza = f"LLAMADA REALIZADA A LAS {hora_actual} POR {siglas_limpias} VIA TELEFONIA_IP"
    else:
        traza = f"MENSAJE ENVIADO A LAS {hora_actual} POR {siglas_limpias} VIA WHATSAPP"

    linea_obs = f"{traza} / {siglas_limpias} ; {fecha_tp} ; {hora_tp}"
    return {
        "traza": traza,
        "linea_obs": linea_obs,
        "siglas": siglas_limpias,
        "hora": hora_actual,
    }


async def registrar_trazabilidad_automatica_comunicacion(
    pedido_id: Optional[str],
    telefono: Optional[str],
    siglas: Optional[str],
    usuario_email: Optional[str] = None,
    canal: str = "WHATSAPP",
    texto_enviado: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Registra automáticamente en el pedido e historial la trazabilidad compacta:
    - WHATSAPP: 'MENSAJE ENVIADO A LAS HH:MM POR <SIGLAS> VIA WHATSAPP'
    - TELEFONIA_IP:  'LLAMADA REALIZADA A LAS HH:MM POR <SIGLAS> VIA TELEFONIA_IP'
    """
    info_traza = construir_texto_trazabilidad(siglas=siglas, canal=canal)
    traza = info_traza["traza"]
    linea_obs = info_traza["linea_obs"]
    siglas_limpias = info_traza["siglas"]
    hora_actual = info_traza["hora"]
    clean_phone = normalizar_telefono_chat(telefono)
    gestor_email = str(usuario_email or "gestor@orderflow.demo").strip()

    # No buscar ni vincular pedidos por JID de grupo WhatsApp (@g.us)
    if clean_phone.lower().endswith("@g.us") and not (pedido_id and str(pedido_id).strip()):
        return {**info_traza, "pedido": None, "updated": False}

    ped: Optional[Dict[str, Any]] = None
    if pedido_id and str(pedido_id).strip():
        ped = await _pedido_repo.get_by_pedido(str(pedido_id).strip())

    if not ped and clean_phone and not clean_phone.lower().endswith("@g.us"):
        short_phone = clean_phone[-9:] if len(clean_phone) >= 9 else clean_phone
        candidatos = await _pedido_repo.search_pedidos(short_phone, limit=10)
        activos = [p for p in candidatos if not _es_pedido_cerrado(p)]
        if activos:
            ped = activos[0]
        elif candidatos:
            ped = candidatos[0]

    if not ped:
        return {**info_traza, "pedido": None, "updated": False}

    ped_num = str(ped.get("pedido") or "").strip()
    if not ped_num:
        return {**info_traza, "pedido": None, "updated": False}

    actual_conteo = int(ped.get("conteo") or 0) + 1
    es_cerrado = _es_pedido_cerrado(ped)
    nuevo_estado = ped.get("estado") if es_cerrado else "En seguimiento"

    obs_actual = str(ped.get("observaciones") or "").strip()
    if obs_actual:
        if linea_obs not in obs_actual:
            nuevas_obs = f"{obs_actual} {linea_obs}".strip()
        else:
            nuevas_obs = obs_actual
    else:
        nuevas_obs = linea_obs

    canal_up = str(canal or "WHATSAPP").strip().upper()
    canal_excel = "Outbound" if canal_up == "TELEFONIA_IP" else "WhatsApp"
    now_m = ahora_operativa_madrid()
    fecha_hoy_iso = now_m.strftime("%Y-%m-%d")
    fecha_hoy_es = now_m.strftime("%d/%m/%Y")
    comentario_final_traza = f"{traza} / {siglas_limpias} ; {fecha_hoy_es} ; {hora_actual}"
    # IMPORTANTE: NO sobrescribir 'estado_event_management' (dato oficial de TMS
    # usado por el Piloto IA y el evaluador de contraste para detectar hitos de carga/descarga).
    update_payload = {
        "conteo": actual_conteo,
        "estado": nuevo_estado,
        "gestor": ped.get("gestor") or gestor_email,
        "responsable": ped.get("responsable") or gestor_email,
        "comentario": traza,
        "comentario_final": comentario_final_traza,
        "hora_comentario": hora_actual,
        "fecha_gestion": fecha_hoy_iso,
        "observaciones": nuevas_obs,
        "canal_gestion": canal_excel,
    }

    updated_record = await _pedido_repo.update_pedido(ped_num, update_payload)

    try:
        tipo_evento = "LLAMADA_REGISTRADA" if canal_up == "TELEFONIA_IP" else "WHATSAPP_ENVIADO"
        await _facade.registrar_evento(
            pedido=ped_num,
            tipo_evento=tipo_evento,
            detalle=traza,
            usuario_email=gestor_email,
            gestor=siglas_limpias,
            accion_realizada=canal_up,
            meta={
                "siglas": siglas_limpias,
                "canal": canal_up,
                "hora": hora_actual,
                "phone": clean_phone,
                "nuevo_conteo": actual_conteo,
                "texto_enviado": (texto_enviado or "")[:300] if texto_enviado else None,
            },
        )
    except Exception as e_log:
        print(f"[Trazabilidad] Error registrando historial para #{ped_num}: {e_log}")

    if updated_record:
        await broadcast_chat_event("pedido_updated", {"pedido": ped_num, **updated_record})
        try:
            from backend.services.excel_reverse_sync_service import programar_sync_inversa_pedido
            programar_sync_inversa_pedido(
                {**updated_record, "gestor": siglas_limpias or updated_record.get("gestor") or gestor_email},
                canal_hint=canal_excel,
            )
        except Exception as e_sync:
            print(f"[Trazabilidad] Advertencia programando sync inversa para #{ped_num}: {e_sync}")

    return {
        **info_traza,
        "pedido": ped_num,
        "nuevo_conteo": actual_conteo,
        "updated": bool(updated_record),
        "updated_record": updated_record,
    }


def anexar_linea_observacion(obs_actual: Optional[str], nueva_linea: Optional[str]) -> str:
    """Anexa una línea de trazabilidad a `observaciones` preservando el historial previo sin duplicar."""
    prev = str(obs_actual or "").strip()
    linea = str(nueva_linea or "").strip()
    if not linea:
        return prev
    if not prev:
        return linea
    if linea in prev:
        return prev
    return f"{prev} {linea}".strip()


def redactar_observacion_ia_desde_whatsapp(
    texto_chofer: Optional[str],
    new_status: Optional[str] = None,
    update_dict: Optional[Dict[str, Any]] = None,
    albaran_url: Optional[str] = None,
    is_incidencia: bool = False,
    is_rechazo: bool = False,
    is_escalado_humano: bool = False,
    delay_mins: Optional[int] = None,
    campo_modificado: Optional[str] = None,
    valor_nuevo: Optional[str] = None,
    pedido_dict: Optional[Dict[str, Any]] = None,
    siglas: str = "IA",
) -> Optional[str]:
    """
    Genera una línea limpia de trazabilidad lista para TMS a partir de lo que
    reportó el conductor por WhatsApp: '<Texto operativo> / IA ; DD/MM/YYYY ; H:MM'.
    Retorna None si el mensaje es charla trivial sin valor operativo.
    """
    upd = update_dict or {}
    ped = pedido_dict or {}
    raw = str(texto_chofer or "").strip()
    raw_limpio = re.sub(r"\s+", " ", raw).strip()
    lower = raw_limpio.lower()

    ahora = ahora_operativa_madrid()
    fecha_tp = f"{ahora.day:02d}/{ahora.month:02d}/{ahora.year}"
    hora_tp = f"{ahora.hour}:{ahora.minute:02d}"
    sig = normalizar_siglas_py(siglas, "IA")

    orig = str(ped.get("cargador") or ped.get("lugar_origen") or "").strip()
    dest = str(ped.get("nombre_destino") or ped.get("lugar_destino") or "").strip()
    est_ped = str(upd.get("estado_pedido") or "").lower()
    est_em = str(upd.get("estado_event_management") or "").lower()

    resumen: Optional[str] = None

    if albaran_url:
        resumen = "Albaran recibido via WhatsApp. Pendiente de revision"
    elif is_rechazo:
        resumen = "ALERTA: Conductor informa via WhatsApp que este viaje no le corresponde"
    elif campo_modificado and valor_nuevo:
        label_campo = {
            "matricula": "matricula tractora",
            "remolque": "remolque",
            "telefono": "telefono de contacto",
        }.get(str(campo_modificado).lower(), str(campo_modificado))
        resumen = f"Conductor actualiza {label_campo} a {valor_nuevo} via WhatsApp"
    elif is_incidencia or new_status == "Incidencia en carga":
        motivo = re.sub(r"^4[\s.:\-]+", "", raw_limpio, flags=re.IGNORECASE).strip()
        eta = str(upd.get("eta_estimada") or "").strip()
        extra_eta = f" (Nuevo ETA: {eta})" if eta else (f" (Demora: {delay_mins} min)" if delay_mins else "")
        if motivo and motivo.lower() not in ("4", "retraso", "incidencia", "demora"):
            resumen = f"Incidencia/retraso reportado por conductor via WhatsApp: {motivo[:140]}{extra_eta}"
        else:
            resumen = f"Conductor reporta retraso/incidencia via WhatsApp{extra_eta}. Seguimiento"
    elif new_status == "Finalizado" or est_ped == "descargado" or "fin de descarga" in est_em:
        resumen = "Conductor confirma descarga finalizada via WhatsApp. Pedido descargado, reclamar albaran"
    elif est_ped == "en destino" or "llegada al lugar de descarga" in est_em:
        dest_txt = f" ({dest})" if dest else ""
        resumen = f"Conductor informa llegada a lugar de descarga / descargando{dest_txt} via WhatsApp. Seguimiento"
    elif new_status == "Pedido cargado":
        orig_txt = f" en {orig}" if orig else ""
        resumen = f"Conductor informa que esta cargado{orig_txt}, en transito a destino (WhatsApp). Seguimiento"
    elif new_status == "Seguimiento 2":
        dest_txt = f" hacia {dest}" if dest else ""
        resumen = f"Conductor confirma en ruta{dest_txt} via WhatsApp. Seguimiento"
    elif new_status == "Confirmado":
        resumen = "Conductor confirma asignacion del viaje via WhatsApp. Seguimiento"
    elif is_escalado_humano:
        resumen = f"Conductor solicita atencion de gestor por WhatsApp: {raw_limpio[:120]}"
    elif "en hora" in lower or "sin retraso" in lower or "sin novedad" in lower or lower in ("llego", "si llego", "sí llego", "a tiempo", "puntual", "de sobra") or "llego a tiempo" in lower or "llego bien" in lower:
        resumen = "Conductor confirma por WhatsApp que llega a tiempo y sin novedad. Seguimiento"
    elif upd.get("comentario_final"):
        resumen = f"Conductor reporta via WhatsApp: {str(upd.get('comentario_final'))[:150]}"
    else:
        # Mensaje libre del chofer: registrar si tiene contenido informativo real (evitar 'hola', 'ok', 'queeee', '???')
        triviales = {
            "hola", "buenas", "buenos dias", "buenas tardes", "ok", "vale", "si", "sí",
            "no", "gracias", "menu", "menú", "ayuda", "que", "quee", "queeee", "???",
        }
        norm_cmp = re.sub(r"[¿?¡!.,;:]+", "", lower).strip()
        if len(norm_cmp) >= 6 and norm_cmp not in triviales and not norm_cmp.startswith("no entend"):
            resumen = f"Conductor informa via WhatsApp: {raw_limpio[:150]}. Seguimiento"

    if not resumen:
        return None

    return f"{resumen} / {sig} ; {fecha_tp} ; {hora_tp}"


async def sugerir_observacion_ia_por_chat(
    pedido: Dict[str, Any],
    mensajes: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Lee los últimos mensajes de WhatsApp del pedido y redacta una observación operativa
    corta y profesional lista para pegar en TMS (usa Azure OpenAI si está en .env
    o motor local inteligente si no).
    """
    ped_num = str(pedido.get("pedido") or "").strip()
    orig = str(pedido.get("cargador") or pedido.get("lugar_origen") or "origen").strip()
    dest = str(pedido.get("nombre_destino") or pedido.get("lugar_destino") or "destino").strip()
    estado_act = str(pedido.get("estado") or "En seguimiento").strip()

    ultimos = [m for m in (mensajes or []) if str(m.get("texto") or "").strip()][-15:]
    if not ultimos:
        return {
            "sugerencia": f"Seguimiento del viaje #{ped_num} ({estado_act}). Pendiente contacto por WhatsApp con conductor.",
            "mensajes_analizados": 0,
            "motor_ia": "piloto_local",
        }

    # 1. Si Azure OpenAI está configurado, generar resumen profesional directo desde la conversación
    if config.AZURE_OPENAI_ENDPOINT and config.AZURE_OPENAI_API_KEY and config.AZURE_OPENAI_DEPLOYMENT:
        try:
            lineas_chat = []
            for m in ultimos[-10:]:
                rol = "Conductor" if m.get("direccion") == "entrada" else "Trafico"
                txt_m = re.sub(r"\s+", " ", str(m.get("texto") or "")).strip()[:200]
                lineas_chat.append(f"{rol}: {txt_m}")
            bloque_chat = "\n".join(lineas_chat)
            sys_prompt = (
                "Eres un coordinador senior de trafico FTL de OrderFlow (CLIENTE_A/CLIENTE_B). "
                "Redacta UNA sola linea de observacion operativa en espanol profesional, sin emojis ni fechas/siglas al final, "
                "lista para pegar en TMS (maximo 170 caracteres), resumiendo lo hablado por WhatsApp con el conductor. "
                "Ejemplos del estilo: 'Conductor informa que esta cargado, en transito a destino. Seguimiento' o "
                "'Seguimiento de descarga enviado por WhatsApp, sin respuesta del conductor.'."
            )
            usr_prompt = f"Pedido #{ped_num} ({orig} -> {dest}), estado actual: {estado_act}.\nChat WhatsApp:\n{bloque_chat}"
            api_ver = config.AZURE_OPENAI_API_VERSION or "2024-02-15-preview"
            url = (
                f"{config.AZURE_OPENAI_ENDPOINT.rstrip('/')}/openai/deployments/"
                f"{config.AZURE_OPENAI_DEPLOYMENT}/chat/completions?api-version={api_ver}"
            )
            client = get_http_client()
            res = await client.post(
                url,
                headers={"api-key": config.AZURE_OPENAI_API_KEY, "Content-Type": "application/json"},
                json={
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": usr_prompt},
                    ],
                    "max_tokens": 90,
                    "temperature": 0.15,
                },
                timeout=4.0,
            )
            if res.status_code == 200:
                txt_ai = (
                    res.json().get("choices", [{}])[0].get("message", {}).get("content", "").strip().strip('"').strip("'")
                )
                if txt_ai:
                    return {
                        "sugerencia": txt_ai[:220],
                        "mensajes_analizados": len(ultimos),
                        "motor_ia": "azure_openai",
                    }
        except Exception as e:
            print(f"[TrazabilidadIA Azure] Fallback a motor local: {e}")

    # 2. Motor local inteligente basado en los mensajes reales del chat
    entradas_chofer = [m for m in ultimos if m.get("direccion") == "entrada"]
    salidas_trafico = [m for m in ultimos if m.get("direccion") != "entrada"]
    ultimo_msg = ultimos[-1]

    if not entradas_chofer and salidas_trafico:
        ultimo_out = re.sub(r"\s+", " ", str(salidas_trafico[-1].get("texto") or "")).lower()
        if "descarg" in ultimo_out or "cerr" in ultimo_out or "albar" in ultimo_out:
            sug = "Seguimiento de descarga enviado por WhatsApp, conductor sin respuesta. Pendiente de seguimiento"
        elif "carg" in ultimo_out:
            sug = "Seguimiento de carga enviado por WhatsApp, conductor sin respuesta. Pendiente de seguimiento"
        else:
            sug = "Conductor no contesta, mensaje enviado por WhatsApp. Pendiente de respuesta"
        return {"sugerencia": sug, "mensajes_analizados": len(ultimos), "motor_ia": "piloto_local"}

    # Analizar los últimos mensajes del chofer (del más reciente hacia atrás)
    joined_in = " | ".join(
        re.sub(r"\s+", " ", str(m.get("texto") or "")).strip()
        for m in entradas_chofer[-3:]
    )
    low = joined_in.lower()
    ultimo_in_txt = re.sub(r"\s+", " ", str(entradas_chofer[-1].get("texto") or "")).strip()

    if any(k in low for k in ("albaran", "albarán", "foto / albar", "/albaranes/")):
        sug = "Conductor envia albaran por WhatsApp. Pedido cerrado"
    elif any(k in low for k in ("ya descarg", "descarga finaliz", "camion vacio", "camión vacío", "todo entregado")):
        sug = f"Conductor confirma por WhatsApp que ya descargo en {dest}. Pedido descargado, reclamar albaran"
    elif any(k in low for k in ("descargando", "en muelle", "en destino", "llegue", "llegué", "esperando muelle")):
        sug = f"Conductor informa por WhatsApp que esta en lugar de descarga ({dest}). Seguimiento"
    elif any(k in low for k in ("retras", "demora", "atasco", "averia", "avería", "incidencia", "pinchazo", "parado")):
        sug = f"Conductor reporta demora/incidencia por WhatsApp: {ultimo_in_txt[:130]}. Seguimiento"
    elif any(k in low for k in ("ya carg", "cargado", "cargue", "cargué", "terminado de cargar")):
        sug = f"Conductor confirma por WhatsApp que ya cargo en {orig}, en transito a destino. Seguimiento"
    elif any(k in low for k in ("cargando", "en planta")):
        sug = f"Conductor informa por WhatsApp que esta cargando en {orig}. Seguimiento"
    elif any(k in low for k in ("en ruta", "en camino", "saliendo", "ya sali", "ya salí")):
        sug = f"Conductor informa por WhatsApp que va en ruta hacia {dest}. Seguimiento"
    elif any(k in low for k in ("en hora", "sin retraso", "todo bien")):
        sug = "Conductor confirma por WhatsApp que va en hora y sin novedad. Seguimiento"
    elif ultimo_msg.get("direccion") != "entrada":
        sug = f"Ultimo aviso del conductor por WhatsApp: {ultimo_in_txt[:110]}. Seguimiento actualizado"
    else:
        sug = f"Conductor informa por WhatsApp: {ultimo_in_txt[:140]}. Seguimiento"

    return {
        "sugerencia": sug,
        "mensajes_analizados": len(ultimos),
        "motor_ia": "piloto_local",
    }

