"""
Pruebas del entorno de demostración (DemoDataStore + DemoDatasetAdapter + ETL Excel).
Verifican que OrderFlow Control Tower funciona de forma independiente con datos ficticios.
"""

from pathlib import Path
from backend.adapters.demo_store import DemoDataStore
from etl.adapters import get_data_source_adapter
from etl.strategies.tms_excel import TmsExcelStrategy
from etl.strategies.zone_excel import ZoneExcelStrategy

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent


def test_demo_store_loads_fictional_orders_and_searches():
    store = DemoDataStore()
    orders = store.list_pedidos()
    assert len(orders) >= 8

    # Búsqueda por destino ficticio
    hits = store.search_pedidos("HiperMercado Norte")
    assert len(hits) >= 1
    assert hits[0]["pedido"].startswith("20001")

    # Actualización y auditoría en memoria
    updated = store.update_pedido("20001001", {"estado": "En seguimiento", "comentario": "Prueba demo"})
    assert updated is not None
    assert updated["comentario"] == "Prueba demo"

    ev = store.add_historial({"pedido": "20001001", "tipo_evento": "TEST", "detalle": "Evento demo"})
    assert ev["pedido"] == "20001001"
    assert len(store.get_historial("20001001")) >= 1


def test_demo_store_authentication_and_token_lookup():
    store = DemoDataStore()
    auth_ok = store.authenticate("admin@orderflow.demo", "DemoAdmin2026!")
    assert auth_ok is not None
    assert auth_ok["user"]["rol"] == "administrator"
    assert auth_ok["token"]

    by_token = store.get_user_by_token(auth_ok["token"])
    assert by_token is not None
    assert by_token["email"] == "admin@orderflow.demo"

    auth_fail = store.authenticate("admin@orderflow.demo", "WrongPassword")
    assert auth_fail is None


def test_etl_demo_adapter_and_excel_strategies():
    adapter = get_data_source_adapter("DEMO", str(PROJECT_ROOT), "")
    tms_files = adapter.list_files("*TMS*")
    assert len(tms_files) >= 1

    raw_tms = adapter.read_file_bytes(tms_files[0]["ref"])
    assert raw_tms is not None
    df_tms = TmsExcelStrategy().extraer_datos(raw_tms, tms_files[0]["name"])
    assert df_tms is not None
    assert df_tms.height >= 8
    assert "pedido" in df_tms.columns

    zone_files = adapter.list_files("*CENTRO*")
    assert len(zone_files) >= 1
    raw_zone = adapter.read_file_bytes(zone_files[0]["ref"])
    assert raw_zone is not None
    df_zone = ZoneExcelStrategy("Centro").extraer_datos(raw_zone, zone_files[0]["name"])
    assert df_zone is not None
    assert df_zone.height >= 2
    assert "pedido" in df_zone.columns
