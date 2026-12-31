# ==============================================================================
# TESTS FASE 2: REGLA UNIFICADA DE ALBARÁN
# Recibir (WhatsApp foto, texto y subida web), rechazar, reenviar, aprobar,
# duplicados y exclusión de avisos automáticos de carga/descarga.
# ==============================================================================

import unittest
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from backend.main import app, INTERNAL_API_KEY, obtener_info_usuario, resume_bot
from backend.routers import chat as chat_router
from backend.services.auto_carga_service import (
    DEFAULT_CONFIG,
    evaluar_carga_sin_hora_12h,
    evaluar_cola_llamadas_carga,
    evaluar_cola_llamadas_descarga,
)
from backend.services.consolidado_service import _es_pedido_cerrado
from backend.repositories.chat_repo import ahora_operativa_madrid
from backend.services.seguimiento_service import es_pedido_cerrado_o_finalizado


class TestReglaAlbaran(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        app.dependency_overrides[obtener_info_usuario] = lambda: {
            "email": "gestor@orderflow.demo",
            "role": "administrator",
            "nombre": "Gestor Test",
        }
        chat_router._NO_ACTIVE_ORDER_NOTIFIED_AT.clear()
        chat_router._LAST_BOT_REPLY_CACHE.clear()
        self._patches = [
            patch("backend.routers.chat.get_global_bot_state", new_callable=AsyncMock, return_value={"enabled": True, "test_only": False}),
            patch("backend.routers.chat.is_ollama_configured", return_value=False),
            patch.object(chat_router.chat_repo, "clean_old_processed_messages", new_callable=AsyncMock, return_value=0),
            patch.object(chat_router.chat_repo, "get_messages_by_phone", new_callable=AsyncMock, return_value=[]),
            patch.object(chat_router.chat_repo, "delete_contexto", new_callable=AsyncMock, return_value=True),
            patch.object(chat_router.chat_repo, "set_contexto", new_callable=AsyncMock, return_value=True),
            patch.object(chat_router, "_dispatch_whatsapp_bot_reply", new_callable=AsyncMock, return_value=None),
            patch("backend.routers.chat.broadcast_chat_event", new_callable=AsyncMock),
            patch("backend.routers.pedidos.broadcast_chat_event", new_callable=AsyncMock),
            patch("backend.routers.pedidos.programar_sync_inversa_pedido"),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self):
        for p in reversed(self._patches):
            p.stop()
        app.dependency_overrides.pop(obtener_info_usuario, None)

    def test_ciclo_completo_recibir_rechazar_reenviar_aprobar_y_duplicado(self):
        """Prueba end-to-end: recibir foto -> duplicado -> rechazar -> reenviar foto -> aprobar."""
        phone = "34644556677"
        resume_bot(phone)
        pedido_state = {
            "pedido": "28900101",
            "telefono": phone,
            "estado": "Seguimiento 2",
            "estado_pedido": "En tránsito",
            "estado_transporte": "En ruta",
            "estado_albaran": "Pendiente",
            "tiene_albaran": False,
            "nombre_destino": "SUPERCADENA CENTRAL RIBARROJA",
        }
        processed_ids = set()

        async def fake_is_proc(mid):
            return mid in processed_ids

        async def fake_mark_proc(mid, background=True):
            processed_ids.add(mid)
            return True

        async def fake_get_by_pedido(pid):
            return dict(pedido_state) if str(pid) == "28900101" else None

        async def fake_search(term, limit=10):
            return [dict(pedido_state)]

        async def fake_update(pedido, update_data):
            pedido_state.update(update_data)
            return dict(pedido_state)

        with (
            patch.object(chat_router.chat_repo, "is_message_processed", side_effect=fake_is_proc),
            patch.object(chat_router.chat_repo, "mark_message_processed", side_effect=fake_mark_proc),
            patch.object(chat_router.chat_repo, "get_contexto", new_callable=AsyncMock, return_value=None),
            patch.object(chat_router.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m1"}),
            patch.object(chat_router.pedido_repo, "get_by_pedido", side_effect=fake_get_by_pedido),
            patch.object(chat_router.pedido_repo, "search_pedidos", side_effect=fake_search),
            patch.object(chat_router.pedido_repo, "update_pedido", side_effect=fake_update),
            patch.object(chat_router.facade, "registrar_evento", new_callable=AsyncMock, return_value=True),
            patch("backend.routers.pedidos.pedido_repo.get_by_pedido", side_effect=fake_get_by_pedido),
            patch("backend.routers.pedidos.pedido_repo.update_pedido", side_effect=fake_update),
            patch("backend.routers.pedidos.facade.registrar_evento", new_callable=AsyncMock, return_value=True),
            patch("backend.routers.pedidos.send_whatsapp_direct", new_callable=AsyncMock, return_value={"success": True}) as mock_wa,
        ):
            # 1. RECIBIR foto por WhatsApp -> NO cierra el viaje
            r1 = self.client.post(
                "/api/chat/incoming",
                json={
                    "message_id": "alb-msg-1",
                    "pedido_id": "28900101",
                    "telefono": phone,
                    "texto": "Foto albarán",
                    "albaran_url": "https://storage.local/albaran_1.jpg",
                },
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(pedido_state["estado"], "En seguimiento")
            self.assertEqual(pedido_state["estado_pedido"], "Descargado")
            self.assertEqual(pedido_state["estado_albaran"], "Recibido")
            self.assertEqual(pedido_state["estado_transporte"], "En destino")
            self.assertEqual(pedido_state["estado_event_management"], "Fin de descarga")
            self.assertTrue(pedido_state["tiene_albaran"])
            self.assertIn("pendiente de revisión", r1.json().get("bot_reply", "").lower())
            self.assertNotIn("cerramos tu viaje", r1.json().get("bot_reply", "").lower())
            self.assertFalse(chat_router.es_pedido_finalizado_dict(pedido_state))
            self.assertFalse(_es_pedido_cerrado(pedido_state))
            self.assertFalse(es_pedido_cerrado_o_finalizado(pedido_state))

            # 2. MENSAJE DUPLICADO con mismo message_id -> ignorado sin modificar estado
            r_dup = self.client.post(
                "/api/chat/incoming",
                json={
                    "message_id": "alb-msg-1",
                    "pedido_id": "28900101",
                    "telefono": phone,
                    "texto": "Foto albarán",
                    "albaran_url": "https://storage.local/albaran_1.jpg",
                },
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r_dup.status_code, 200)
            self.assertTrue(r_dup.json().get("already_processed"))

            # 3. RECHAZAR foto borrosa -> viaje sigue abierto, albarán marcado para reenvío, avisa al chofer
            r_rej = self.client.post(
                "/api/pedidos/28900101/albaran-review",
                json={"action": "rechazar_borroso", "motivo": "Falta sello"},
                headers={"Authorization": "Bearer test-token"},
            )
            self.assertEqual(r_rej.status_code, 200)
            d_rej = r_rej.json()
            self.assertEqual(d_rej["estado"], "En seguimiento")
            self.assertEqual(d_rej["estado_albaran"], "Requiere nueva foto")
            self.assertFalse(d_rej["tiene_albaran"])
            self.assertIn("Falta sello", d_rej["mensaje_chofer"])
            self.assertTrue(mock_wa.called)
            self.assertFalse(chat_router.es_pedido_finalizado_dict(pedido_state))

            # 4. REENVIAR foto nítida por WhatsApp -> vuelve a Recibido, sigue En seguimiento
            r_re = self.client.post(
                "/api/chat/incoming",
                json={
                    "message_id": "alb-msg-2",
                    "pedido_id": "28900101",
                    "telefono": phone,
                    "texto": "Aquí va otra vez",
                    "albaran_url": "https://storage.local/albaran_2_nitido.jpg",
                },
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r_re.status_code, 200)
            self.assertEqual(pedido_state["estado"], "En seguimiento")
            self.assertEqual(pedido_state["estado_pedido"], "Descargado")
            self.assertEqual(pedido_state["estado_albaran"], "Recibido")
            self.assertEqual(pedido_state["albaran_documento_url"], "https://storage.local/albaran_2_nitido.jpg")
            self.assertTrue(pedido_state["tiene_albaran"])

            # 5. APROBAR gestor -> SOLO AQUÍ pasa a Finalizado + Validado
            r_ok = self.client.post(
                "/api/pedidos/28900101/albaran-review",
                json={"action": "aprobar"},
                headers={"Authorization": "Bearer test-token"},
            )
            self.assertEqual(r_ok.status_code, 200)
            self.assertEqual(pedido_state["estado"], "Finalizado")
            self.assertEqual(pedido_state["estado_albaran"], "Validado")
            self.assertEqual(pedido_state["estado_transporte"], "Completado")
            self.assertEqual(pedido_state["estado_event_management"], "Finalizado")
            self.assertTrue(chat_router.es_pedido_finalizado_dict(pedido_state))
            self.assertTrue(_es_pedido_cerrado(pedido_state))
            self.assertTrue(es_pedido_cerrado_o_finalizado(pedido_state))

    def test_confirmacion_cierre_por_texto_no_finaliza_antes_de_aprobar(self):
        """En ESPERANDO_CONFIRMACION_CIERRE, un 'ok' marca Descargado + En seguimiento, nunca Finalizado."""
        phone = "34644556688"
        resume_bot(phone)
        pedido_ctx = {
            "pedido": "28900202",
            "telefono": phone,
            "estado": "Seguimiento 2",
            "nombre_destino": "CLIENTE_A MADRID",
        }
        updated = {}

        async def fake_upd(pedido, update_data):
            updated.update(update_data)
            return {**pedido_ctx, **update_data}

        with (
            patch.object(chat_router.chat_repo, "is_message_processed", new_callable=AsyncMock, return_value=False),
            patch.object(chat_router.chat_repo, "mark_message_processed", new_callable=AsyncMock, return_value=True),
            patch.object(
                chat_router.chat_repo,
                "get_contexto",
                new_callable=AsyncMock,
                return_value={"estado": "ESPERANDO_CONFIRMACION_CIERRE", "viajes_opciones": [pedido_ctx]},
            ),
            patch.object(chat_router.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m-txt"}),
            patch.object(chat_router.pedido_repo, "get_by_pedido", new_callable=AsyncMock, return_value=pedido_ctx),
            patch.object(chat_router.pedido_repo, "search_pedidos", new_callable=AsyncMock, return_value=[pedido_ctx]),
            patch.object(chat_router.pedido_repo, "update_pedido", side_effect=fake_upd),
            patch.object(chat_router.facade, "registrar_evento", new_callable=AsyncMock, return_value=True),
        ):
            r = self.client.post(
                "/api/chat/incoming",
                json={"message_id": "txt-cierre-1", "telefono": phone, "texto": "ok"},
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r.status_code, 200)
            self.assertEqual(updated.get("estado"), "En seguimiento")
            self.assertEqual(updated.get("estado_pedido"), "Descargado")
            self.assertEqual(updated.get("estado_transporte"), "En destino")
            self.assertNotEqual(updated.get("estado"), "Finalizado")

    def test_upload_albaran_web_deja_en_seguimiento_recibido(self):
        """Subir albarán desde la web deja estado='En seguimiento', estado_pedido='Descargado', estado_albaran='Recibido'."""
        ped = {"pedido": "28900303", "estado": "Seguimiento 2", "telefono": "34644556699"}
        captured = {}

        async def fake_upd(pedido, update_data):
            captured.update(update_data)
            return {**ped, **update_data}

        with (
            patch("backend.routers.pedidos.pedido_repo.get_by_pedido", new_callable=AsyncMock, return_value=ped),
            patch("backend.routers.pedidos.pedido_repo.update_pedido", side_effect=fake_upd),
            patch("backend.routers.pedidos.facade.registrar_evento", new_callable=AsyncMock, return_value=True),
            patch("backend.services.bot_service.subir_albaran_supabase_storage", new_callable=AsyncMock, return_value="https://storage.local/web_alb.jpg"),
        ):
            r = self.client.post(
                "/api/pedidos/28900303/upload-albaran",
                files={"file": ("albaran.jpg", b"\xff\xd8\xff\xe0fakejpg", "image/jpeg")},
                headers={"Authorization": "Bearer test-token"},
            )
            self.assertEqual(r.status_code, 200)
            body = r.json()
            self.assertEqual(body["estado"], "En seguimiento")
            self.assertEqual(body["estado_pedido"], "Descargado")
            self.assertEqual(body["estado_albaran"], "Recibido")
            self.assertEqual(captured["estado"], "En seguimiento")
            self.assertEqual(captured["estado_transporte"], "En destino")
            self.assertEqual(captured["estado_event_management"], "Fin de descarga")

    def test_colas_automaticas_excluyen_viajes_descargados_pendientes_de_aprobacion(self):
        """Los viajes descargados con albarán Recibido o Requiere nueva foto NO reciben avisos de carga ni descarga."""
        now_es = ahora_operativa_madrid()
        en_60m = now_es + timedelta(minutes=60)
        en_12h = now_es + timedelta(hours=11)
        cfg = dict(DEFAULT_CONFIG, test_only=False)

        ped_recibido = {
            "pedido": "28900401",
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_albaran": "Recibido",
            "tiene_albaran": True,
            "telefono": "34644550001",
            "fecha_carga_tms": en_60m.strftime("%Y-%m-%d"),
            "hora_carga_tms": en_60m.strftime("%H:%M"),
            "fecha_descarga_tms": en_60m.strftime("%Y-%m-%d"),
            "periodo_descarga_tms": en_60m.strftime("%H:%M"),
        }
        ped_rechazado = {
            "pedido": "28900402",
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_albaran": "Requiere nueva foto",
            "tiene_albaran": False,
            "telefono": "34644550002",
            "fecha_carga_tms": en_12h.strftime("%Y-%m-%d"),
            "hora_carga_tms": "",
            "fecha_descarga_tms": en_60m.strftime("%Y-%m-%d"),
            "periodo_descarga_tms": en_60m.strftime("%H:%M"),
        }

        self.assertEqual(evaluar_carga_sin_hora_12h([ped_recibido, ped_rechazado], cfg=cfg, ahora_ref=now_es), [])
        self.assertEqual(evaluar_cola_llamadas_carga([ped_recibido, ped_rechazado], cfg=cfg, ahora_ref=now_es), [])
        self.assertEqual(evaluar_cola_llamadas_descarga([ped_recibido, ped_rechazado], cfg=cfg, ahora_ref=now_es), [])

    def test_rechazo_albaran_si_falla_whatsapp_mantiene_estado_y_reporta_fallo(self):
        """Si send_whatsapp_direct falla durante el rechazo, el pedido queda abierto para reenvío y whatsapp_notificado=False."""
        ped = {
            "pedido": "28900501",
            "telefono": "34644557701",
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_pedido_gestion": "CERRADO",
            "estado_albaran": "Recibido",
            "tiene_albaran": True,
        }
        updated = {}

        async def fake_upd(pedido, update_data):
            updated.update(update_data)
            return {**ped, **update_data}

        with (
            patch("backend.routers.pedidos.pedido_repo.get_by_pedido", new_callable=AsyncMock, return_value=ped),
            patch("backend.routers.pedidos.pedido_repo.update_pedido", side_effect=fake_upd),
            patch("backend.routers.pedidos.facade.registrar_evento", new_callable=AsyncMock, return_value=True),
            patch(
                "backend.routers.pedidos.send_whatsapp_direct",
                new_callable=AsyncMock,
                side_effect=RuntimeError("Gateway caído"),
            ),
        ):
            r = self.client.post(
                "/api/pedidos/28900501/albaran-review",
                json={"action": "rechazar_borroso", "motivo": "Sello ilegible"},
                headers={"Authorization": "Bearer test-token"},
            )
            self.assertEqual(r.status_code, 200)
            body = r.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["estado"], "En seguimiento")
            self.assertEqual(body["estado_pedido"], "Descargado")
            self.assertEqual(body["estado_albaran"], "Requiere nueva foto")
            self.assertFalse(body["tiene_albaran"])
            self.assertFalse(body["whatsapp_notificado"])
            self.assertIn("Sello ilegible", body["mensaje_chofer"])
            self.assertEqual(updated["estado"], "En seguimiento")
            self.assertEqual(updated["estado_pedido_gestion"], "En seguimiento")
            self.assertFalse(updated["tiene_albaran"])
            self.assertFalse(es_pedido_cerrado_o_finalizado({**ped, **updated}))

    def test_cierre_manual_desde_edicion_registra_motivo_en_historial_sin_borrar_comentario_final(self):
        """El cierre manual desde ModalEditarPedido (PATCH /api/pedidos/{pedido}) guarda el motivo en pedidos_historial y conserva comentario_final."""
        ped_existente = {
            "pedido": "28900555",
            "estado": "En seguimiento",
            "estado_pedido": "En tránsito",
            "estado_transporte": "En ruta",
            "comentario_final": "Incidencia previa de cliente que no debe borrarse",
            "zona": "Centro",
        }
        captured_update = {}
        captured_hist = {}

        async def fake_update(pedido, data):
            captured_update.update(data)
            return {**ped_existente, **data}

        async def fake_add_hist(**kwargs):
            captured_hist.update(kwargs)
            return {"id": "h-cierre-manual", **kwargs}

        with (
            patch("backend.routers.pedidos.pedido_repo.get_by_pedido", new_callable=AsyncMock, return_value=ped_existente),
            patch("backend.routers.pedidos.facade.repo.get_by_pedido", new_callable=AsyncMock, return_value=ped_existente),
            patch("backend.routers.pedidos.facade.repo.update_pedido", side_effect=fake_update),
            patch("backend.routers.pedidos.facade.repo.add_historial_evento", side_effect=fake_add_hist),
            patch("backend.routers.pedidos.broadcast_chat_event", new_callable=AsyncMock),
            patch("backend.routers.pedidos.programar_sync_inversa_pedido"),
        ):
            r = self.client.patch(
                "/api/pedidos/28900555",
                json={
                    "estado": "Finalizado",
                    "estado_transporte": "Completado",
                    "estado_pedido": "Finalizado",
                    "comentario": "Cierre manual desde edición — Motivo: Cliente autorizó cierre telefónico",
                },
                headers={"Authorization": "Bearer test-token"},
            )
            self.assertEqual(r.status_code, 200)
            body = r.json()
            self.assertNotIn("comentario_final", captured_update)
            self.assertEqual(
                body["pedido"]["comentario_final"],
                "Incidencia previa de cliente que no debe borrarse",
            )
            self.assertEqual(captured_hist.get("pedido"), "28900555")
            self.assertIn(
                "Cierre manual desde edición — Motivo: Cliente autorizó cierre telefónico",
                captured_hist.get("detalle") or "",
            )

    def test_viaje_rechazado_con_tiene_albaran_false_permite_reenviar_foto(self):
        """Un viaje rechazado (Requiere nueva foto, tiene_albaran=False, incluso con URL vieja) permite reenviar foto por WA y web."""
        phone = "34644557702"
        resume_bot(phone)
        ped_rechazado = {
            "pedido": "28900502",
            "telefono": phone,
            "estado": "En seguimiento",
            "estado_pedido": "Descargado",
            "estado_transporte": "En destino",
            "estado_event_management": "Fin de descarga",
            "estado_albaran": "Requiere nueva foto",
            "tiene_albaran": False,
            "albaran_documento_url": "https://storage.local/borrosa_vieja.jpg",
            "nombre_destino": "CLIENTE_A VALENCIA",
        }
        self.assertFalse(chat_router.es_pedido_finalizado_dict(ped_rechazado))
        self.assertFalse(es_pedido_cerrado_o_finalizado(ped_rechazado))
        self.assertFalse(_es_pedido_cerrado(ped_rechazado))

        async def fake_upd(pedido, update_data):
            ped_rechazado.update(update_data)
            return dict(ped_rechazado)

        with (
            patch.object(chat_router.chat_repo, "is_message_processed", new_callable=AsyncMock, return_value=False),
            patch.object(chat_router.chat_repo, "mark_message_processed", new_callable=AsyncMock, return_value=True),
            patch.object(chat_router.chat_repo, "get_contexto", new_callable=AsyncMock, return_value=None),
            patch.object(chat_router.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m-re"}),
            patch.object(chat_router.pedido_repo, "get_by_pedido", new_callable=AsyncMock, return_value=ped_rechazado),
            patch.object(chat_router.pedido_repo, "search_pedidos", new_callable=AsyncMock, return_value=[ped_rechazado]),
            patch.object(chat_router.pedido_repo, "update_pedido", side_effect=fake_upd),
            patch.object(chat_router.facade, "registrar_evento", new_callable=AsyncMock, return_value=True),
        ):
            r = self.client.post(
                "/api/chat/incoming",
                json={
                    "message_id": "reenvio-false-1",
                    "telefono": phone,
                    "texto": "Aquí va la foto clara",
                    "albaran_url": "https://storage.local/clara_nueva.jpg",
                },
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r.status_code, 200)
            self.assertEqual(ped_rechazado["estado"], "En seguimiento")
            self.assertEqual(ped_rechazado["estado_pedido"], "Descargado")
            self.assertEqual(ped_rechazado["estado_albaran"], "Recibido")
            self.assertTrue(ped_rechazado["tiene_albaran"])
            self.assertEqual(ped_rechazado["albaran_documento_url"], "https://storage.local/clara_nueva.jpg")

    def test_estres_media_no_pausa_bot_y_me_voy_de_aqui_escala_critica(self):
        """Estrés MEDIA alerta internamente SIN pausar el bot; 'me voy de aquí' escala a CRITICA y SÍ pausa."""
        from backend.main import is_bot_paused
        from backend.services.estres_conductor_service import evaluar_estres_conversacion

        # 1. 'me voy de aquí' y 'me voy de aquí a las 5 si no me descargan' deben escalar a CRITICA;
        #    con destino ('a Valencia', 'para Madrid') NO deben ser FP
        for frase_amenaza in (
            "Si en 10 minutos no me dan muelle me voy de aquí",
            "me voy de aquí a las 5 si no me descargan",
            "Me voy de aqui a la 1 si no me cargan",
            "Me voy de aquí a la una si no me atienden",
            "me voy de aquí a las cinco si no me descargan",
        ):
            ev_crit = evaluar_estres_conversacion(
                frase_amenaza,
                [{"direccion": "entrada", "texto": "Llevo esperando desde las 8"}],
                pedido={"pedido": "28900601"},
                phone="34644558801",
            )
            self.assertTrue(ev_crit["requiere_escalamiento_silencioso"], f"No escaló: {frase_amenaza!r}")
            self.assertEqual(ev_crit["prioridad"], "CRITICA", f"Prioridad inesperada en: {frase_amenaza!r}")

        for frase_normal in (
            "Ya cargué, me voy de aquí a Valencia",
            "Me voy de aquí para Madrid en 5 min",
            "Me marcho de aquí hacia el cliente",
            "Listo, me voy de aqui rumbo a Zaragoza",
            "Ya salgo, me voy de aquí a la fábrica",
            "Me voy de aquí a las instalaciones ahora",
        ):
            ev_ok = evaluar_estres_conversacion(frase_normal, [], pedido={"pedido": "28900601"}, phone="34644558803")
            self.assertFalse(ev_ok["requiere_escalamiento_silencioso"], f"Falso positivo en: {frase_normal!r}")
            self.assertEqual(ev_ok["score"], 0.0, f"Score no nulo en: {frase_normal!r}")

        # 1C. es_pedido_cerrado_o_finalizado respeta cerrados con Pendiente, Entregado e históricos
        self.assertTrue(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_pedido": "Finalizado", "estado_albaran": "Pendiente"}))
        self.assertTrue(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_pedido_gestion": "Entregado", "estado_albaran": "Pendiente"}))
        self.assertTrue(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_transporte": "Completado", "estado_albaran": "Pendiente"}))
        self.assertTrue(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_event_management": "Salida del lugar de descarga", "estado_albaran": "Pendiente"}))
        self.assertTrue(es_pedido_cerrado_o_finalizado({"estado": "Seguimiento 1", "tiene_albaran": True}))
        self.assertFalse(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_pedido": "Descargado", "estado_event_management": "Fin de descarga", "estado_albaran": "Pendiente"}))
        self.assertFalse(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_pedido": "Descargado", "estado_albaran": "Recibido", "tiene_albaran": True}))
        self.assertFalse(es_pedido_cerrado_o_finalizado({"estado": "En seguimiento", "estado_pedido": "Descargado", "estado_pedido_gestion": "CERRADO", "estado_albaran": "Requiere nueva foto", "tiene_albaran": False}))

        # 1B. grupo_ia_service no propone Finalizado al detectar reporte de descarga en grupo
        from backend.services.grupo_ia_service import analizar_mensaje_grupo_local
        sug_grp = analizar_mensaje_grupo_local(
            texto="Pedido 28900777 ya descargado en destino",
            grupo_jid="120363000@g.us",
            nombre_grupo="Tráfico Levante",
        )
        self.assertIsNotNone(sug_grp)
        self.assertEqual(sug_grp["update_propuesto"]["estado"], "En seguimiento")
        self.assertEqual(sug_grp["update_propuesto"]["estado_pedido"], "Descargado")
        self.assertEqual(sug_grp["update_propuesto"]["estado_transporte"], "En destino")

        # 2. Prioridad MEDIA en /api/chat/incoming NO debe pausar el bot
        phone = "34644558802"
        resume_bot(phone)
        ped = {"pedido": "28900602", "telefono": phone, "estado": "En seguimiento", "nombre_destino": "CLIENTE_A"}
        with (
            patch.object(chat_router.chat_repo, "is_message_processed", new_callable=AsyncMock, return_value=False),
            patch.object(chat_router.chat_repo, "mark_message_processed", new_callable=AsyncMock, return_value=True),
            patch.object(chat_router.chat_repo, "get_contexto", new_callable=AsyncMock, return_value=None),
            patch.object(chat_router.chat_repo, "insert_message", new_callable=AsyncMock, return_value={"id": "m-med"}),
            patch.object(chat_router.pedido_repo, "get_by_pedido", new_callable=AsyncMock, return_value=ped),
            patch.object(chat_router.pedido_repo, "search_pedidos", new_callable=AsyncMock, return_value=[ped]),
            patch.object(chat_router.pedido_repo, "update_pedido", new_callable=AsyncMock, return_value=ped),
            patch.object(chat_router.facade, "registrar_evento", new_callable=AsyncMock, return_value=True),
            patch("backend.services.estres_conductor_service.registrar_alerta_estres_interna", return_value={"id": "a-med", "prioridad": "MEDIA"}) as mock_alerta,
        ):
            r = self.client.post(
                "/api/chat/incoming",
                json={
                    "message_id": "estres-media-1",
                    "pedido_id": "28900602",
                    "telefono": phone,
                    "texto": "Llevo 2 horas esperando, avísame si sabes algo del muelle por favor",
                },
                headers={"X-Internal-API-Key": INTERNAL_API_KEY},
            )
            self.assertEqual(r.status_code, 200)
            mock_alerta.assert_called_once()
            self.assertFalse(is_bot_paused(phone))


if __name__ == "__main__":
    unittest.main()
