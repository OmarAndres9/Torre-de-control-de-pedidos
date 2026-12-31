# ==============================================================================
# SERVICIO: SINCRONIZACIÓN INVERSA (App -> SMTP -> Power Automate -> Excel Online)
# Envía el ÚLTIMO ESTADO consolidado de cada pedido (1 fila única por pedido,
# sin duplicados) hacia el correo corporativo donde Power Automate Estándar
# ejecuta "Actualizar una fila" / "Agregar una fila en una tabla" en SharePoint.
#
# Reutiliza SMTP_USER / SMTP_PASSWORD (o IMAP_USER / IMAP_PASSWORD del .env).
# Cero credenciales hardcodeadas (cumple GEMINI.md).
# ==============================================================================

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import smtplib
from email.message import EmailMessage
from typing import Any, Dict, List, Optional, Tuple

from backend.repositories.chat_repo import ahora_operativa_madrid
from backend.services.zonas_service import resolver_zona_pedido

# Tareas debounced activas por pedido (evita mandar 5 correos si el gestor edita 5 campos seguidos)
_PENDING_TASKS: Dict[str, asyncio.Task] = {}
# Último payload enviado por pedido (evita reenviar si el último estado no cambió)
_LAST_SENT_HASH: Dict[str, str] = {}
_MAX_SENT_CACHE = 4000


def _is_enabled() -> bool:
    return os.getenv("EXCEL_REVERSE_SYNC_ENABLED", "false").strip().lower() in (
        "1", "true", "yes", "si", "on"
    )


def _get_smtp_config() -> Dict[str, Any]:
    host = os.getenv("SMTP_HOST", "smtp.gmail.com").strip() or "smtp.gmail.com"
    port_raw = os.getenv("SMTP_PORT", "587").strip() or "587"
    try:
        port = int(port_raw)
    except ValueError:
        port = 587
    user = (os.getenv("SMTP_USER", "").strip() or os.getenv("IMAP_USER", "").strip())
    password = (os.getenv("SMTP_PASSWORD", "").strip() or os.getenv("IMAP_PASSWORD", "").strip())
    to_addr = os.getenv("EXCEL_REVERSE_SYNC_TO", "").strip()
    subject_prefix = os.getenv("EXCEL_REVERSE_SYNC_SUBJECT", "[ORDERFLOW-APP-SYNC]").strip() or "[ORDERFLOW-APP-SYNC]"
    debounce_raw = os.getenv("EXCEL_REVERSE_SYNC_DEBOUNCE_SECONDS", "4").strip() or "4"
    try:
        debounce_s = max(0.0, float(debounce_raw))
    except ValueError:
        debounce_s = 4.0
    return {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "to_addr": to_addr,
        "subject_prefix": subject_prefix,
        "debounce_s": debounce_s,
    }


def _fmt_fecha_es(val: Any, fallback: str = "") -> str:
    s = str(val or "").strip()
    if not s:
        return fallback
    m_iso = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m_iso:
        return f"{m_iso.group(3)}/{m_iso.group(2)}/{m_iso.group(1)}"
    m_es = re.search(r"(\d{2})[/-](\d{2})[/-](\d{4})", s)
    if m_es:
        return f"{m_es.group(1)}/{m_es.group(2)}/{m_es.group(3)}"
    return s


def _extraer_siglas_gestor(val: Any) -> str:
    s = str(val or "").strip()
    if not s:
        return ""
    if "@" in s:
        local = s.split("@", 1)[0]
        parts = [p for p in re.split(r"[._\-\s]+", local) if p]
        if len(parts) >= 2:
            return (parts[0][0] + parts[1][0]).upper()
        return local[:2].upper()
    if len(s) <= 4:
        return s.upper()
    parts = [p for p in s.split() if p]
    if len(parts) >= 2:
        return (parts[0][0] + parts[1][0]).upper()
    return s[:2].upper()


def _resolver_estado_ultimo(p: Dict[str, Any]) -> str:
    est = str(p.get("estado") or "").strip()
    est_ped = str(p.get("estado_pedido") or "").strip()
    low = f"{est} {est_ped}".lower()
    if "finaliz" in low or "cerrad" in low:
        return "Finalizado"
    if est and est.lower() not in ("pendiente", "sin datos"):
        return est
    if est_ped and est_ped.lower() not in ("pendiente", "sin datos"):
        return est_ped
    return "Pendiente"


