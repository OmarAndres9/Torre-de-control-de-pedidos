# ==============================================================================
# TESTS: DETECCIÓN PREVENTIVA DE ESTRÉS DEL CONDUCTOR Y ESCALAMIENTO SILENCIOSO
# ==============================================================================

from backend.services.estres_conductor_service import (
    evaluar_estres_conversacion,
    listar_alertas_estres,
    marcar_alerta_estres_atendida,
    registrar_alerta_estres_interna,
    reset_alertas_estres_memoria,
    sanitizar_respuesta_sin_delatar_bot,
)


def _pedido_muestra():
    return {
        "pedido": "TEST-EST-100",
        "conductor": "Carlos Ruiz",
        "telefono": "34699000111",
        "matricula_tms": "1234ABC",
        "cargador": "PLANTA MADRID",
        "nombre_destino": "SUPERCADENA CENTRAL VALENCIA",
        "zona": "Centro",
        "estado_event_management": "Esperando muelle",
        "gestor": "Pedro",
    }


def test_consulta_normal_no_escala():
    res = evaluar_estres_conversacion(
        texto_actual="Hola, ¿a qué hora era la descarga en Valencia?",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    assert res["clasificacion"] == "CONSULTA_NORMAL"
    assert res["requiere_escalamiento_silencioso"] is False


def test_expresion_leve_aislada_no_escala():
    # Una sola molestia operativa aislada NO debe asumirse como estrés ni escalar
    res = evaluar_estres_conversacion(
        texto_actual="Buenas, hay un poco de cola en la entrada pero ya casi paso",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    assert res["clasificacion"] == "INCONFORMIDAD_LEVE"
    assert res["requiere_escalamiento_silencioso"] is False


def test_evolucion_progresiva_y_quejas_repetidas_escala_silenciosamente():
    historial = [
        {"direccion": "entrada", "texto": "Sigo esperando muelle desde hace un rato"},
        {"direccion": "salida", "texto": "Anotado, seguimos pendientes en origen."},
        {"direccion": "entrada", "texto": "Todavía sin muelle, va muy lento esto"},
        {"direccion": "salida", "texto": "Gracias por avisar."},
    ]
    res = evaluar_estres_conversacion(
        texto_actual="Estoy harto ya, siempre igual, nadie me hace caso y llevo aquí 4 horas esperando",
        historial_chat=historial,
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    assert res["clasificacion"] == "ESCALAMIENTO_PREVENTIVO"
    assert res["requiere_escalamiento_silencioso"] is True
    assert res["prioridad"] in ("ALTA", "CRITICA")
    assert res["conductor_identificacion"]["nombre"] == "Carlos Ruiz"
    assert res["conductor_identificacion"]["pedido_id"] == "TEST-EST-100"
    assert res["motivo_alerta"]
    assert res["contexto_situacion"]
    assert res["recomendacion_intervencion"]
    assert len(res["fragmento_conversacion"]) >= 3


def test_tono_agresivo_genera_prioridad_critica():
    res = evaluar_estres_conversacion(
        texto_actual="Esto es una mierda, me largo sin cargar ahora mismo!!!",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    assert res["requiere_escalamiento_silencioso"] is True
    assert res["prioridad"] == "CRITICA"


def test_respuestas_nunca_delatan_bot_ni_analisis_emocional():
    res = evaluar_estres_conversacion(
        texto_actual="No aguanto más, me paso de horas de conducción y nadie me ayuda",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    reply = res["respuesta_empatica_continuidad"].lower()
    for prohibida in ("bot", "inteligencia artificial", "estrés", "estresado", "alerta interna", "análisis emocional"):
        assert prohibida not in reply

    sanitizada = sanitizar_respuesta_sin_delatar_bot(
        "Como asistente virtual detecto estrés en tu mensaje y he generado una alerta interna."
    ).lower()
    assert "asistente virtual" not in sanitizada
    assert "estrés" not in sanitizada
    assert "alerta interna" not in sanitizada


def test_registro_cooldown_y_atencion_alertas_internas():
    reset_alertas_estres_memoria()
    eval_alta = evaluar_estres_conversacion(
        texto_actual="Estoy harto, nadie me contesta y me paso de horas",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    a1 = registrar_alerta_estres_interna(eval_alta)
    assert a1 is not None
    assert a1["atendida"] is False

    # Cooldown: segunda alerta de igual o menor prioridad en <15m no duplica
    a2 = registrar_alerta_estres_interna(eval_alta)
    assert a2 is None

    # Si escala a CRITICA sí permite notificar de inmediato
    eval_crit = evaluar_estres_conversacion(
        texto_actual="ME LARGO SIN CARGAR, VAYA MIERDA!!!",
        historial_chat=[],
        pedido=_pedido_muestra(),
        phone="34699000111",
    )
    a3 = registrar_alerta_estres_interna(eval_crit)
    assert a3 is not None
    assert a3["prioridad"] == "CRITICA"

    assert len(listar_alertas_estres(solo_pendientes=True)) == 2
    marcadas = marcar_alerta_estres_atendida(phone="34699000111", atendida_por="PE")
    assert marcadas == 2
    assert len(listar_alertas_estres(solo_pendientes=True)) == 0
