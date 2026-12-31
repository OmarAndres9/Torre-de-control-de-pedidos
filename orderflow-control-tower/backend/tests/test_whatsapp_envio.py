# ==============================================================================
# TESTS: NORMALIZACIÓN E.164 Y ENVÍO WHATSAPP (GATEWAY / OUTBOX + DEDUP)
# ==============================================================================

import asyncio
import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

from backend.services import whatsapp_service
from backend.services.whatsapp_service import (
    WhatsAppSendDirectProxy,
    normalizar_telefono_whatsapp,
    send_whatsapp_direct,
)


class TestWhatsAppEnvio(unittest.TestCase):
    def test_normalizar_telefono_whatsapp_e164(self):
        self.assertEqual(normalizar_telefono_whatsapp("3228343847"), "573228343847")
        self.assertEqual(normalizar_telefono_whatsapp("+57 322 834 3847"), "573228343847")
        self.assertEqual(normalizar_telefono_whatsapp("612345678"), "34612345678")
        self.assertEqual(normalizar_telefono_whatsapp("0034 612-34-56-78"), "34612345678")
        self.assertEqual(normalizar_telefono_whatsapp("+351 912 345 678"), "351912345678")
        self.assertEqual(normalizar_telefono_whatsapp(""), "")

    @patch("backend.services.whatsapp_service.registrar_trazabilidad_automatica_comunicacion", new_callable=AsyncMock)
    @patch("backend.services.whatsapp_service.broadcast_chat_event", new_callable=AsyncMock)
    @patch("backend.services.whatsapp_service.chat_repo.insert_message", new_callable=AsyncMock)
    def test_outbox_encola_con_prefijo_y_dedup_multilinea(
        self,
        mock_insert_msg,
        mock_broadcast,
        mock_traza,
    ):
        mock_insert_msg.return_value = {"id": "m1", "telefono": "573228343847", "direccion": "salida"}
        mock_traza.return_value = {"updated": True}

        texto_largo = "Hola conductor,\nPedido #28270134\nOrigen: Valencia\nDestino: Madrid & Norte (100%)"
        outbox_rows = []

        async def fake_post(url, json=None, headers=None, timeout=None, **kwargs):
            if "/api/whatsapp/send-direct" in url:
                raise ConnectionError("Gateway local apagado")
            row = dict(json or {})
            row["created_at"] = datetime.now(timezone.utc).isoformat()
            outbox_rows.append(row)
            resp = MagicMock()
            resp.status_code = 201
            resp.json.return_value = [row]
            return resp

        async def fake_get(url, headers=None, **kwargs):
            resp = MagicMock()
            resp.status_code = 200
            resp.json.return_value = list(reversed(outbox_rows))
            return resp

        mock_client = MagicMock()
        mock_client.post = AsyncMock(side_effect=fake_post)
        mock_client.get = AsyncMock(side_effect=fake_get)

        body = WhatsAppSendDirectProxy(
            phone="3228343847",
            text=texto_largo,
            pedido_id="28270134",
            siglas="OM",
        )
        user_info = {"email": "admin@orderflow.demo", "role": "administrator"}

        with patch.object(whatsapp_service, "get_http_client", return_value=mock_client):
            r1 = asyncio.run(send_whatsapp_direct(body, user_info))
            self.assertEqual(r1["status"], "queued")
            self.assertEqual(len(outbox_rows), 1)
            self.assertEqual(outbox_rows[0]["phone"], "573228343847")

            # Verificar que el GET de deduplicación no mete el texto largo en la query URL y usa params seguros
            get_url_usada = mock_client.get.call_args.args[0]
            get_params = mock_client.get.call_args.kwargs.get("params") or {}
            self.assertNotIn("Origen:", get_url_usada)
            self.assertEqual(get_params.get("phone"), "eq.573228343847")

            # Segundo envío idéntico en <25s debe deduplicarse sin volver a encolar
            r2 = asyncio.run(send_whatsapp_direct(body, user_info))
            self.assertEqual(r2["status"], "already_queued")
            self.assertEqual(len(outbox_rows), 1)


if __name__ == "__main__":
    unittest.main()