def _normalizar_canal(raw_canal: Any, fallback: str = "Contrastación TMS") -> str:
    s = str(raw_canal or "").strip()
    if not s:
        return fallback
    up = s.upper()
    if "WHATSAPP" in up or up == "WA" or "WSP" in up:
        return "WhatsApp"
    if "INBOUND" in up or "ENTRANTE" in up:
        return "Inbound"
    if "OUTBOUND" in up or "LLAMAD" in up or "TELEFONIA_IP" in up or "TELEFON" in up or "TELÉFON" in up:
        return "Outbound"
    if "TMS" in up or "CONTRAST" in up or "MANUAL" in up or "ZONA" in up:
        return "Contrastación TMS"
    if "CORREO" in up or "EMAIL" in up or "MAIL" in up:
        return "Correo"
    if "TEAMS" in up:
        return "Teams"
    if "CONTRATA" in up:
        return "Contrata"
    # Evitar que texto libre/basura (ej. "me reifero") se escriba en la columna CANAL de Excel
    return fallback


def inferir_canal_gestion(
    canal_explicito: Any = None,
    texto: Any = None,
    tipo_evento: Any = None,
    fallback: str = "Contrastación TMS",
) -> str:
    """Infiere el canal operativo real (WhatsApp / Outbound / Inbound / Contrastación TMS)."""
    if canal_explicito and str(canal_explicito).strip():
        return _normalizar_canal(canal_explicito, fallback=fallback)
    blob = f"{tipo_evento or ''} {texto or ''}".upper()
    if any(k in blob for k in ("WHATSAPP", "WSP", " ALBARÁN", " ALBARAN")):
        return "WhatsApp"
    if any(k in blob for k in ("INBOUND", "ENTRANTE", "NOS LLAMA", "CONDUCTOR LLAMA", "CHOFER LLAMA", "CHÓFER LLAMA")):
        return "Inbound"
    if any(k in blob for k in ("OUTBOUND", "LLAMAM", "LLAMO", "LLAMÓ", "LLAMADA", "NO CONTESTA", "CONTESTA Y CUELGA", "TELEFONIA_IP", "TELEFONO", "TELÉFONO")):
        return "Outbound"
    return fallback


def _resolver_alerta_estado(p: Dict[str, Any], estado_eff: str) -> str:
    if estado_eff == "Finalizado":
        return "CERRADO"
    alerta_raw = str(p.get("alerta") or "").strip().upper()
    if alerta_raw in ("CERRADO", "PENDIENTE", "REVISAR"):
        return alerta_raw
    est_low = estado_eff.lower()
    if "seguimiento" in est_low or "ruta" in est_low or "transito" in est_low or "tránsito" in est_low:
        return "PENDIENTE"
    return "REVISAR"


