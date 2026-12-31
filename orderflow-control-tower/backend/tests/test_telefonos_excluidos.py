# ==============================================================================
# TESTS: EXCLUSIÓN PERMANENTE POR NÚMERO DE TELÉFONO (CONDUCTORES DE CONFIANZA)
# ==============================================================================

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from backend.services.telefonos_excluidos_service import (
    is_phone_excluded,
    list_excluded_phones,
    reset_excluded_phones_memoria,
    set_phone_excluded,
)
from backend.services.auto_carga_service import (
    DEFAULT_CONFIG,
    evaluar_carga_sin_hora_12h,
    reset_auto_carga_sent,
)


def test_exclusion_por_numero_aplica_a_cualquier_formato_y_pedido():
    reset_excluded_phones_memoria()

    with patch("backend.services.telefonos_excluidos_service._sync_to_supabase", new_callable=AsyncMock):
        res = asyncio.run(set_phone_excluded("+34 612 34 56 78", excluded=True, nombre="Juan Juicioso", updated_by="OA"))
        assert res["ok"] is True
        assert res["phone"] == "34612345678"
        assert res["excluded"] is True

        # Debe coincidir con cualquier formato del mismo número en pedidos nuevos o actualizados
        assert is_phone_excluded("612345678") is True
        assert is_phone_excluded("+34 612-34-56-78") is True
        assert is_phone_excluded("34612345678") is True
        assert is_phone_excluded("699888777") is False
        assert len(list_excluded_phones()) == 1

        # Quitar exclusión con formato corto (9 dígitos) debe desactivar la clave completa
        res2 = asyncio.run(set_phone_excluded("612345678", excluded=False, updated_by="OA"))
        assert res2["excluded"] is False
        assert is_phone_excluded("34612345678") is False
        assert len(list_excluded_phones()) == 0


def test_auto_carga_12h_respeta_numeros_excluidos():
    reset_excluded_phones_memoria()
    reset_auto_carga_sent(only_test=False)

    with patch("backend.services.telefonos_excluidos_service._sync_to_supabase", new_callable=AsyncMock):
        asyncio.run(set_phone_excluded("612345678", excluded=True, nombre="Conductor Juicioso"))

    tz = timezone(timedelta(hours=1))
    ahora = datetime(2026, 12, 21, 20, 0, tzinfo=tz)
    cfg = dict(DEFAULT_CONFIG, enabled=True, test_only=False, horas_antes_sin_hora=12)

    pedidos = [
        # Pedido con número excluido -> NO debe entrar en envío automático
        {
            "pedido": "PED-EXCL-01",
            "fecha_entrega_drive": "2026-12-22",
            "hora_entrega_drive": "08:00",
            "telefono": "+34 612 34 56 78",
            "nombre_destino": "SUPERCADENA CENTRAL",
            "estado": "Pendiente",
        },
        # Pedido con número normal -> SÍ debe entrar
        {
            "pedido": "PED-NORM-01",
            "fecha_entrega_drive": "2026-12-22",
            "hora_entrega_drive": "08:00",
            "telefono": "699111222",
            "nombre_destino": "HIPERMERCADO NORTE",
            "estado": "Pendiente",
        },
    ]

    elegibles = evaluar_carga_sin_hora_12h(pedidos, cfg=cfg, ahora_ref=ahora)
    assert [e["pedido_id"] for e in elegibles] == ["PED-NORM-01"]
    reset_excluded_phones_memoria()
