# ==============================================================================
# HORA Y FECHA OFICIAL OPERATIVA (HORA ESPAÑOLA - EUROPE/MADRID)
# ==============================================================================

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import Dict, Any, Optional


def _fallback_tz_espana(dt_utc: datetime) -> timezone:
    """
    Fallback exacto de Europe/Madrid (CET UTC+1 / CEST UTC+2) para entornos
    Windows sin paquete `tzdata`: cambio de verano el último domingo de marzo
    01:00 UTC al último domingo de octubre 01:00 UTC.
    """
    year = dt_utc.year
    # Último domingo de marzo
    mar_31 = datetime(year, 3, 31, 1, 0, tzinfo=timezone.utc)
    inicio_cest = mar_31 - timedelta(days=(mar_31.weekday() + 1) % 7)
    # Último domingo de octubre
    oct_31 = datetime(year, 10, 31, 1, 0, tzinfo=timezone.utc)
    fin_cest = oct_31 - timedelta(days=(oct_31.weekday() + 1) % 7)
    offset_h = 2 if (inicio_cest <= dt_utc < fin_cest) else 1
    return timezone(timedelta(hours=offset_h))


def obtener_hora_actual_espana(fecha_ref: Optional[datetime] = None) -> Dict[str, Any]:
    """
    Obtiene la hora y fecha en la zona horaria oficial operativa (Europe/Madrid).
    """
    try:
        tz_espana = ZoneInfo("Europe/Madrid")
        if fecha_ref is None:
            ahora = datetime.now(tz_espana)
        elif fecha_ref.tzinfo is None:
            ahora = fecha_ref.replace(tzinfo=tz_espana)
        else:
            ahora = fecha_ref.astimezone(tz_espana)
    except Exception:
        if fecha_ref is None:
            now_utc = datetime.now(timezone.utc)
            ahora = now_utc.astimezone(_fallback_tz_espana(now_utc))
        elif fecha_ref.tzinfo is None:
            tz_fb = _fallback_tz_espana(fecha_ref.replace(tzinfo=timezone.utc))
            ahora = fecha_ref.replace(tzinfo=tz_fb)
        else:
            dt_utc = fecha_ref.astimezone(timezone.utc)
            ahora = dt_utc.astimezone(_fallback_tz_espana(dt_utc))

    hora = ahora.hour
    minutos = ahora.minute
    minutos_dia = hora * 60 + minutos
    fecha_yyyymmdd = ahora.strftime("%Y-%m-%d")

    return {
        "hora": hora,
        "minutos": minutos,
        "minutos_dia": minutos_dia,
        "fecha_yyyymmdd": fecha_yyyymmdd,
        "hora_str": f"{hora:02d}:{minutos:02d}",
        "datetime": ahora,
    }
