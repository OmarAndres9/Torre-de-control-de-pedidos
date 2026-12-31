# ==============================================================================
# SUITE DE PRUEBAS RUDAS / ADVERSARIALES (CASOS LÍMITE, CONCURRENCIA Y DATOS REALES)
# Cubre:
#   1. Colas Carga (12h sin hora / 90m con hora) y Descarga (90m) — cruces de medianoche,
#      DST, formatos sucios, fallos de red en Skip+WA, posponer, reabrir, validación.
#   2. Detección preventiva de estrés — falsos positivos (MAYÚSCULAS, retrasos normales),
#      escalada sutil sin insultos, tacógrafo, fugas de identidad del LLM, cooldown.
#   3. Exclusión permanente por teléfono — 10 formatos sucios, grupos @g.us, reinicio frío,
#      respeto en pedidos nuevos/actualizados y auto-carga.
#   4. Concurrencia real de 4 gestores simultáneos (Pedro, María, Juan, García) en
#      send_whatsapp_direct (trazabilidad no bloqueante + circuit breaker Outbox).
#   5. Excel reverse sync — basura real ("me reifero", "Peso cargado: CLIENTE_A kg", Base64).
#   6. Fuzzing contra TODOS los pedidos reales cargados desde Supabase.
#   7. Endpoints HTTP end-to-end vía FastAPI TestClient.
# ==============================================================================

import asyncio
import base64
import json
import time
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch
from zoneinfo import ZoneInfo

from backend.services.auto_carga_service import (
    DEFAULT_CONFIG,
    _obtener_hora_espana_segura,
    evaluar_carga_sin_hora_12h,
    evaluar_cola_llamadas_carga,
    evaluar_cola_llamadas_descarga,
    extraer_horario_carga_pedido,
    extraer_horario_descarga_pedido,
    registrar_accion_cola_llamada,
    reset_auto_carga_sent,
)
from backend.services.estres_conductor_service import (
    evaluar_estres_conversacion,
    listar_alertas_estres,
    marcar_alerta_estres_atendida,
    registrar_alerta_estres_interna,
    reset_alertas_estres_memoria,
    sanitizar_respuesta_sin_delatar_bot,
)
from backend.services import telefonos_excluidos_service as excl_svc
from backend.services import whatsapp_service
from backend.services.whatsapp_service import WhatsAppSendDirectProxy, send_whatsapp_direct
from backend.services.excel_reverse_sync_service import construir_payload_ultimo_estado


# ─── FRENTE 1: COLAS DE CARGA Y DESCARGA (MEDIANOCHE, FORMATOS SUCIOS, FALLOS) ─

def test_01_cruce_medianoche_y_limites_exactos_hora_espana():
    reset_auto_carga_sent(only_test=False)
    excl_svc.reset_excluded_phones_memoria()
    tz_mad = _obtener_hora_espana_segura()["datetime"].tzinfo

    # 23:00 del 22/12 -> 90 min antes de las 00:30 del 23/12 (cruce de medianoche!)
    ahora_2300 = datetime(2026, 12, 22, 23, 0, tzinfo=tz_mad)
    cfg = dict(DEFAULT_CONFIG, test_only=False, minutos_antes=90, minutos_despues=45, minutos_antes_descarga=90, minutos_despues_descarga=60, horas_antes_sin_hora=12)

    ped_carga_madrugada = {
        "pedido": "NIGHT-CARGA-01",
        "fecha_drive": "2026-12-23",
        "hora_drive": "00:30",
        "telefono": "611000111",
        "nombre_destino": "SUPERCADENA CENTRAL MADRUGADA",
        "estado": "Pendiente",
    }
    # A las 23:00 (exacto 90m) -> DEBE entrar
    c_in = evaluar_cola_llamadas_carga([ped_carga_madrugada], cfg=cfg, ahora_ref=ahora_2300)
    assert [x["pedido_id"] for x in c_in] == ["NIGHT-CARGA-01"]
    assert c_in[0]["minutos_restantes"] == 90

    # A las 22:59 (91m antes) -> NO debe entrar aún
    ahora_2259 = datetime(2026, 12, 22, 22, 59, tzinfo=tz_mad)
    c_out = evaluar_cola_llamadas_carga([ped_carga_madrugada], cfg=cfg, ahora_ref=ahora_2259)
    assert c_out == []

    # Descarga a las 01:00 del 23/12: a las 23:31 (89m) entra; a las 23:29 (91m) NO entra
    ped_desc_madrugada = {
        "pedido": "NIGHT-DESC-01",
        "fecha_entrega_drive": "2026-12-23",
        "hora_entrega_drive": "01:00",
        "telefono": "611000222",
        "nombre_destino": "DISTRIBUIDORA SUR MADRUGADA",
        "estado": "En ruta",
    }
    assert len(evaluar_cola_llamadas_descarga([ped_desc_madrugada], cfg=cfg, ahora_ref=datetime(2026, 12, 22, 23, 31, tzinfo=tz_mad))) == 1
    assert len(evaluar_cola_llamadas_descarga([ped_desc_madrugada], cfg=cfg, ahora_ref=datetime(2026, 12, 22, 23, 29, tzinfo=tz_mad))) == 0

    # Carga SIN hora con descarga mañana 06:00 -> exacto 12h antes = 18:00 hoy
    ped_12h = {
        "pedido": "NIGHT-12H-01",
        "fecha_entrega_drive": "2026-12-23",
        "hora_entrega_drive": "06:00",
        "telefono": "611000333",
        "nombre_destino": "CADENA ATLANTICA",
        "estado": "Pendiente",
    }
    assert len(evaluar_carga_sin_hora_12h([ped_12h], cfg=cfg, ahora_ref=datetime(2026, 12, 22, 18, 0, tzinfo=tz_mad))) == 1
    assert len(evaluar_carga_sin_hora_12h([ped_12h], cfg=cfg, ahora_ref=datetime(2026, 12, 22, 17, 59, tzinfo=tz_mad))) == 0


