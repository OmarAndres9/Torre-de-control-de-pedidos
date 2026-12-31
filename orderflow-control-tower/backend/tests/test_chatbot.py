# ==============================================================================
# TESTS AUTOMATIZADOS: ROBUSTEZ TÉCNICA DEL CHATBOT Y GATEWAY (FASES 1-5)
# ==============================================================================

import unittest
import asyncio
from unittest.mock import AsyncMock, patch, MagicMock
from fastapi.testclient import TestClient

from backend.main import (
    app,
    parsear_minutos_retraso,
    pause_bot,
    resume_bot,
    is_bot_paused,
    get_bot_pause_remaining_seconds,
    INTERNAL_API_KEY,
    obtener_info_usuario
)

class TestChatbotRobustness(unittest.TestCase):

    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides[obtener_info_usuario] = lambda: {"email": "gestor@orderflow.demo", "role": "administrator"}
        from backend.routers import chat as chat_router
        chat_router._NO_ACTIVE_ORDER_NOTIFIED_AT.clear()
        chat_router._LAST_BOT_REPLY_CACHE.clear()
        self._auto_patches = []

        def _ensure_mock(target_obj, attr_name, return_value=None):
            if not isinstance(getattr(target_obj, attr_name, None), (MagicMock, AsyncMock)):
                p = patch.object(target_obj, attr_name, new_callable=AsyncMock, return_value=return_value)
                p.start()
                self._auto_patches.append(p)

        p_gbot = patch(
            "backend.routers.chat.get_global_bot_state",
            new_callable=AsyncMock,
            return_value={"enabled": True, "test_only": False},
        )
        p_ollama = patch("backend.routers.chat.is_ollama_configured", return_value=False)
        p_gbot.start()
        p_ollama.start()
        self._auto_patches.extend([p_gbot, p_ollama])

        # Mockear llamadas a Supabase/Gateway que no estén ya parcheadas por el test individual
        _ensure_mock(chat_router.chat_repo, "is_message_processed", False)
        _ensure_mock(chat_router.chat_repo, "mark_message_processed", True)
        _ensure_mock(chat_router.chat_repo, "clean_old_processed_messages", 0)
        _ensure_mock(chat_router.chat_repo, "get_contexto", None)
        _ensure_mock(chat_router.chat_repo, "set_contexto", True)
        _ensure_mock(chat_router.chat_repo, "delete_contexto", True)
        _ensure_mock(chat_router.chat_repo, "get_messages_by_phone", [])
        _ensure_mock(chat_router.pedido_repo, "search_pedidos", [])
        _ensure_mock(chat_router.facade, "registrar_evento", True)
        _ensure_mock(chat_router, "_dispatch_whatsapp_bot_reply", None)

    def tearDown(self):
        for p in reversed(self._auto_patches):
            p.stop()
        app.dependency_overrides.pop(obtener_info_usuario, None)

    # ─── FASE 4: REGEX DE RETRASOS ─────────────────────────────────────────────
    def test_parsear_retrasos_minutos(self):
        self.assertEqual(parsear_minutos_retraso("tardare 30 min"), 30)
        self.assertEqual(parsear_minutos_retraso("retraso de 45 minutos por atasco"), 45)
        self.assertEqual(parsear_minutos_retraso("demora 15 min"), 15)
        self.assertEqual(parsear_minutos_retraso("atasco 20 min"), 20)
        self.assertEqual(parsear_minutos_retraso("llegare 10 min tarde"), 10)
        self.assertEqual(parsear_minutos_retraso("llegare 10 min", strict_context=False), 10)

    def test_parsear_retrasos_horas(self):
        self.assertEqual(parsear_minutos_retraso("tardare 1 h"), 60)
        self.assertEqual(parsear_minutos_retraso("retraso 2 horas"), 120)
        self.assertEqual(parsear_minutos_retraso("demora 1 hora"), 60)

    def test_parsear_sin_retraso(self):
        self.assertIsNone(parsear_minutos_retraso("hola buenos dias"))
        self.assertIsNone(parsear_minutos_retraso("CONFIRMO PEDIDO"))
        self.assertIsNone(parsear_minutos_retraso("1"))
        self.assertIsNone(parsear_minutos_retraso("5 Todo descargado en orden"))

    # ─── FASE 4: HUMAN TAKEOVER Y TIMEOUT 30 MIN ───────────────────────────────
    def test_human_takeover_flow(self):
        test_phone = "34612345678"
        
        # Inicialmente bot activo
        resume_bot(test_phone)
        self.assertFalse(is_bot_paused(test_phone))
        self.assertEqual(get_bot_pause_remaining_seconds(test_phone), 0)

        # Operador escribe -> bot pausado
        pause_bot(test_phone, duration=1800)
        self.assertTrue(is_bot_paused(test_phone))
        remaining = get_bot_pause_remaining_seconds(test_phone)
        self.assertTrue(1750 <= remaining <= 1800)

        # Reanudar bot manualmente
        resume_bot(test_phone)
        self.assertFalse(is_bot_paused(test_phone))
        self.assertEqual(get_bot_pause_remaining_seconds(test_phone), 0)

    # ─── FASE 1: SEGURIDAD ENTRE MICROSERVICIOS ────────────────────────────────
    def test_security_header_required(self):
        payload = {
            "telefono": "34612345678",
            "texto": "hola"
        }
        # Sin header -> 401 Unauthorized
        res_unauthorized = self.client.post("/api/chat/incoming", json=payload)
        self.assertEqual(res_unauthorized.status_code, 401)

        # Con header incorrecto -> 401 Unauthorized
        res_bad_key = self.client.post("/api/chat/incoming", json=payload, headers={"X-Internal-API-Key": "wrong_key"})
        self.assertEqual(res_bad_key.status_code, 401)

    # ─── FASE 2: IDEMPOTENCIA PERSISTENTE ──────────────────────────────────────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    def test_idempotency_duplicate_message(self, mock_mark, mock_is_processed):
        mock_is_processed.return_value = True  # Simula mensaje duplicado
        
        payload = {
            "message_id": "msg-duplicate-12345",
            "telefono": "34612345678",
            "texto": "1"
        }
        res = self.client.post(
            "/api/chat/incoming",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue(data.get("already_processed"))
        mock_mark.assert_not_called()

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_albaran_receipt(self, mock_insert, mock_update, mock_get_by_id, mock_mark, mock_is_processed):
        mock_is_processed.return_value = False
        mock_insert.return_value = {"id": "test-msg-1"}
        mock_update.return_value = {"pedido": "OK"}
        mock_get_by_id.return_value = {
            "pedido": "28716567",
            "estado": "En ruta",
            "nombre_destino": "Destino Test"
        }

        albaran_url = "https://example.supabase.co/storage/v1/object/public/albaranes/albaran_test.jpg"
        payload = {
            "message_id": "msg-albaran-999",
            "pedido_id": "28716567",
            "telefono": "34600112233",
            "texto": "📷 [Foto / Albarán recibido]",
            "albaran_url": albaran_url
        }
        res = self.client.post(
            "/api/chat/incoming",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue(data.get("albaran_recibido"))
        mock_update.assert_called()
        update_args = mock_update.call_args[1]["update_data"]
        self.assertTrue(update_args.get("tiene_albaran"))
        self.assertEqual(update_args.get("estado_albaran"), "Recibido")
        self.assertEqual(update_args.get("albaran_documento_url"), albaran_url)
        self.assertEqual(update_args.get("estado"), "En seguimiento")
        self.assertEqual(update_args.get("estado_transporte"), "En destino")
        self.assertEqual(update_args.get("estado_pedido"), "Descargado")
        self.assertIn("pendiente de revisión", data.get("bot_reply", "").lower())
        self.assertNotIn("cerramos tu viaje", data.get("bot_reply", "").lower())

    # ─── FASE 2: MÚLTIPLES VIAJES Y CONTEXTO EXPIRACIÓN ───────────────────────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.set_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_seleccion_viaje_context(self, mock_insert, mock_set_ctx, mock_get_ctx, mock_mark, mock_is_proc):
        mock_is_proc.return_value = False
        mock_insert.return_value = {"id": "test-msg-2"}
        # Simular contexto activo con 2 viajes
        mock_get_ctx.return_value = {
            "estado": "SELECCION_VIAJE",
            "viajes_opciones": [
                {"pedido": "28111111", "nombre_destino": "Madrid Planta 1"},
                {"pedido": "28222222", "nombre_destino": "Valencia Muelle 2"}
            ]
        }

        # Conductor selecciona opción "2"
        payload = {
            "message_id": "msg-ctx-option-2",
            "telefono": "34600998877",
            "texto": "2"
        }
        res = self.client.post(
            "/api/chat/incoming",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        # Debe haber fijado el viaje seleccionado en contexto por 15 min
        mock_set_ctx.assert_called()
        self.assertEqual(mock_set_ctx.call_args.args[0], "34600998877")
        self.assertEqual(mock_set_ctx.call_args.args[1], "VIAJE_SELECCIONADO")
        viajes_fijados = mock_set_ctx.call_args.args[2]
        self.assertEqual(str(viajes_fijados[0].get("pedido")), "28222222")

    # ─── CONFIRMACIÓN AUTOMÁTICA EN PRIMER MENSAJE ────────────────────────────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_confirmacion_automatica_primer_mensaje(self, mock_insert, mock_update, mock_get_by_id, mock_get_ctx, mock_mark, mock_is_proc):
        phone = "34699887766"
        resume_bot(phone)
        mock_is_proc.return_value = False
        # Simula que Tráfico ya envió el mensaje de asignación/despacho al chofer
        mock_get_ctx.return_value = {"estado": "ESPERANDO_CONFIRMACION_DESPACHO", "viajes_opciones": [{"pedido": "28999999"}]}
        mock_insert.return_value = {"id": "test-msg-confirm"}
        mock_update.return_value = {"pedido": "OK"}
        mock_get_by_id.return_value = {
            "pedido": "28999999",
            "estado": "Pendiente",
            "nombre_destino": "San Fernando",
            "remolque": "9999-BOT"
        }

        # Conductor responde "ok" o "listo" al primer mensaje de asignación
        payload = {
            "message_id": "msg-confirm-ok-1",
            "pedido_id": "28999999",
            "telefono": phone,
            "texto": "ok recibido"
        }
        res = self.client.post(
            "/api/chat/incoming",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("Ya dejamos confirmado tu viaje", data.get("bot_reply", ""))
        self.assertIn("28999999", data.get("bot_reply", ""))
        mock_update.assert_called()
        update_args = mock_update.call_args[1]["update_data"]
        self.assertEqual(update_args.get("estado"), "Confirmado")

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.get_messages_by_phone", new_callable=AsyncMock)
    def test_chofer_responde_ok_sin_solicitud_trafico_no_confirma(self, mock_get_msgs, mock_insert, mock_update, mock_get_by_id, mock_get_ctx, mock_mark, mock_is_proc):
        """Regla estricta: Si Tráfico NO envió la solicitud de aceptación/despacho, un 'ok' del chofer NO confirma el pedido."""
        phone = "34699887755"
        resume_bot(phone)
        mock_is_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_get_msgs.return_value = []  # Tráfico nunca envió plantilla de despacho
        mock_insert.return_value = {"id": "test-msg-sin-solicitud"}
        mock_get_by_id.return_value = {
            "pedido": "28888888",
            "estado": "Pendiente",
            "nombre_destino": "San Fernando"
        }

        payload = {
            "message_id": "msg-no-solicitud-1",
            "pedido_id": "28888888",
            "telefono": phone,
            "texto": "ok"
        }
        res = self.client.post(
            "/api/chat/incoming",
            json=payload,
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        # NUNCA debe confirmar
        self.assertNotIn("PEDIDO CONFIRMADO CON ÉXITO", data.get("bot_reply", ""))
        self.assertIn("Mensaje recibido para viaje #28888888", data.get("bot_reply", ""))
        # update_pedido no debe haber cambiado el estado a Confirmado
        if mock_update.called:
            update_data = mock_update.call_args[1].get("update_data", {})
            self.assertNotEqual(update_data.get("estado"), "Confirmado")

    # ─── PRUEBAS DE PALABRAS CLAVE SIMPLIFICADAS Y MENÚ ───────────────────────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_palabras_clave_simplificadas(self, mock_insert, mock_update, mock_get_by_id, mock_get_ctx, mock_mark, mock_is_proc):
        phone = "34655443322"
        resume_bot(phone)
        mock_is_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_insert.return_value = {"id": "test-kw-1"}
        mock_update.return_value = {"pedido": "OK"}
        mock_get_by_id.return_value = {
            "pedido": "28777777",
            "estado": "Confirmado",
            "nombre_destino": "Valencia Centro",
            "remolque": "7777-KWD"
        }

        # 1. Probar palabra clave 'CARGA'
        res_carga = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "kw-carga-1", "pedido_id": "28777777", "telefono": phone, "texto": "CARGA"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_carga.status_code, 200)
        self.assertIn("cargado", res_carga.json().get("bot_reply", "").lower())
        self.assertEqual(mock_update.call_args[1]["update_data"]["estado"], "Pedido cargado")

        # 2. Probar palabra clave 'RUTA'
        res_ruta = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "kw-ruta-1", "pedido_id": "28777777", "telefono": phone, "texto": "en ruta ya"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_ruta.status_code, 200)
        self.assertIn("en ruta", res_ruta.json().get("bot_reply", "").lower())
        self.assertEqual(mock_update.call_args[1]["update_data"]["estado"], "Seguimiento 2")

        # 3. Probar palabra clave 'DESCARGA'
        res_desc = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "kw-desc-1", "pedido_id": "28777777", "telefono": phone, "texto": "ya descargue"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_desc.status_code, 200)
        self.assertIn("descargado", res_desc.json().get("bot_reply", "").lower())
        self.assertEqual(mock_update.call_args[1]["update_data"]["estado"], "En seguimiento")
        self.assertEqual(mock_update.call_args[1]["update_data"]["estado_pedido"], "Descargado")

        # 4. Probar comando 'MENU' o 'AYUDA'
        res_menu = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "kw-menu-1", "pedido_id": "28777777", "telefono": phone, "texto": "menu"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_menu.status_code, 200)
        self.assertIn("MENÚ OPERATIVO RÁPIDO", res_menu.json().get("bot_reply", ""))
        self.assertIn("CARGA", res_menu.json().get("bot_reply", ""))
        self.assertIn("RUTA", res_menu.json().get("bot_reply", ""))
        self.assertIn("DESCARGA", res_menu.json().get("bot_reply", ""))

    # ─── PRUEBAS DE ACCIONES RÁPIDAS Y REVISIÓN DE ALBARANES ──────────────────
    @patch("backend.main.proxy_whatsapp_send_direct", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.facade.registrar_evento", new_callable=AsyncMock)
    def test_quick_action_ping(self, mock_reg, mock_get_by_id, mock_send_wa):
        mock_get_by_id.return_value = {
            "pedido": "28111222",
            "telefono": "34611223344",
            "nombre_destino": "Zaragoza Plataforma"
        }
        mock_send_wa.return_value = {"success": True, "status": "sent"}

        res = self.client.post(
            "/api/whatsapp/quick-action",
            json={"pedido_id": "28111222", "action_type": "ping_estado"},
            headers={"Authorization": "Bearer mock-token"}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue(data.get("success"))
        self.assertEqual(data.get("action"), "ping_estado")
        self.assertIn("OrderFlow Tráfico", data.get("text", ""))
        self.assertTrue(mock_send_wa.called)

    @patch("backend.routers.pedidos.send_whatsapp_direct", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.facade.registrar_evento", new_callable=AsyncMock)
    def test_albaran_review_flow(self, mock_reg, mock_get_by_id, mock_update, mock_send_wa):
        mock_get_by_id.return_value = {
            "pedido": "28333444",
            "telefono": "34699887766",
            "estado_albaran": "Recibido",
            "tiene_albaran": True
        }
        mock_update.return_value = {"pedido": "OK"}
        mock_send_wa.return_value = {"success": True}

        # 1. Probar Aprobación de Albarán
        res_ok = self.client.post(
            "/api/pedidos/28333444/albaran-review",
            json={"action": "aprobar"},
            headers={"Authorization": "Bearer mock-token"}
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json().get("estado_albaran"), "Validado")

        # 2. Probar Rechazo por foto borrosa con WhatsApp automático
        res_rej = self.client.post(
            "/api/pedidos/28333444/albaran-review",
            json={"action": "rechazar_borroso", "motivo": "Foto desenfocada"},
            headers={"Authorization": "Bearer mock-token"}
        )
        self.assertEqual(res_rej.status_code, 200)
        self.assertEqual(res_rej.json().get("estado_albaran"), "Requiere nueva foto")
        self.assertTrue(mock_send_wa.called)

    # ─── PRUEBA BYPASS HUMAN TAKEOVER PARA CONFIRMACIÓN Y ALBARÁN ───────────
    @patch("backend.main.proxy_whatsapp_send_direct", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_human_takeover_bypass_confirmacion(self, mock_insert, mock_update, mock_get_by_id, mock_get_ctx, mock_mark, mock_is_proc, mock_send_wa):
        phone = "34677112233"
        # 1. Simular operador intervino y pausó el bot
        pause_bot(phone)
        self.assertTrue(is_bot_paused(phone))

        mock_is_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_insert.return_value = {"id": "msg-bypass-1"}
        mock_update.return_value = {"pedido": "OK"}
        mock_send_wa.return_value = {"success": True}
        mock_get_by_id.return_value = {
            "pedido": "28998877",
            "estado": "Disponible",
            "telefono": phone,
            "periodo_descarga_tms": "08:00 - 14:00"
        }

        # 2. Chofer responde "CONFIRMO PEDIDO"
        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "bypass-msg-1", "pedido_id": "28998877", "telefono": phone, "texto": "CONFIRMO PEDIDO"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()

        # Debe responder afirmativamente al chofer (NO quedar en el limbo)
        self.assertIn("Ya dejamos confirmado tu viaje", data.get("bot_reply", ""))
        self.assertEqual(mock_update.call_args[1]["update_data"]["estado"], "Confirmado")
        self.assertIn("fecha_confirmacion_chofer", mock_update.call_args[1]["update_data"])

        # Y el bot DEBE PERMANECER PAUSADO para no interrumpir al gestor en charlas libres posteriores
        self.assertTrue(is_bot_paused(phone))

    def test_evaluar_cumplimiento_descarga(self):
        from backend.services.bot_service import evaluar_cumplimiento_descarga
        # Descarga dentro de horario (11:30 vs ventana 08:00 - 14:00)
        self.assertEqual(evaluar_cumplimiento_descarga("08:00 - 14:00", "11:30"), "Descargó dentro de horario")
        # Descarga con margen de cortesía (14:10 vs 14:00)
        self.assertEqual(evaluar_cumplimiento_descarga("08:00 - 14:00", "14:10"), "Descargó dentro de horario")
        # Descarga fuera de horario (14:45 vs 14:00)
        self.assertEqual(evaluar_cumplimiento_descarga("08:00 - 14:00", "14:45"), "Descargó fuera de horario (+45m)")
        # Ventana completa
        self.assertEqual(evaluar_cumplimiento_descarga("00:00 - 23:59", "18:00"), "Descargó dentro de horario")
        
        # Con fechas: Descarga fuera de fecha (cita 2026-10-06 vs descarga 2026-10-15)
        self.assertEqual(
            evaluar_cumplimiento_descarga("10:00 - 10:00", "10:00", fecha_pactada="2026-10-06", fecha_descarga="2026-10-15"),
            "Descargó fuera de fecha (+9d)"
        )
        # Con fechas formato español DD/MM/YYYY
        self.assertEqual(
            evaluar_cumplimiento_descarga("00:00 - 23:59", "10:00", fecha_pactada="06/10/2026", fecha_descarga="15/10/2026"),
            "Descargó fuera de fecha (+9d)"
        )
        # Con fechas: Descarga el mismo día dentro de hora
        self.assertEqual(
            evaluar_cumplimiento_descarga("10:00 - 10:00", "09:50", fecha_pactada="2026-10-15", fecha_descarga="2026-10-15"),
            "Descargó dentro de horario"
        )
        # Con fechas: Descarga anticipada el día anterior
        self.assertEqual(
            evaluar_cumplimiento_descarga("10:00 - 10:00", "16:00", fecha_pactada="2026-10-16", fecha_descarga="2026-10-15"),
            "Descargó dentro de horario (anticipado)"
        )

    # ─── PRUEBAS NUEVAS: FLUJO 2-PASOS RETRASO, RECLAMACIONES Y VIGILANCIA ────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.set_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.delete_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_opcion_4_flujo_dos_pasos(self, mock_ins, mock_upd, mock_get_p, mock_del_ctx, mock_set_ctx, mock_get_ctx, mock_mark, mock_proc):
        phone = "34611002233"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-4-1"}
        mock_upd.return_value = {"pedido": "OK"}
        pedido_sample = {
            "pedido": "28444444",
            "estado": "En curso",
            "nombre_destino": "Mercados Ibéricos Silla"
        }
        mock_get_p.return_value = pedido_sample

        # Paso 1: Conductor escribe "4"
        res_step1 = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "step1-4", "pedido_id": "28444444", "telefono": phone, "texto": "4"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_step1.status_code, 200)
        self.assertIn("¿Cuál es el retraso o qué te pasó?", res_step1.json().get("bot_reply", ""))
        mock_set_ctx.assert_called_with(phone, "ESPERANDO_MOTIVO_RETRASO", [pedido_sample], ttl_minutes=15)

        # Paso 2: Conductor responde "se pinchó una rueda en la A-7"
        mock_get_ctx.return_value = {
            "phone": phone,
            "estado": "ESPERANDO_MOTIVO_RETRASO",
            "viajes_opciones": [pedido_sample]
        }
        res_step2 = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "step2-4", "telefono": phone, "texto": "se pinchó una rueda en la A-7"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_step2.status_code, 200)
        self.assertIn("Anotado", res_step2.json().get("bot_reply", ""))
        self.assertIn("se pinchó una rueda en la A-7", res_step2.json().get("bot_reply", ""))
        mock_del_ctx.assert_called_with(phone)
        upd_data = mock_upd.call_args[1]["update_data"]
        self.assertTrue(upd_data.get("alerta2"))
        self.assertIn("se pinchó una rueda", upd_data.get("alerta", ""))

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_deteccion_reclamaciones(self, mock_ins, mock_upd, mock_get_p, mock_get_ctx, mock_mark, mock_proc):
        phone = "34611002244"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-rec-1"}
        mock_upd.return_value = {"pedido": "OK"}
        mock_get_p.return_value = {
            "pedido": "28555555",
            "estado": "En destino",
            "nombre_destino": "SuperCadena Central Abrera"
        }

        # "rechazo" (sin frases de escalado directo) debe registrar la reclamación y avisar a Tráfico
        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "rec-1", "pedido_id": "28555555", "telefono": phone, "texto": "tengo un rechazo en la entrega"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        reply = res.json().get("bot_reply", "")
        self.assertIn("Reclamación registrada", reply)
        self.assertIn("reservas firmadas", reply)
        upd_data = mock_upd.call_args[1]["update_data"]
        self.assertTrue(upd_data.get("alerta2"))
        self.assertIn("Reclamación", upd_data.get("alerta", ""))

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.delete_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_palet_roto_escala_directo_a_gestor(self, mock_ins, mock_upd, mock_get_p, mock_del_ctx, mock_get_ctx, mock_mark, mock_proc):
        """"palet roto" está en frases_humano (incidencia grave): el bot se pausa y pasa el chat al gestor."""
        phone = "34611002266"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-rec-2"}
        mock_upd.return_value = {"pedido": "OK"}
        mock_get_p.return_value = {"pedido": "28555556", "estado": "En destino", "nombre_destino": "SuperCadena Central Abrera"}

        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "rec-2", "pedido_id": "28555556", "telefono": phone, "texto": "tengo un rechazo por palet roto"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        self.assertIn("gestor de Tráfico", res.json().get("bot_reply", ""))
        self.assertTrue(is_bot_paused(phone))
        resume_bot(phone)

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_modo_vigilancia_solo_gestor(self, mock_ins, mock_upd, mock_get_p, mock_get_ctx, mock_mark, mock_proc):
        phone = "34611002255"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-sg-1"}
        mock_upd.return_value = {"pedido": "OK"}
        mock_get_p.return_value = {
            "pedido": "28666666",
            "estado": "En curso",
            "modo_vigilancia_bot": "SOLO_GESTOR",
            "nombre_destino": "Distribuidora Sur Cheste"
        }

        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "sg-1", "pedido_id": "28666666", "telefono": phone, "texto": "hola ya estoy aqui"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        # En modo SOLO_GESTOR el bot debe permanecer completamente mudo
        self.assertEqual(res.json().get("bot_reply"), "")

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.search_pedidos", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_bloqueo_viajes_fantasmas_sin_pedido_activo(self, mock_ins, mock_upd, mock_get_p, mock_search, mock_get_ctx, mock_mark, mock_proc):
        phone = "34699999999"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-unassigned-1"}
        mock_get_p.return_value = None
        mock_search.return_value = []

        # 1. Usuario sin pedido activo escribe "Ok" -> silencio limpio anti-spam, nunca #N/D
        res_ok = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "unassigned-ok-1", "telefono": phone, "texto": "Ok"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_ok.status_code, 200)
        data_ok = res_ok.json()
        self.assertEqual(data_ok.get("bot_reply", ""), "")
        self.assertNotIn("#N/D", data_ok.get("bot_reply", ""))
        mock_upd.assert_not_called()

        # 2. Usuario sin pedido activo escribe "1" -> silencio limpio anti-spam, nunca #N/D
        res_uno = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "unassigned-uno-1", "telefono": phone, "texto": "1"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_uno.status_code, 200)
        data_uno = res_uno.json()
        self.assertEqual(data_uno.get("bot_reply", ""), "")
        self.assertNotIn("#N/D", data_uno.get("bot_reply", ""))

        # 3. Usuario sin pedido activo saluda ("Hola") -> responde sin error 500 (_time.time())
        res_hola = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "unassigned-hola-1", "telefono": phone, "texto": "Hola"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res_hola.status_code, 200)
        self.assertIn("No encontramos ningún viaje activo", res_hola.json().get("bot_reply", ""))

    # ─── GESTIÓN DE TRANSPORTE Y SINCRONIZACIÓN A TMS (OPCIÓN 6) ────────
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_cambio_matricula_directo_opcion_6(self, mock_ins, mock_upd, mock_get_p, mock_get_ctx, mock_mark, mock_proc):
        phone = "34612349988"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-transp-1"}
        mock_upd.return_value = {"pedido": "OK"}
        mock_get_p.return_value = {
            "pedido": "28555111",
            "estado": "Confirmado",
            "matricula": "9999AAA",
            "remolque": "R8888BBB",
            "nombre_destino": "SuperCadena Central San Isidro"
        }

        # Chofer escribe '6 1234BBB' para corregir la matrícula directamente
        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "transp-1", "pedido_id": "28555111", "telefono": phone, "texto": "6 1234BBB"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("Matrícula actualizada a *1234BBB*", data.get("bot_reply", ""))
        # Verificar que se actualizó el campo matricula en pedido_repo
        mock_upd.assert_called_once()
        args, kwargs = mock_upd.call_args
        self.assertEqual(kwargs.get("update_data", {}).get("matricula"), "1234BBB")

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.set_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_cambio_datos_menu_interactivo_opcion_6(self, mock_ins, mock_upd, mock_get_p, mock_set_ctx, mock_get_ctx, mock_mark, mock_proc):
        phone = "34612349988"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-transp-2"}
        mock_upd.return_value = {"pedido": "OK"}
        mock_get_p.return_value = {
            "pedido": "28555222",
            "estado": "En ruta",
            "matricula": "9999AAA",
            "remolque": "R8888BBB",
            "nombre_destino": "Mercados Ibéricos Silla"
        }

        # Chofer escribe solo '6' para ver el submenú de datos
        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "transp-2", "pedido_id": "28555222", "telefono": phone, "texto": "6"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("ACTUALIZAR DATOS DE VIAJE #28555222", data.get("bot_reply", ""))
        self.assertIn("1️⃣ Matrícula Tractora", data.get("bot_reply", ""))
        self.assertIn("2️⃣ Matrícula Remolque", data.get("bot_reply", ""))
        mock_set_ctx.assert_called_once_with(phone, "ESPERANDO_TIPO_CAMBIO_TRANSPORTE", [mock_get_p.return_value], ttl_minutes=15)

    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.search_pedidos", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_desambiguacion_pedido_finalizado_vs_activo(self, mock_ins, mock_upd, mock_get_p, mock_search, mock_get_ctx, mock_mark, mock_proc):
        """
        Prueba que si un conductor tiene 1 pedido finalizado y 1 pedido activo en seguimiento,
        el bot descarta el finalizado y asocia automáticamente el mensaje al pedido ACTIVO.
        """
        phone = "34612349900"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-desamb-1"}
        mock_upd.return_value = {"pedido": "OK"}

        ped_finalizado = {
            "pedido": "28111111",
            "estado": "Finalizado",
            "estado_pedido": "Descargado",
            "nombre_destino": "Destino Antiguo"
        }
        ped_activo = {
            "pedido": "28222222",
            "estado": "En ruta",
            "estado_pedido": "En tránsito",
            "nombre_destino": "SuperCadena Central Valencia",
            "periodo_descarga_tms": "14:00 - 16:00"
        }

        # Incluso si el gateway mandó el ID del finalizado
        mock_get_p.return_value = ped_finalizado
        mock_search.return_value = [ped_finalizado, ped_activo]

        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "desamb-1", "pedido_id": "28111111", "telefono": phone, "texto": "4 atasco 30 min"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        # Verificar que NO respondió que el viaje está finalizado
        self.assertNotIn("ya se encuentra *Finalizado*", data.get("bot_reply", ""))
        # Verificar que el mensaje se asoció y actualizó sobre el viaje ACTIVO
        self.assertIn("28222222", data.get("bot_reply", ""))
        args, kwargs = mock_upd.call_args
        self.assertEqual(kwargs.get("pedido"), "28222222")

    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    def test_chofer_responde_no_en_ruta_sin_retraso(self, mock_upd, mock_get_p, mock_proc, mock_ins):
        """Verifica que si un chofer en ruta responde 'no' (a la consulta de retraso), el bot NO confirme el pedido erróneamente."""
        phone = "34612349911"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_ins.return_value = {"id": "msg-no-1"}
        mock_upd.return_value = {"pedido": "OK"}

        ped_en_ruta = {
            "pedido": "99000209",
            "estado": "En seguimiento",
            "estado_pedido": "En tránsito",
            "nombre_destino": "COVALCO TOLEDO",
            "periodo_descarga_tms": "12:00 - 14:00"
        }
        mock_get_p.return_value = ped_en_ruta

        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "msg-no-1", "pedido_id": "99000209", "telefono": phone, "texto": "no"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY}
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        bot_reply = data.get("bot_reply", "")
        # NUNCA debe decir "PEDIDO CONFIRMADO CON ÉXITO"
        self.assertNotIn("PEDIDO CONFIRMADO CON ÉXITO", bot_reply)
        # Debe confirmar que va en hora sin novedad
        self.assertIn("llegas a tiempo", bot_reply)
        self.assertIn("99000209", bot_reply)

    @patch("backend.services.estres_conductor_service.registrar_alerta_estres_interna")
    @patch("backend.main.chat_repo.get_messages_by_phone", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.delete_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.search_pedidos", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_estres_preventivo_ejecuta_sin_error_es_grupo(
        self, mock_ins, mock_upd, mock_get_p, mock_search, mock_del_ctx, mock_get_ctx, mock_mark, mock_proc, mock_hist, mock_reg_alerta
    ):
        """Regresión: es_grupo debe estar definido en /api/chat/incoming para que el detector de estrés y sanitizador corran."""
        phone = "34611223344"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_ins.return_value = {"id": "msg-estres-1"}
        mock_upd.return_value = {"pedido": "28990011"}
        mock_reg_alerta.return_value = {"id": "alerta-1", "prioridad": "ALTA"}
        mock_hist.return_value = [
            {"direccion": "entrada", "texto": "Llevo 3 horas esperando en el muelle y nadie me atiende"},
            {"direccion": "entrada", "texto": "Esto es una vergüenza, siempre el mismo desastre con ustedes"},
        ]
        ped = {
            "pedido": "28990011",
            "estado": "En seguimiento",
            "estado_pedido": "En muelle",
            "nombre_destino": "PLATAFORMA VALENCIA",
            "telefono": phone,
        }
        mock_get_p.return_value = ped
        mock_search.return_value = [ped]

        res = self.client.post(
            "/api/chat/incoming",
            json={
                "message_id": "msg-estres-reg-1",
                "pedido_id": "28990011",
                "telefono": phone,
                "texto": "Estoy harto y desesperado, me voy a largar del muelle ya mismo!!",
            },
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
        )
        self.assertEqual(res.status_code, 200)
        # El detector de estrés debe haberse ejecutado y registrado alerta interna + pausado el bot
        mock_reg_alerta.assert_called_once()
        self.assertTrue(is_bot_paused(phone))
        # No debe delatar que es un bot ni mencionar análisis emocional
        reply_low = res.json().get("bot_reply", "").lower()
        self.assertNotIn("bot", reply_low)
        self.assertNotIn("estrés", reply_low)
        resume_bot(phone)

    @patch("backend.routers.chat.broadcast_chat_event", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.is_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.search_pedidos", new_callable=AsyncMock)
    @patch("backend.main.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.main.chat_repo.insert_message", new_callable=AsyncMock)
    def test_sin_viaje_activo_silencio_guarda_mensaje_y_notifica_gestor(
        self, mock_ins, mock_get_p, mock_search, mock_get_ctx, mock_mark, mock_proc, mock_sse
    ):
        """Confirma que un mensaje en silencio (sin viaje activo) sí se guarda en BD y se emite por SSE al gestor."""
        phone = "34699000999"
        resume_bot(phone)
        mock_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_get_p.return_value = None
        mock_search.return_value = []
        mock_ins.return_value = {
            "id": "msg-silent-1",
            "telefono": phone,
            "direccion": "entrada",
            "texto": "Ok gracias",
        }

        res = self.client.post(
            "/api/chat/incoming",
            json={"message_id": "silent-vis-1", "telefono": phone, "texto": "Ok gracias"},
            headers={"X-Internal-API-Key": INTERNAL_API_KEY},
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        # El bot guarda silencio hacia el conductor
        self.assertEqual(data.get("bot_reply", ""), "")
        # El mensaje entrante SÍ se persiste en mensajes_chat
        mock_ins.assert_called_once()
        kw = mock_ins.call_args.kwargs
        self.assertEqual(kw.get("direccion"), "entrada")
        self.assertEqual(kw.get("telefono"), phone)
        self.assertEqual(kw.get("texto"), "Ok gracias")
        # Y SÍ se notifica al panel del gestor por SSE (new_message + chat_status_updated)
        eventos = [c.args[0] for c in mock_sse.call_args_list]
        self.assertIn("new_message", eventos)
        self.assertIn("chat_status_updated", eventos)

if __name__ == "__main__":
    unittest.main()


