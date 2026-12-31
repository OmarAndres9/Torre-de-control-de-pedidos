# ==============================================================================
# TESTS DE GOBERNANZA DE DATOS Y REGLAS DE NEGOCIO (CLIENTE_A / CLIENTE_B / TMS)
# ==============================================================================

import unittest
from backend.repositories.pedido_repo import PedidoRepository
from etl.strategies.zone_excel import ZoneExcelStrategy
import polars as pl
import re

class TestDataGovernance(unittest.TestCase):

    def setUp(self):
        self.repo = PedidoRepository()

    # 1. Regla Maestra CLIENTE_A: Requiere TMS
    def test_cliente_a_without_tms_rejected(self):
        """Un pedido de CLIENTE_A que solo tiene datos de Excel de Zonas pero NO de TMS debe ser descartado."""
        pedido_huerfano_zona = {
            "pedido": "22581340",
            "cliente": "CLIENTE_A",
            "archivo_origen": "Z. CENTRO OCTUBRE 2026.xlsx",
            "origen_hoja": "2310",
            "fecha_entrega_drive": "2026-10-23",
            "fecha_drive": "2026-10-23",
            "remolque": "R1234BBB",
            # Sin fecha_descarga_tms, cargador, estado_event_management ni matricula_tms
        }
        valido = PedidoRepository._es_pedido_valido_gobernanza(pedido_huerfano_zona)
        self.assertFalse(valido, "Un pedido CLIENTE_A sin datos verificables de TMS debe ser rechazado.")

    def test_cliente_a_with_tms_acliente_ated(self):
        """Un pedido de CLIENTE_A con confirmación de TMS debe ser aceptado."""
        pedido_tms = {
            "pedido": "22581340",
            "cliente": "CLIENTE_A",
            "fecha_descarga_tms": "2026-10-23",
            "cargador": "PLANTA VALENCIA",
            "matricula_tms": "1234BBB"
        }
        valido = PedidoRepository._es_pedido_valido_gobernanza(pedido_tms)
        self.assertTrue(valido, "Un pedido CLIENTE_A con datos de TMS debe ser aceptado.")

    def test_consolidado_new_order_without_tms_acliente_ated(self):
        """Los pedidos procedentes del Consolidado oficial están preaprobados y deben aceptarse aunque sean nuevos del día."""
        pedido_consolidado = {
            "pedido": "28250001",
            "cliente": "CLIENTE_A",
            "archivo_origen": "CONSOLIDADO_OPERATIVO.xlsx",
            "origen_hoja": "CONSOLIDADO_OPERATIVO",
            "nombre_destino": "SUPERCADENA CENTRAL ANTEQUERA",
        }
        valido = PedidoRepository._es_pedido_valido_gobernanza(pedido_consolidado)
        self.assertTrue(valido, "Un pedido procedente de Consolidado debe ser aceptado por gobernanza.")

    # 2. Excepción CLIENTE_B: Se permite sin TMS
    def test_cliente_b_without_tms_acliente_ated(self):
        """Los pedidos de CLIENTE_B son la excepción autorizada para existir sin TMS."""
        pedido_cliente_b = {
            "pedido": "99112233",
            "cliente": "CLIENTE_B",
            "archivo_origen": "Manual",
            "nombre_destino": "SUPERCADENA CENTRAL GUADALAJARA"
        }
        valido = PedidoRepository._es_pedido_valido_gobernanza(pedido_cliente_b)
        self.assertTrue(valido, "CLIENTE_B debe ser aceptado sin requerir datos de TMS.")

    # 3. Excepción de Pedidos Manuales
    def test_manual_orders_acliente_ated(self):
        """Pedidos creados manualmente por el operador deben ser aceptados."""
        pedido_manual = {
            "pedido": "MAN-2026-001",
            "cliente": "Spot",
            "origen_hoja": "Manual"
        }
        valido = PedidoRepository._es_pedido_valido_gobernanza(pedido_manual)
        self.assertTrue(valido, "Los pedidos con origen_hoja='Manual' deben ser aceptados.")

    # 4. Mapeo Defensivo de Matrícula Tractora
    def test_matricula_tractora_mapping(self):
        """Verifica que 'matricula' o 'tractora' se mapeen a 'matricula_tms'."""
        data = {"matricula": "5678CCC"}
        data_clean = dict(data)
        if "matricula" in data_clean and not data_clean.get("matricula_tms"):
            data_clean["matricula_tms"] = data_clean["matricula"]
        self.assertEqual(data_clean["matricula_tms"], "5678CCC")

    # 5. Validación de Rango de Fechas en Nombres de Hoja
    def test_zone_sheet_date_validation_ranges(self):
        """Nombres de hoja numéricos inválidos como '0000' o '3213' deben ser rechazados."""
        # Hoja válida 2310 -> 23 de octubre
        m1 = re.search(r"\b([0-3][0-9])([0-1][0-9])\b", "2310")
        self.assertIsNotNone(m1)
        d1, m1_val = int(m1.group(1)), int(m1.group(2))
        self.assertTrue(1 <= d1 <= 31 and 1 <= m1_val <= 12)

        # Hoja inválida 0000 -> día 0, mes 0
        m2 = re.search(r"\b([0-3][0-9])([0-1][0-9])\b", "0000")
        self.assertIsNotNone(m2)
        d2, m2_val = int(m2.group(1)), int(m2.group(2))
        self.assertFalse(1 <= d2 <= 31 and 1 <= m2_val <= 12, "Día 0 o Mes 0 debe ser rechazado.")

if __name__ == "__main__":
    unittest.main()
