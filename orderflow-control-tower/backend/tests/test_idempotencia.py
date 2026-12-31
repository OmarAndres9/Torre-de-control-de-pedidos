import os
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from fastapi.testclient import TestClient
from backend.main import app
from backend.routers import chat as chat_router
from backend.repositories import chat_repo as chat_repo_mod


INTERNAL_KEY = os.getenv("INTERNAL_API_KEY", "k")


class TestIdempotenciaMensajes(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app, raise_server_exceptions=False)
        chat_repo_mod._IN_FLIGHT_MSG_IDS.clear()

    def tearDown(self):
        chat_repo_mod._IN_FLIGHT_MSG_IDS.clear()

    def test_error_500_libera_claim_y_permite_reintento_sin_duplicar(self):
        """
        Si /api/chat/incoming falla (500), NO marca el message_id como procesado;
        el reintento del gateway se ejecuta con éxito y un tercer intento se ignora (already_processed).
        """
        msg_id = "idemp-retry-500-001"
        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_id, None)
        calls = {"count": 0}

        async def flaky_processor(msg):
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("Fallo transitorio simulado")
            return {"status": "processed", "incoming": {"id": "m-ok"}, "reply": None}

        with (
            patch.object(chat_router.chat_repo, "is_message_processed", side_effect=lambda mid: mid in chat_repo_mod._PROCESSED_MSG_IDS_MEM),
            patch.object(chat_router.chat_repo, "mark_message_processed", side_effect=lambda mid, background=True: (chat_repo_mod._IN_FLIGHT_MSG_IDS.pop(mid, None), chat_repo_mod._PROCESSED_MSG_IDS_MEM.__setitem__(mid, 9999999999.0), True)[2]),
            patch.object(chat_router, "_procesar_mensaje_conductor_interno", side_effect=flaky_processor),
        ):
            payload = {"message_id": msg_id, "telefono": "34611223344", "texto": "Hola"}
            headers = {"X-Internal-API-Key": INTERNAL_KEY}

            # 1er intento: falla 500 -> NO queda marcado como procesado ni bloqueado en vuelo
            r1 = self.client.post("/api/chat/incoming", json=payload, headers=headers)
            self.assertEqual(r1.status_code, 500)
            self.assertNotIn(msg_id, chat_repo_mod._PROCESSED_MSG_IDS_MEM)
            self.assertNotIn(msg_id, chat_repo_mod._IN_FLIGHT_MSG_IDS)

            # 2º intento (reintento del gateway): procesa con éxito (200) y marca procesado
            r2 = self.client.post("/api/chat/incoming", json=payload, headers=headers)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.json().get("status"), "processed")
            self.assertIn(msg_id, chat_repo_mod._PROCESSED_MSG_IDS_MEM)
            self.assertNotIn(msg_id, chat_repo_mod._IN_FLIGHT_MSG_IDS)
            self.assertEqual(calls["count"], 2)

            # 3er intento (duplicado): ignorado con already_processed=True, sin volver a ejecutar
            r3 = self.client.post("/api/chat/incoming", json=payload, headers=headers)
            self.assertEqual(r3.status_code, 200)
            self.assertTrue(r3.json().get("already_processed"))
            self.assertEqual(calls["count"], 2)

        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_id, None)

    def test_mensaje_en_vuelo_responde_202_y_reintento_posterior_no_duplica_ni_pierde(self):
        """
        Escenario A: 202 mientras está en vuelo -> el primero termina -> reintento recibe 200 already_processed (sin duplicar).
        Escenario B: 202 mientras está en vuelo -> el primero falla y libera claim -> reintento recibe 200 processed (no se pierde).
        """
        headers = {"X-Internal-API-Key": INTERNAL_KEY}

        # Escenario A: primero completa -> reintento no duplica
        msg_a = "idemp-202-ok-001"
        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_a, None)
        self.assertTrue(chat_router.chat_repo.claim_message_in_flight(msg_a))
        with (
            patch.object(chat_router.chat_repo, "is_message_processed", side_effect=lambda mid: mid in chat_repo_mod._PROCESSED_MSG_IDS_MEM),
            patch.object(chat_router, "_procesar_mensaje_conductor_interno", new_callable=AsyncMock) as mock_proc_a,
        ):
            r_202 = self.client.post("/api/chat/incoming", json={"message_id": msg_a, "telefono": "34611223344", "texto": "Hola"}, headers=headers)
            self.assertEqual(r_202.status_code, 202)
            self.assertTrue(r_202.json().get("in_flight"))
            mock_proc_a.assert_not_awaited()

            # Simular que el primer request terminó con éxito
            chat_repo_mod._IN_FLIGHT_MSG_IDS.pop(msg_a, None)
            chat_repo_mod._PROCESSED_MSG_IDS_MEM[msg_a] = 9999999999.0

            # Reintento diferido del gateway -> 200 already_processed, sin re-ejecutar
            r_retry_a = self.client.post("/api/chat/incoming", json={"message_id": msg_a, "telefono": "34611223344", "texto": "Hola"}, headers=headers)
            self.assertEqual(r_retry_a.status_code, 200)
            self.assertTrue(r_retry_a.json().get("already_processed"))
            mock_proc_a.assert_not_awaited()
        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_a, None)

        # Escenario B: primero falla y libera claim -> reintento diferido sí procesa
        msg_b = "idemp-202-recover-002"
        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_b, None)
        self.assertTrue(chat_router.chat_repo.claim_message_in_flight(msg_b))
        with (
            patch.object(chat_router.chat_repo, "is_message_processed", side_effect=lambda mid: mid in chat_repo_mod._PROCESSED_MSG_IDS_MEM),
            patch.object(chat_router.chat_repo, "mark_message_processed", side_effect=lambda mid, background=True: (chat_repo_mod._IN_FLIGHT_MSG_IDS.pop(mid, None), chat_repo_mod._PROCESSED_MSG_IDS_MEM.__setitem__(mid, 9999999999.0), True)[2]),
            patch.object(chat_router, "_procesar_mensaje_conductor_interno", new_callable=AsyncMock, return_value={"status": "processed"}) as mock_proc_b,
        ):
            r_202_b = self.client.post("/api/chat/incoming", json={"message_id": msg_b, "telefono": "34611223344", "texto": "Foto"}, headers=headers)
            self.assertEqual(r_202_b.status_code, 202)
            mock_proc_b.assert_not_awaited()

            # Simular que el primer request falló y liberó el claim
            chat_router.chat_repo.release_message_claim(msg_b)

            # Reintento diferido del gateway -> ahora sí procesa y marca procesado
            r_retry_b = self.client.post("/api/chat/incoming", json={"message_id": msg_b, "telefono": "34611223344", "texto": "Foto"}, headers=headers)
            self.assertEqual(r_retry_b.status_code, 200)
            self.assertEqual(r_retry_b.json().get("status"), "processed")
            mock_proc_b.assert_awaited_once()
        chat_repo_mod._PROCESSED_MSG_IDS_MEM.pop(msg_b, None)


if __name__ == "__main__":
    unittest.main()