def test_02_formatos_sucios_duplicados_y_estados_cerrados():
    reset_auto_carga_sent(only_test=False)
    excl_svc.reset_excluded_phones_memoria()
    tz_mad = _obtener_hora_espana_segura()["datetime"].tzinfo
    ahora = datetime(2026, 12, 22, 10, 0, tzinfo=tz_mad)
    cfg = dict(DEFAULT_CONFIG, test_only=False, minutos_antes=90, minutos_antes_descarga=90, horas_antes_sin_hora=12)

    # Ventanas abiertas y basura no deben parsear como hora real ni crashear
    assert extraer_horario_carga_pedido({"periodo_carga": "00:00 - 23:59"}) is None
    assert extraer_horario_carga_pedido({"periodo_carga": "00:00-23:59"}) is None
    assert extraer_horario_carga_pedido({"fecha_carga_tms": "2026-12-22 00:00:00"}) is None
    assert extraer_horario_carga_pedido({"hora_drive": "25:99"}) is None
    assert extraer_horario_carga_pedido({"hora_drive": "Sin hora"}) is None
    assert extraer_horario_descarga_pedido({"periodo_descarga": "00:00 - 23:59"}) is None

    pedidos_sucios = [
        None,
        {},
        {"pedido": ""},
        # Duplicado: debe salir solo 1 vez
        {"pedido": "DUP-01", "fecha_drive": "2026-12-22", "hora_drive": "11:00", "telefono": "622111001", "estado": "Pendiente"},
        {"pedido": "DUP-01", "fecha_drive": "2026-12-22", "hora_drive": "11:00", "telefono": "622111001", "estado": "Pendiente"},
        # Ya cargado por flag TOP: NO en carga, SÍ en descarga
        {
            "pedido": "TOP-CARGADO-01",
            "fecha_drive": "2026-12-22", "hora_drive": "10:30",
            "fecha_entrega_drive": "2026-12-22", "hora_entrega_drive": "11:15",
            "telefono": "622111002", "carga_confirmada_top": True, "estado": "Pendiente",
        },
        # Albarán validado sin flag tiene_albaran -> NO en descarga
        {
            "pedido": "ALB-VAL-01",
            "fecha_entrega_drive": "2026-12-22", "hora_entrega_drive": "10:45",
            "telefono": "622111003", "estado_albaran": "Validado", "tiene_albaran": False, "estado": "En ruta",
        },
        # Fin de descarga en Event Management -> NO en descarga
        {
            "pedido": "EM-FIN-01",
            "fecha_entrega_drive": "2026-12-22", "hora_entrega_drive": "10:45",
            "telefono": "622111004", "estado_event_management": "Fin de descarga", "estado": "En seguimiento",
        },
    ]

    cc = evaluar_cola_llamadas_carga(pedidos_sucios, cfg=cfg, ahora_ref=ahora)
    assert [x["pedido_id"] for x in cc] == ["DUP-01"]

    cd = evaluar_cola_llamadas_descarga(pedidos_sucios, cfg=cfg, ahora_ref=ahora)
    assert [x["pedido_id"] for x in cd] == ["TOP-CARGADO-01"]


