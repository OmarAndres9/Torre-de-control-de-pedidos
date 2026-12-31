import asyncio
import json
import unittest

from backend.services.seguimiento_service import (
    LiberacionEnCursoError,
    _get_liberacion_lock,
    construir_registro_historial_liberacion,
    es_pedido_cerrado_o_finalizado,
    liberar_todos_seguimientos_activos,
    necesita_reset_estado_em,
    resolver_quien_hizo_seguimiento,
    tiene_seguimiento_activo,
)


class _FakeResponse:
    def __init__(self, status_code=200, text="ok"):
        self.status_code = status_code
        self.text = text


class _FakeHttpClient:
    def __init__(self, fail_post=False, fail_first_patch_missing_col=None):
        self.fail_post = fail_post
        self.fail_first_patch_missing_col = fail_first_patch_missing_col
        self.calls = []

    async def post(self, url, headers=None, json=None):
        self.calls.append(("POST", url, headers, json))
        if self.fail_post:
            return _FakeResponse(status_code=500, text="Error DB")
        return _FakeResponse(status_code=201, text="")

    async def patch(self, url, headers=None, params=None, json=None):
        self.calls.append(("PATCH", url, headers, params, dict(json or {})))
        if self.fail_first_patch_missing_col:
            col = self.fail_first_patch_missing_col
            self.fail_first_patch_missing_col = None
            return _FakeResponse(
                status_code=400,
                text=f"Could not find the '{col}' column of 'pedidos_consulta' in the schema cache",
            )
        return _FakeResponse(status_code=204, text="")


class _FakePedidoRepo:
    def __init__(self, pedidos, raise_fetch=False):
        self.base_url = "https://example.supabase.co"
        self.url = f"{self.base_url}/rest/v1/pedidos_consulta"
        self.headers = {"apikey": "test", "Content-Type": "application/json"}
        self._pedidos = pedidos
        self.raise_fetch = raise_fetch

    async def _fetch_recent_pedidos_uncached(self, limit=None, raise_on_error=False):
        if raise_on_error and self.raise_fetch:
            raise RuntimeError("Descarga incompleta de pedidos desde Supabase; operación cancelada.")
        return list(self._pedidos)


