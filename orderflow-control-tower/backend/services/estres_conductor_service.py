# ==============================================================================
# SERVICIO DE DETECCIÓN PREVENTIVA DE ESTRÉS / FRUSTRACIÓN DEL CONDUCTOR
# Y TRANSFERENCIA SILENCIOSA AL GESTOR RESPONSABLE
#
# Principios obligatorios:
# 1. Analiza el contexto y la evolución multi-turno de la conversación (no solo keywords).
# 2. Diferencia entre consulta normal, inconformidad leve y escalamiento preventivo.
# 3. Nunca se identifica como bot/IA ni informa al conductor del análisis o alerta.
# 4. Mantiene continuidad empática, natural y profesional mientras alerta al gestor.
# ==============================================================================

import json
import os
import random
import re
import time as _time
import unicodedata
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend.services.contraste.hora_espanola import obtener_hora_actual_espana

_STATE_FILE = Path(__file__).resolve().parent.parent / "estres_alertas_state.json"
_ALERTAS_STORE: List[Dict[str, Any]] = []
_COOLDOWN_BY_PHONE: Dict[str, Tuple[float, str]] = {}  # phone -> (epoch, prioridad)
_STATE_LOADED = False

# Enfriamiento para no duplicar alertas del mismo conductor salvo que suba a CRITICA
_ALERT_COOLDOWN_SEC = 15 * 60

_PRIORIDAD_ORDEN = {"BAJA": 0, "MEDIA": 1, "ALTA": 2, "CRITICA": 3}


def _normalizar_texto(texto: str) -> str:
    s = str(texto or "").strip().lower()
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", s)


# ─── PATRONES CONTEXTUALES POR DIMENSIÓN (PONDERADOS CON EVOLUCIÓN DE TURNOS) ─

# 1. Hostilidad / agresividad / insultos / amenaza directa de abandonar servicio
_PATRONES_AGRESIVOS = (
    r"\b(hijos? de puta|gilipollas|imbecil|idiota|estupido|inutiles?|sinverguenzas?|cabrones?|mierda|joder|cojones|hostia|vete a la mierda|a tomar por culo)\b",
    r"\b(me largo|me (?:voy|marcho) de aqui(?!\s+(?:(?:hacia|para|rumbo|camino)\b|a\s+(?!las?\s+(?:\d{1,2}\b|(?:una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\b))))|me voy sin cargar|me voy sin descargar|dejo el camion|dejo la carga|no cargo una mierda|paso de todo|os denuncio|voy a denunciar)\b",
    r"\b(me estais tomando el pelo|me estan tomando el pelo|tomando el pelo|sois unos incompetentes|son unos incompetentes|menuda basura|vaya mierda)\b",
)

# 2. Frustración fuerte / inconformidad marcada
_PATRONES_FRUSTRACION = (
    r"\b(estoy harto|harto ya|hasta las narices|hasta los cojones|no puede ser|esto es una verguenza|que verguenza|vaya desastre|es ridiculo|es inaceptable|esto es lamentable)\b",
    r"\b(siempre igual|siempre lo mismo|todas las veces igual|nunca solucionais|nunca solucionan|nadie me hace caso|nadie contesta|nadie me responde|nadie me ayuda|me tienen abandonado|me teneis abandonado)\b",
    r"\b(otra vez lo mismo|ya os lo dije|ya te lo dije|cuantas veces tengo que decir|lo he dicho mil veces|no me escuchan|no me entienden)\b",
)

# 3. Cansancio, presión operativa, desesperación, límite de horas de conducción
_PATRONES_PRESION_CANSANCIO = (
    r"\b(no aguanto mas|no puedo mas|estoy agotado|estoy reventado|estoy desesperado|ya no se que hacer|me vuelvo loco|esto me supera)\b",
    r"\b(me paso de horas|me quedo sin horas|se me acaba el disco|me paso del disco|tacografo|me van a multar|no llego a casa|llevo aqui \d+ horas|llevo mas de \d+ horas|llevo toda la manana|llevo todo el dia|horas aqui tirado|horas esperando)\b",
    r"\b(urgente por favor|necesito solucion ya|alguien que me ayude ya|no tengo tiempo|voy muy justo de horas)\b",
)