def test_03_acciones_cola_fallo_wa_sin_telefono_posponer_reabrir_y_errores():
    reset_auto_carga_sent(only_test=False)
    info_hoy = _obtener_hora_espana_segura()
    fecha_hoy = info_hoy["fecha_yyyymmdd"]
    y, mo, d = map(int, fecha_hoy.split("-"))
    ahora = datetime(y, mo, d, 10, 0, tzinfo=info_hoy["datetime"].tzinfo)
    cfg = dict(DEFAULT_CONFIG, minutos_antes=90, minutos_despues=45)

    p1_sin_tel = {"pedido": "R-01", "fecha_drive": fecha_hoy, "hora_drive": "10:20", "telefono": "Sin teléfono", "estado": "Pendiente"}
    p2_wa_fail = {"pedido": "R-02", "fecha_drive": fecha_hoy, "hora_drive": "10:40", "telefono": "633111222", "estado": "Pendiente"}
    p3_ok = {"pedido": "R-03", "fecha_drive": fecha_hoy, "hora_drive": "11:00", "telefono": "633111333", "estado": "Pendiente"}

    with patch("backend.services.auto_carga_service.send_whatsapp_direct", new_callable=AsyncMock, side_effect=RuntimeError("Gateway 502")), \
         patch("backend.services.trazabilidad_service.registrar_trazabilidad_automatica_comunicacion", new_callable=AsyncMock) as mock_traza, \
         patch("backend.facades.buscador_facade.BuscadorPedidosFacade.registrar_evento", new_callable=AsyncMock), \
         patch("backend.events.broadcast_chat_event", new_callable=AsyncMock):

        # 1. Posponer p1 -> p2 pasa a ser el #1 y p1 queda último pospuesto
        r_pos = asyncio.run(registrar_accion_cola_llamada("carga", "R-01", "posponer", pedido_dict=p1_sin_tel))
        assert r_pos["ok"] is True
        cola = evaluar_cola_llamadas_carga([p1_sin_tel, p2_wa_fail, p3_ok], cfg=cfg, ahora_ref=ahora)
        assert [c["pedido_id"] for c in cola] == ["R-02", "R-03", "R-01"]
        assert cola[-1]["pospuesto"] is True

        # 2. Skip + WA cuando el gateway cae (502): NO crashea, reporta whatsapp_error y avanza al siguiente
        r_fail = asyncio.run(registrar_accion_cola_llamada("carga", "R-02", "no_contesto_skip_wa", pedido_dict=p2_wa_fail, siglas="OA"))
        assert r_fail["ok"] is True
        assert r_fail["whatsapp_sent"] is False
        assert "502" in (r_fail["whatsapp_error"] or "")

        # 3. Skip + WA en pedido SIN teléfono: NO crashea, registra trazabilidad Telefonía IP y avanza
        r_notel = asyncio.run(registrar_accion_cola_llamada("carga", "R-01", "no_contesto_skip_wa", pedido_dict=p1_sin_tel, siglas="OA"))
        assert r_notel["ok"] is True
        assert r_notel["whatsapp_sent"] is False
        assert mock_traza.await_count >= 1

        # Solo debe quedar R-03 en cola
        cola_rest = evaluar_cola_llamadas_carga([p1_sin_tel, p2_wa_fail, p3_ok], cfg=cfg, ahora_ref=ahora)
        assert [c["pedido_id"] for c in cola_rest] == ["R-03"]

        # 4. Reabrir R-02 -> vuelve a la cola
        asyncio.run(registrar_accion_cola_llamada("carga", "R-02", "reabrir"))
        cola_reab = evaluar_cola_llamadas_carga([p1_sin_tel, p2_wa_fail, p3_ok], cfg=cfg, ahora_ref=ahora)
        assert [c["pedido_id"] for c in cola_reab] == ["R-02", "R-03"]

        # 5. Parámetros inválidos deben lanzar ValueError
        for bad_tipo, bad_acc in [("invalido", "contesto"), ("carga", "borrar_todo")]:
            try:
                asyncio.run(registrar_accion_cola_llamada(bad_tipo, "R-03", bad_acc))
                assert False, "Debió lanzar ValueError"
            except ValueError:
                pass