class TestSeguimientoService(unittest.TestCase):
    def test_clasificacion_y_quien_hizo_seguimiento(self):
        self.assertTrue(es_pedido_cerrado_o_finalizado({"tiene_albaran": True, "gestor": "AP"}))
        self.assertFalse(tiene_seguimiento_activo({"tiene_albaran": True, "gestor": "AP"}))
        self.assertFalse(tiene_seguimiento_activo({"pedido": "1", "estado": "Disponible", "conteo": 3}))
        self.assertTrue(tiene_seguimiento_activo({"pedido": "2", "gestor": "AP", "estado": "Pendiente"}))
        self.assertTrue(tiene_seguimiento_activo({"pedido": "3", "estado": "Seguimiento 1"}))
        self.assertTrue(necesita_reset_estado_em({"estado_event_management": "En gestión de tráfico"}))
        self.assertFalse(necesita_reset_estado_em({"estado_event_management": "Pendiente"}))

        self.assertEqual(
            resolver_quien_hizo_seguimiento({"responsable": "ana@orderflow.demo", "gestor": "AP"}),
            "ana@orderflow.demo (Gestor: AP)",
        )
        self.assertEqual(
            resolver_quien_hizo_seguimiento({"responsable": "ana@orderflow.demo", "gestor": "ana@orderflow.demo"}),
            "ana@orderflow.demo",
        )
        self.assertEqual(resolver_quien_hizo_seguimiento({"gestor": "NL"}), "NL")
        self.assertEqual(resolver_quien_hizo_seguimiento({"responsable": "sin asignar"}), "Sin gestor asignado")

    def test_construir_registro_historial_liberacion(self):
        pedido = {
            "pedido": "28207470",
            "responsable": "operador@orderflow.demo",
            "gestor": "JO",
            "estado": "Seguimiento 2",
            "estado_event_management": "Pendiente",
            "conteo": 2,
        }
        reg = construir_registro_historial_liberacion(pedido, "admin@orderflow.demo", "2026-11-20T18:30:00+00:00")
        self.assertEqual(reg["pedido"], "28207470")
        self.assertEqual(reg["tipo_evento"], "SEGUIMIENTO_LIBERADO")
        self.assertEqual(reg["gestor"], "operador@orderflow.demo (Gestor: JO)")
        self.assertIn("operador@orderflow.demo (Gestor: JO)", reg["identificado"])
        self.assertIn("admin@orderflow.demo", reg["accion_realizada"])
        meta = json.loads(reg["resultado"])
        self.assertEqual(meta["seguimiento_realizado_por"], "operador@orderflow.demo (Gestor: JO)")
        self.assertEqual(meta["responsable_anterior"], "operador@orderflow.demo")
        self.assertEqual(meta["gestor_anterior"], "JO")
        self.assertEqual(meta["estado_anterior"], "Seguimiento 2")
        self.assertEqual(meta["conteo_anterior"], 2)

    def test_liberar_todos_history_first_aborta_patch_si_falla_historial(self):
        pedidos = [
            {"pedido": "101", "gestor": "AP", "estado": "Seguimiento 1", "conteo": 2},
            {"pedido": "102", "responsable": "op@orderflow.demo", "estado": "En seguimiento", "estado_event_management": "En gestión"},
            {"pedido": "103", "estado": "Finalizado", "gestor": "NL"},
        ]
        repo = _FakePedidoRepo(pedidos)
        client_fail = _FakeHttpClient(fail_post=True)

        res_fail = asyncio.run(liberar_todos_seguimientos_activos(repo, "admin@orderflow.demo", client=client_fail))
        self.assertEqual(res_fail["total_detectados"], 2)
        self.assertEqual(res_fail["liberados"], 0)
        self.assertEqual(res_fail["historial_registrado"], 0)
        self.assertEqual(res_fail["errores"], 2)
        self.assertEqual(len(client_fail.calls), 1)
        self.assertEqual(client_fail.calls[0][0], "POST")

    def test_liberar_todos_registra_historial_luego_libera_sin_borrar_conteo(self):
        pedidos = [
            {"pedido": "101", "gestor": "AP", "estado": "Seguimiento 1", "estado_event_management": "Pendiente", "conteo": 2},
            {"pedido": "102", "responsable": "op@orderflow.demo", "estado": "En seguimiento", "estado_event_management": "En seguimiento", "conteo": 1},
            {"pedido": "103", "estado": "Finalizado", "gestor": "NL"},
            {"pedido": "104", "estado": "Pendiente", "gestor": "", "conteo": 1},
        ]
        repo = _FakePedidoRepo(pedidos)
        client_ok = _FakeHttpClient(fail_post=False)

        res_ok = asyncio.run(liberar_todos_seguimientos_activos(repo, "admin@orderflow.demo", client=client_ok))
        self.assertEqual(res_ok["status"], "ok")
        self.assertEqual(res_ok["total_detectados"], 2)
        self.assertEqual(res_ok["historial_registrado"], 2)
        self.assertEqual(res_ok["liberados"], 2)
        self.assertEqual(res_ok["errores"], 0)

        # Primera llamada debe ser POST a pedidos_historial antes de los PATCH a pedidos_consulta
        self.assertEqual(client_ok.calls[0][0], "POST")
        self.assertTrue(client_ok.calls[0][1].endswith("/rest/v1/pedidos_historial"))
        hist_payload = client_ok.calls[0][3]
        self.assertEqual([r["pedido"] for r in hist_payload], ["101", "102"])
        self.assertEqual(hist_payload[0]["gestor"], "AP")
        self.assertEqual(hist_payload[1]["gestor"], "op@orderflow.demo")

        patches = [c for c in client_ok.calls if c[0] == "PATCH"]
        self.assertEqual(len(patches), 2)
        for _, _, _, params, patch_json in patches:
            self.assertNotIn("conteo", patch_json)
            self.assertNotIn("comentario", patch_json)
            self.assertEqual(patch_json["responsable"], "")
            self.assertEqual(patch_json["gestor"], "")
            self.assertEqual(patch_json["estado"], "Pendiente")
            if "102" in params["pedido"]:
                self.assertEqual(patch_json.get("estado_event_management"), "Pendiente")
            else:
                self.assertNotIn("estado_event_management", patch_json)

    def test_liberar_todos_rechaza_concurrencia_con_lock(self):
        repo = _FakePedidoRepo([{"pedido": "101", "gestor": "AP", "estado": "Seguimiento 1"}])
        client = _FakeHttpClient()

        async def _run():
            async with _get_liberacion_lock():
                with self.assertRaises(LiberacionEnCursoError):
                    await liberar_todos_seguimientos_activos(repo, "admin@orderflow.demo", client=client)

        asyncio.run(_run())
        self.assertEqual(client.calls, [])

    def test_liberar_todos_aborta_si_descarga_es_incompleta(self):
        repo = _FakePedidoRepo([{"pedido": "101", "gestor": "AP"}], raise_fetch=True)
        client = _FakeHttpClient()

        with self.assertRaises(RuntimeError):
            asyncio.run(liberar_todos_seguimientos_activos(repo, "admin@orderflow.demo", client=client))
        self.assertEqual(client.calls, [])

    def test_liberar_todos_reintenta_patch_sin_columna_inexistente(self):
        repo = _FakePedidoRepo([{"pedido": "101", "gestor": "AP", "estado": "Seguimiento 1"}])
        client = _FakeHttpClient(fail_first_patch_missing_col="responsable")

        res = asyncio.run(liberar_todos_seguimientos_activos(repo, "admin@orderflow.demo", client=client))
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["liberados"], 1)
        patches = [c for c in client.calls if c[0] == "PATCH"]
        self.assertEqual(len(patches), 2)
        self.assertIn("responsable", patches[0][4])
        self.assertNotIn("responsable", patches[1][4])
        self.assertEqual(patches[1][4]["gestor"], "")


if __name__ == "__main__":
    unittest.main()
