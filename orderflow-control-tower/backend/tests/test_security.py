import unittest
from unittest.mock import patch, AsyncMock, MagicMock
from fastapi.testclient import TestClient
from backend.main import app
from backend.repositories.pedido_repo import PedidoRepository


class TestSecurityHardening(unittest.TestCase):

    def setUp(self):
        self.client = TestClient(app)

    # 1. Pruebas de Bloqueo de Tokens Estaticos Inseguros
    def test_static_tokens_rejected(self):
        """Verifica que 'operador' y 'administrator' como tokens planos devuelvan 401."""
        res_op = self.client.get("/api/auth/me", headers={"Authorization": "Bearer operador"})
        self.assertEqual(res_op.status_code, 401)

        res_admin = self.client.get("/api/admin/usuarios", headers={"Authorization": "Bearer administrator"})
        self.assertEqual(res_admin.status_code, 401)

    # 2. Pruebas de Rechazo de JWTs Forjados sin Firma
    def test_forged_jwt_rejected(self):
        """Verifica que un token inventado en base64 no sea aceptado sin verificacion."""
        fake_token = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJlbWFpbCI6ImFkbWluQG9yZGVyZmxvdy5kZW1vIn0.invalidsig"
        res = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {fake_token}"})
        self.assertEqual(res.status_code, 401)

    # 3. Pruebas de Endpoints Criticos de WhatsApp sin Autenticacion
    def test_whatsapp_endpoints_require_auth(self):
        """Verifica que restart, logout y send-direct requieran autenticacion de usuario."""
        res_restart = self.client.post("/api/whatsapp/restart")
        self.assertEqual(res_restart.status_code, 401)

        res_logout = self.client.post("/api/whatsapp/logout")
        self.assertEqual(res_logout.status_code, 401)

        res_send = self.client.post("/api/whatsapp/send-direct", json={"phone": "34612345678", "text": "test"})
        self.assertEqual(res_send.status_code, 401)

    # 4. Pruebas de Cabeceras de Seguridad HTTP
    def test_security_headers_present(self):
        """Verifica que las cabeceras defensivas estandar se inyecten en las respuestas."""
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(res.headers.get("x-frame-options"), "DENY")
        self.assertEqual(res.headers.get("x-xss-protection"), "1; mode=block")

    # 5. Pruebas de Sanitizacion de Entrada PostgREST
    @patch("backend.repositories.pedido_repo.get_http_client")
    def test_postgrest_query_sanitization(self, mock_get_client):
        """Verifica que caracteres de inyeccion de sintaxis PostgREST sean neutralizados."""
        repo = PedidoRepository()
        import asyncio
        async def run_search():
            mock_client = AsyncMock()
            mock_res = MagicMock()
            mock_res.status_code = 200
            mock_res.json.return_value = []
            mock_client.get.return_value = mock_res
            mock_get_client.return_value = mock_client

            # Intento de inyeccion con comas, parentesis y comillas
            await repo.search_pedidos("test),id.neq.0,(injection")
            call_params = mock_client.get.call_args[1]["params"]
            or_filter = call_params["or"]
            # No deben existir comas intermedias no controladas ni parentesis inyectados
            self.assertNotIn("test),id.neq.0", or_filter)

        asyncio.run(run_search())

    @patch("backend.repositories.pedido_repo.get_http_client")
    def test_get_by_pedido_sanitization(self, mock_get_client):
        """Verifica que el parametro pedido en busqueda exacta sea sanitizado de caracteres PostgREST."""
        repo = PedidoRepository()
        import asyncio
        async def run_get():
            mock_client = AsyncMock()
            mock_res = MagicMock()
            mock_res.status_code = 200
            mock_res.json.return_value = [{"pedido": "28123456"}]
            mock_client.get.return_value = mock_res
            mock_get_client.return_value = mock_client

            await repo.get_by_pedido("28123456,id.neq.0,()")
            call_params = mock_client.get.call_args[1]["params"]
            self.assertEqual(call_params["pedido"], "eq.28123456id.neq.0")

        asyncio.run(run_get())

    # 6. Blindaje de URLs / Orígenes Autorizados
    def test_allowed_origin_acliente_ated(self):
        """Verifica que orígenes autorizados reciban respuesta exitosa y cabeceras CORS."""
        res_local = self.client.get("/api/health", headers={"origin": "http://localhost:5173"})
        self.assertEqual(res_local.status_code, 200)
        self.assertEqual(res_local.headers.get("access-control-allow-origin"), "http://localhost:5173")

        res_lan = self.client.get("/api/health", headers={"origin": "http://192.168.1.50:3000"})
        self.assertEqual(res_lan.status_code, 200)
        self.assertEqual(res_lan.headers.get("access-control-allow-origin"), "http://192.168.1.50:3000")

    # 7. Blindaje contra URLs / Orígenes No Autorizados
    def test_unauthorized_origin_blocked(self):
        """Verifica que peticiones desde URLs externas no autorizadas sean bloqueadas con 403."""
        res_evil = self.client.get("/api/health", headers={"origin": "https://malicious-attacker.com"})
        self.assertEqual(res_evil.status_code, 403)
        self.assertIn("Origen no autorizado", res_evil.json().get("detail", ""))

        res_phish = self.client.post("/api/auth/login", headers={"origin": "http://phishing-site.xyz"}, json={"email": "a@b.com", "password": "123"})
        self.assertEqual(res_phish.status_code, 403)

    # 8. Blindaje de Referer
    def test_unauthorized_referer_blocked(self):
        """Verifica que si no hay Origin pero el Referer es externo no autorizado, se bloquee con 403."""
        res_evil_ref = self.client.get("/api/health", headers={"referer": "https://malicious-attacker.com/evil-page"})
        self.assertEqual(res_evil_ref.status_code, 403)
        self.assertIn("Referer no autorizado", res_evil_ref.json().get("detail", ""))

        res_good_ref = self.client.get("/api/health", headers={"referer": "http://localhost:5173/pedidos"})
        self.assertEqual(res_good_ref.status_code, 200)

    # 9. Blindaje de Cabecera Host (TrustedHost)
    def test_untrusted_host_rejected(self):
        """Verifica que peticiones dirigidas a un Host ajeno a la aplicación sean rechazadas."""
        res = self.client.get("/api/health", headers={"host": "evil-domain.com"})
        self.assertEqual(res.status_code, 400)

    # 10. Blindaje de Endpoints de Alertas (Autenticación Obligatoria)
    def test_alertas_endpoints_require_auth(self):
        """Verifica que /api/pedidos/alertas y /api/alertas/exportar-plantilla requieran autenticación y rechacen role query."""
        res_alertas_anon = self.client.get("/api/pedidos/alertas?role=administrator")
        self.assertEqual(res_alertas_anon.status_code, 401)

        res_plantilla_anon = self.client.get("/api/alertas/exportar-plantilla?role=administrator")
        self.assertEqual(res_plantilla_anon.status_code, 401)

        # Verificar rechazo de tokens planos "operador" y "administrator"
        res_token_plano = self.client.get("/api/pedidos/alertas", headers={"Authorization": "Bearer administrator"})
        self.assertEqual(res_token_plano.status_code, 401)

    # 11. Blindaje de Webhook de Chatbot contra bypass de clave interna vacía
    def test_chat_incoming_rejects_empty_internal_key(self):
        """Verifica que /api/chat/incoming rechace peticiones sin clave o con cabecera en blanco."""
        valid_payload = {"telefono": "34600112233", "texto": "hola"}
        res_no_key = self.client.post("/api/chat/incoming", json=valid_payload)
        self.assertEqual(res_no_key.status_code, 401)

        res_empty_key = self.client.post("/api/chat/incoming", headers={"X-Internal-API-Key": ""}, json=valid_payload)
        self.assertEqual(res_empty_key.status_code, 401)

    # 12. Blindaje de sync-outgoing y control de bot
    def test_sync_outgoing_and_bot_control_require_auth(self):
        """Verifica que /api/chat/sync-outgoing, pause-bot y resume-bot requieran autenticación."""
        payload = {"telefono": "34600112233", "texto": "mensaje saliente"}
        res_sync = self.client.post("/api/chat/sync-outgoing", json=payload)
        self.assertEqual(res_sync.status_code, 401)

        res_pause = self.client.post("/api/chat/pause-bot/34600112233")
        self.assertEqual(res_pause.status_code, 401)

        res_resume = self.client.post("/api/chat/resume-bot", json={"phone": "34600112233"})
        self.assertEqual(res_resume.status_code, 401)

    # 13. Blindaje de Directorios Operativos y Albaranes
    def test_directories_and_albaranes_require_auth(self):
        """Verifica que directorios de jefes, transportistas, mutaciones y albaranes requieran autenticación."""
        # Lectura de directorios requiere autenticación obligatoria
        res_jefes = self.client.get("/api/jefes-trafico")
        self.assertEqual(res_jefes.status_code, 401)

        res_trans = self.client.get("/api/transportistas-ajenos")
        self.assertEqual(res_trans.status_code, 401)

        # Token falso es rechazado con 401
        res_jefes_fake = self.client.get("/api/jefes-trafico", headers={"Authorization": "Bearer fake_token"})
        self.assertEqual(res_jefes_fake.status_code, 401)

        # Mutaciones administrativas requieren autenticación obligatoria
        res_crear_jefe = self.client.post("/api/admin/jefes-trafico", json={"zona": "Sur", "nombre": "Test", "telefono": "123"})
        self.assertEqual(res_crear_jefe.status_code, 401)

        res_crear_trans = self.client.post("/api/admin/transportistas-ajenos", json={"nombre_empresa": "Test", "telefono_central": "123"})
        self.assertEqual(res_crear_trans.status_code, 401)

        res_albaran = self.client.get("/api/pedidos/albaranes/albaran_test.jpg")
        self.assertEqual(res_albaran.status_code, 401)