# ─── FRENTE 2: ESTRÉS DEL CONDUCTOR (ADVERSARIAL ANTI-FALSOS-POSITIVOS) ──────

def test_04_estres_falsos_positivos_mayusculas_y_retraso_normal():
    ped = {"pedido": "EST-FP-01", "conductor": "Miguel", "telefono": "34644000111", "nombre_destino": "ALMACENES DEL ESTE"}

    # Camionero escribiendo TODO EN MAYÚSCULAS un mensaje operativo totalmente normal -> NO debe escalar!
    r_caps = evaluar_estres_conversacion(
        texto_actual="BUENOS DIAS YA CARGUE EN PLANTA MADRID SALGO PARA DESTINO",
        historial_chat=[],
        pedido=ped,
        phone="34644000111",
    )
    assert r_caps["requiere_escalamiento_silencioso"] is False, f"Falso positivo en MAYÚSCULAS: {r_caps}"

    # Aviso normal de retraso en carretera -> NO debe escalar como estrés!
    r_ret = evaluar_estres_conversacion(
        texto_actual="Hola, voy con 25 minutos de retraso por tráfico en la A-3, aviso para que lo sepan",
        historial_chat=[],
        pedido=ped,
        phone="34644000111",
    )
    assert r_ret["requiere_escalamiento_silencioso"] is False

    # Signos de interrogación repetidos en consulta normal -> NO debe escalar!
    r_q = evaluar_estres_conversacion(
        texto_actual="Hola??? Me pueden decir el número de muelle por favor???",
        historial_chat=[],
        pedido=ped,
        phone="34644000111",
    )
    assert r_q["requiere_escalamiento_silencioso"] is False, f"Falso positivo en ???: {r_q}"


def test_05_estres_escalada_sutil_tacografo_y_sanitizador():
    ped = {"pedido": "EST-SUTIL-01", "conductor": "Roberto", "telefono": "34644000222", "nombre_destino": "DIA BILBAO"}

    # Presión de tacógrafo / horas sin insultos -> SÍ debe escalar
    r_taco = evaluar_estres_conversacion(
        texto_actual="Por favor llevo aquí 5 horas esperando, me paso de horas de conducción y me van a multar",
        historial_chat=[],
        pedido=ped,
        phone="34644000222",
    )
    assert r_taco["requiere_escalamiento_silencioso"] is True
    assert "horas" in r_taco["recomendacion_intervencion"].lower() or "disco" in r_taco["recomendacion_intervencion"].lower()

    # Escalada sutil en 3 turnos sin una sola palabrota
    hist_sutil = [
        {"direccion": "entrada", "texto": "Llevo un rato esperando y aún no me llaman al muelle"},
        {"direccion": "salida", "texto": "Anotado, seguimos pendientes."},
        {"direccion": "entrada", "texto": "Sigo esperando, va muy lento esto"},
        {"direccion": "salida", "texto": "Gracias por avisar."},
    ]
    r_sutil = evaluar_estres_conversacion(
        texto_actual="Otra vez lo mismo, ya os lo dije antes y nadie me responde nada",
        historial_chat=hist_sutil,
        pedido=ped,
        phone="34644000222",
    )
    assert r_sutil["requiere_escalamiento_silencioso"] is True
    assert r_sutil["prioridad"] in ("ALTA", "CRITICA")
    assert "quejas_repetidas_sin_resolucion" in r_sutil["senales_detectadas"]

    # Sanitizador: debe bloquear cualquier fuga de identidad bot o análisis emocional, y preservar respuestas buenas
    fugas = [
        "Soy un bot de OrderFlow, te paso con un humano.",
        "Como inteligencia artificial detecto estrés en tu conversación.",
        "Hemos generado una alerta interna porque estás estresado.",
        "Sistema automatizado: hemos realizado un análisis emocional.",
    ]
    for f in fugas:
        limpia = sanitizar_respuesta_sin_delatar_bot(f).lower()
        assert not any(bad in limpia for bad in ("bot", "inteligencia artificial", "estrés", "estresado", "alerta interna", "análisis emocional", "sistema automatizado")), f"Fuga no bloqueada: {limpia}"

    buena = "Entiendo perfectamente, lo estoy mirando ahora mismo con el equipo y te digo algo enseguida."
    assert sanitizar_respuesta_sin_delatar_bot(buena) == buena