def construir_payload_ultimo_estado(
    pedido_dict: Dict[str, Any],
    canal_hint: Optional[str] = None,
) -> Optional[Dict[str, str]]:
    """
    Construye un objeto JSON plano con los 24 campos operativos del ÚLTIMO ESTADO
    del pedido para alimentar simultáneamente las 2 tablas hermanas en SharePoint:
      1. ESTADO_ACTUAL (1 fila única por pedido -> Actualizar o Agregar fila)
      2. BITACORA_TRAZABILIDAD (1 fila nueva por contacto/gestión -> Agregar fila)
    """
    if not isinstance(pedido_dict, dict):
        return None
    ped = str(pedido_dict.get("pedido") or "").strip()
    if not ped:
        return None

    now_m = ahora_operativa_madrid()
    fecha_hoy_es = now_m.strftime("%d/%m/%Y")
    hora_now = now_m.strftime("%H:%M")

    estado_eff = _resolver_estado_ultimo(pedido_dict)
    gestor_raw = pedido_dict.get("gestor") or pedido_dict.get("responsable") or ""
    gestor_siglas = _extraer_siglas_gestor(gestor_raw)

    hora_com = str(pedido_dict.get("hora_comentario") or "").strip() or hora_now
    comentario = str(pedido_dict.get("comentario") or "").strip()
    observaciones = str(pedido_dict.get("observaciones") or "").strip()
    # Limpiar artefacto heredado "Peso cargado: CLIENTE_A kg" (cuando el nombre del cliente entró en el campo peso)
    observaciones = re.sub(r"Peso cargado:\s*[A-Za-zÁÉÍÓÚÑáéíóúñ]+\s*kg\s*", "", observaciones).strip()
    if not comentario:
        if estado_eff == "Finalizado":
            comentario = "Pedido cerrado"
        elif observaciones:
            comentario = observaciones

    comentario_final = str(pedido_dict.get("comentario_final") or "").strip()
    if not comentario_final and comentario:
        comentario_final = f"{comentario} / {gestor_siglas} ; {fecha_hoy_es} ; {hora_com}"

    canal_gestion = inferir_canal_gestion(
        canal_explicito=canal_hint or pedido_dict.get("canal_gestion"),
        texto=f"{comentario} {comentario_final}",
        fallback="Contrastación TMS",
    )

    raw_conteo = pedido_dict.get("conteo")
    try:
        conteo_num = max(1, int(float(str(raw_conteo)))) if raw_conteo not in (None, "", 0, "0") else 1
    except (ValueError, TypeError):
        conteo_num = 1

    fecha_desc = _fmt_fecha_es(
        pedido_dict.get("fecha_descarga_tms")
        or pedido_dict.get("fecha_entrega_drive")
        or pedido_dict.get("fecha_descarga")
        or pedido_dict.get("fecha_base"),
        fallback="",
    )
    def _elegir_periodo_limpio(*cands: Any) -> str:
        validos = [str(c).strip() for c in cands if c and str(c).strip()]
        for v in validos:
            if re.search(r"\d{1,2}:\d{2}", v):
                return v
        return validos[0] if validos else ""

    periodo_desc = _elegir_periodo_limpio(
        pedido_dict.get("periodo_descarga_tms"),
        pedido_dict.get("hora_entrega_drive"),
        pedido_dict.get("ventana_descarga_texto"),
    )

    nombre_dest = str(pedido_dict.get("nombre_destino") or pedido_dict.get("lugar_destino") or "").strip()
    lugar_dest = str(pedido_dict.get("lugar_destino") or pedido_dict.get("nombre_destino") or "").strip()
    ajeno = str(pedido_dict.get("ajeno") or pedido_dict.get("transportista") or "").strip()
    remolque = str(pedido_dict.get("remolque") or pedido_dict.get("matricula") or pedido_dict.get("matricula_tms") or "").strip().upper()
    if remolque in ("SIN DATOS", "SIN MATRICULA", "SIN MATRÍCULA", "N/A", "-", "0"):
        remolque = ""
    telefono = str(pedido_dict.get("telefono") or "").strip()
    if telefono.lower() in ("sin datos", "sin telefono", "sin teléfono", "n/a", "-", "0"):
        telefono = ""
    referencia = str(pedido_dict.get("referencia") or pedido_dict.get("numero_transporte") or "").strip()
    if referencia.lower() in ("sin datos", "sin referencia", "n/a", "-"):
        referencia = ""

    estado_em = str(pedido_dict.get("estado_event_management") or "").strip()
    alerta = _resolver_alerta_estado(pedido_dict, estado_eff)
    cliente = str(pedido_dict.get("cliente") or "CLIENTE_A").strip().upper()
    zona = str(pedido_dict.get("zona") or resolver_zona_pedido(pedido_dict) or "").strip()
    estado_albaran = str(pedido_dict.get("estado_albaran") or ("Recibido" if pedido_dict.get("tiene_albaran") else "Pendiente")).strip()
    cerrado_str = "VERDADERO" if estado_eff == "Finalizado" else "FALSO"

    return {
        "pedido": ped,
        "fecha_gestion": fecha_hoy_es,
        "hora_comentario": hora_com,
        "estado": estado_eff,
        "gestor": gestor_siglas,
        "canal_gestion": canal_gestion,
        "conteo": str(conteo_num),
        "comentario": comentario[:500],
        "comentario_final": comentario_final[:500],
        "observaciones": observaciones[:300],
        "alerta": alerta,
        "estado_event_management": estado_em[:120],
        "nombre_destino": nombre_dest[:200],
        "lugar_destino": lugar_dest[:160],
        "fecha_descarga": fecha_desc,
        "periodo_descarga": periodo_desc[:60],
        "ajeno": ajeno[:120],
        "remolque": remolque[:40],
        "telefono": telefono[:40],
        "referencia": referencia[:120],
        "estado_albaran": estado_albaran,
        "cerrado": cerrado_str,
        "cliente": cliente,
        "zona": zona,
    }


def _send_smtp_json_sync(
    host: str,
    port: int,
    user: str,
    password: str,
    to_addr: str,
    subject: str,
    payload: Dict[str, str],
) -> None:
    msg = EmailMessage()
    msg["From"] = user
    msg["To"] = to_addr
    msg["Subject"] = subject
    body_json = json.dumps(payload, ensure_ascii=False)
    b64_payload = base64.b64encode(body_json.encode("utf-8")).decode("ascii")
    # Envolver en delimitadores + Base64 para que banners externos de Outlook,
    # saltos de línea a 76 caracteres, comillas o tildes jamás rompan Analizar JSON.
    wrapped_body = f"###JSON###{b64_payload}###END###"
    msg.set_content(wrapped_body, subtype="plain", charset="utf-8")

    with smtplib.SMTP(host, port, timeout=20) as server:
        server.ehlo()
        server.starttls()
        server.ehlo()
        server.login(user, password)
        server.send_message(msg)


