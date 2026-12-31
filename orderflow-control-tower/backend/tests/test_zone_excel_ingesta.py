# ==============================================================================
# TESTS: RECONOCIMIENTO REFORZADO DE COLUMNAS EN INGESTA DE ZONAS
# Valida alias y variantes reales entre hojas (TFN, TELEFONO, COLABORADOR,
# AJENO, TRACTORA, SEMI, banners desplazados, coalescing y lectura .xlsx).
# ==============================================================================

from io import BytesIO
import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import openpyxl
import polars as pl

from etl.strategies.consolidado_excel import ConsolidadoExcelStrategy
from etl.strategies.zone_excel import ZoneExcelStrategy, _clasificar_columna_zona
from backend.repositories.pedido_repo import PedidoRepository
from backend.routers.ingest import _upsert_pedidos_directo
from backend.services.cambios_service import (
    merge_pedido_existente,
    sanitizar_registro_pedidos_consulta,
)


class TestZoneExcelIngestaReforzada(unittest.TestCase):
    def test_variantes_telefono_y_limpieza_excel(self):
        variantes = [
            "TFN",
            "TFN.",
            "TELF.",
            "TLF",
            "TELEF",
            "TELÉFONO",
            "TELEFONO CONDUCTOR",
            "TFN CHOFER",
            "MOVIL",
            "MÓVIL",
            "Tel.\nChofer",
            "WHATSAPP",
            "CONTACTO",
        ]
        for col in variantes:
            with self.subTest(col=col):
                df = pl.DataFrame({
                    "TRANSPORTE": ["28019794.0", "28019795", "28019796"],
                    col: ["612345678.0", "SIN TELEFONO", "-"],
                })
                out = ZoneExcelStrategy("Norte")._normalizar_columnas(df, "0610", "Z. NORTE.xlsx")
                self.assertIsNotNone(out)
                by_ped = {r["pedido"]: r for r in out.to_dicts()}
                self.assertEqual(by_ped["28019794"]["telefono"], "612345678")
                self.assertIsNone(by_ped["28019795"]["telefono"])
                self.assertIsNone(by_ped["28019796"]["telefono"])

    def test_variantes_ajeno_y_colaborador(self):
        variantes = [
            "AJENO",
            "COLABORADOR",
            "COLAB.",
            "TRANSPORTISTA",
            "EMPRESA TRANSPORTE",
            "SUBCONTRATA",
            "AGENCIA",
            "PROVEEDOR",
            "FLOTA",
            "CARRIER",
            "AUTÓNOMO",
        ]
        for col in variantes:
            with self.subTest(col=col):
                df = pl.DataFrame({
                    "TTE.": ["28019801"],
                    col: ["TRANS LEVANTE SL"],
                })
                out = ZoneExcelStrategy("Levante")._normalizar_columnas(df, "0610", "ZONA LEVANTE.xlsx")
                self.assertIsNotNone(out)
                self.assertEqual(out.to_dicts()[0]["ajeno"], "TRANS LEVANTE SL")

    def test_desambiguacion_estricta_columnas(self):
        self.assertEqual(_clasificar_columna_zona("TFN CONDUCTOR")[0], "telefono")
        self.assertEqual(_clasificar_columna_zona("TELEFONO COLABORADOR")[0], "telefono")
        self.assertEqual(_clasificar_columna_zona("ALIAS CONDUCTOR")[0], "alias")
        self.assertEqual(_clasificar_columna_zona("NOMBRE DE LA EMPRESA - DESTINO")[0], "nombre_destino")
        self.assertIsNone(_clasificar_columna_zona("ESTADO ALBARÁN"))
        self.assertIsNone(_clasificar_columna_zona("TIPO TRANSPORTE"))

    def test_coexistencia_tractora_remolque_y_compatibilidad_matricula_unica(self):
        # Con TRACTORA + REMOLQUE -> llena ambos campos por separado
        df_ambas = pl.DataFrame({
            "PEDIDO": ["28020001"],
            "TRACTORA": ["1234bbb"],
            "REMOLQUE": ["r1234ccc"],
        })
        out_ambas = ZoneExcelStrategy("Centro")._normalizar_columnas(df_ambas, "0610", "Z. CENTRO.xlsx")
        row_ambas = out_ambas.to_dicts()[0]
        self.assertEqual(row_ambas["matricula"], "1234BBB")
        self.assertEqual(row_ambas["remolque"], "R1234CCC")

        # Solo con MATRICULA (retrocompatibilidad con hojas antiguas) -> puebla remolque y matricula
        df_unica = pl.DataFrame({
            "PEDIDO": ["28020002"],
            "MATRÍCULA": ["5678ddd"],
        })
        out_unica = ZoneExcelStrategy("Centro")._normalizar_columnas(df_unica, "0610", "Z. CENTRO.xlsx")
        row_unica = out_unica.to_dicts()[0]
        self.assertEqual(row_unica["matricula"], "5678DDD")
        self.assertEqual(row_unica["remolque"], "5678DDD")

    def test_encabezados_desplazados_tras_tres_filas_banner(self):
        df = pl.DataFrame({
            "col_a": ["PLANIFICACION DIARIA", "FECHA: 26/11", None, "TTE", "28030001", "28030002"],
            "col_b": [None, None, "TURNO MAÑANA", "COLABORADOR", "FLOTA SUR", "AJENO NORTE"],
            "col_c": [None, None, None, "TFN", "600111222", "699888777"],
            "col_d": [None, None, None, "CHOFER", "Juan Perez", "Carlos Ruiz"],
        })
        out = ZoneExcelStrategy("Sur")._normalizar_columnas(df, "2611", "ZONA SUR.xlsx")
        self.assertIsNotNone(out)
        self.assertEqual(out.height, 2)
        rows = {r["pedido"]: r for r in out.to_dicts()}
        self.assertEqual(rows["28030001"]["ajeno"], "FLOTA SUR")
        self.assertEqual(rows["28030001"]["telefono"], "600111222")
        self.assertEqual(rows["28030002"]["conductor"], "Carlos Ruiz")

    def test_coalescing_entre_columna_telefono_y_movil(self):
        df = pl.DataFrame({
            "PEDIDO": ["28040001", "28040002", "28040003"],
            "TELEFONO": ["611000111", "SIN TELEFONO", None],
            "MOVIL": ["622000222", "633000333", "644000444.0"],
        })
        out = ZoneExcelStrategy("Norte")._normalizar_columnas(df, "2611", "Z. NORTE.xlsx")
        rows = {r["pedido"]: r for r in out.to_dicts()}
        self.assertEqual(rows["28040001"]["telefono"], "611000111")
        self.assertEqual(rows["28040002"]["telefono"], "633000333")
        self.assertEqual(rows["28040003"]["telefono"], "644000444")

    def test_lectura_xlsx_real_multiples_hojas_heterogeneas(self):
        wb = openpyxl.Workbook()
        ws1 = wb.active
        ws1.title = "2611"
        ws1.append(["TRANSPORTE", "COLABORADOR", "TFN", "CONDUCTOR", "TRACTORA", "SEMI", "REF."])
        ws1.append(["28050001", "COLAB NORTE SL", 655111222, "Pedro Gomez", "1111AAA", "R1111BBB", "ALB-01"])

        ws2 = wb.create_sheet("2711")
        ws2.append(["PLANNING ZONA NORTE"])
        ws2.append(["REVISADO POR TRAFICO"])
        ws2.append(["Nº PEDIDO", "AJENO", "TELF. CHOFER", "CHOFER", "MATRÍCULA", "REFERENCIA"])
        ws2.append(["28050002.0", "AJENO EXPRESS", "677333444.0", "Luis Martin", "2222CCC", "ALB-02"])

        bio = BytesIO()
        wb.save(bio)
        bio.seek(0)

        out = ZoneExcelStrategy("Norte").extraer_datos(bio.getvalue(), "Z. NORTE NOVIEMBRE 2026.xlsx")
        self.assertEqual(out.height, 2)
        rows = {r["pedido"]: r for r in out.to_dicts()}

        self.assertEqual(rows["28050001"]["ajeno"], "COLAB NORTE SL")
        self.assertEqual(rows["28050001"]["telefono"], "655111222")
        self.assertEqual(rows["28050001"]["matricula"], "1111AAA")
        self.assertEqual(rows["28050001"]["remolque"], "R1111BBB")
        self.assertEqual(rows["28050001"]["referencia"], "ALB-01")

        self.assertEqual(rows["28050002"]["ajeno"], "AJENO EXPRESS")
        self.assertEqual(rows["28050002"]["telefono"], "677333444")
        self.assertEqual(rows["28050002"]["conductor"], "Luis Martin")
        self.assertEqual(rows["28050002"]["matricula"], "2222CCC")
        self.assertEqual(rows["28050002"]["remolque"], "2222CCC")

    def test_numero_adicional_de_carga_en_zonas_y_organizacion_oficial_consolidado(self):
        for col_ped in ("Número adicional de carga", "Números adicionales del cargador"):
            with self.subTest(col=col_ped):
                df_zona = pl.DataFrame({
                    col_ped: ["0028060001.0"],
                    "COLABORADOR": ["TRANS SUR SL"],
                    "TFN": ["688111222.0"],
                })
                out_z = ZoneExcelStrategy("Sur")._normalizar_columnas(df_zona, "2611", "ZONA SUR.xlsx")
                self.assertIsNotNone(out_z)
                rz = out_z.to_dicts()[0]
                self.assertEqual(rz["pedido"], "28060001")
                self.assertEqual(rz["ajeno"], "TRANS SUR SL")
                self.assertEqual(rz["telefono"], "688111222")

        headers_oficiales = [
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
        for col_11 in ("Números adicionales del cargador", "Número adicional de carga"):
            with self.subTest(col_11=col_11):
                wb = openpyxl.Workbook()
                ws = wb.active
                ws.title = "CONSOLIDADO"
                cols = list(headers_oficiales)
                cols[10] = col_11
                ws.append(cols)
                ws.append([
                    "2026-11-26",
                    "En seguimiento",
                    "OM",
                    "09:30",
                    "En muelle",
                    "Sin incidencias",
                    "WHATSAPP",
                    2,
                    "En ruta",
                    "Carga prioritaria",
                    "0028060099.0",
                    "CLIENTE_A Valencia",
                    "Quart de Poblet",
                    "2026-11-26",
                    "08:00 - 12:00",
                    "MENSAJE ENVIADO A LAS 09:30 POR OM VIA WHATSAPP",
                ])
                bio = BytesIO()
                wb.save(bio)
                bio.seek(0)

                df_cons = ConsolidadoExcelStrategy().extraer_datos(bio.getvalue(), "CONSOLIDADO_OPERATIVO.xlsx")
                self.assertEqual(df_cons.height, 1)
                rc = df_cons.to_dicts()[0]
                self.assertEqual(rc["pedido"], "28060099")
                self.assertEqual(rc["gestor"], "OM")
                self.assertEqual(rc["nombre_destino"], "CLIENTE_A Valencia")
                self.assertEqual(rc["observaciones"], "MENSAJE ENVIADO A LAS 09:30 POR OM VIA WHATSAPP")

    def test_nombre_hora_deseada_destino_economicos_y_bloqueo_falso_positivo(self):
        nota_larga = (
            "Gastos tte. a C&T desde Torres de Cotillas, indicado desde ORDERFLOW + "
            "Posterior Recogida en C&T desde Lorqui y llevarlo a Spacio Logístico Molina Segura para REPALETIZAR:"
        )
        self.assertIsNone(_clasificar_columna_zona(nota_larga))

        df = pl.DataFrame({
            "TTE.": ["28070001"],
            "NOMBRE": ["Kamen Kisyov"],
            "NOMBRE SOLICITANTE": ["SUPERCADENA CENTRAL CIEMPOZUELOS"],
            "DESTINARIO": ["PLANTA LOGISTICA NORTE SL"],
            "LOCALIDAD": ["MARTORELLES"],
            "ORIGEN": ["PICASSENT"],
            "h entrega deseada": ["04:00:00"],
            "Fecha pref.entrega": ["26/11/2026"],
            "PAGO": ["452,28 €"],
            "INGRESO": ["576.21"],
            "MARGEN": ["123,93"],
            "KILOS": ["22.556,1"],
            nota_larga: ["Revisar"],
        })
        out = ZoneExcelStrategy("Sur")._normalizar_columnas(df, "2611", "ZONA SUR.xlsx")
        self.assertIsNotNone(out)
        r = out.to_dicts()[0]
        self.assertEqual(r["pedido"], "28070001")
        self.assertEqual(r["conductor"], "Kamen Kisyov")
        self.assertEqual(r["lugar_destino"], "MARTORELLES")
        self.assertEqual(r["lugar_origen"], "PICASSENT")
        self.assertEqual(r["hora_entrega_drive"], "04:00")
        self.assertEqual(r["fecha_entrega_drive"], "2026-11-26")
        self.assertAlmostEqual(r["precio"], 452.28, places=2)
        self.assertAlmostEqual(r["ingreso"], 576.21, places=2)
        self.assertAlmostEqual(r["margen"], 123.93, places=2)
        self.assertAlmostEqual(r["peso"], 22556.1, places=1)
        self.assertIn(r["nombre_destino"], ("SUPERCADENA CENTRAL CIEMPOZUELOS", "PLANTA LOGISTICA NORTE SL"))

    def test_hojas_ruido_ignoradas_observacion_singular_y_merge_respaldo_zona(self):
        wb = openpyxl.Workbook()
        ws_ok = wb.active
        ws_ok.title = "2611"
        ws_ok.append(["TTE.", "COLABORADOR", "TFNO"])
        ws_ok.append(["28080001", "TRANS SUR", "600111222"])

        for sheet_ruido in ("ENVASES", "PRECIO", "Proveedores", "RECURSOS", "incidenciias"):
            ws_r = wb.create_sheet(sheet_ruido)
            ws_r.append(["PEDIDO", "NOMBRE"])
            ws_r.append(["28099999", "NO DEBE CARGARSE"])

        bio = BytesIO()
        wb.save(bio)
        bio.seek(0)
        out = ZoneExcelStrategy("Sur").extraer_datos(bio.getvalue(), "ZONA SUR NOVIEMBRE 2026.xlsx")
        self.assertEqual(out.height, 1)
        self.assertEqual(out.to_dicts()[0]["pedido"], "28080001")

        # OBSERVACION en singular en Consolidado
        csv_obs = (
            "PEDIDO;Estado;OBSERVACION\n"
            "28080002;Pendiente;Entrega urgente antes de las 10:00\n"
        ).encode("utf-8")
        df_cons = ConsolidadoExcelStrategy().extraer_datos(csv_obs, "CONSOLIDADO_OPERATIVO.csv")
        self.assertEqual(df_cons.to_dicts()[0]["observaciones"], "Entrega urgente antes de las 10:00")

        # Respaldo aditivo desde Zona: no sobrescribe TMS existente, rellena huecos y actualiza económicos
        existente = {
            "pedido": "28080001",
            "nombre_destino": "CLIENTE_A OFICIAL TMS",
            "lugar_destino": "",
            "lugar_origen": None,
            "peso": 24000.0,
            "precio": 300.0,
        }
        entrante_zona = {
            "pedido": "28080001",
            "zona": "Centro",
            "archivo_origen": "Z. CENTRO NOVIEMBRE 2026.xlsx",
            "origen_hoja": "2611",
            "nombre_destino": "NOMBRE ZONA SECUNDARIO",
            "lugar_destino": "ALCALA DE HENARES",
            "lugar_origen": "PICASSENT",
            "peso": 19000.0,
            "precio": 450.0,
            "ingreso": 580.0,
            "margen": 130.0,
        }
        merged, debe = merge_pedido_existente(existente, entrante_zona, modo_consolidado="completo")
        self.assertTrue(debe)
        self.assertEqual(merged["nombre_destino"], "CLIENTE_A OFICIAL TMS")
        self.assertEqual(merged["peso"], 24000.0)
        self.assertEqual(merged["lugar_destino"], "ALCALA DE HENARES")
        self.assertEqual(merged["lugar_origen"] if "lugar_origen" in merged else merged.get("cargador"), "PICASSENT")
        self.assertEqual(merged["precio"], 450.0)
        self.assertEqual(merged["ingreso"], 580.0)
        self.assertEqual(merged["margen"], 130.0)

    def test_sanitizar_esquema_pedidos_consulta_y_reintento_upsert(self):
        # 1. sanitizar_registro_pedidos_consulta mapea alias y elimina columnas inexistentes / NaN
        crudo = {
            "id": "uuid-fake",
            "pedido": "28090001",
            "matricula": "1234BBB",
            "lugar_origen": "PICASSENT",
            "tractora": "9999ZZZ",
            "precio": float("nan"),
            "ingreso": "",
            "margen": "140,55 €",
            "peso": "22.500,5",
            "columna_inventada": "no debe enviarse",
        }
        saneado = sanitizar_registro_pedidos_consulta(crudo)
        self.assertEqual(saneado["matricula_tms"], "1234BBB")
        self.assertEqual(saneado["cargador"], "PICASSENT")
        self.assertNotIn("matricula", saneado)
        self.assertNotIn("lugar_origen", saneado)
        self.assertNotIn("tractora", saneado)
        self.assertNotIn("id", saneado)
        self.assertNotIn("columna_inventada", saneado)
        self.assertIsNone(saneado["precio"])
        self.assertIsNone(saneado["ingreso"])
        self.assertAlmostEqual(saneado["margen"], 140.55, places=2)
        self.assertAlmostEqual(saneado["peso"], 22500.5, places=1)

        # 2. Zona con matricula y lugar_origen no pisa TMS existente y solo deja columnas reales
        existente_tr = {
            "pedido": "28090002",
            "cargador": "PLANTA VALENCIA",
            "matricula_tms": "8888KKK",
            "nombre_destino": "SUPERCADENA CENTRAL",
        }
        entrante_z = {
            "pedido": "28090002",
            "zona": "Centro",
            "archivo_origen": "Z. CENTRO.xlsx",
            "origen_hoja": "2611",
            "matricula": "1111AAA",
            "lugar_origen": "OTRO ORIGEN",
            "telefono": "611222333",
        }
        self.assertFalse(PedidoRepository._es_pedido_valido_gobernanza(entrante_z))
        merged, _ = merge_pedido_existente(existente_tr, entrante_z, modo_consolidado="completo")
        self.assertEqual(merged["cargador"], "PLANTA VALENCIA")
        self.assertEqual(merged["matricula_tms"], "8888KKK")
        self.assertEqual(merged["telefono"], "611222333")
        self.assertNotIn("matricula", merged)
        self.assertNotIn("lugar_origen", merged)

        # 3. Reintento automático ante HTTP 400 Could not find column en _upsert_pedidos_directo
        mock_client = MagicMock()
        r_exist = MagicMock()
        r_exist.status_code = 200
        r_exist.json.return_value = []

        r_err = MagicMock()
        r_err.status_code = 400
        r_err.text = "Could not find the 'precio' column of 'pedidos_consulta' in the schema cache"

        r_ok = MagicMock()
        r_ok.status_code = 201
        r_ok.json.return_value = [{"pedido": "28090003"}]

        mock_client.get = AsyncMock(return_value=r_exist)
        mock_client.post = AsyncMock(side_effect=[r_err, r_ok])

        reg_tr = {
            "pedido": "28090003",
            "cliente": "CLIENTE_A",
            "fecha_descarga_tms": "2026-11-26",
            "cargador": "PICASSENT",
            "matricula_tms": "1234BBB",
            "precio": 300.0,
        }
        with patch("backend.routers.ingest.get_http_client", return_value=mock_client):
            res = asyncio.run(_upsert_pedidos_directo([reg_tr], emitir_sse=False))
        self.assertEqual(res["insertados"], 1)
        self.assertEqual(res["errores_batch"], [])
        self.assertEqual(mock_client.post.call_count, 2)
        second_payload = mock_client.post.call_args_list[1].kwargs["json"]
        self.assertNotIn("precio", second_payload[0])


if __name__ == "__main__":
    unittest.main()