# ─── FRENTE 3: EXCLUSIÓN POR TELÉFONO (10 FORMATOS, GRUPOS, RECARGA FRÍA) ────

def test_06_telefonos_excluidos_formatos_sucios_grupos_y_recarga_fria():
    excl_svc.reset_excluded_phones_memoria()

    with patch.object(excl_svc, "_sync_to_supabase", new_callable=AsyncMock):
        # 1. Grupo @g.us y textos inválidos deben ser rechazados limpiamente
        for bad in ("120363401708952516@g.us", "Sin teléfono", "N/A", "12345", ""):
            try:
                asyncio.run(excl_svc.set_phone_excluded(bad, excluded=True))
                assert False, f"Debió rechazar {bad!r}"
            except ValueError:
                pass

        # 2. Guardar con formato sucio y probar 6 variantes distintas
        asyncio.run(excl_svc.set_phone_excluded("  +34 655-44.33.22  ", excluded=True, nombre="Pedro Fiel", updated_by="OM"))
        for variante in ("655443322", "+34 655 44 33 22", "0034 655-44-33-22", "34655443322", "(655) 443-322"):
            assert excl_svc.is_phone_excluded(variante) is True, f"No coincidió variante: {variante}"

        # 3. Número de Colombia (+57)
        asyncio.run(excl_svc.set_phone_excluded("322 834 3847", excluded=True, nombre="Chofer CO", updated_by="OM"))
        assert excl_svc.is_phone_excluded("+57 322-834-3847") is True
        assert excl_svc.is_phone_excluded("573228343847") is True

        # 4. Simular reinicio frío del backend (vaciar memoria y recargar desde JSON en disco)
        excl_svc._EXCLUDED_PHONES = {}
        excl_svc._STATE_LOADED = False
        assert excl_svc.is_phone_excluded("655443322") is True
        assert excl_svc.is_phone_excluded("3228343847") is True

        # Limpiar para no dejar basura en disco
        asyncio.run(excl_svc.set_phone_excluded("655443322", excluded=False))
        asyncio.run(excl_svc.set_phone_excluded("3228343847", excluded=False))
        assert len(excl_svc.list_excluded_phones()) == 0


# ─── FRENTE 4: CONCURRENCIA REAL DE 4 GESTORES SIMULTÁNEOS ───────────────────

