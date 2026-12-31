import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))

from fastapi.testclient import TestClient
from backend.main import app
from backend.repositories.user_repo import (
    UserRepository,
    hash_password,
    hash_session_token,
    is_session_expired,
    GENERIC_LOGIN_ERROR_DETAIL,
)
from backend.routers import auth as auth_router
from backend.services.bot_service import (
    extraer_ruta_storage_albaran,
    subir_albaran_supabase_storage,
)
from backend.services.whatsapp_service import upload_chat_media_to_supabase, send_whatsapp_media


class _FakeHttpResponse:
    def __init__(self, status_code=200, json_data=None, content=b"", headers=None, text=""):
        self.status_code = status_code
        self._json = json_data
        self.content = content
        self.headers = headers or {}
        self.text = text

    def json(self):
        return self._json


class TestFase3Seguridad(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        auth_router._reset_login_rate_limits()

    def tearDown(self):
        auth_router._reset_login_rate_limits()

    # ─── 1. SESIONES: SOLO HASH + VENCIMIENTO ─────────────────────────────────
    def test_login_guarda_solo_hash_y_expiracion_nunca_texto_plano(self):
        import asyncio

        repo = UserRepository()
        pwd_hash = hash_password("ClaveSegura123")
        user_row = {
            "id": "u-1",
            "email": "gestor@orderflow.demo",
            "nombre": "Gestor Uno",
            "rol": "operador",
            "activo": True,
            "password_hash": pwd_hash,
        }
        captured_patch = {}

        fake_client = MagicMock()

        async def fake_patch(url, headers=None, params=None, json=None):
            captured_patch["params"] = params
            captured_patch["json"] = json
            return _FakeHttpResponse(200, [user_row])

        fake_client.patch = fake_patch

        with (
            patch.object(repo, "get_user_by_email", new_callable=AsyncMock, return_value=user_row),
            patch("backend.repositories.user_repo.get_http_client", return_value=fake_client),
        ):
            res = asyncio.run(repo.login_user("gestor@orderflow.demo", "ClaveSegura123"))

        self.assertTrue(res["success"])
        raw_token = res["access_token"]
        self.assertTrue(raw_token.startswith("orderflow_"))
        self.assertIn("expires_at", res)
        self.assertIsNone(captured_patch["json"]["session_token"])
        self.assertEqual(captured_patch["json"]["session_token_hash"], hash_session_token(raw_token))
        self.assertNotEqual(captured_patch["json"]["session_token_hash"], raw_token)
        self.assertFalse(is_session_expired(captured_patch["json"]["session_expires_at"]))

    def test_get_user_by_token_valida_hash_y_rechaza_sesion_expirada(self):
        import asyncio

        repo = UserRepository()
        raw_token = "orderflow_token_prueba_12345"
        expected_hash = hash_session_token(raw_token)
        past_iso = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        future_iso = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

        captured_get_params = []
        captured_patches = []

        fake_client = MagicMock()

        async def fake_get_expired(url, headers=None, params=None):
            captured_get_params.append(params)
            return _FakeHttpResponse(200, [{
                "id": "u-exp",
                "email": "exp@orderflow.demo",
                "activo": True,
                "session_token_hash": expected_hash,
                "session_expires_at": past_iso,
            }])

        async def fake_patch(url, headers=None, params=None, json=None):
            captured_patches.append(json)
            return _FakeHttpResponse(200, [])

        fake_client.get = fake_get_expired
        fake_client.patch = fake_patch

        with patch("backend.repositories.user_repo.get_http_client", return_value=fake_client):
            expired_user = asyncio.run(repo.get_user_by_token(raw_token))
        self.assertIsNone(expired_user)
        self.assertEqual(captured_get_params[0]["session_token_hash"], f"eq.{expected_hash}")
        self.assertTrue(len(captured_patches) == 1 and captured_patches[0]["session_token_hash"] is None)

        async def fake_get_valid(url, headers=None, params=None):
            return _FakeHttpResponse(200, [{
                "id": "u-ok",
                "email": "ok@orderflow.demo",
                "activo": True,
                "session_token_hash": expected_hash,
                "session_expires_at": future_iso,
            }])

        fake_client.get = fake_get_valid
        with patch("backend.repositories.user_repo.get_http_client", return_value=fake_client):
            valid_user = asyncio.run(repo.get_user_by_token(raw_token))
        self.assertIsNotNone(valid_user)
        self.assertEqual(valid_user["email"], "ok@orderflow.demo")

    # ─── 2. LOGIN: MENSAJE GENÉRICO Y RATE LIMIT POR IP Y CUENTA ─────────────
    def test_login_mensaje_identico_correo_inexistente_y_clave_erronea(self):
        pwd_hash = hash_password("Correcta123")
        existing_user = {
            "id": "u-2",
            "email": "existe@orderflow.demo",
            "activo": True,
            "password_hash": pwd_hash,
        }

        async def fake_get_by_email(email):
            return existing_user if email == "existe@orderflow.demo" else None

        with patch.object(auth_router.user_repo, "get_user_by_email", side_effect=fake_get_by_email):
            r_no_existe = self.client.post(
                "/api/auth/login",
                json={"email": "noexiste@orderflow.demo", "password": "OtraClave999"},
                headers={"X-Forwarded-For": "10.0.0.1"},
            )
            r_clave_mal = self.client.post(
                "/api/auth/login",
                json={"email": "existe@orderflow.demo", "password": "OtraClave999"},
                headers={"X-Forwarded-For": "10.0.0.2"},
            )
            r_dom_mal = self.client.post(
                "/api/auth/login",
                json={"email": "externo@gmail.com", "password": "OtraClave999"},
                headers={"X-Forwarded-For": "10.0.0.3"},
            )

        self.assertEqual(r_no_existe.status_code, 401)
        self.assertEqual(r_clave_mal.status_code, 401)
        self.assertEqual(r_dom_mal.status_code, 401)
        self.assertEqual(r_no_existe.json()["detail"], GENERIC_LOGIN_ERROR_DETAIL)
        self.assertEqual(r_clave_mal.json()["detail"], GENERIC_LOGIN_ERROR_DETAIL)
        self.assertEqual(r_dom_mal.json()["detail"], GENERIC_LOGIN_ERROR_DETAIL)

    def test_login_rate_limit_xff_solo_proxy_confianza_y_sin_bloqueo_terceros(self):
        pwd_hash = hash_password("ClaveValida123")
        user_victima = {
            "id": "u-vic",
            "email": "victima@orderflow.demo",
            "nombre": "Victima",
            "rol": "operador",
            "activo": True,
            "password_hash": pwd_hash,
        }

        async def fake_get_by_email(email):
            return user_victima if email == "victima@orderflow.demo" else None

        fake_client = MagicMock()

        async def fake_patch(url, headers=None, params=None, json=None):
            return _FakeHttpResponse(200, [user_victima])

        fake_client.patch = fake_patch

        # 1. Sin TRUSTED_PROXIES: X-Forwarded-For falso NO evita el límite por IP real (testclient)
        with (
            patch.dict(os.environ, {"TRUSTED_PROXIES": "", "LOGIN_MAX_ATTEMPTS_ACCOUNT": "2", "LOGIN_MAX_ATTEMPTS_IP": "4", "LOGIN_WINDOW_SECONDS": "600"}),
            patch.object(auth_router.user_repo, "get_user_by_email", new_callable=AsyncMock, return_value=None),
        ):
            for i in range(2):
                r = self.client.post(
                    "/api/auth/login",
                    json={"email": "spoof@orderflow.demo", "password": "bad"},
                    headers={"X-Forwarded-For": f"198.51.100.{i + 1}"},
                )
                self.assertEqual(r.status_code, 401)
            # 3er intento con XFF distinto sigue contando sobre peer 'testclient' -> 429
            r_spoof_429 = self.client.post(
                "/api/auth/login",
                json={"email": "spoof@orderflow.demo", "password": "bad"},
                headers={"X-Forwarded-For": "198.51.100.99"},
            )
            self.assertEqual(r_spoof_429.status_code, 429)

        auth_router._reset_login_rate_limits()

        # 2. Detrás de proxy de confianza (TRUSTED_PROXIES=testclient):
        #    Un atacante en 10.1.0.1 bloquea solo su propia IP/par, NO bloquea al usuario legítimo en 10.1.0.2
        with (
            patch.dict(os.environ, {"TRUSTED_PROXIES": "testclient", "LOGIN_MAX_ATTEMPTS_ACCOUNT": "3", "LOGIN_MAX_ATTEMPTS_IP": "5", "LOGIN_WINDOW_SECONDS": "600"}),
            patch.object(auth_router.user_repo, "get_user_by_email", side_effect=fake_get_by_email),
            patch("backend.repositories.user_repo.get_http_client", return_value=fake_client),
        ):
            for _ in range(3):
                r = self.client.post(
                    "/api/auth/login",
                    json={"email": "victima@orderflow.demo", "password": "bad"},
                    headers={"X-Forwarded-For": "10.1.0.1"},
                )
                self.assertEqual(r.status_code, 401)

            # El atacante en 10.1.0.1 queda bloqueado (429)
            r_att_429 = self.client.post(
                "/api/auth/login",
                json={"email": "victima@orderflow.demo", "password": "bad"},
                headers={"X-Forwarded-For": "10.1.0.1"},
            )
            self.assertEqual(r_att_429.status_code, 429)
            self.assertIn("Retry-After", r_att_429.headers)

            # El usuario legítimo en 10.1.0.2 SÍ puede iniciar sesión (no bloqueado por terceros)
            r_legit = self.client.post(
                "/api/auth/login",
                json={"email": "victima@orderflow.demo", "password": "ClaveValida123"},
                headers={"X-Forwarded-For": "10.1.0.2"},
            )
            self.assertEqual(r_legit.status_code, 200)
            self.assertTrue(r_legit.json().get("success"))

            # 5 fallos desde la misma IP 10.2.0.50 contra cuentas distintas -> 6º devuelve 429
            for i in range(5):
                r = self.client.post(
                    "/api/auth/login",
                    json={"email": f"otra{i}@orderflow.demo", "password": "bad"},
                    headers={"X-Forwarded-For": "10.2.0.50"},
                )
                self.assertEqual(r.status_code, 401)

            r_ip_429 = self.client.post(
                "/api/auth/login",
                json={"email": "nueva99@orderflow.demo", "password": "bad"},
                headers={"X-Forwarded-For": "10.2.0.50"},
            )
            self.assertEqual(r_ip_429.status_code, 429)
            self.assertIn("Retry-After", r_ip_429.headers)

    def test_cambiar_contrasena_cierra_sesiones_activas(self):
        import asyncio

        repo = UserRepository()
        captured_patch = {}
        fake_client = MagicMock()

        async def fake_patch(url, headers=None, params=None, json=None):
            captured_patch["json"] = json
            return _FakeHttpResponse(200, [{"id": "u-1"}])

        fake_client.patch = fake_patch

        with (
            patch("backend.repositories.user_repo.get_http_client", return_value=fake_client),
            patch.object(repo, "get_user_by_id", new_callable=AsyncMock, return_value=None),
        ):
            ok = asyncio.run(repo.set_user_password("u-1", "NuevaClaveSegura99"))

        self.assertTrue(ok)
        self.assertIn("password_hash", captured_patch["json"])
        self.assertIsNone(captured_patch["json"]["session_token"])
        self.assertIsNone(captured_patch["json"]["session_token_hash"])
        self.assertIsNone(captured_patch["json"]["session_expires_at"])

    # ─── 3. ALBARANES PRIVADOS Y URLs PÚBLICAS HEREDADAS ─────────────────────
    def test_extraer_ruta_storage_albaran_soporta_legacy_y_bloquea_traversal(self):
        self.assertEqual(
            extraer_ruta_storage_albaran("/api/pedidos/albaranes/albaran_123.jpg"),
            "albaran_123.jpg",
        )
        self.assertEqual(
            extraer_ruta_storage_albaran("https://demo.supabase.co/storage/v1/object/public/albaranes/chat_media/34600/doc.pdf"),
            "chat_media/34600/doc.pdf",
        )
        self.assertEqual(
            extraer_ruta_storage_albaran("https://demo.supabase.co/storage/v1/object/authenticated/albaranes/old.png"),
            "old.png",
        )
        self.assertIsNone(extraer_ruta_storage_albaran("/api/pedidos/albaranes/../../etc/passwd"))
        self.assertIsNone(extraer_ruta_storage_albaran("..\\secret.env"))

    def test_subir_albaran_crea_bucket_privado_y_retorna_ruta_autenticada(self):
        import asyncio

        calls = []
        fake_client = MagicMock()

        async def fake_post(url, headers=None, content=None, json=None):
            calls.append((url, json))
            if "/storage/v1/bucket" in url:
                return _FakeHttpResponse(201, {"name": "albaranes"})
            # Primera subida 404 (bucket no existe), segunda 200
            if len([c for c in calls if "/storage/v1/object/" in c[0]]) == 1:
                return _FakeHttpResponse(404, text="Bucket not found")
            return _FakeHttpResponse(200, {"Key": "albaranes/albaran_99.jpg"})

        fake_client.post = fake_post

        with patch("backend.services.bot_service.get_http_client", return_value=fake_client):
            res_url = asyncio.run(subir_albaran_supabase_storage(b"\xff\xd8\xff", "albaran_99.jpg", "image/jpeg"))

        self.assertEqual(res_url, "/api/pedidos/albaranes/albaran_99.jpg")
        bucket_calls = [j for u, j in calls if "/storage/v1/bucket" in u]
        self.assertEqual(len(bucket_calls), 1)
        self.assertFalse(bucket_calls[0]["public"])

    def test_endpoint_albaran_por_pedido_sirve_url_publica_heredada_con_auth(self):
        # Sin auth -> 401
        r_no_auth = self.client.get("/api/pedidos/28990001/albaran-archivo")
        self.assertEqual(r_no_auth.status_code, 401)

        ped_legacy = {
            "pedido": "28990001",
            "albaran_documento_url": "https://legacy.supabase.co/storage/v1/object/public/albaranes/albaran_legacy.pdf",
        }
        with (
            patch("backend.routers.pedidos.pedido_repo.get_by_pedido", new_callable=AsyncMock, return_value=ped_legacy),
            patch(
                "backend.services.bot_service.descargar_albaran_supabase_storage",
                new_callable=AsyncMock,
                return_value=(b"%PDF-1.4 fake pdf", "application/pdf"),
            ) as mock_dl,
        ):
            r_ok = self.client.get(
                "/api/pedidos/28990001/albaran-archivo",
                headers={"X-Internal-API-Key": os.getenv("INTERNAL_API_KEY", "k")},
            )
            self.assertEqual(r_ok.status_code, 200)
            self.assertEqual(r_ok.headers["content-type"], "application/pdf")
            self.assertEqual(r_ok.content, b"%PDF-1.4 fake pdf")
            mock_dl.assert_awaited_once_with("albaran_legacy.pdf")

    # ─── 4. WHATSAPP_SERVICE: ADJUNTOS EN BUCKET PRIVADO + GATEWAY ───────────
    def test_whatsapp_service_adjunto_usa_url_firmada_para_gw_y_ruta_privada_en_chat(self):
        import asyncio

        fake_client = MagicMock()
        captured_gw = {}

        async def fake_post(url, headers=None, content=None, json=None, timeout=None):
            if "/storage/v1/object/albaranes/" in url:
                return _FakeHttpResponse(200, {"Key": "ok"})
            if "/api/whatsapp/send-media" in url:
                captured_gw["payload"] = json
                return _FakeHttpResponse(200, {"ok": True, "messageId": "m-gw-1"})
            return _FakeHttpResponse(200, {})

        fake_client.post = fake_post

        with (
            patch("backend.services.whatsapp_service.get_http_client", return_value=fake_client),
            patch(
                "backend.services.bot_service.crear_url_firmada_albaran",
                new_callable=AsyncMock,
                return_value="https://demo.supabase.co/storage/v1/object/sign/albaranes/chat_media/34600112233/f.pdf?token=sig",
            ),
            patch("backend.services.whatsapp_service.chat_repo.insert_message", new_callable=AsyncMock, return_value={"id": "m1"}),
            patch("backend.services.whatsapp_service.broadcast_chat_event", new_callable=AsyncMock),
            patch("backend.services.whatsapp_service.registrar_trazabilidad_automatica_comunicacion", new_callable=AsyncMock, return_value=None),
        ):
            res = asyncio.run(
                send_whatsapp_media(
                    phone="34600112233",
                    file_bytes=b"%PDF-1.4",
                    filename="doc.pdf",
                    mimetype="application/pdf",
                    caption="Adjunto prueba",
                    pedido_id="28990001",
                )
            )

        self.assertTrue(res["success"])
        self.assertTrue(res["media_url"].startswith("/api/pedidos/albaranes/chat_media/"))
        self.assertIn("/storage/v1/object/sign/albaranes/", captured_gw["payload"]["media_url"])

    def test_adjunto_chat_privado_outbox_y_descarga_interna_con_api_key(self):
        """Si falla el envío directo o la firma, el Outbox guarda /api/pedidos/albaranes/chat_media/... y el gateway puede descargarlo con X-Internal-API-Key."""
        import asyncio

        fake_client = MagicMock()
        outbox_rows = []

        async def fake_post(url, headers=None, content=None, json=None, timeout=None):
            if "/storage/v1/object/albaranes/" in url:
                return _FakeHttpResponse(200, {"Key": "ok"})
            if "/api/whatsapp/send-media" in url:
                raise RuntimeError("Gateway temporalmente caído")
            if "/rest/v1/whatsapp_outbox" in url:
                outbox_rows.append(json)
                return _FakeHttpResponse(201, [json])
            return _FakeHttpResponse(200, {})

        fake_client.post = fake_post

        with (
            patch("backend.services.whatsapp_service.get_http_client", return_value=fake_client),
            patch("backend.services.bot_service.crear_url_firmada_albaran", new_callable=AsyncMock, return_value=None),
            patch("backend.services.whatsapp_service.chat_repo.insert_message", new_callable=AsyncMock, return_value={"id": "m2"}),
            patch("backend.services.whatsapp_service.broadcast_chat_event", new_callable=AsyncMock),
            patch("backend.services.whatsapp_service.registrar_trazabilidad_automatica_comunicacion", new_callable=AsyncMock, return_value=None),
        ):
            res = asyncio.run(
                send_whatsapp_media(
                    phone="34600112233",
                    file_bytes=b"OggS-fake-audio",
                    filename="nota.ogg",
                    mimetype="audio/ogg",
                    caption="",
                    pedido_id="28990001",
                )
            )

        self.assertTrue(res["queued"])
        self.assertEqual(len(outbox_rows), 1)
        media_rel = res["media_url"]
        self.assertTrue(media_rel.startswith("/api/pedidos/albaranes/chat_media/"))
        self.assertIn(media_rel, outbox_rows[0]["text"])

        # El gateway descarga ese mismo media_rel usando X-Internal-API-Key
        with patch(
            "backend.services.bot_service.descargar_albaran_supabase_storage",
            new_callable=AsyncMock,
            return_value=(b"OggS-fake-audio", "audio/ogg"),
        ):
            r_dl = self.client.get(media_rel, headers={"X-Internal-API-Key": os.getenv("INTERNAL_API_KEY", "k")})
            self.assertEqual(r_dl.status_code, 200)
            self.assertEqual(r_dl.content, b"OggS-fake-audio")
            self.assertEqual(r_dl.headers["content-type"], "audio/ogg")

    def test_csp_incluye_frame_src_self_blob(self):
        """La cabecera Content-Security-Policy debe permitir iframe blob: (PDFs autenticados) sin relajar frame-ancestors."""
        r = self.client.get("/api/config")
        self.assertEqual(r.status_code, 200)
        csp = r.headers.get("content-security-policy", "")
        self.assertIn("frame-src 'self' blob:", csp)
        self.assertIn("frame-ancestors 'none'", csp)


if __name__ == "__main__":
    unittest.main()
