# ==============================================================================
# TESTS: CONSOLIDADO ACTUAL + HISTÓRICO, CORTE PROGRAMADO Y DESCARGA EXCEL .XLSX
# ==============================================================================

import os
os.environ["RUN_ETL_IN_BACKGROUND"] = "false"

import tempfile
import unittest
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from unittest.mock import AsyncMock, patch

import openpyxl
from fastapi.testclient import TestClient

from backend.dependencies.auth import obtener_info_usuario
from backend.main import app
from backend.repositories.chat_repo import ahora_operativa_madrid
from backend.services import consolidado_service


class TestConsolidadoCiclos(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_state_file = consolidado_service._CONSOLIDADO_STATE_FILE
        self.orig_hydrated = consolidado_service._STATE_HYDRATED_FROM_CLOUD
        consolidado_service._CONSOLIDADO_STATE_FILE = Path(self.tmp_dir.name) / "consolidado_state.json"
        consolidado_service._STATE_HYDRATED_FROM_CLOUD = True

        app.dependency_overrides[obtener_info_usuario] = lambda: {
            "email": "lider@orderflow.demo",
            "role": "administrator",
            "nombre": "Lider OrderFlow",
        }

    def tearDown(self):
        app.dependency_overrides.pop(obtener_info_usuario, None)
        consolidado_service._CONSOLIDADO_STATE_FILE = self.orig_state_file
        consolidado_service._STATE_HYDRATED_FROM_CLOUD = self.orig_hydrated
        self.tmp_dir.cleanup()

    @patch("backend.services.consolidado_service._sync_state_snapshot_to_supabase", new_callable=AsyncMock, return_value=True)
    @patch("backend.services.consolidado_service._sync_config_to_supabase", new_callable=AsyncMock, return_value=True)
    @patch("backend.services.consolidado_service.broadcast_chat_event", new_callable=AsyncMock)
    @patch("backend.routers.consolidado.facade.obtener_todos", new_callable=AsyncMock)
    def test_flujo_actual_a_historico_manual_programado_y_excel(
        self,
        mock_obtener_todos,
        mock_broadcast,
        mock_sync_sb,
        mock_sync_snap,
    ):
        ahora = ahora_operativa_madrid()
        antes_iso = (ahora - timedelta(hours=2)).isoformat()
        despues_iso = (ahora + timedelta(minutes=10)).isoformat()

        pedidos_ciclo_1 = [
            {
                "pedido": "28100001",
                "cliente": "CLIENTE_A",
                "zona": "Centro",
                "fecha_descarga_tms": "2026-11-24",
                "estado": "Finalizado",
                "estado_albaran": "Validado",
                "tiene_albaran": True,
                "responsable": "admin@orderflow.demo",
                "observaciones": "MENSAJE ENVIADO A LAS 11:32 POR OM VIA WHATSAPP / OM ; 24/11/2026 ; 11:32",
                "actualizado_en": antes_iso,
                "precio": 500,
                "ingreso": 650,
                "margen": 150,
            },
            {
                "pedido": "28100002",
                "cliente": "CLIENTE_B",
                "zona": "Norte",
                "fecha_descarga_tms": "2026-11-25",
                "estado": "En seguimiento",
                "actualizado_en": antes_iso,
            },
        ]
        mock_obtener_todos.return_value = pedidos_ciclo_1

        # 1. Estado inicial: los 2 pedidos están en Actual y 0 en Histórico
        res_est_1 = self.client.get("/api/consolidado/estado")
        self.assertEqual(res_est_1.status_code, 200)
        d1 = res_est_1.json()
        self.assertEqual(d1["conteo_actual_total"], 2)
        self.assertEqual(d1["conteo_historico_total"], 0)

        # 2. Líder envía Actual -> Histórico manualmente -> Actual queda vacío (0)
        res_corte = self.client.post(
            "/api/consolidado/enviar-historico",
            json={"nombre_ciclo": "Noviembre Ciclo 1", "solo_finalizados": False},
        )
        self.assertEqual(res_corte.status_code, 200)
        self.assertEqual(res_corte.json()["archivados"], 2)
        self.assertEqual(res_corte.json()["total_historico"], 2)

        res_est_2 = self.client.get("/api/consolidado/estado")
        self.assertEqual(res_est_2.status_code, 200)
        d2 = res_est_2.json()
        self.assertEqual(d2["conteo_actual_total"], 0)
        self.assertEqual(d2["conteo_historico_total"], 2)

        # 3. Entra un pedido nuevo en el ciclo nuevo -> aparece en Actual y Histórico sigue intacto (2)
        pedido_nuevo = {
            "pedido": "28100003",
            "cliente": "CLIENTE_A",
            "zona": "Levante",
            "fecha_descarga_tms": "2026-11-26",
            "estado": "Pendiente",
            "actualizado_en": despues_iso,
        }
        mock_obtener_todos.return_value = pedidos_ciclo_1 + [pedido_nuevo]

        res_est_3 = self.client.get("/api/consolidado/estado")
        d3 = res_est_3.json()
        self.assertEqual(d3["conteo_actual_total"], 1)
        self.assertEqual(d3["actual_rows"][0]["PEDIDO"], "28100003")
        self.assertEqual(d3["conteo_historico_total"], 2)

        # 4. Programar una fecha ya vencida -> al consultar estado se ejecuta el traspaso automático
        fecha_vencida = (ahora - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M")
        res_prog = self.client.put(
            "/api/consolidado/programacion",
            json={
                "modo_programacion": "fecha_exacta",
                "fecha_corte_programada": fecha_vencida,
                "solo_finalizados": False,
                "ciclo_actual_nombre": "Noviembre Ciclo 2",
            },
        )
        self.assertEqual(res_prog.status_code, 200)

        res_est_4 = self.client.get("/api/consolidado/estado")
        d4 = res_est_4.json()
        self.assertEqual(d4["conteo_actual_total"], 0)
        self.assertEqual(d4["conteo_historico_total"], 3)
        self.assertEqual(d4["config"]["modo_programacion"], "manual")

        # 5. Descargar Excel .xlsx completo y verificar estructura de hojas y datos
        res_xlsx = self.client.get("/api/consolidado/descargar?alcance=completo")
        self.assertEqual(res_xlsx.status_code, 200)
        self.assertIn("spreadsheetml.sheet", res_xlsx.headers.get("content-type", ""))

        wb = openpyxl.load_workbook(BytesIO(res_xlsx.content))
        self.assertEqual(wb.sheetnames, ["Consolidado_Actual", "Consolidado_Historico", "Resumen_Ciclos"])

        ws_actual = wb["Consolidado_Actual"]
        ws_hist = wb["Consolidado_Historico"]
        expected_16 = [
            "Fecha de Gestión",
            "Estado",
            "Gestor",
            "Hora de comentario",
            "Comentario",
            "Comentario Final",
            "Canal de gestión",
            "Conteo",
            "Estado (Nivel de entrega) - Event Management",
            "Comentario de transporte interno",
            "Números adicionales del cargador",
            "Nombre de la empresa - Destino",
            "Lugar - Destino",
            "Fecha de descarga",
            "Periodo de descarga",
            "OBSERVACIONES",
        ]
        self.assertEqual([ws_actual.cell(row=1, column=i).value for i in range(1, 17)], expected_16)
        self.assertEqual([ws_hist.cell(row=1, column=i).value for i in range(1, 17)], expected_16)
        # Actual quedó vacío (solo 1 fila de encabezados)
        self.assertEqual(ws_actual.max_row, 1)
        # Histórico tiene fila de encabezados + 3 pedidos archivados
        self.assertEqual(ws_hist.max_row, 4)


if __name__ == "__main__":
    unittest.main()
