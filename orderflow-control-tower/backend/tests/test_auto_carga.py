import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from backend.services.auto_carga_service import (
    DEFAULT_CONFIG,
    calcular_espera_irregular,
    construir_mensaje_carga_discreto,
    construir_mensaje_carga_no_contesto,
    construir_mensaje_carga_sin_hora_12h,
    construir_mensaje_descarga_no_contesto,
    evaluar_carga_sin_hora_12h,
    evaluar_cola_llamadas_carga,
    evaluar_cola_llamadas_descarga,
    evaluar_pedidos_elegibles,
    extraer_horario_carga_pedido,
    extraer_horario_descarga_pedido,
    registrar_accion_cola_llamada,
    reset_auto_carga_sent,
)


def test_extraer_horario_carga_y_descarga_pedido():
    assert extraer_horario_carga_pedido({"hora_drive": "11:00"})["inicio"] == 11 * 60
    assert extraer_horario_carga_pedido({"hora_carga_drive": "11:00"})["inicio"] == 11 * 60
    assert extraer_horario_carga_pedido({"periodo_carga_tms": "09:30 - 11:00"})["inicio"] == 9 * 60 + 30
    # Ventana abierta 00:00 - 23:59 debe ignorarse
    assert extraer_horario_carga_pedido({"periodo_carga": "00:00 - 23:59"}) is None

    assert extraer_horario_descarga_pedido({"hora_entrega_drive": "14:30"})["inicio"] == 14 * 60 + 30
    assert extraer_horario_descarga_pedido({"periodo_descarga_tms": "16:00 - 18:00"})["inicio"] == 16 * 60
    assert extraer_horario_descarga_pedido({"periodo_descarga": "00:00 - 23:59"}) is None


def test_ventana_90_minutos_antes_y_filtros():
    # 09:30 hora España (CET = UTC+1 en diciembre) -> 90 min antes de las 11:00
    tz = timezone(timedelta(hours=1))
    ahora = datetime(2026, 12, 21, 9, 30, tzinfo=tz)
    cfg = dict(DEFAULT_CONFIG, enabled=True, test_only=True, minutos_antes=90, minutos_despues=45)

    pedidos = [
        {
            "pedido": "TEST-CARGA-01",
            "fecha_drive": "2026-12-21",
            "hora_carga_drive": "11:00",
            "telefono": "34600111222",
            "nombre_destino": "SUPERCADENA CENTRAL MADRID",
            "estado": "Pendiente",
        },
        {
            "pedido": "TEST-CARGA-02",
            "fecha_drive": "2026-12-21",
            "hora_carga_drive": "13:00",
            "telefono": "34600111223",
            "nombre_destino": "HIPERMERCADO NORTE",
            "estado": "Pendiente",
        },
        {
            "pedido": "TEST-CARGA-03",
            "fecha_drive": "2026-12-21",
            "hora_carga_drive": "10:30",
            "telefono": "34600111224",
            "nombre_destino": "DISTRIBUIDORA SUR",
            "estado": "En tránsito",
        },
        {
            "pedido": "99887766",
            "fecha_drive": "2026-12-21",
            "hora_carga_drive": "10:45",
            "telefono": "34600999888",
            "nombre_destino": "CLIENTE REAL",
            "estado": "Pendiente",
        },
    ]

    elegibles = evaluar_pedidos_elegibles(pedidos, cfg=cfg, ahora_ref=ahora)
    assert [e["pedido_id"] for e in elegibles] == ["TEST-CARGA-01"]

    cfg_prod = dict(cfg, test_only=False)
    elegibles_prod = evaluar_pedidos_elegibles(pedidos, cfg=cfg_prod, ahora_ref=ahora)
    assert {e["pedido_id"] for e in elegibles_prod} == {"TEST-CARGA-01", "99887766"}