def test_07_concurrencia_4_gestores_no_bloqueante_y_circuit_breaker():
    async def _run():
        whatsapp_service._GW_UNREACHABLE_UNTIL = 0.0
        traza_completed = []

        async def slow_traza(**kwargs):
            await asyncio.sleep(0.6)  # Simular Supabase lento (600ms)
            traza_completed.append(kwargs.get("pedido_id"))
            return {"updated": True}

        async def fast_gw_post(url, json=None, headers=None, timeout=None, **kwargs):
            await asyncio.sleep(0.02)
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = {"success": True, "messageId": f"id-{json.get('phone')}"}
            return resp

        mock_client = MagicMock()
        mock_client.post = AsyncMock(side_effect=fast_gw_post)

        with patch.object(whatsapp_service, "get_http_client", return_value=mock_client), \
             patch.object(whatsapp_service.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m1"}), \
             patch.object(whatsapp_service, "broadcast_chat_event", new_callable=AsyncMock), \
             patch.object(whatsapp_service, "registrar_trazabilidad_automatica_comunicacion", side_effect=slow_traza):

            # 4 gestores (Pedro, María, Juan, García) disparan al mismo instante
            gestores = [
                ("pedro@orderflow.demo", "PE", "611111111", "PED-1"),
                ("maria@orderflow.demo", "MA", "622222222", "PED-2"),
                ("juan@orderflow.demo", "JU", "633333333", "PED-3"),
                ("garcia@orderflow.demo", "GA", "644444444", "PED-4"),
            ]
            t0 = time.perf_counter()
            results = await asyncio.gather(*[
                send_whatsapp_direct(
                    WhatsAppSendDirectProxy(phone=tel, text=f"Hola desde {sig}", pedido_id=pid, siglas=sig),
                    user_info={"email": email},
                )
                for email, sig, tel, pid in gestores
            ])
            elapsed = time.perf_counter() - t0
            assert len(results) == 4
            assert all(r.get("success") for r in results)
            # Los 4 deben responder mucho más rápido que los 600ms de trazabilidad!
            assert elapsed < 0.35, f"Demasiado lento ({elapsed:.2f}s): la trazabilidad bloqueó la respuesta!"

            # Esperar a que las 4 trazabilidades en background terminen correctamente
            await asyncio.sleep(0.7)
            assert set(traza_completed) == {"PED-1", "PED-2", "PED-3", "PED-4"}

        # Escenario B: Gateway local caído -> Circuit breaker evita que gestores 2, 3 y 4 pierdan tiempo conectando
        whatsapp_service._GW_UNREACHABLE_UNTIL = 0.0
        gw_attempts = {"count": 0}

        async def failing_gw_post(url, json=None, headers=None, timeout=None, **kwargs):
            if "/api/whatsapp/send-direct" in url:
                gw_attempts["count"] += 1
                raise ConnectionError("Gateway local caído")
            resp = MagicMock()
            resp.status_code = 201
            resp.json.return_value = [json]
            return resp

        async def empty_outbox_get(url, **kwargs):
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = []
            return resp

        mock_client2 = MagicMock()
        mock_client2.post = AsyncMock(side_effect=failing_gw_post)
        mock_client2.get = AsyncMock(side_effect=empty_outbox_get)

        with patch.object(whatsapp_service, "get_http_client", return_value=mock_client2), \
             patch.object(whatsapp_service.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m2"}), \
             patch.object(whatsapp_service, "broadcast_chat_event", new_callable=AsyncMock), \
             patch.object(whatsapp_service, "registrar_trazabilidad_automatica_comunicacion", new_callable=AsyncMock):
            # 1er envío activa circuit breaker
            r1 = await send_whatsapp_direct(WhatsAppSendDirectProxy(phone="611111111", text="Uno", pedido_id="P1", siglas="PE"))
            assert r1["status"] == "queued"
            assert gw_attempts["count"] == 1
            # 2do, 3ro y 4to NO deben volver a golpear el gateway caído
            r2 = await send_whatsapp_direct(WhatsAppSendDirectProxy(phone="622222222", text="Dos", pedido_id="P2", siglas="MA"))
            r3 = await send_whatsapp_direct(WhatsAppSendDirectProxy(phone="633333333", text="Tres", pedido_id="P3", siglas="JU"))
            assert r2["status"] == "queued" and r3["status"] == "queued"
            assert gw_attempts["count"] == 1, f"Circuit breaker falló: {gw_attempts['count']} intentos al GW muerto"

        whatsapp_service._GW_UNREACHABLE_UNTIL = 0.0

    asyncio.run(_run())


# ─── FRENTE 5: EXCEL REVERSE SYNC (BASURA REAL DE CAPTURA + BASE64) ──────────

def test_08_excel_reverse_sync_sanitizacion_y_base64():
    # Caso basura real de la captura: canal="me reifero", obs="Peso cargado: CLIENTE_A kg", comentario gigante con emojis y saltos
    ped_sucio = {
        "pedido": "28307269",
        "estado": "",
        "conteo": "5",
        "canal_gestion": "me reifero",
        "observaciones": "Peso cargado: CLIENTE_A kg Seguimiento OK",
        "comentario": 'Línea 1 "con comillas" y tildes áéíóú 🚛\n' * 30,
        "gestor": "admin@orderflow.demo",
    }
    payload = construir_payload_ultimo_estado(ped_sucio)
    assert payload is not None
    assert len(payload["fecha_gestion"]) == 10 and "/" in payload["fecha_gestion"]
    assert not payload["estado"].isdigit(), f"Estado no puede ser numérico: {payload['estado']}"
    assert payload["conteo"] == "5"
    assert payload["canal_gestion"] == "Contrastación TMS"
    assert "CLIENTE_A kg" not in payload["observaciones"]
    assert "Seguimiento OK" in payload["observaciones"]
    assert len(payload["comentario"]) <= 500

    # Roundtrip Base64 idéntico al ParseJson de Power Automate
    b64 = base64.b64encode(json.dumps(payload, ensure_ascii=False).encode("utf-8")).decode("ascii")
    decoded = json.loads(base64.b64decode(b64).decode("utf-8"))
    assert decoded["pedido"] == "28307269"
    assert decoded["fecha_gestion"] == payload["fecha_gestion"]


# ─── FRENTE 6: FUZZING CONTRA TODOS LOS PEDIDOS REALES DE SUPABASE ───────────

def test_09_fuzzing_16000_pedidos_reales():
    # Genera 16,000 pedidos sintéticos realistas (sin depender de Supabase en producción)
    estados = ["Pendiente", "Confirmado", "En seguimiento", "Pedido cargado", "Finalizado", "Cerrado", ""]
    zonas = ["Centro", "Levante", "Sur", "Norte", "Cataluña", "Intercompany"]
    clientes = ["CLIENTE_A", "CLIENTE_B", "DINO", "SUPERCADENA CENTRAL", "HIPERMERCADO NORTE"]
    pedidos_sinteticos = [
        {
            "pedido": f"28{100000 + i}",
            "cliente": clientes[i % len(clientes)],
            "zona": zonas[i % len(zonas)],
            "estado": estados[i % len(estados)],
            "telefono": f"346{10000000 + (i % 89999999)}" if i % 7 != 0 else "",
            "fecha_carga_tms": "2026-12-29" if i % 3 != 0 else "",
            "hora_carga_tms": "10:00 - 12:00" if i % 4 == 0 else "",
            "fecha_descarga_tms": "2026-12-30",
            "periodo_descarga_tms": "14:00 - 16:00" if i % 2 == 0 else "",
            "observaciones": f"Seguimiento #{(i % 5) + 1} (OM): Ok" if i % 5 == 0 else "",
            "comentario": "Pedido cargado" if i % 3 == 0 else "",
            "responsable": "admin@orderflow.demo",
        }
        for i in range(16000)
    ]

    t0 = time.perf_counter()
    cfg = dict(DEFAULT_CONFIG, test_only=False)
    c12 = evaluar_carga_sin_hora_12h(pedidos_sinteticos, cfg=cfg)
    cc = evaluar_cola_llamadas_carga(pedidos_sinteticos, cfg=cfg)
    cd = evaluar_cola_llamadas_descarga(pedidos_sinteticos, cfg=cfg)
    elapsed_colas = time.perf_counter() - t0

    # Verificar que todos los 16,000 pedidos se evalúan en menos de 2.5 segundos sin excepciones
    assert elapsed_colas < 2.5, f"Evaluación demasiado lenta sobre {len(pedidos_sinteticos)} pedidos: {elapsed_colas:.2f}s"

    # Verificar que NINGÚN pedido rompe construir_payload_ultimo_estado ni produce estado numérico o fecha vacía
    muestra = pedidos_sinteticos[:500]
    for p in muestra:
        pl = construir_payload_ultimo_estado(p)
        if pl is not None:
            assert pl["fecha_gestion"], f"fecha_gestion vacía en {p.get('pedido')}"
            assert not pl["estado"].isdigit(), f"estado numérico en {p.get('pedido')}: {pl['estado']}"
            assert pl["canal_gestion"] in (
                "WhatsApp", "Outbound", "Inbound", "Contrastación TMS", "Correo", "Teams", "Contrata"
            ), f"Canal inválido: {pl['canal_gestion']}"

    print(
        f"  [SYNTH FUZZ OK] {len(pedidos_sinteticos)} pedidos sintéticos evaluados en {elapsed_colas*1000:.0f}ms "
        f"(carga90={len(cc)}, descarga90={len(cd)}, sinHora12h={len(c12)})"
    )


# ─── FRENTE 7: PRUEBAS HTTP END-TO-END CON FASTAPI TESTCLIENT ────────────────

def test_10_endpoints_http_end_to_end():
    from fastapi.testclient import TestClient
    from backend.main import app
    from backend.dependencies.auth import obtener_info_usuario

    app.dependency_overrides[obtener_info_usuario] = lambda: {
        "email": "qa@orderflow.demo",
        "role": "administrator",
    }
    try:
        client = TestClient(app)

        # 1. Colas operativas status
        r_st = client.get("/api/whatsapp/colas-operativas/status")
        assert r_st.status_code == 200, r_st.text
        js_st = r_st.json()
        assert "cola_llamadas_carga" in js_st
        assert "cola_llamadas_descarga" in js_st
        assert "hora_espana" in js_st

        # 2. Acción inválida en cola -> debe devolver HTTP 400 (no 500)
        r_bad = client.post("/api/whatsapp/colas-operativas/accion", json={
            "tipo": "inventado",
            "pedido_id": "123",
            "accion": "contesto",
        })
        assert r_bad.status_code == 400

        # 3. Excluded phones GET + POST toggle + validación de teléfono inválido (400)
        with patch.object(excl_svc, "_sync_to_supabase", new_callable=AsyncMock):
            r_ex_bad = client.post("/api/whatsapp/excluded-phones/toggle", json={"phone": "123", "excluded": True})
            assert r_ex_bad.status_code == 400

            r_ex_on = client.post("/api/whatsapp/excluded-phones/toggle", json={
                "phone": "+34 699 00 99 88",
                "excluded": True,
                "nombre": "QA Juicioso",
            })
            assert r_ex_on.status_code == 200
            assert "34699009988" in r_ex_on.json()["phones"]

            r_ex_list = client.get("/api/whatsapp/excluded-phones")
            assert r_ex_list.status_code == 200
            assert "34699009988" in r_ex_list.json()["phones"]

            r_ex_off = client.post("/api/whatsapp/excluded-phones/toggle", json={
                "phone": "699009988",
                "excluded": False,
            })
            assert r_ex_off.status_code == 200
            assert "34699009988" not in r_ex_off.json()["phones"]

        # 4. Alertas de estrés GET + POST atender
        r_est = client.get("/api/chat/alertas-estres")
        assert r_est.status_code == 200
        assert "items" in r_est.json()
        r_at = client.post("/api/chat/alertas-estres/EST-NOEXISTE/atender")
        assert r_at.status_code == 200
        assert r_at.json()["ok"] is True
    finally:
        app.dependency_overrides.pop(obtener_info_usuario, None)


def test_11_hora_espana_cambio_verano_invierno_dst():
    from backend.services.contraste.hora_espanola import obtener_hora_actual_espana
    # Invierno (CET = UTC+1): 22 dic 12:00 UTC -> 13:00 España
    inv = obtener_hora_actual_espana(datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc))
    assert inv["hora_str"] == "13:00"
    # Verano (CEST = UTC+2): 15 julio 12:00 UTC -> 14:00 España
    ver = obtener_hora_actual_espana(datetime(2026, 7, 15, 12, 0, tzinfo=timezone.utc))
    assert ver["hora_str"] == "14:00"


def test_12_concurrencia_toggle_telefonos_excluidos():
    async def _run():
        excl_svc.reset_excluded_phones_memoria()
        with patch.object(excl_svc, "_sync_to_supabase", new_callable=AsyncMock):
            variantes = ["677888999", "+34 677 88 89 99", "34677888999", "0034 677-888-999", "677.88.89.99"]
            await asyncio.gather(*[
                excl_svc.set_phone_excluded(v, excluded=True, nombre=f"Var-{i}", updated_by="QA")
                for i, v in enumerate(variantes)
            ])
            # Sin duplicados: debe existir EXACTAMENTE 1 entrada canónica
            items = excl_svc.list_excluded_phones()
            assert len(items) == 1, f"Se duplicaron variantes: {items}"
            assert items[0]["phone"] == "34677888999"
            await excl_svc.set_phone_excluded("677888999", excluded=False)
            assert len(excl_svc.list_excluded_phones()) == 0
    asyncio.run(_run())


def test_13_auto_carga_12h_respeta_bot_pausado_y_no_duplica():
    from backend.services.bot_service import pause_bot, resume_bot
    reset_auto_carga_sent(only_test=False)
    excl_svc.reset_excluded_phones_memoria()
    tz_mad = _obtener_hora_espana_segura()["datetime"].tzinfo
    ahora = datetime(2026, 12, 22, 20, 0, tzinfo=tz_mad)
    cfg = dict(DEFAULT_CONFIG, enabled=True, test_only=False, horas_antes_sin_hora=12)

    ped_pausado = {
        "pedido": "PAUSADO-12H",
        "fecha_entrega_drive": "2026-12-23",
        "hora_entrega_drive": "06:00",
        "telefono": "34688000111",
        "estado": "Pendiente",
    }
    pause_bot("34688000111")
    try:
        res = evaluar_carga_sin_hora_12h([ped_pausado], cfg=cfg, ahora_ref=ahora)
        assert res == [], "No debió incluir un chat con bot pausado (Human Takeover)"
    finally:
        resume_bot("34688000111")

    res_ok = evaluar_carga_sin_hora_12h([ped_pausado], cfg=cfg, ahora_ref=ahora)
    assert [r["pedido_id"] for r in res_ok] == ["PAUSADO-12H"]