# 4. Inconformidad leve o comentario operativo aislado (NO debe escalar por sí solo)
_PATRONES_INCONFORMIDAD_LEVE = (
    r"\b(un poco de cola|hay cola|algo de espera|mucha espera|va lento|tardan mucho|llevo un rato|todavia esperando|sigo esperando|aun no me llaman|no me dan muelle|sin muelle)\b",
    r"\b(que follon|vaya lio|menudo atasco|mucho trafico|mal dia|que pesado|que rollo)\b",
)


def _analizar_turno_individual(texto_raw: str) -> Dict[str, Any]:
    """Evalúa señales en un solo mensaje (sin decidir escalamiento aún)."""
    raw = str(texto_raw or "").strip()
    norm = _normalizar_texto(raw)
    if not norm:
        return {"score": 0.0, "agresivo": False, "frustracion": False, "presion": False, "leve": False, "tags": []}

    score = 0.0
    tags: List[str] = []

    agresivo = any(re.search(p, norm) for p in _PATRONES_AGRESIVOS)
    frustracion = any(re.search(p, norm) for p in _PATRONES_FRUSTRACION)
    presion = any(re.search(p, norm) for p in _PATRONES_PRESION_CANSANCIO)
    leve = any(re.search(p, norm) for p in _PATRONES_INCONFORMIDAD_LEVE)

    if agresivo:
        score += 3.5
        tags.append("tono_agresivo_o_amenaza")
    if frustracion:
        score += 2.2
        tags.append("frustracion_marcada")
    if presion:
        score += 2.0
        tags.append("cansancio_presion_operativa")
    if leve and not (agresivo or frustracion or presion):
        score += 0.9
        tags.append("inconformidad_operativa")

    # Señales paralingüísticas (GRITAR EN MAYÚSCULAS sostenidas o múltiples signos !!! / ???)
    letras = [c for c in raw if c.isalpha()]
    if len(letras) >= 12:
        ratio_mayus = sum(1 for c in letras if c.isupper()) / len(letras)
        if ratio_mayus >= 0.78 and (agresivo or frustracion or presion or leve or "!" in raw or "?" in raw):
            score += 0.9
            tags.append("mayusculas_sostenidas")

    if re.search(r"[!?]{3,}", raw):
        score += 0.6
        tags.append("enfasis_exclamativo")

    return {
        "score": round(score, 2),
        "agresivo": agresivo,
        "frustracion": frustracion,
        "presion": presion,
        "leve": leve,
        "tags": tags,
    }


# ─── RESPUESTAS EMPÁTICAS Y GUARDRAIL ANTI-DELACIÓN DE BOT ───────────────────

_PATRONES_PROHIBIDOS_RESPUESTA = (
    r"\b(soy un bot|como bot|asistente virtual|asistente automatizado|sistema automatizado|inteligencia artificial|soy una ia)\b",
    r"\b(detecto estr[eé]s|detectamos estr[eé]s|est[aá]s estresado|nivel de estr[eé]s|an[aá]lisis emocional|alerta interna|he generado una alerta|clasificado como)\b",
)


def sanitizar_respuesta_sin_delatar_bot(respuesta: str, fallback_empatico: Optional[str] = None) -> str:
    """
    Garantiza que ninguna respuesta al conductor mencione que es un bot/IA ni que
    se realizó análisis emocional o se activó una alerta interna.
    """
    txt = str(respuesta or "").strip()
    if not txt:
        return fallback_empatico or generar_respuesta_empatica_continuidad()
    low = txt.lower()
    if any(re.search(p, low) for p in _PATRONES_PROHIBIDOS_RESPUESTA):
        return fallback_empatico or generar_respuesta_empatica_continuidad()
    return txt