def test_carga_sin_hora_12_horas_antes_hora_espana():
    reset_auto_carga_sent(only_test=False)
    # 20:00 hora España del 21-12-2026 -> exactamente 12 horas antes de las 08:00 del 22-12-2026
    tz = timezone(timedelta(hours=1))
    ahora = datetime(2026, 12, 21, 20, 0, tzinfo=tz)
    cfg = dict(DEFAULT_CONFIG, enabled=True, test_only=False, horas_antes_sin_hora=12)

    pedidos = [
        # Sin hora de carga, descarga mañana a las 08:00 -> 12h antes = ELEGIBLE
        {
            "pedido": "TEST-SINHORA-01",
            "fecha_entrega_drive": "2026-12-22",
            "hora_entrega_drive": "08:00",
            "telefono": "34600111222",
            "nombre_destino": "SUPERCADENA CENTRAL SEVILLA",
            "estado": "Pendiente",
        },
        # Sin hora de carga, descarga mañana a las 14:00 (18h antes > 12h) -> NO elegible aún
        {
            "pedido": "TEST-SINHORA-02",
            "fecha_entrega_drive": "2026-12-22",
            "hora_entrega_drive": "14:00",
            "telefono": "34600111223",
            "nombre_destino": "DIA VALENCIA",
            "estado": "Pendiente",
        },
        # CON hora de carga explícita -> NO va en auto-WA 12h (va a Cola de Llamadas 90m)
        {
            "pedido": "TEST-CONHORA-01",
            "fecha_drive": "2026-12-22",
            "hora_drive": "06:00",
            "fecha_entrega_drive": "2026-12-22",
            "hora_entrega_drive": "08:00",
            "telefono": "34600111224",
            "nombre_destino": "HIPERMERCADO NORTE",
            "estado": "Pendiente",
        },
    ]

    elegibles = evaluar_carga_sin_hora_12h(pedidos, cfg=cfg, ahora_ref=ahora)
    assert [e["pedido_id"] for e in elegibles] == ["TEST-SINHORA-01"]
    assert elegibles[0]["minutos_para_objetivo"] == 720


def test_colas_llamadas_carga_y_descarga_90_min_antes():
    reset_auto_carga_sent(only_test=False)
    # 10:00 hora España
    tz = timezone(timedelta(hours=1))
    ahora = datetime(2026, 12, 21, 10, 0, tzinfo=tz)
    cfg = dict(DEFAULT_CONFIG, minutos_antes=90, minutos_despues=45, minutos_antes_descarga=90, minutos_despues_descarga=60)

    pedidos = [
        # Carga a las 11:30 (justo 90m antes) -> entra en Cola de Llamadas de Carga
        {
            "pedido": "TEST-LC-01",
            "fecha_drive": "2026-12-21",
            "hora_drive": "11:30",
            "telefono": "34611111111",
            "nombre_destino": "ALMACENES DEL ESTE",
            "estado": "Pendiente",
        },
        # Sin hora de carga -> NO entra en Cola de Llamadas de Carga
        {
            "pedido": "TEST-LC-NOHORA",
            "fecha_drive": "2026-12-21",
            "telefono": "34611111112",
            "nombre_destino": "CADENA ATLANTICA",
            "estado": "Pendiente",
        },
        # Descarga a las 11:15 (75m antes <= 90m) -> entra en Cola de Llamadas de Descarga
        {
            "pedido": "TEST-LD-01",
            "fecha_entrega_drive": "2026-12-21",
            "hora_entrega_drive": "11:15",
            "telefono": "34622222221",
            "nombre_destino": "SUPERCADENA CENTRAL BILBAO",
            "estado": "En ruta",
        },
        # Ya descargado / con albarán -> NO entra en Cola de Descarga
        {
            "pedido": "TEST-LD-CERRADO",
            "fecha_entrega_drive": "2026-12-21",
            "hora_entrega_drive": "11:00",
            "telefono": "34622222222",
            "nombre_destino": "DISTRIBUIDORA SUR",
            "estado": "En ruta",
            "tiene_albaran": True,
        },
    ]

    cola_carga = evaluar_cola_llamadas_carga(pedidos, cfg=cfg, ahora_ref=ahora)
    assert [c["pedido_id"] for c in cola_carga] == ["TEST-LC-01"]
    assert cola_carga[0]["minutos_restantes"] == 90

    cola_descarga = evaluar_cola_llamadas_descarga(pedidos, cfg=cfg, ahora_ref=ahora)
    assert [c["pedido_id"] for c in cola_descarga] == ["TEST-LD-01"]
    assert cola_descarga[0]["minutos_restantes"] == 75


