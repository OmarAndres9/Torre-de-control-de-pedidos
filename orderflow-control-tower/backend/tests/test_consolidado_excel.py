import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock

from datetime import datetime

from backend.services.cambios_service import (
    insertar_eventos_historicos_dedup,
    merge_pedido_existente,
)
from etl.pedido_utils import normalizar_hora_excel, sanitizar_anio_fecha
from etl.strategies.consolidado_excel import ConsolidadoExcelStrategy


class TestConsolidadoExcelStrategy(unittest.TestCase):
    def test_csv_consolidado_y_reconstruccion_historial(self):
        csv_content = (
            "FECHA_BASE;ORIGEN_HOJA;Fecha de Gestión;Estado;Gestor;Hora de comentario;Comentario;"
            "Estado (Nivel de entrega) - Event Management;PEDIDO;Nombre de la empresa - Destino;"
            "Lugar - Destino;Fecha de descarga;Periodo de descarga;TELEFONO;ZONA;Remolque;FECHA DRIVE;HORA DRIVE;REFERENCIA\n"
            "2026-11-10;CONSOLIDADO_OPERATIVO;2026-11-10;Pendiente;ana@orderflow.demo;09:15;Primer contacto;"
            "En ruta;0028019794;CLIENTE_A Madrid;Alcorcón;2026-11-12;08:00 - 14:00;612345678;Centro;R1111AAA;2026-11-12;08:00;REF1\n"
            "2026-11-10;CONSOLIDADO_OPERATIVO;2026-11-11;En seguimiento;juan@orderflow.demo;14:30;Cambio de hora;"
            "En ruta;28019794.0;CLIENTE_A Madrid;Alcorcón;2026-11-12;08:00 - 14:00;612345678;Centro;R1111AAA;2026-11-12;10:30;REF1\n"
        ).encode("utf-8")

        strategy = ConsolidadoExcelStrategy()
        df = strategy.extraer_datos(csv_content, "CONSOLIDADO_OPERATIVO_TEST.csv")

        self.assertEqual(df.height, 1)
        row = df.to_dicts()[0]
        self.assertEqual(row["pedido"], "28019794")
        self.assertEqual(row["hora_drive"], "10:30")
        self.assertEqual(row["hora_entrega_drive"], "10:30")
        self.assertEqual(row["gestor"], "juan@orderflow.demo")

        self.assertEqual(len(strategy.eventos_historicos), 1)
        ev = strategy.eventos_historicos[0]
        self.assertEqual(ev["tipo_evento"], "CAMBIO_DATO")
        self.assertEqual(ev["pedido"], "28019794")
        self.assertIn("08:00", ev["accion_realizada"])
        self.assertIn("10:30", ev["accion_realizada"])
        self.assertEqual(ev["creado_en"], "2026-11-11T14:30:00+00:00")

    def test_merge_solo_huecos_no_sobrescribe_existentes(self):
        existente = {
            "pedido": "28019794",
            "hora_entrega_drive": "12:00",
            "telefono": "",
            "estado": "Finalizado",
            "tiene_albaran": True,
        }
        entrante = {
            "pedido": "28019794",
            "hora_entrega_drive": "08:00",
            "telefono": "612345678",
            "estado": "Pendiente",
        }
        merged, debe = merge_pedido_existente(existente, entrante, modo_consolidado="solo_huecos")
        self.assertTrue(debe)
        self.assertEqual(merged["hora_entrega_drive"], "12:00")
        self.assertEqual(merged["telefono"], "612345678")
        self.assertEqual(merged["estado"], "Finalizado")

    def test_insertar_eventos_historicos_dedup_omite_duplicados(self):
        mock_client = AsyncMock()
        get_resp = MagicMock()
        get_resp.status_code = 200
        get_resp.json.return_value = [
            {
                "pedido": "28019794",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-11T14:30:00+00:00",
                "accion_realizada": "Hora de entrega: 08:00 → 10:30",
            }
        ]
        post_resp = MagicMock()
        post_resp.status_code = 201
        mock_client.get.return_value = get_resp
        mock_client.post.return_value = post_resp

        eventos = [
            {
                "pedido": "28019794",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-11T14:30:00+00:00",
                "accion_realizada": "Hora de entrega: 08:00 → 10:30",
            },
            {
                "pedido": "28019794",
                "tipo_evento": "SEGUIMIENTO",
                "creado_en": "2026-11-12T09:00:00+00:00",
                "accion_realizada": "[En ruta] Todo correcto",
            },
        ]
        inserted = asyncio.run(
            insertar_eventos_historicos_dedup(
                eventos,
                client=mock_client,
                headers={"apikey": "test", "Authorization": "Bearer test"},
            )
        )
        self.assertEqual(inserted, 1)
        posted_json = mock_client.post.call_args[1]["json"]
        self.assertEqual(len(posted_json), 1)
        self.assertEqual(posted_json[0]["tipo_evento"], "SEGUIMIENTO")

    def test_merge_no_reasigna_seguimiento_tras_liberacion(self):
        existente = {
            "pedido": "28019794",
            "gestor": "",
            "responsable": "",
            "estado": "Pendiente",
            "telefono": "",
        }
        entrante = {
            "pedido": "28019794",
            "gestor": "AP",
            "responsable": "op@orderflow.demo",
            "estado": "Seguimiento 1",
            "telefono": "612345678",
        }
        for modo in ("solo_huecos", "completo"):
            merged, debe = merge_pedido_existente(existente, entrante, modo_consolidado=modo)
            self.assertTrue(debe)
            self.assertEqual(merged["gestor"], "")
            self.assertEqual(merged["responsable"], "")
            self.assertEqual(merged["estado"], "Pendiente")
            self.assertEqual(merged["telefono"], "612345678")

    def test_sanitiza_horas_1899_y_fechas_futuras_anomales(self):
        self.assertEqual(normalizar_hora_excel("1899-12-31 06:00:00"), "06:00")
        self.assertEqual(normalizar_hora_excel("31/12/1899 6:00:00"), "06:00")
        self.assertEqual(normalizar_hora_excel("0.25"), "06:00")
        anio_actual = datetime.now().year
        self.assertEqual(sanitizar_anio_fecha(2029, 10, 19), f"{anio_actual}-10-19")
        self.assertIsNone(sanitizar_anio_fecha(1899, 12, 31))

        csv_custom = (
            "PEDIDO;Cliente;Fecha de descarga;Hora Entrega;Fecha base\n"
            "28290001;CLIENTE_A;2029-10-19;1899-12-31 06:00:00;\n"
        ).encode("utf-8")
        strategy = ConsolidadoExcelStrategy()
        df = strategy.extraer_datos(csv_custom, "pedidos_hoy_custom.csv")
        self.assertEqual(df.height, 1)
        row = df.to_dicts()[0]
        self.assertEqual(row["hora_entrega_drive"], "06:00")
        self.assertEqual(row["fecha_descarga_tms"], f"{anio_actual}-10-19")
        self.assertTrue("CONSOLIDADO" in (row.get("origen_hoja") or "").upper())


if __name__ == "__main__":
    unittest.main()