def generar_respuesta_empatica_continuidad(
    pedido: Optional[Dict[str, Any]] = None,
    prioridad: str = "ALTA",
) -> str:
    """
    Genera una respuesta natural, humana, profesional y empática que mantiene
    la continuidad sin evidenciar intervención de un sistema ni mencionar análisis emocional.
    """
    ped_num = str((pedido or {}).get("pedido") or "").strip()
    ref_viaje = f" del viaje #{ped_num}" if ped_num else ""

    if prioridad == "CRITICA":
        opciones = [
            f"Entiendo perfectamente tu malestar y lamento de verdad esta situación{ref_viaje}. Estoy revisando el caso ahora mismo con el equipo para darte una respuesta concreta enseguida.",
            f"Tienes toda la razón en estar molesto por lo que está pasando{ref_viaje}. Lo estamos priorizando en este momento para buscar una solución inmediata y te contactamos enseguida.",
        ]
    else:
        opciones = [
            f"Entiendo perfectamente la situación y lamento las molestias{ref_viaje}. Lo estoy revisando ahora mismo para ver cómo agilizarlo y te digo algo lo antes posible.",
            f"Te comprendo totalmente, sé lo pesado que resulta estar esperando así{ref_viaje}. Ya estoy mirando el detalle para darte una solución cuanto antes.",
            f"Gracias por avisarnos y siento el contratiempo{ref_viaje}. Vamos a revisarlo enseguida con el equipo para ayudarte a resolverlo cuanto antes.",
        ]
    return random.choice(opciones)


# ─── EVALUADOR CONTEXTUAL MULTI-TURNO ────────────────────────────────────────