def test_accion_no_contesto_skip_envia_whatsapp_y_avanza_siguiente():
    from backend.services.auto_carga_service import _obtener_hora_espana_segura
    reset_auto_carga_sent(only_test=False)
    info_hoy = _obtener_hora_espana_segura()
    fecha_hoy = info_hoy["fecha_yyyymmdd"]
    y, mo, d = map(int, fecha_hoy.split("-"))
    tz = info_hoy["datetime"].tzinfo
    ahora = datetime(y, mo, d, 10, 0, tzinfo=tz)
    cfg = dict(DEFAULT_CONFIG, minutos_antes_descarga=90, minutos_despues_descarga=60)

    ped1 = {
        "pedido": "TEST-LD-A",
        "fecha_entrega_drive": fecha_hoy,
        "hora_entrega_drive": "10:45",
        "telefono": "34633333331",
        "nombre_destino": "SUPERCADENA CENTRAL A",
        "estado": "En ruta",
    }
    ped2 = {
        "pedido": "TEST-LD-B",
        "fecha_entrega_drive": fecha_hoy,
        "hora_entrega_drive": "11:15",
        "telefono": "34633333332",
        "nombre_destino": "SUPERCADENA CENTRAL B",
        "estado": "En ruta",
    }

    with patch("backend.services.auto_carga_service.send_whatsapp_direct", new_callable=AsyncMock) as mock_wa, \
         patch("backend.facades.buscador_facade.BuscadorPedidosFacade.registrar_evento", new_callable=AsyncMock) as mock_ev, \
         patch("backend.events.broadcast_chat_event", new_callable=AsyncMock):
        res = asyncio.run(registrar_accion_cola_llamada(
            tipo="descarga",
            pedido_id="TEST-LD-A",
            accion="no_contesto_skip_wa",
            pedido_dict=ped1,
            user_info={"email": "gestor@orderflow.demo"},
            siglas="OA",
        ))
        assert res["ok"] is True
        assert res["whatsapp_sent"] is True
        assert mock_wa.await_count == 1
        wa_proxy = mock_wa.await_args.args[0]
        assert wa_proxy.phone == "34633333331"
        assert wa_proxy.registrar_trazabilidad is True
        assert wa_proxy.siglas == "OA"
        assert mock_ev.await_count == 1

    # Ahora la cola de descarga debe avanzar automáticamente al siguiente (TEST-LD-B)
    cola_siguiente = evaluar_cola_llamadas_descarga([ped1, ped2], cfg=cfg, ahora_ref=ahora)
    assert [c["pedido_id"] for c in cola_siguiente] == ["TEST-LD-B"]


def test_espera_irregular_no_constante_y_descanso_lote():
    cfg = dict(DEFAULT_CONFIG, delay_min_seg=45, delay_max_seg=165, pausa_lote_min_seg=180, pausa_lote_max_seg=360)
    muestras = [calcular_espera_irregular(cfg, batch_count=2, batch_threshold=7) for _ in range(30)]
    delays = [d for d, is_batch in muestras]
    assert all(not is_batch for _, is_batch in muestras)
    assert all(45 <= d <= 165 for d in delays)
    assert len(set(delays)) > 10

    pausa_lote, is_batch = calcular_espera_irregular(cfg, batch_count=7, batch_threshold=7)
    assert is_batch is True
    assert 180 <= pausa_lote <= 360


def test_variantes_mensajes_activan_contextos_ia():
    ped = {"pedido": "TEST-CARGA-01", "nombre_destino": "SUPERCADENA CENTRAL MADRID", "cargador": "PLANTA SUR"}
    keywords_carga = ["ya cargaste", "ya cargo", "ya cargó", "si ya cargaste", "confirmar si ya carg", "ya estás cargado", "ya estas cargado"]
    for _ in range(15):
        msg = construir_mensaje_carga_discreto(ped, "11:00", 9)
        assert any(k in msg.lower() for k in keywords_carga)
        msg_12h = construir_mensaje_carga_sin_hora_12h(ped, "2026-12-22 08:00", 20)
        assert any(k in msg_12h.lower() for k in keywords_carga)

    msg_nc_c = construir_mensaje_carga_no_contesto(ped, "11:00", 9).lower()
    assert "ya cargaste" in msg_nc_c or "ya estás cargado" in msg_nc_c

    msg_nc_d = construir_mensaje_descarga_no_contesto(ped, "14:00", 12).lower()
    assert "ya descargaste" in msg_nc_d and "albarán" in msg_nc_d
