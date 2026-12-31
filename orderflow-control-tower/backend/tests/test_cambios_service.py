import io
import json
import unittest
import zipfile

from backend.services.cambios_service import (
    agrupar_alertas_cambios_por_pedido,
    construir_linea_tiempo_cambios,
    construir_resumen_cambios,
    detectar_cambios_pedido,
    extraer_metadatos_excel,
    normalizar_valor_comparacion,
)


class TestCambiosService(unittest.TestCase):
    def test_normalizacion_evita_falsos_positivos(self):
        self.assertEqual(normalizar_valor_comparacion("hora_entrega_drive", "8:00 - 14:00"), "08:00 - 14:00")
        self.assertEqual(normalizar_valor_comparacion("hora_entrega_drive", "08:00:00 - 14:00:00"), "08:00 - 14:00")
        self.assertEqual(normalizar_valor_comparacion("fecha_entrega_drive", "2026-11-19T00:00:00Z"), "2026-11-19")
        self.assertEqual(normalizar_valor_comparacion("fecha_entrega_drive", "19/11/2026"), "2026-11-19")
        self.assertEqual(normalizar_valor_comparacion("remolque", "r 1234-bbb"), "R1234BBB")
        self.assertEqual(normalizar_valor_comparacion("telefono", "+34 612-34 56 78"), "+34612345678")
        self.assertEqual(normalizar_valor_comparacion("hora_entrega_drive", "SIN HORA"), "")
        self.assertEqual(normalizar_valor_comparacion("referencia", "S/R"), "")

    def test_detectar_cambios_ignora_iguales_y_detecta_reales(self):
        existente = {
            "pedido": "28019794",
            "hora_entrega_drive": "8:00",
            "fecha_entrega_drive": "2026-11-18",
            "remolque": "R1234BBB",
            "conductor": "",
        }
        nuevo = {
            "pedido": "28019794",
            "hora_entrega_drive": "10:30",
            "fecha_entrega_drive": "2026-11-18T00:00:00",
            "remolque": "r 1234-bbb",
            "conductor": "Carlos Pérez",
        }
        cambios = detectar_cambios_pedido(existente, nuevo)
        self.assertEqual(set(cambios.keys()), {"hora_entrega_drive", "conductor"})
        self.assertEqual(cambios["hora_entrega_drive"]["antes"], "8:00")
        self.assertEqual(cambios["hora_entrega_drive"]["despues"], "10:30")
        self.assertEqual(cambios["conductor"]["antes"], "(vacío)")
        self.assertEqual(cambios["conductor"]["despues"], "Carlos Pérez")
        resumen = construir_resumen_cambios(cambios)
        self.assertIn("Hora de entrega: 8:00 → 10:30", resumen)

    def test_extraer_metadatos_xlsx_en_memoria(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            core_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/">
  <dc:creator>Ana</dc:creator>
  <cp:lastModifiedBy>Juan Sebastian Candel</cp:lastModifiedBy>
  <dcterms:modified>2026-11-19T08:12:00Z</dcterms:modified>
</cp:coreProperties>"""
            zf.writestr("docProps/core.xml", core_xml)

        meta = extraer_metadatos_excel(file_bytes=buf.getvalue())
        self.assertEqual(meta.get("last_modified_by"), "Juan Sebastian Candel")
        self.assertEqual(meta.get("modified_at"), "2026-11-19T08:12:00Z")

    def test_construir_linea_tiempo_periodos_y_solicitud(self):
        pedido = {"pedido": "28019794", "creado_en": "2026-11-14T09:00:00+00:00"}
        historial = [
            {
                "id": "3",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-18T14:32:00+00:00",
                "identificado": "Excel Zona Sur · ZONA SUR.xlsx",
                "accion_realizada": "Hora de entrega: 08:00 → 10:30",
                "gestor": "Juan S. Candel",
                "resultado": json.dumps({
                    "origen": "zona_excel",
                    "origen_label": "Excel Zona Sur · ZONA SUR.xlsx",
                    "archivo": "ZONA SUR.xlsx",
                    "zona": "Sur",
                    "autor": "Juan S. Candel",
                    "cambios": {
                        "hora_entrega_drive": {"label": "Hora de entrega", "antes": "08:00", "despues": "10:30"}
                    }
                }),
            },
            {
                "id": "2",
                "tipo_evento": "SOLICITUD_CORRECCION",
                "creado_en": "2026-11-15T10:02:00+00:00",
                "accion_realizada": "Corrección solicitada (Hora de entrega)",
                "gestor": "admin@orderflow.demo",
                "resultado": json.dumps({
                    "campo": "hora_entrega_drive",
                    "campo_label": "Hora de entrega",
                    "valor_esperado": "10:30",
                    "solicitado_por": "admin@orderflow.demo",
                }),
            },
        ]
        res = construir_linea_tiempo_cambios(pedido, historial)
        self.assertEqual(res["total_cambios"], 1)
        self.assertEqual(len(res["por_campo"]), 1)
        periodos = res["por_campo"][0]["periodos"]
        self.assertEqual(len(periodos), 2)
        self.assertEqual(periodos[0]["valor"], "08:00")
        self.assertEqual(periodos[0]["desde"], "2026-11-14T09:00:00+00:00")
        self.assertEqual(periodos[0]["hasta"], "2026-11-18T14:32:00+00:00")
        self.assertFalse(periodos[0]["es_actual"])
        self.assertEqual(periodos[1]["valor"], "10:30")
        self.assertIsNone(periodos[1]["hasta"])
        self.assertTrue(periodos[1]["es_actual"])

        self.assertEqual(len(res["solicitudes"]), 1)
        self.assertTrue(res["solicitudes"][0]["atendida"])
        self.assertEqual(res["solicitudes"][0]["valor_nuevo"], "10:30")
        self.assertIn("3 d 4 h", res["solicitudes"][0]["tiempo_respuesta_texto"])

    def test_agrupar_alertas_cambios_por_pedido_una_alerta_por_pedido(self):
        rows = [
            {
                "id": "10",
                "pedido": "28194502",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-20T07:15:04+00:00",
                "identificado": "Excel · CONSOLIDADO_OPERATIVO.xlsx",
                "accion_realizada": "Hora de carga: (vacío) → 26,4 | Fecha de carga: (vacío) → 2026-11-11",
                "gestor": "Equipo de Operaciones",
                "resultado": json.dumps({
                    "origen_label": "Excel · CONSOLIDADO_OPERATIVO.xlsx",
                    "autor": "Equipo de Operaciones",
                    "cambios": {
                        "hora_drive": {"label": "Hora de carga", "antes": "(vacío)", "despues": "26,4"},
                        "fecha_drive": {"label": "Fecha de carga", "antes": "(vacío)", "despues": "2026-11-11"},
                    },
                }),
            },
            {
                "id": "9",
                "pedido": "28194502",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-20T06:10:00+00:00",
                "identificado": "Excel Zona Sur",
                "accion_realizada": "Conductor: (vacío) → Carlos",
                "gestor": "Ana",
                "resultado": json.dumps({
                    "origen_label": "Excel Zona Sur",
                    "autor": "Ana",
                    "cambios": {
                        "hora_drive": {"label": "Hora de carga", "antes": "08:00", "despues": "09:00"},
                        "conductor": {"label": "Conductor", "antes": "(vacío)", "despues": "Carlos"},
                    },
                }),
            },
            {
                "id": "8",
                "pedido": "28203220",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-20T06:00:00+00:00",
                "identificado": "Excel · CONSOLIDADO_OPERATIVO.xlsx",
                "accion_realizada": "Hora de carga: (vacío) → 07:30 | Lugar de descarga: (vacío) → ALICANTE",
                "gestor": "Operador",
                "resultado": "",
            },
            {
                "id": "7",
                "pedido": "28192750",
                "tipo_evento": "SOLICITUD_CORRECCION",
                "creado_en": "2026-11-20T05:30:00+00:00",
                "identificado": "Solicitud a Sur",
                "accion_realizada": "Corrección solicitada (Hora de entrega)",
                "gestor": "operador@orderflow.demo",
                "resultado": json.dumps({
                    "campo": "hora_entrega_drive",
                    "campo_label": "Hora de entrega",
                }),
            },
            {
                "id": "6",
                "pedido": "28999999",
                "tipo_evento": "CAMBIO_DATO",
                "creado_en": "2026-11-20T05:00:00+00:00",
                "identificado": "App Web",
                "accion_realizada": "Remolque: A → B",
                "gestor": "user@orderflow.demo",
                "resultado": "",
            },
        ]

        agrupados = agrupar_alertas_cambios_por_pedido(rows, limit=3)
        self.assertEqual([x["pedido"] for x in agrupados], ["28194502", "28203220", "28192750"])

        p1 = agrupados[0]
        self.assertEqual(p1["creado_en"], "2026-11-20T07:15:04+00:00")
        self.assertEqual(p1["origen_label"], "Excel · CONSOLIDADO_OPERATIVO.xlsx")
        self.assertEqual(p1["autor"], "Equipo de Operaciones")
        self.assertEqual(p1["total_eventos"], 2)
        self.assertEqual(p1["campos_afectados"], ["Hora de carga", "Fecha de carga", "Conductor"])
        self.assertEqual(p1["total_campos"], 3)
        self.assertEqual(
            p1["alerta_resumen"],
            "Alerta de cambio · 3 campos modificados (Hora de carga, Fecha de carga, Conductor)",
        )
        self.assertNotIn("→", p1["alerta_resumen"])

        p2 = agrupados[1]
        self.assertEqual(p2["campos_afectados"], ["Hora de carga", "Lugar de descarga"])
        self.assertEqual(p2["total_campos"], 2)
        self.assertEqual(
            p2["alerta_resumen"],
            "Alerta de cambio · 2 campos modificados (Hora de carga, Lugar de descarga)",
        )

        p3 = agrupados[2]
        self.assertEqual(p3["total_eventos"], 1)
        self.assertEqual(p3["alerta_resumen"], "Solicitud de corrección · Hora de entrega")


if __name__ == "__main__":
    unittest.main()
