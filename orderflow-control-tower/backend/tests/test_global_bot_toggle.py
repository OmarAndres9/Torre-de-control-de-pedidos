# ==============================================================================
# TESTS: INTERRUPTOR GLOBAL DEL BOT (APAGAR / ACTIVAR PARA TODOS SIN LOCALSTORAGE)
# ==============================================================================

import os
os.environ["RUN_ETL_IN_BACKGROUND"] = "false"

import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch
from fastapi.testclient import TestClient

from backend.main import app
from backend.dependencies.auth import obtener_info_usuario
from backend.routers import chat as chat_router
from backend.services import bot_service


class TestGlobalBotToggle(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_state_file = bot_service._GLOBAL_BOT_STATE_FILE
        self.orig_cache = dict(bot_service._GLOBAL_BOT_CACHE)
        self.orig_file_loaded = bot_service._GLOBAL_BOT_FILE_LOADED
        self.orig_internal_key = chat_router.INTERNAL_API_KEY

        bot_service._GLOBAL_BOT_STATE_FILE = Path(self.tmp_dir.name) / "bot_global_state.json"
        bot_service._GLOBAL_BOT_CACHE.update({
            "enabled": True,
            "updated_by": None,
            "updated_at": None,
            "last_sync_ts": 0.0,
        })
        bot_service._GLOBAL_BOT_FILE_LOADED = True
        if not chat_router.INTERNAL_API_KEY:
            chat_router.INTERNAL_API_KEY = "test-internal-key"

        app.dependency_overrides[obtener_info_usuario] = lambda: {
            "email": "admin@orderflow.demo",
            "role": "administrator",
            "nombre": "Administrador Demo",
        }

    def tearDown(self):
        app.dependency_overrides.pop(obtener_info_usuario, None)
        bot_service._GLOBAL_BOT_STATE_FILE = self.orig_state_file
        bot_service._GLOBAL_BOT_CACHE.clear()
        bot_service._GLOBAL_BOT_CACHE.update(self.orig_cache)
        bot_service._GLOBAL_BOT_FILE_LOADED = self.orig_file_loaded
        chat_router.INTERNAL_API_KEY = self.orig_internal_key
        self.tmp_dir.cleanup()

    def _mock_supabase_client(self, stored_row=None):
        state = {"row": stored_row}

        async def mock_get(url, headers=None, timeout=None, **kwargs):
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = [state["row"]] if state["row"] else []
            return resp

        async def mock_post(url, headers=None, json=None, timeout=None, **kwargs):
            state["row"] = dict(json or {})
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = [state["row"]]
            return resp

        client = MagicMock()
        client.get = AsyncMock(side_effect=mock_get)
        client.post = AsyncMock(side_effect=mock_post)
        return client, state

    @patch("backend.routers.chat.broadcast_chat_event", new_callable=AsyncMock)
    @patch("backend.routers.chat.pedido_repo.update_pedido", new_callable=AsyncMock)
    @patch("backend.routers.chat.pedido_repo.get_by_pedido", new_callable=AsyncMock)
    @patch("backend.routers.chat.pedido_repo.search_pedidos", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.get_contexto", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.insert_message", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.clean_old_processed_messages", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.mark_message_processed", new_callable=AsyncMock)
    @patch("backend.routers.chat.chat_repo.is_message_processed", new_callable=AsyncMock)
    def test_global_bot_off_blocks_replies_and_restores_when_on(
        self,
        mock_is_proc,
        mock_mark_proc,
        mock_clean_old,
        mock_insert,
        mock_get_ctx,
        mock_search,
        mock_get_ped,
        mock_upd_ped,
        mock_broadcast,
    ):
        mock_client, sb_state = self._mock_supabase_client()
        mock_is_proc.return_value = False
        mock_get_ctx.return_value = None
        mock_search.return_value = []
        mock_get_ped.return_value = None
        mock_insert.return_value = {
            "id": "msg-1",
            "telefono": "34612345678",
            "direccion": "entrada",
            "texto": "Hola",
        }

        with patch("backend.services.bot_service.get_http_client", return_value=mock_client):
            # 1. Estado inicial activo
            res_get = self.client.get("/api/chat/bot-global")
            self.assertEqual(res_get.status_code, 200)
            self.assertTrue(res_get.json()["enabled"])

            # 2. Apagar bot globalmente
            res_off = self.client.post("/api/chat/bot-global", json={"enabled": False})
            self.assertEqual(res_off.status_code, 200)
            off_data = res_off.json()
            self.assertFalse(off_data["enabled"])
            self.assertEqual(off_data["updated_by"], "admin@orderflow.demo")
            self.assertTrue(off_data["persisted_supabase"])
            self.assertEqual(sb_state["row"]["status"], "disabled")

            # 3. Mensaje entrante de conductor con bot apagado: guarda entrada pero NO responde ni modifica pedidos
            res_in_off = self.client.post(
                "/api/chat/incoming",
                json={"message_id": "global-off-1", "telefono": "34612345678", "texto": "Hola"},
                headers={"X-Internal-API-Key": chat_router.INTERNAL_API_KEY},
            )
            self.assertEqual(res_in_off.status_code, 200)
            data_off = res_in_off.json()
            self.assertEqual(data_off["status"], "bot_globally_disabled")
            self.assertFalse(data_off["bot_global_enabled"])
            self.assertEqual(data_off["bot_reply"], "")
            self.assertIsNone(data_off["reply"])
            self.assertEqual(mock_insert.call_count, 1)
            self.assertEqual(mock_insert.call_args.kwargs["direccion"], "entrada")
            mock_upd_ped.assert_not_called()

            # 4. Simular lectura desde otro usuario/instancia (caché expirada) -> lee 'disabled' desde Supabase
            bot_service._GLOBAL_BOT_CACHE["last_sync_ts"] = 0.0
            res_get_2 = self.client.get("/api/chat/bot-global")
            self.assertEqual(res_get_2.status_code, 200)
            self.assertFalse(res_get_2.json()["enabled"])

            # 5. Reactivar bot globalmente
            res_on = self.client.post("/api/chat/bot-global", json={"enabled": True})
            self.assertEqual(res_on.status_code, 200)
            self.assertTrue(res_on.json()["enabled"])
            self.assertEqual(sb_state["row"]["status"], "enabled")

            # 6. Mensaje entrante tras reactivar: vuelve a procesar respuesta del bot
            mock_insert.reset_mock()
            res_in_on = self.client.post(
                "/api/chat/incoming",
                json={"message_id": "global-on-1", "telefono": "34612345678", "texto": "Hola"},
                headers={"X-Internal-API-Key": chat_router.INTERNAL_API_KEY},
            )
            self.assertEqual(res_in_on.status_code, 200)
            data_on = res_in_on.json()
            self.assertEqual(data_on["status"], "processed")
            self.assertNotEqual(data_on["bot_reply"], "")
            self.assertEqual(mock_insert.call_count, 2)


if __name__ == "__main__":
    unittest.main()
