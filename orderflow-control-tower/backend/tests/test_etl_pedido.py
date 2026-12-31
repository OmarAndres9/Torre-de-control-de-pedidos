import unittest
import polars as pl

from etl.pedido_utils import normalizar_pedido, es_pedido_valido
from etl.strategies.zone_excel import ZoneExcelStrategy


class TestNormalizacionPedido(unittest.TestCase):
    def test_normalizar_quita_sufijo_decimal_y_espacios(self):
        self.assertEqual(normalizar_pedido("28019794.0"), "28019794")
        self.assertEqual(normalizar_pedido("0028043523"), "28043523")
        self.assertEqual(normalizar_pedido(" 0028019794.0 "), "28019794")
        self.assertEqual(normalizar_pedido(None), "")

    def test_validez(self):
        for ok in ["27946557", "28019794.0", "0028043523", "22581340"]:
            self.assertTrue(es_pedido_valido(ok), ok)
        for ko in ["C&T Vic", "ARENAS HS3241RZ", "682 28 82 32", "663809410",
                   "I598754120", "PASCUAL", "", None]:
            self.assertFalse(es_pedido_valido(ko), str(ko))

    def test_zona_descarta_basura_y_normaliza(self):
        df = pl.DataFrame({
            "TRANSPORTE": ["28019794.0", "27946557", "ARENAS HS3241RZ", "682 28 82 32", "PASCUAL"],
            "REFERENCIA": ["1", "2", "3", "4", "5"],
        })
        out = ZoneExcelStrategy("Sur")._normalizar_columnas(df, "0610", "ZONA SUR OCTUBRE 2026.xlsx")
        self.assertEqual(sorted(out["pedido"].to_list()), ["27946557", "28019794"])


if __name__ == "__main__":
    unittest.main()