def _remember_sent_hash(pedido_id: str, sig: str) -> None:
    if len(_LAST_SENT_HASH) >= _MAX_SENT_CACHE:
        _LAST_SENT_HASH.clear()
    _LAST_SENT_HASH[pedido_id] = sig


async def enviar_ultimo_estado_a_excel(
    pedido_dict: Dict[str, Any],
    forzar: bool = False,
    canal_hint: Optional[str] = None,
) -> Tuple[bool, str]:
    """
    Envía inmediatamente el último estado de un pedido por SMTP hacia Power Automate.
    Retorna (enviado_ok, motivo).
    """
    if not forzar and not _is_enabled():
        return False, "EXCEL_REVERSE_SYNC_ENABLED=false"

    cfg = _get_smtp_config()
    if not cfg["user"] or not cfg["password"] or not cfg["to_addr"]:
        return False, "Falta configurar SMTP_USER/IMAP_USER, SMTP_PASSWORD/IMAP_PASSWORD o EXCEL_REVERSE_SYNC_TO en .env"

    payload = construir_payload_ultimo_estado(pedido_dict, canal_hint=canal_hint)
    if not payload:
        return False, "Payload de pedido inválido"

    ped_id = payload["pedido"]
    # Firma estable excluyendo hora_comentario para no reenviar si nada relevante cambió
    sig_obj = {k: v for k, v in payload.items() if k != "hora_comentario"}
    sig = hashlib.sha256(json.dumps(sig_obj, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    if not forzar and _LAST_SENT_HASH.get(ped_id) == sig:
        return False, "Sin cambios respecto al último estado sincronizado"

    subject = f"{cfg['subject_prefix']} {ped_id} - {payload['estado']}"
    loop = asyncio.get_running_loop()
    try:
        await loop.run_in_executor(
            None,
            _send_smtp_json_sync,
            cfg["host"],
            cfg["port"],
            cfg["user"],
            cfg["password"],
            cfg["to_addr"],
            subject,
            payload,
        )
        _remember_sent_hash(ped_id, sig)
        print(
            f"[ExcelReverseSync] Enviado último estado #{ped_id} "
            f"({payload['estado']} · Conteo {payload['conteo']} · {payload['canal_gestion']}) -> {cfg['to_addr']}"
        )
        return True, "OK"
    except Exception as e:
        print(f"[ExcelReverseSync] Error enviando SMTP para #{ped_id}: {e}")
        return False, str(e)


def programar_sync_inversa_pedido(
    pedido_dict: Optional[Dict[str, Any]],
    canal_hint: Optional[str] = None,
) -> None:
    """
    Dispara en segundo plano (con debounce) la sincronización del último estado del pedido
    hacia Power Automate / SharePoint sin bloquear jamás la respuesta HTTP de la API.
    """
    if not pedido_dict or not isinstance(pedido_dict, dict):
        return
    if not _is_enabled():
        return
    ped_id = str(pedido_dict.get("pedido") or "").strip()
    if not ped_id:
        return

    cfg = _get_smtp_config()
    if not cfg["user"] or not cfg["password"] or not cfg["to_addr"]:
        print(
            f"[ExcelReverseSync] Omitido #{ped_id}: falta configuración en .env "
            f"(user={'OK' if cfg['user'] else 'FALTA'}, pass={'OK' if cfg['password'] else 'FALTA'}, "
            f"to={'OK' if cfg['to_addr'] else 'FALTA'})."
        )
        return

    prev_task = _PENDING_TASKS.get(ped_id)
    if prev_task and not prev_task.done():
        prev_task.cancel()

    snapshot = dict(pedido_dict)
    delay = cfg["debounce_s"]

    async def _runner():
        try:
            if delay > 0:
                await asyncio.sleep(delay)
            await enviar_ultimo_estado_a_excel(snapshot, forzar=False, canal_hint=canal_hint)
        except asyncio.CancelledError:
            pass
        except Exception as e:
            print(f"[ExcelReverseSync] Error en tarea background #{ped_id}: {e}")
        finally:
            if _PENDING_TASKS.get(ped_id) is asyncio.current_task():
                _PENDING_TASKS.pop(ped_id, None)

    try:
        _PENDING_TASKS[ped_id] = asyncio.create_task(_runner())
    except RuntimeError:
        pass