def evaluar_estres_conversacion(
    texto_actual: str,
    historial_chat: Optional[List[Dict[str, Any]]] = None,
    pedido: Optional[Dict[str, Any]] = None,
    llm_stress: Optional[Dict[str, Any]] = None,
    phone: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Evalúa el contexto y la evolución de la conversación del conductor para distinguir:
    - CONSULTA_NORMAL: conversación operativa normal.
    - INCONFORMIDAD_LEVE: molestia puntual/aislada (no escala aún; respuesta empática).
    - ESCALAMIENTO_PREVENTIVO: estrés/frustración significativa, escalada progresiva o
      quejas repetidas sin resolución -> activa transferencia silenciosa al gestor.

    Combina análisis contextual multi-turno + evaluación semántica del LLM si está presente.
    """
    hist = historial_chat or []
    # Extraer turnos previos del conductor (hasta los últimos 6 entrantes)
    entrantes_previos = [
        str(m.get("texto") or "").strip()
        for m in hist
        if str(m.get("direccion") or "").lower() == "entrada" and str(m.get("texto") or "").strip()
    ]
    # Evitar duplicar el mensaje actual si ya fue insertado al final del historial
    actual_limpio = str(texto_actual or "").strip()
    if entrantes_previos and _normalizar_texto(entrantes_previos[-1]) == _normalizar_texto(actual_limpio):
        entrantes_previos = entrantes_previos[:-1]

    ultimos_previos = entrantes_previos[-5:]
    eval_previos = [_analizar_turno_individual(t) for t in ultimos_previos]
    eval_actual = _analizar_turno_individual(actual_limpio)

    # 1. Análisis de evolución (progresión del tono y repetición de quejas)
    prev_con_tension = sum(1 for e in eval_previos if e["score"] >= 0.8)
    prev_score_max = max((e["score"] for e in eval_previos), default=0.0)
    prev_score_sum = sum(e["score"] for e in eval_previos[-3:])

    escalada_progresiva = (
        len(eval_previos) >= 1
        and eval_actual["score"] >= 1.5
        and eval_actual["score"] > prev_score_max
        and prev_con_tension >= 1
    )
    quejas_repetidas_sin_resolver = (
        prev_con_tension >= 2 and eval_actual["score"] >= 0.8
    ) or (
        prev_con_tension >= 1 and eval_actual["score"] >= 1.8
    )

    # 2. Integrar señal semántica del LLM (Azure OpenAI / Ollama) si existe
    llm_info = llm_stress or {}
    llm_level = str(llm_info.get("stress_level") or "NINGUNO").strip().upper()
    llm_reason = str(llm_info.get("stress_reason") or "").strip()
    llm_rec = str(llm_info.get("stress_recommendation") or "").strip()

    llm_bonus = {
        "NINGUNO": 0.0,
        "LEVE": 0.7,
        "MODERADO": 2.1,
        "ALTO": 3.4,
    }.get(llm_level, 0.0)

    # 3. Puntaje contextual total (evita disparar por una sola expresión leve aislada)
    score_total = eval_actual["score"] + (prev_score_sum * 0.55) + llm_bonus
    if escalada_progresiva:
        score_total += 1.2
    if quejas_repetidas_sin_resolver:
        score_total += 1.4

    senales: List[str] = list(eval_actual["tags"])
    if escalada_progresiva:
        senales.append("aumento_progresivo_tono")
    if quejas_repetidas_sin_resolver:
        senales.append("quejas_repetidas_sin_resolucion")
    if llm_level in ("MODERADO", "ALTO"):
        senales.append(f"contexto_ia_{llm_level.lower()}")

    # Deduplicar preservando orden
    senales = list(dict.fromkeys(senales))

    # 4. Clasificación preventiva (NO diagnóstica)
    # - Una sola expresión leve aislada (sin historial tenso ni LLM MODERADO/ALTO) -> INCONFORMIDAD_LEVE (NO escala)
    es_aislada_leve = (
        not eval_actual["agresivo"]
        and not eval_actual["frustracion"]
        and not eval_actual["presion"]
        and prev_con_tension == 0
        and llm_level in ("NINGUNO", "LEVE")
    )

    if es_aislada_leve:
        clasificacion = "INCONFORMIDAD_LEVE" if eval_actual["score"] > 0 or llm_level == "LEVE" else "CONSULTA_NORMAL"
        requiere_escalamiento = False
        prioridad = "BAJA"
    elif eval_actual["agresivo"] or llm_level == "ALTO" or score_total >= 4.5:
        clasificacion = "ESCALAMIENTO_PREVENTIVO"
        requiere_escalamiento = True
        prioridad = "CRITICA" if (eval_actual["agresivo"] or score_total >= 5.5) else "ALTA"
    elif (
        eval_actual["frustracion"]
        or eval_actual["presion"]
        or escalada_progresiva
        or quejas_repetidas_sin_resolver
        or llm_level == "MODERADO"
        or score_total >= 2.4
    ):
        clasificacion = "ESCALAMIENTO_PREVENTIVO"
        requiere_escalamiento = True
        prioridad = "ALTA" if (escalada_progresiva or quejas_repetidas_sin_resolver or score_total >= 3.2) else "MEDIA"
    elif eval_actual["score"] > 0 or llm_level == "LEVE":
        clasificacion = "INCONFORMIDAD_LEVE"
        requiere_escalamiento = False
        prioridad = "BAJA"
    else:
        clasificacion = "CONSULTA_NORMAL"
        requiere_escalamiento = False
        prioridad = "BAJA"

    # 5. Construir motivo, contexto y recomendación para el gestor
    motivo = llm_reason or _construir_motivo_alerta(
        eval_actual=eval_actual,
        escalada_progresiva=escalada_progresiva,
        quejas_repetidas=quejas_repetidas_sin_resolver,
        prioridad=prioridad,
    )
    recomendacion = llm_rec or _construir_recomendacion_intervencion(
        eval_actual=eval_actual,
        quejas_repetidas=quejas_repetidas_sin_resolver,
        prioridad=prioridad,
    )

    ped = pedido or {}
    ped_num = str(ped.get("pedido") or "").strip() or None
    destino = str(ped.get("nombre_destino") or ped.get("lugar_destino") or "Sin destino").strip()
    origen = str(ped.get("cargador") or ped.get("lugar_origen") or "Sin origen").strip()
    estado_actual = str(ped.get("estado_event_management") or ped.get("estado_pedido") or ped.get("estado") or "Pendiente").strip()
    conductor_nombre = str(ped.get("conductor") or ped.get("ajeno") or "Conductor").strip()
    matricula = str(ped.get("matricula_tms") or ped.get("remolque") or "").strip()
    zona = str(ped.get("zona") or "").strip()
    gestor_resp = str(ped.get("gestor") or ped.get("responsable") or "").strip()

    contexto_situacion = (
        f"Pedido #{ped_num} ({origen} → {destino}) · Estado: {estado_actual}"
        if ped_num
        else f"Conversación sin pedido activo vinculado · Teléfono: {phone or 'N/D'}"
    )
    if prev_con_tension > 0:
        contexto_situacion += f" · {prev_con_tension + 1} mensajes recientes con señales de fricción"

    # Fragmento relevante de la conversación (últimos 4 turnos + actual)
    fragmento: List[Dict[str, str]] = []
    for m in hist[-4:]:
        txt_m = str(m.get("texto") or "").strip()
        if not txt_m:
            continue
        fragmento.append({
            "direccion": str(m.get("direccion") or "entrada"),
            "texto": txt_m[:240],
            "creado_en": str(m.get("creado_en") or ""),
        })
    if not fragmento or _normalizar_texto(fragmento[-1]["texto"]) != _normalizar_texto(actual_limpio):
        fragmento.append({
            "direccion": "entrada",
            "texto": actual_limpio[:240],
            "creado_en": datetime.now(timezone.utc).isoformat(),
        })

    return {
        "clasificacion": clasificacion,
        "requiere_escalamiento_silencioso": requiere_escalamiento,
        "prioridad": prioridad,
        "score": round(score_total, 2),
        "senales_detectadas": senales,
        "motivo_alerta": motivo,
        "contexto_situacion": contexto_situacion,
        "recomendacion_intervencion": recomendacion,
        "fragmento_conversacion": fragmento[-5:],
        "conductor_identificacion": {
            "nombre": conductor_nombre,
            "phone": str(phone or ped.get("telefono") or "").strip(),
            "pedido_id": ped_num,
            "matricula": matricula,
            "origen": origen,
            "destino": destino,
            "zona": zona,
            "gestor_asignado": gestor_resp,
        },
        "respuesta_empatica_continuidad": generar_respuesta_empatica_continuidad(ped, prioridad),
    }


def _construir_motivo_alerta(
    eval_actual: Dict[str, Any],
    escalada_progresiva: bool,
    quejas_repetidas: bool,
    prioridad: str,
) -> str:
    if eval_actual.get("agresivo"):
        return "Tono de confrontación elevado o riesgo de abandono de carga/descarga."
    if escalada_progresiva:
        return "Aumento progresivo de frustración y tensión a lo largo de la conversación."
    if quejas_repetidas:
        return "Repetición de quejas o inconformidades sin lograr resolución."
    if eval_actual.get("presion"):
        return "Manifestación de presión operativa, agotamiento o límite de horas de conducción."
    if eval_actual.get("frustracion"):
        return "Expresión clara de frustración o inconformidad con la situación del viaje."
    return f"Señales acumuladas de tensión conversacional (prioridad {prioridad})."


def _construir_recomendacion_intervencion(
    eval_actual: Dict[str, Any],
    quejas_repetidas: bool,
    prioridad: str,
) -> str:
    if eval_actual.get("agresivo") or prioridad == "CRITICA":
        return "Llamar personalmente de inmediato con tono calmado y empático para contener la situación y ofrecer una alternativa operativa concreta."
    if eval_actual.get("presion"):
        return "Contactar pronto para revisar tiempos de muelle/horas de disco y confirmar una solución realista sin añadir presión."
    if quejas_repetidas:
        return "Tomar el hilo directamente sin repetir preguntas previas; confirmar el punto pendiente y dar un compromiso de hora concreto."
    return "Intervenir de forma natural retomando la conversación con empatía y foco en resolver el bloqueo actual."


# ─── ALMACENAMIENTO Y CONSULTA DE ALERTAS INTERNAS PARA GESTORES ─────────────

def _load_alertas_file():
    global _STATE_LOADED, _ALERTAS_STORE
    if _STATE_LOADED:
        return
    _STATE_LOADED = True
    if not _STATE_FILE.exists():
        return
    try:
        raw = json.loads(_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            _ALERTAS_STORE = raw[-200:]
    except Exception as e:
        print(f"[EstresConductor] Advertencia leyendo estado local: {e}")


def _save_alertas_file():
    try:
        tmp = _STATE_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(_ALERTAS_STORE[-200:], ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, _STATE_FILE)
    except Exception as e:
        print(f"[EstresConductor] Advertencia guardando estado local: {e}")


def registrar_alerta_estres_interna(evaluacion: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Registra una alerta interna de estrés preventivo para el gestor (con cooldown
    por teléfono para evitar ruido, salvo escalada de prioridad a CRITICA).
    Retorna la alerta creada o None si está en cooldown.
    """
    _load_alertas_file()
    if not evaluacion or not evaluacion.get("requiere_escalamiento_silencioso"):
        return None

    ident = evaluacion.get("conductor_identificacion") or {}
    phone = str(ident.get("phone") or "").strip()
    prioridad = str(evaluacion.get("prioridad") or "MEDIA").upper()
    now_ts = _time.time()

    if phone and phone in _COOLDOWN_BY_PHONE:
        last_ts, last_prio = _COOLDOWN_BY_PHONE[phone]
        if (now_ts - last_ts) < _ALERT_COOLDOWN_SEC:
            if _PRIORIDAD_ORDEN.get(prioridad, 1) <= _PRIORIDAD_ORDEN.get(last_prio, 1):
                return None

    try:
        info_h = obtener_hora_actual_espana()
        hora_es = info_h["hora_str"]
    except Exception:
        hora_es = datetime.now(timezone.utc).strftime("%H:%M")

    alerta = {
        "id": f"EST-{uuid.uuid4().hex[:10].upper()}",
        "tipo": "alerta_estres_conductor",
        "prioridad": prioridad,
        "motivo_alerta": evaluacion.get("motivo_alerta") or "",
        "contexto_situacion": evaluacion.get("contexto_situacion") or "",
        "recomendacion_intervencion": evaluacion.get("recomendacion_intervencion") or "",
        "fragmento_conversacion": evaluacion.get("fragmento_conversacion") or [],
        "senales_detectadas": evaluacion.get("senales_detectadas") or [],
        "conductor_identificacion": ident,
        "phone": phone,
        "pedido_id": ident.get("pedido_id"),
        "hora_espana": hora_es,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "atendida": False,
        "atendida_por": None,
        "atendida_at": None,
    }

    _ALERTAS_STORE.append(alerta)
    if len(_ALERTAS_STORE) > 200:
        del _ALERTAS_STORE[:-200]
    if phone:
        _COOLDOWN_BY_PHONE[phone] = (now_ts, prioridad)
    _save_alertas_file()
    return alerta


def listar_alertas_estres(solo_pendientes: bool = False, limit: int = 50) -> List[Dict[str, Any]]:
    _load_alertas_file()
    items = list(reversed(_ALERTAS_STORE))
    if solo_pendientes:
        items = [a for a in items if not a.get("atendida")]
    return items[:max(1, min(limit, 200))]


def marcar_alerta_estres_atendida(
    alerta_id: Optional[str] = None,
    phone: Optional[str] = None,
    atendida_por: str = "OP",
) -> int:
    """Marca como atendida una alerta específica por ID o todas las pendientes de un teléfono."""
    _load_alertas_file()
    now_iso = datetime.now(timezone.utc).isoformat()
    count = 0
    phone_clean = re.sub(r"\D", "", str(phone or ""))
    for a in _ALERTAS_STORE:
        if a.get("atendida"):
            continue
        match_id = bool(alerta_id and a.get("id") == alerta_id)
        a_phone_clean = re.sub(r"\D", "", str(a.get("phone") or ""))
        match_phone = bool(phone_clean and a_phone_clean and a_phone_clean.endswith(phone_clean[-9:]))
        if match_id or match_phone:
            a["atendida"] = True
            a["atendida_por"] = atendida_por
            a["atendida_at"] = now_iso
            count += 1
    if count > 0:
        _save_alertas_file()
    return count


def reset_alertas_estres_memoria() -> None:
    """Útil para pruebas unitarias."""
    global _ALERTAS_STORE, _COOLDOWN_BY_PHONE, _STATE_LOADED
    _ALERTAS_STORE = []
    _COOLDOWN_BY_PHONE = {}
    _STATE_LOADED = True
