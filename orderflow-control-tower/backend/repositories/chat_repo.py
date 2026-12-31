import logging
# ==============================================================================
# REPOSITORIO DE MENSAJERÍA Y CHATBOT (SUPABASE POSTGREST)
# Gestiona la persistencia de mensajes, lectura de conversaciones y LIDs
# ==============================================================================

import asyncio
import json
import os
import re
import threading
import time as _time
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Dict, Any, Optional

from backend import config
from backend.http_client import get_http_client

try:
    from zoneinfo import ZoneInfo
    _TZ_MADRID = ZoneInfo("Europe/Madrid")
except Exception:
    _TZ_MADRID = None

_RECENT_OUTGOING_DEDUP: Dict[str, Any] = {}  # "phone::texto" -> (epoch, record)
_IN_FLIGHT_MSG_IDS: Dict[str, float] = {}     # message_id -> monotonic/epoch claim timestamp (TTL 90s)
_IN_FLIGHT_TTL_SECONDS = 90.0

_CONOCIDOS_EMAIL_SIGLAS = {
    "admin": "OM",
    "admin": "OM",
    "operador1": "YO",
    "operador1": "YO",
    "operador2": "JB",
    "cvega": "AP",
    "lmendez": "NL",
    "dnavarro": "JO",
    "mruiz": "DH",
    "sfernandez": "LL",
}

_PATRONES_BOT = (
    "asistente virtual",
    "hemos registrado",
    "respuesta no reconocida",
    "incidencia al operador",
    "albarán recibido para viaje",
    "albaran recibido para viaje",
    "hola, tienes varios viajes",
    "por favor envía la foto",
    "por favor envia la foto",
    "menú:",
    "menu:",
    "marcamos el viaje",
    "anotamos que llegas a tiempo",
    "anotado para el viaje",
    "avisamos a tráfico de la posible demora",
    "avisamos a trafico de la posible demora",
    "no he entendido bien tu mensaje",
    "te paso con un compañero de tráfico",
    "te paso con un companero de trafico",
    "ya dejamos confirmado tu viaje",
    "avísanos por aquí en cuanto cargues",
    "avisamos a tráfico",
)

_TRACKING_STATE_FILE = Path(__file__).resolve().parent.parent / "chat_tracking_state.json"
_TRACKING_LOCK = threading.Lock()
_TRACKING_BY_PHONE: Dict[str, Dict[str, Any]] = {}
_MSG_META_BY_ID: Dict[str, Dict[str, Any]] = {}
_STATE_LOADED = False
_TRACKING_CLOUD_HYDRATED = False
_TRACKING_CLOUD_SYNC_TASK: Optional[Any] = None

# Cachés en memoria para respuesta ultra-rápida del Bot (<0.5s) respaldados por Supabase
_PROCESSED_MSG_IDS_MEM: Dict[str, float] = {}
_PROCESSED_HYDRATED = False
_CONTEXTO_CACHE: Dict[str, Any] = {}  # phone -> (ctx_dict_or_None, cached_at_ts)
_CONTEXTO_CACHE_TTL = 120.0


async def hydrate_processed_messages_from_supabase(limit: int = 500) -> bool:
    """Hidrata los últimos message_id procesados desde Supabase al arranque para idempotencia O(1) en RAM."""
    global _PROCESSED_HYDRATED
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        _PROCESSED_HYDRATED = True
        return False
    try:
        import time as _t
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/mensajes_procesados"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        client = get_http_client()
        res = await client.get(
            url,
            headers=headers,
            params={"select": "message_id", "order": "procesado_en.desc", "limit": str(limit)},
            timeout=5.0,
        )
        if res.status_code == 200:
            now_ts = _t.time()
            for row in (res.json() or []):
                mid = str(row.get("message_id") or "").strip()
                if mid:
                    _PROCESSED_MSG_IDS_MEM[mid] = now_ts
            _PROCESSED_HYDRATED = True
            print(f"[ChatRepo] [Startup] {len(_PROCESSED_MSG_IDS_MEM)} message_id hidratados para idempotencia rápida.")
            return True
    except Exception as e:
        print(f"[ChatRepo] Advertencia hidratando mensajes_procesados: {e}")
    return False


def ahora_operativa_madrid() -> datetime:
    """Retorna la fecha/hora actual en huso operativo de España (Europe/Madrid)."""
    if _TZ_MADRID is not None:
        return datetime.now(_TZ_MADRID)
    return datetime.now().astimezone()


def normalizar_telefono_chat(phone: Optional[str]) -> str:
    raw = str(phone or "").strip()
    if not raw:
        return ""
    # Preservar JIDs de grupos de WhatsApp (@g.us) sanitizando caracteres peligrosos para filtros PostgREST
    if raw.lower().endswith("@g.us"):
        return re.sub(r"[^a-z0-9@._\-]", "", raw.lower())
    if "@" in raw:
        raw = raw.split("@", 1)[0]
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return re.sub(r"[^a-zA-Z0-9._\-]", "", raw).strip()
    if digits.startswith("00") and len(digits) > 4:
        digits = digits[2:]
    if len(digits) == 9 and digits[0] in ("6", "7", "8", "9"):
        return f"34{digits}"
    if len(digits) == 10 and digits.startswith("3"):
        return f"57{digits}"
    return digits


def variantes_telefono_chat(phone: Optional[str]) -> List[str]:
    """Devuelve las variantes posibles de un teléfono (con y sin prefijo 34/57) para cruce unificado en BD."""
    raw_str = str(phone or "").strip()
    if raw_str.lower().endswith("@g.us"):
        clean_gid = normalizar_telefono_chat(raw_str)
        return [clean_gid] if clean_gid else []
    norm = normalizar_telefono_chat(phone)
    raw_digits = re.sub(r"\D", "", raw_str)
    variantes: List[str] = []
    for candidate in (norm, raw_digits):
        if candidate and candidate not in variantes:
            variantes.append(candidate)
    if norm.startswith("34") and len(norm) == 11:
        short = norm[2:]
        if short not in variantes:
            variantes.append(short)
    elif norm.startswith("57") and len(norm) == 12:
        short = norm[2:]
        if short not in variantes:
            variantes.append(short)
    return variantes


def normalizar_siglas_py(raw_siglas: Optional[str], fallback: str = "OP") -> str:
    cleaned = re.sub(r"[^A-Z0-9]", "", str(raw_siglas or "").strip().upper())
    if not cleaned:
        fb = re.sub(r"[^A-Z0-9]", "", str(fallback or "OP").strip().upper())
        return (fb[:4] or "OP")
    return cleaned[:4]


def derivar_siglas_usuario_py(
    user_info: Optional[Dict[str, Any]] = None,
    explicit_siglas: Optional[str] = None,
    fallback: str = "OP",
) -> str:
    if explicit_siglas and str(explicit_siglas).strip():
        return normalizar_siglas_py(explicit_siglas, fallback)
    if not user_info:
        return normalizar_siglas_py("", fallback)

    nombre = str(user_info.get("nombre") or "").strip()
    email = str(user_info.get("email") or "").strip().lower()

    if nombre and nombre.lower() != "sistema interno":
        palabras = [re.sub(r"[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ]", "", w) for w in nombre.split()]
        palabras = [w for w in palabras if w]
        if len(palabras) >= 2:
            return normalizar_siglas_py(f"{palabras[0][0]}{palabras[1][0]}", fallback)
        if len(palabras) == 1 and len(palabras[0]) >= 2:
            return normalizar_siglas_py(palabras[0][:2], fallback)

    if email:
        local = email.split("@")[0].strip().lower()
        if local in _CONOCIDOS_EMAIL_SIGLAS:
            return _CONOCIDOS_EMAIL_SIGLAS[local]
        partes = [p for p in re.split(r"[._-]+", local) if p]
        if len(partes) >= 2:
            return normalizar_siglas_py(f"{partes[0][0]}{partes[1][0]}", fallback)
        if len(local) >= 2:
            return normalizar_siglas_py(local[:2], fallback)

    return normalizar_siglas_py("", fallback)


def es_mensaje_bot_py(
    texto: Optional[str],
    from_bot: bool = False,
    autor_siglas: Optional[str] = None,
) -> bool:
    if from_bot or str(autor_siglas or "").upper() == "BOT":
        return True
    txt = str(texto or "").lower()
    if not txt:
        return False
    return any(patron in txt for patron in _PATRONES_BOT)


def _load_tracking_state():
    global _STATE_LOADED, _TRACKING_BY_PHONE, _MSG_META_BY_ID
    if _STATE_LOADED:
        return
    with _TRACKING_LOCK:
        if _STATE_LOADED:
            return
        if _TRACKING_STATE_FILE.exists():
            try:
                raw = json.loads(_TRACKING_STATE_FILE.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    tp = raw.get("tracking_by_phone")
                    mm = raw.get("msg_meta_by_id")
                    if isinstance(tp, dict):
                        # Normalizar todas las claves de teléfono existentes (ej. 3008388072 -> 573008388072)
                        for k_raw, v_val in tp.items():
                            if not isinstance(v_val, dict):
                                continue
                            k_norm = normalizar_telefono_chat(k_raw) or k_raw
                            if k_norm not in _TRACKING_BY_PHONE:
                                _TRACKING_BY_PHONE[k_norm] = dict(v_val)
                            else:
                                # Fusionar conservando el evento más reciente
                                prev_t = _TRACKING_BY_PHONE[k_norm]
                                prev_ts = str(prev_t.get("ultimo_msg_operador_en") or prev_t.get("ultimo_msg_chofer_en") or "")
                                new_ts = str(v_val.get("ultimo_msg_operador_en") or v_val.get("ultimo_msg_chofer_en") or "")
                                if new_ts >= prev_ts:
                                    _TRACKING_BY_PHONE[k_norm] = {**prev_t, **v_val}
                                else:
                                    _TRACKING_BY_PHONE[k_norm] = {**v_val, **prev_t}
                    if isinstance(mm, dict):
                        _MSG_META_BY_ID.update(mm)
            except Exception as e:
                print(f"[ChatRepo] Advertencia leyendo estado de seguimiento de chats: {e}")
        _STATE_LOADED = True


async def _sync_tracking_state_to_supabase_now() -> bool:
    """Persiste respaldo compacto del tracking de chats (leídos, grupos, espera) en Supabase."""
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return False
    try:
        with _TRACKING_LOCK:
            # Acotar para mantener el JSON rápido y liviano en Supabase
            items_phone = list(_TRACKING_BY_PHONE.items())
            if len(items_phone) > 1500:
                items_phone.sort(
                    key=lambda kv: str(
                        kv[1].get("ultimo_msg_operador_en")
                        or kv[1].get("ultimo_msg_chofer_en")
                        or kv[1].get("leido_en")
                        or ""
                    ),
                    reverse=True,
                )
                items_phone = items_phone[:1500]
            tp_snap = dict(items_phone)
            meta_keys = list(_MSG_META_BY_ID.keys())[-1000:]
            mm_snap = {k: _MSG_META_BY_ID[k] for k in meta_keys}

        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates",
        }
        payload = {
            "id": "chat_tracking_state_backup",
            "status": "synced",
            "phone": str(len(tp_snap)),
            "qr": json.dumps({"tracking_by_phone": tp_snap, "msg_meta_by_id": mm_snap}, ensure_ascii=False),
            "reconnect_attempts": 0,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        res = await client.post(url, headers=headers, json=payload, timeout=5.0)
        return res.status_code in [200, 201, 204]
    except Exception as e:
        print(f"[ChatRepo] Advertencia respaldando tracking de chats en Supabase: {e}")
        return False


def _schedule_tracking_cloud_sync():
    global _TRACKING_CLOUD_SYNC_TASK
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _TRACKING_CLOUD_SYNC_TASK is not None and not _TRACKING_CLOUD_SYNC_TASK.done():
        return

    async def _debounced():
        await asyncio.sleep(2.0)
        await _sync_tracking_state_to_supabase_now()

    _TRACKING_CLOUD_SYNC_TASK = loop.create_task(_debounced())


async def hydrate_tracking_state_from_supabase(force: bool = False) -> int:
    """Restaura tracking de chats (leídos, nombres de grupos y metadatos) desde Supabase."""
    global _TRACKING_CLOUD_HYDRATED
    _load_tracking_state()
    if _TRACKING_CLOUD_HYDRATED and not force:
        return len(_TRACKING_BY_PHONE)
    _TRACKING_CLOUD_HYDRATED = True
    if not config.SUPABASE_URL or not config.SUPABASE_KEY:
        return len(_TRACKING_BY_PHONE)
    try:
        client = get_http_client()
        url = f"{config.SUPABASE_URL.rstrip('/')}/rest/v1/whatsapp_gateway_state?id=eq.chat_tracking_state_backup&select=qr"
        headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
        }
        res = await client.get(url, headers=headers, timeout=5.0)
        if res.status_code != 200:
            return len(_TRACKING_BY_PHONE)
        rows = res.json() or []
        if not rows or not rows[0].get("qr"):
            return len(_TRACKING_BY_PHONE)
        raw = json.loads(rows[0]["qr"])
        restored = 0
        if isinstance(raw, dict):
            tp = raw.get("tracking_by_phone")
            mm = raw.get("msg_meta_by_id")
            with _TRACKING_LOCK:
                if isinstance(tp, dict):
                    for k_raw, v_val in tp.items():
                        if not isinstance(v_val, dict):
                            continue
                        k_norm = normalizar_telefono_chat(k_raw) or k_raw
                        if k_norm not in _TRACKING_BY_PHONE:
                            _TRACKING_BY_PHONE[k_norm] = dict(v_val)
                            restored += 1
                        else:
                            prev_t = _TRACKING_BY_PHONE[k_norm]
                            prev_ts = str(prev_t.get("ultimo_msg_operador_en") or prev_t.get("ultimo_msg_chofer_en") or prev_t.get("leido_en") or "")
                            new_ts = str(v_val.get("ultimo_msg_operador_en") or v_val.get("ultimo_msg_chofer_en") or v_val.get("leido_en") or "")
                            merged = {**prev_t, **v_val} if new_ts >= prev_ts else {**v_val, **prev_t}
                            # Preservar nombre de grupo si alguno lo tenía
                            if not merged.get("nombre_grupo") and (prev_t.get("nombre_grupo") or v_val.get("nombre_grupo")):
                                merged["nombre_grupo"] = prev_t.get("nombre_grupo") or v_val.get("nombre_grupo")
                            _TRACKING_BY_PHONE[k_norm] = merged
                if isinstance(mm, dict):
                    for mid, meta in mm.items():
                        if mid not in _MSG_META_BY_ID and isinstance(meta, dict):
                            _MSG_META_BY_ID[mid] = meta
        if restored > 0:
            _save_tracking_state(sync_cloud=False)
            print(f"[ChatRepo] Restaurados {restored} hilos de tracking/grupos desde Supabase.")
    except Exception as e:
        print(f"[ChatRepo] Advertencia restaurando tracking desde Supabase: {e}")
    return len(_TRACKING_BY_PHONE)


def _save_tracking_state(sync_cloud: bool = True):
    with _TRACKING_LOCK:
        try:
            # Acotar metadatos de mensajes en disco para mantener archivo liviano
            if len(_MSG_META_BY_ID) > 2500:
                keys_to_keep = list(_MSG_META_BY_ID.keys())[-2000:]
                trimmed = {k: _MSG_META_BY_ID[k] for k in keys_to_keep}
                _MSG_META_BY_ID.clear()
                _MSG_META_BY_ID.update(trimmed)

            payload = {
                "tracking_by_phone": _TRACKING_BY_PHONE,
                "msg_meta_by_id": _MSG_META_BY_ID,
            }
            tmp_path = _TRACKING_STATE_FILE.with_suffix(".json.tmp")
            tmp_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp_path, _TRACKING_STATE_FILE)
        except Exception as e:
            print(f"[ChatRepo] Advertencia guardando estado de seguimiento de chats: {e}")
    if sync_cloud:
        _schedule_tracking_cloud_sync()


class ChatRepository:
    """
    Repositorio asíncrono para gestionar las interacciones de chat con conductores.
    Utiliza HTTP Connection Pooling persistente para latencias mínimas (< 15 ms).
    """

    def __init__(self):
        self.base_url = config.SUPABASE_URL.rstrip('/')
        self.headers = {
            "apikey": config.SUPABASE_KEY,
            "Authorization": f"Bearer {config.SUPABASE_KEY}",
            "Content-Type": "application/json"
        }
        _load_tracking_state()

    def get_tracking(self, phone: str) -> Dict[str, Any]:
        _load_tracking_state()
        clean_phone = normalizar_telefono_chat(phone)
        return dict(_TRACKING_BY_PHONE.get(clean_phone) or {})

    def enrich_conversation(self, conv: Dict[str, Any]) -> Dict[str, Any]:
        _load_tracking_state()
        item = dict(conv)
        clean_phone = normalizar_telefono_chat(item.get("telefono"))
        tracking = _TRACKING_BY_PHONE.get(clean_phone)
        if not tracking:
            for var_ph in variantes_telefono_chat(clean_phone):
                if var_ph in _TRACKING_BY_PHONE:
                    tracking = _TRACKING_BY_PHONE[var_ph]
                    break

        es_entrada = item.get("direccion") == "entrada"
        msg_id = str(item.get("id") or "")
        msg_meta = _MSG_META_BY_ID.get(msg_id) if msg_id else None
        if es_entrada:
            es_bot = False
        elif msg_meta is not None:
            es_bot = bool(msg_meta.get("from_bot")) or str(msg_meta.get("autor_siglas") or "").upper() == "BOT"
        else:
            es_bot = (
                bool(item.get("from_bot"))
                or bool((tracking or {}).get("ultimo_msg_es_bot"))
                or es_mensaje_bot_py(
                    item.get("texto"),
                    from_bot=bool(item.get("from_bot")),
                    autor_siglas=item.get("autor_siglas"),
                )
            )
        msg_ts = str(item.get("creado_en") or "")
        es_grupo = clean_phone.endswith("@g.us") or bool((tracking or {}).get("es_grupo", False))
        nombre_chat = (tracking or {}).get("nombre_chat") or item.get("nombre_chat")

        if tracking:
            # Regla operativa: el BOT NUNCA cuenta como "leído". Solo un gestor humano puede marcar como leído/supervisado.
            raw_leido_siglas = tracking.get("leido_por_siglas")
            leido_siglas_humana = (
                None
                if (not raw_leido_siglas or str(raw_leido_siglas).strip().upper() == "BOT")
                else raw_leido_siglas
            )
            leido_email_humana = tracking.get("leido_por_email") if leido_siglas_humana else None
            leido_en_humana = tracking.get("leido_en") if leido_siglas_humana else None

            esperando = bool(tracking.get("esperando_respuesta", False))
            alerta_sr = bool(tracking.get("alerta_sin_respuesta", False))
            if es_grupo:
                # En grupos no forzamos alerta roja de espera de chofer individual
                esperando = False
                alerta_sr = False
            elif not es_entrada and not es_bot:
                # Salida HUMANA del gestor posterior a la última entrada del chofer
                esperando = False
                alerta_sr = False
            elif not es_entrada and es_bot:
                # El Bot respondió, pero NO cuenta como leído: sigue pendiente hasta que un gestor humano lo abra/supervise
                if not leido_siglas_humana:
                    esperando = True
                    alerta_sr = False
                else:
                    esperando = False
                    alerta_sr = False
            elif es_entrada:
                # Si el último mensaje de la conversación es del chofer y es más nuevo que la última respuesta humana
                op_ts = str(tracking.get("ultimo_msg_operador_en") or "")
                if not op_ts or msg_ts > op_ts:
                    esperando = True

            raw_op_siglas = tracking.get("ultimo_msg_operador_siglas")
            op_siglas_eff = (
                None
                if (not raw_op_siglas or str(raw_op_siglas).strip().upper() == "BOT")
                else raw_op_siglas
            )
            if not op_siglas_eff and not es_entrada and not es_bot:
                op_siglas_eff = (msg_meta or {}).get("autor_siglas") or "OP"

            item.update({
                "es_grupo": es_grupo,
                "nombre_chat": nombre_chat,
                "esperando_respuesta": esperando,
                "leido_por_siglas": leido_siglas_humana,
                "leido_por_email": leido_email_humana,
                "leido_en": leido_en_humana,
                "lectores": [l for l in (tracking.get("lectores") or []) if str(l.get("siglas") or "").upper() != "BOT"],
                "alerta_sin_respuesta": alerta_sr,
                "ultimo_msg_operador_siglas": "BOT" if es_bot else op_siglas_eff,
                "ultimo_msg_operador_en": tracking.get("ultimo_msg_operador_en") or (None if (es_entrada or es_bot) else item.get("creado_en")),
                "ultimo_msg_es_bot": es_bot if not es_entrada else False,
            })
        else:
            item.update({
                "es_grupo": es_grupo,
                "nombre_chat": nombre_chat,
                "esperando_respuesta": ((es_entrada or es_bot) and not es_grupo),
                "leido_por_siglas": None,
                "leido_por_email": None,
                "leido_en": None,
                "lectores": [],
                "alerta_sin_respuesta": False,
                "ultimo_msg_operador_siglas": "BOT" if es_bot else None,
                "ultimo_msg_operador_en": None if (es_entrada or es_bot) else item.get("creado_en"),
                "ultimo_msg_es_bot": es_bot,
            })
        return item

    def upsert_chat_metadata(self, chats: List[Dict[str, Any]]) -> int:
        """Persiste nombres reales de grupos (@g.us) y contactos sincronizados desde WhatsApp."""
        _load_tracking_state()
        updated = 0
        with _TRACKING_LOCK:
            for ch in (chats or []):
                if not isinstance(ch, dict):
                    continue
                clean = normalizar_telefono_chat(ch.get("telefono"))
                if not clean:
                    continue
                curr = dict(_TRACKING_BY_PHONE.get(clean) or {})
                nombre = str(ch.get("nombre_chat") or "").strip()
                es_grupo = clean.endswith("@g.us") or bool(ch.get("es_grupo", False))
                curr["es_grupo"] = es_grupo
                if nombre:
                    curr["nombre_chat"] = nombre
                if ch.get("participantes_count") is not None:
                    curr["participantes_count"] = int(ch.get("participantes_count") or 0)
                _TRACKING_BY_PHONE[clean] = curr
                updated += 1
        if updated > 0:
            _save_tracking_state()
        return updated

    async def sync_history_batch(self, items: List[Dict[str, Any]], is_live: bool = False) -> Dict[str, Any]:
        """
        Importa en modo silencioso un lote de mensajes históricos o mensajes en vivo de grupos
        desde WhatsApp Business, preservando su fecha/hora original y evitando duplicados.
        No dispara respuestas automáticas del bot.
        """
        _load_tracking_state()
        if not items:
            return {"imported": 0, "skipped": 0, "live_inserted": []}

        # 1. Actualizar metadatos de nombres de grupos / contactos
        meta_updates = []
        grouped_by_phone: Dict[str, List[Dict[str, Any]]] = {}
        for it in items:
            if not isinstance(it, dict):
                continue
            clean_phone = normalizar_telefono_chat(it.get("telefono"))
            texto = str(it.get("texto") or "").strip()
            if not clean_phone or not texto:
                continue
            direccion = "salida" if str(it.get("direccion") or "").lower() == "salida" else "entrada"
            es_grupo = clean_phone.endswith("@g.us") or bool(it.get("es_grupo", False))
            nombre_chat = str(it.get("nombre_chat") or "").strip() or None
            if nombre_chat or es_grupo:
                meta_updates.append({"telefono": clean_phone, "es_grupo": es_grupo, "nombre_chat": nombre_chat})

            # Auto-detectar número de pedido si se menciona en el texto (ej. 28XXXXXX, 38XXXXXX, 27XXXXXX)
            pedido_id = it.get("pedido_id")
            if not pedido_id:
                m_ped = re.search(r"\b((?:27|28|38)\d{6})\b", texto)
                if m_ped:
                    pedido_id = m_ped.group(1)

            creado_en = str(it.get("creado_en") or "").strip() or datetime.now(timezone.utc).isoformat()
            grouped_by_phone.setdefault(clean_phone, []).append({
                "_wa_message_id": str(it.get("message_id")).strip() if it.get("message_id") else None,
                "pedido_id": str(pedido_id) if pedido_id else None,
                "telefono": clean_phone,
                "direccion": direccion,
                "texto": texto,
                "creado_en": creado_en,
            })

        if meta_updates:
            self.upsert_chat_metadata(meta_updates)

        # 2. Prefetch único en Supabase (evita N+1 y timeouts) para deduplicar contra existentes
        to_insert: List[Dict[str, Any]] = []
        skipped = 0
        existing_by_phone: Dict[str, set] = {}
        existing_ts_by_key: Dict[Any, List[float]] = {}
        all_phones = list(grouped_by_phone.keys())

        def _iso_to_epoch(iso_val: Any) -> Optional[float]:
            s = str(iso_val or "").strip()
            if not s:
                return None
            try:
                dt_v = datetime.fromisoformat(s.replace("Z", "+00:00"))
                if dt_v.tzinfo is None:
                    dt_v = dt_v.replace(tzinfo=timezone.utc)
                return dt_v.timestamp()
            except Exception:
                return None

        if all_phones:
            try:
                client = get_http_client()
                in_phones = ",".join(all_phones[:60])
                pre_res = await client.get(
                    f"{self.base_url}/rest/v1/mensajes_chat",
                    headers=self.headers,
                    params={
                        "telefono": f"in.({in_phones})",
                        "order": "creado_en.desc",
                        "limit": "1000",
                    },
                    timeout=10.0,
                )
                if pre_res.status_code == 200:
                    for ex in (pre_res.json() or []):
                        ph_c = normalizar_telefono_chat(ex.get("telefono"))
                        ex_ts = str(ex.get("creado_en") or "")[:19]  # YYYY-MM-DDTHH:MM:SS
                        ex_txt = str(ex.get("texto") or "").strip()
                        ex_sig = (ex.get("direccion"), ex_txt, ex_ts)
                        existing_by_phone.setdefault(ph_c, set()).add(ex_sig)
                        ep = _iso_to_epoch(ex.get("creado_en"))
                        if ep is not None:
                            existing_ts_by_key.setdefault((ph_c, ex.get("direccion"), ex_txt), []).append(ep)
                        if ex.get("wa_message_id"):
                            existing_by_phone.setdefault(ph_c, set()).add(("wa_id", str(ex["wa_message_id"])))
            except Exception as e_pre:
                print(f"[ChatRepo] Advertencia en prefetch sync_history_batch: {e_pre}")

        for phone_key, msgs in grouped_by_phone.items():
            existing_sigs = existing_by_phone.setdefault(phone_key, set())
            for m in msgs:
                wa_mid = m.pop("_wa_message_id", None)
                if wa_mid and ("wa_id", wa_mid) in existing_sigs:
                    skipped += 1
                    continue
                sig = (m["direccion"], m["texto"], str(m["creado_en"])[:19])
                if sig in existing_sigs:
                    skipped += 1
                    continue
                ep_m = _iso_to_epoch(m.get("creado_en"))
                k_near = (phone_key, m["direccion"], m["texto"])
                if ep_m is not None and any(abs(ep_m - prev_ep) <= 120.0 for prev_ep in existing_ts_by_key.get(k_near, [])):
                    skipped += 1
                    continue
                if m["direccion"] == "salida":
                    d_key_h = f"{phone_key}::{str(m['texto'] or '').strip()}"
                    prev_out = _RECENT_OUTGOING_DEDUP.get(d_key_h)
                    if prev_out and (_time.time() - prev_out[0]) < 20.0:
                        skipped += 1
                        continue
                existing_sigs.add(sig)
                if ep_m is not None:
                    existing_ts_by_key.setdefault(k_near, []).append(ep_m)
                if wa_mid:
                    existing_sigs.add(("wa_id", wa_mid))
                to_insert.append(m)

        if not to_insert:
            return {"imported": 0, "skipped": skipped, "live_inserted": []}

        # 3. Insertar en bloque en Supabase mensajes_chat
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        headers = {**self.headers, "Prefer": "return=representation"}
        imported_rows: List[Dict[str, Any]] = []
        try:
            client = get_http_client()
            res = await client.post(url, headers=headers, json=to_insert, timeout=15.0)
            if res.status_code in [200, 201]:
                imported_rows = res.json() or []
                now_imp = _time.time()
                for row_imp in imported_rows:
                    if row_imp.get("direccion") == "salida":
                        ph_imp = normalizar_telefono_chat(row_imp.get("telefono"))
                        txt_imp = str(row_imp.get("texto") or "").strip()
                        if ph_imp and txt_imp:
                            _RECENT_OUTGOING_DEDUP[f"{ph_imp}::{txt_imp}"] = (now_imp, dict(row_imp))
            else:
                print(f"[ChatRepo] Error insertando lote histórico (HTTP {res.status_code}): {res.text}")
        except Exception as e:
            print(f"[ChatRepo] Excepción insertando lote histórico: {e}")

        # 4. Actualizar tracking en disco para que el chat muestre el nombre y no quede con falsa alerta vieja
        if imported_rows and not is_live:
            with _TRACKING_LOCK:
                for row in imported_rows:
                    ph = normalizar_telefono_chat(row.get("telefono"))
                    if not ph:
                        continue
                    curr = dict(_TRACKING_BY_PHONE.get(ph) or {})
                    curr.setdefault("es_grupo", ph.endswith("@g.us"))
                    curr.setdefault("esperando_respuesta", False)
                    curr.setdefault("alerta_sin_respuesta", False)
                    _TRACKING_BY_PHONE[ph] = curr
            _save_tracking_state()

        return {
            "imported": len(imported_rows),
            "skipped": skipped,
            "live_inserted": [self._enrich_message(r) for r in imported_rows] if is_live else [],
        }

    def _enrich_message(self, msg: Dict[str, Any]) -> Dict[str, Any]:
        _load_tracking_state()
        item = dict(msg)
        msg_id = str(item.get("id") or "")
        meta = _MSG_META_BY_ID.get(msg_id)
        if meta:
            item["autor_siglas"] = meta.get("autor_siglas")
            item["autor_email"] = meta.get("autor_email")
            item["from_bot"] = bool(meta.get("from_bot", False))
        elif item.get("direccion") == "salida":
            es_bot = es_mensaje_bot_py(item.get("texto"))
            item["from_bot"] = es_bot
            item["autor_siglas"] = "BOT" if es_bot else None
        return item

    def mark_conversation_read(
        self,
        telefono: str,
        siglas: str,
        usuario_email: str,
        pedido_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        _load_tracking_state()
        clean_phone = normalizar_telefono_chat(telefono)
        es_grupo = clean_phone.lower().endswith("@g.us")
        siglas_norm = normalizar_siglas_py(siglas, "OP")
        if siglas_norm == "BOT":
            # El Bot jamás puede marcar una conversación como leída; debe hacerlo un gestor humano.
            return dict(_TRACKING_BY_PHONE.get(clean_phone) or {})
        now_iso = datetime.now(timezone.utc).isoformat()

        with _TRACKING_LOCK:
            curr = dict(_TRACKING_BY_PHONE.get(clean_phone) or {})
            if es_grupo:
                curr["es_grupo"] = True
                curr["esperando_respuesta"] = False
                curr["alerta_sin_respuesta"] = False
            elif curr.get("ultimo_msg_es_bot"):
                # El Bot ya contestó y ahora un gestor humano supervisó/leyó el chat: marcar como supervisado sin falsa alerta roja
                curr["esperando_respuesta"] = False
                curr["alerta_sin_respuesta"] = False
            elif "esperando_respuesta" not in curr:
                curr["esperando_respuesta"] = True
            if pedido_id and not curr.get("pedido_id"):
                curr["pedido_id"] = str(pedido_id)

            lectores = list(curr.get("lectores") or [])
            lectores = [l for l in lectores if l.get("siglas") not in (siglas_norm, "BOT")]
            lectores.append({"siglas": siglas_norm, "email": usuario_email, "en": now_iso})

            curr["leido_por_siglas"] = siglas_norm
            curr["leido_por_email"] = usuario_email
            curr["leido_en"] = now_iso
            curr["lectores"] = lectores[-5:]
            for var_ph in variantes_telefono_chat(clean_phone):
                if var_ph != clean_phone:
                    _TRACKING_BY_PHONE.pop(var_ph, None)
            _TRACKING_BY_PHONE[clean_phone] = curr

        _save_tracking_state()
        return dict(curr)

    def mark_conversation_unanswered_alert(
        self,
        telefono: str,
        siglas: Optional[str] = None,
        usuario_email: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        _load_tracking_state()
        clean_phone = normalizar_telefono_chat(telefono)
        now_iso = ahora_operativa_madrid().isoformat()

        with _TRACKING_LOCK:
            curr = dict(_TRACKING_BY_PHONE.get(clean_phone) or {})
            if not curr:
                for var_ph in variantes_telefono_chat(clean_phone):
                    if var_ph in _TRACKING_BY_PHONE:
                        curr = dict(_TRACKING_BY_PHONE[var_ph])
                        break
            if not curr:
                return None
            if not curr.get("esperando_respuesta", False):
                return dict(curr)

            if not curr.get("leido_por_siglas") and siglas:
                curr["leido_por_siglas"] = normalizar_siglas_py(siglas, "OP")
                curr["leido_por_email"] = usuario_email
                curr["leido_en"] = curr.get("leido_en") or now_iso

            curr["alerta_sin_respuesta"] = True
            for var_ph in variantes_telefono_chat(clean_phone):
                if var_ph != clean_phone:
                    _TRACKING_BY_PHONE.pop(var_ph, None)
            _TRACKING_BY_PHONE[clean_phone] = curr

        _save_tracking_state()
        return dict(curr)

    # ─── 1. OBTENCIÓN DE CONVERSACIONES ACTIVAS ────────────────────────────────
    async def get_conversations(self) -> List[Dict[str, Any]]:
        """
        Obtiene el listado de conversaciones únicas (chats activos) usando la vista 'vista_chats'
        (con fallback directo a 'mensajes_chat') y unifica variantes de teléfono (ej. 600112233 y 34600112233).
        Retorna la lista ordenada descendentemente por fecha del último mensaje.
        """
        url = f"{self.base_url}/rest/v1/vista_chats"
        params = {"order": "creado_en.desc", "limit": "150"}
        rows: List[Dict[str, Any]] = []
        try:
            client = get_http_client()
            response = await client.get(url, headers=self.headers, params=params)
            if response.status_code == 200:
                rows = response.json() or []
            else:
                print(f"[ChatRepo] Advertencia en vista_chats (HTTP {response.status_code}), usando fallback mensajes_chat: {response.text}")
        except Exception as e:
            print(f"[ChatRepo] Error de red en vista_chats: {e}")

        if not rows:
            # Fallback directo a mensajes_chat si vista_chats no existe o falló
            try:
                client = get_http_client()
                fallback_url = f"{self.base_url}/rest/v1/mensajes_chat"
                fb_res = await client.get(
                    fallback_url,
                    headers=self.headers,
                    params={"order": "creado_en.desc", "limit": "500"},
                )
                if fb_res.status_code == 200:
                    rows = fb_res.json() or []
            except Exception as e_fb:
                print(f"[ChatRepo] Error en fallback mensajes_chat: {e_fb}")

        # Unificar conversaciones por teléfono canónico (normalizar_telefono_chat)
        # conservando siempre el mensaje más reciente y el pedido_id asociado
        by_canonical: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            if not isinstance(r, dict):
                continue
            canon = normalizar_telefono_chat(r.get("telefono"))
            if not canon:
                continue
            item = dict(r)
            item["telefono"] = canon
            existing = by_canonical.get(canon)
            if not existing:
                by_canonical[canon] = item
            else:
                # Si la fila existente es más reciente pero no tenía pedido_id, heredar pedido_id
                if not existing.get("pedido_id") and item.get("pedido_id"):
                    existing["pedido_id"] = item.get("pedido_id")
                # Comparar timestamps por si alguna fila vino desordenada
                if str(item.get("creado_en") or "") > str(existing.get("creado_en") or ""):
                    if not item.get("pedido_id") and existing.get("pedido_id"):
                        item["pedido_id"] = existing.get("pedido_id")
                    by_canonical[canon] = item

        ordered = sorted(
            by_canonical.values(),
            key=lambda x: str(x.get("creado_en") or ""),
            reverse=True,
        )
        return [self.enrich_conversation(c) for c in ordered]

    # ─── 2. HISTORIAL DE MENSAJES POR TELÉFONO ─────────────────────────────────
    async def get_messages_by_phone(self, phone: str, limit: int = 300) -> List[Dict[str, Any]]:
        """
        Obtiene los últimos mensajes cronológicos para un teléfono o grupo (@g.us),
        consultando en orden DESC con límite y revirtiendo en memoria para evitar el tope
        silencioso de 1.000 filas de PostgREST en grupos/chats con mucho historial.
        """
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        variantes = variantes_telefono_chat(phone)
        if not variantes:
            return []
        if len(variantes) == 1:
            params = {
                "telefono": f"eq.{variantes[0]}",
                "order": "creado_en.desc",
                "limit": str(limit),
            }
        else:
            in_list = ",".join(variantes)
            params = {
                "telefono": f"in.({in_list})",
                "order": "creado_en.desc",
                "limit": str(limit),
            }
        try:
            client = get_http_client()
            response = await client.get(url, headers=self.headers, params=params)
            if response.status_code == 200:
                rows = list(reversed(response.json() or []))
                return [self._enrich_message(m) for m in rows]
            else:
                print(f"[ChatRepo] Error al obtener mensajes por telefono (HTTP {response.status_code}): {response.text}")
                return []
        except Exception as e:
            print(f"[ChatRepo] Error de red en get_messages_by_phone: {e}")
            return []

    async def get_messages_by_pedido(self, pedido_id: str) -> List[Dict[str, Any]]:
        """
        Obtiene el historial cronológico completo de mensajes para un ID o número de pedido.
        """
        safe_pedido = re.sub(r"[^A-Za-z0-9_\-]", "", str(pedido_id or "").strip())
        if not safe_pedido:
            return []
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        params = {
            "pedido_id": f"eq.{safe_pedido}",
            "order": "creado_en.asc"
        }
        try:
            client = get_http_client()
            response = await client.get(url, headers=self.headers, params=params)
            if response.status_code == 200:
                return [self._enrich_message(m) for m in response.json()]
            else:
                return []
        except Exception as e:
            print(f"[ChatRepo] Error de red en get_messages_by_pedido: {e}")
            return []

    async def get_recent_driver_messages(self, limit: int = 30) -> List[Dict[str, Any]]:
        """
        Obtiene los últimos mensajes enviados por conductores (entrada) para el feed global.
        """
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        params = {
            "direccion": "eq.entrada",
            "order": "creado_en.desc",
            "limit": str(limit)
        }
        try:
            client = get_http_client()
            response = await client.get(url, headers=self.headers, params=params)
            if response.status_code == 200:
                return response.json()
            else:
                return []
        except Exception as e:
            print(f"[ChatRepo] Error de red en get_recent_driver_messages: {e}")
            return []

    # ─── 3. INSERCIÓN DE NUEVOS MENSAJES ──────────────────────────────────────
    async def insert_message(
        self,
        pedido_id: Optional[str],
        telefono: str,
        direccion: str,
        texto: str,
        autor_siglas: Optional[str] = None,
        autor_email: Optional[str] = None,
        from_bot: bool = False,
        creado_en: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Inserta un nuevo mensaje (entrada o salida) en la tabla mensajes_chat.
        Si se provee `creado_en` (timestamp real de WhatsApp en ISO-8601), lo conserva
        para mantener el orden cronológico exacto.
        Retorna el registro insertado enriquecido para propagación inmediata por SSE.
        """
        clean_phone = normalizar_telefono_chat(telefono)
        # Antiduplicado de seguridad (20s) compartido con sync-history: evita dobles filas por eco fromMe en grupos o reintentos
        d_key = ""
        if direccion == "salida" and clean_phone and texto and str(texto).strip():
            now_d = _time.time()
            d_key = f"{clean_phone}::{str(texto).strip()}"
            prev_rec = _RECENT_OUTGOING_DEDUP.get(d_key)
            if prev_rec and (now_d - prev_rec[0]) < 20.0:
                existing_row = dict(prev_rec[1])
                es_bot_ex = es_mensaje_bot_py(texto, from_bot=from_bot, autor_siglas=autor_siglas)
                siglas_ex = "BOT" if es_bot_ex else normalizar_siglas_py(autor_siglas, "OP")
                ex_id = str(existing_row.get("id") or "")
                if ex_id:
                    with _TRACKING_LOCK:
                        _MSG_META_BY_ID[ex_id] = {
                            "autor_siglas": siglas_ex,
                            "autor_email": autor_email,
                            "from_bot": es_bot_ex,
                            "creado_en": existing_row.get("creado_en") or datetime.now(timezone.utc).isoformat(),
                        }
                    _save_tracking_state()
                existing_row["autor_siglas"] = siglas_ex
                existing_row["autor_email"] = autor_email
                existing_row["from_bot"] = es_bot_ex
                return existing_row
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        payload: Dict[str, Any] = {
            "pedido_id": pedido_id,
            "telefono": clean_phone,
            "direccion": direccion,
            "texto": texto,
        }
        creado_clean = str(creado_en or "").strip()
        if creado_clean:
            try:
                dt_parsed = datetime.fromisoformat(creado_clean.replace("Z", "+00:00"))
                if dt_parsed.tzinfo is None:
                    dt_parsed = dt_parsed.replace(tzinfo=timezone.utc)
                payload["creado_en"] = dt_parsed.astimezone(timezone.utc).isoformat()
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/repositories/chat_repo.py:1020] Error no bloqueante: %s", type(_exc).__name__)
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.post(url, headers=headers, json=payload)
            if response.status_code in [200, 201]:
                data = response.json()
                if not data:
                    return None
                inserted = dict(data[0])
                es_bot = (direccion == "salida") and es_mensaje_bot_py(texto, from_bot=from_bot, autor_siglas=autor_siglas)
                siglas_eff = (
                    "BOT"
                    if es_bot
                    else (normalizar_siglas_py(autor_siglas, "OP") if direccion == "salida" else None)
                )
                now_iso = datetime.now(timezone.utc).isoformat()
                es_grupo = clean_phone.lower().endswith("@g.us")

                with _TRACKING_LOCK:
                    msg_id = str(inserted.get("id") or "")
                    if msg_id and direccion == "salida":
                        _MSG_META_BY_ID[msg_id] = {
                            "autor_siglas": siglas_eff,
                            "autor_email": autor_email,
                            "from_bot": es_bot,
                            "creado_en": inserted.get("creado_en") or now_iso,
                        }

                    curr = dict(_TRACKING_BY_PHONE.get(clean_phone) or {})
                    if es_grupo:
                        curr["es_grupo"] = True
                    if direccion == "entrada":
                        curr.update({
                            "pedido_id": pedido_id or curr.get("pedido_id"),
                            "ultimo_msg_chofer_en": now_iso,
                            "ultimo_msg_chofer_texto": texto,
                            "esperando_respuesta": False if es_grupo else True,
                            "leido_por_siglas": None,
                            "leido_por_email": None,
                            "leido_en": None,
                            "lectores": [],
                            "alerta_sin_respuesta": False,
                            "ultimo_msg_es_bot": False,
                        })
                    elif direccion == "salida":
                        if es_bot:
                            # El Bot NUNCA marca como leído ni borra la espera de supervisión humana.
                            curr["ultimo_msg_es_bot"] = True
                            raw_leido = str(curr.get("leido_por_siglas") or "").strip().upper()
                            if raw_leido == "BOT":
                                curr["leido_por_siglas"] = None
                                curr["leido_por_email"] = None
                                curr["leido_en"] = None
                                raw_leido = ""
                            if not es_grupo and not raw_leido:
                                curr["esperando_respuesta"] = True
                        else:
                            curr.update({
                                "pedido_id": pedido_id or curr.get("pedido_id"),
                                "ultimo_msg_operador_en": now_iso,
                                "ultimo_msg_operador_siglas": siglas_eff,
                                "ultimo_msg_operador_email": autor_email,
                                "esperando_respuesta": False,
                                "alerta_sin_respuesta": False,
                                "ultimo_msg_es_bot": False,
                            })
                            if not curr.get("leido_por_siglas") or str(curr.get("leido_por_siglas") or "").upper() == "BOT":
                                curr["leido_por_siglas"] = siglas_eff
                                curr["leido_por_email"] = autor_email
                                curr["leido_en"] = now_iso
                    for var_ph in variantes_telefono_chat(clean_phone):
                        if var_ph != clean_phone:
                            _TRACKING_BY_PHONE.pop(var_ph, None)
                    _TRACKING_BY_PHONE[clean_phone] = curr

                _save_tracking_state()
                inserted["autor_siglas"] = siglas_eff
                inserted["autor_email"] = autor_email
                inserted["from_bot"] = es_bot
                inserted["tracking"] = dict(curr)
                if d_key:
                    now_s = _time.time()
                    _RECENT_OUTGOING_DEDUP[d_key] = (now_s, inserted)
                    if len(_RECENT_OUTGOING_DEDUP) > 1000:
                        for k_old in [k for k, (ts_o, _) in list(_RECENT_OUTGOING_DEDUP.items()) if now_s - ts_o > 20.0]:
                            _RECENT_OUTGOING_DEDUP.pop(k_old, None)
                return inserted
            else:
                print(f"[ChatRepo] Error insertando mensaje (HTTP {response.status_code}): {response.text}")
                return None
        except Exception as e:
            print(f"[ChatRepo] Error de red en insert_message: {e}")
            return None

    # ─── 4. LIMPIEZA Y DEPURACIÓN DE CONVERSACIONES ───────────────────────────
    async def delete_unassociated_messages(self) -> int:
        """
        Elimina mensajes individuales que no están vinculados a ningún pedido,
        PRESERVANDO siempre el historial de grupos corporativos (@g.us).
        """
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        params = {
            "or": "(pedido_id.is.null,pedido_id.eq.)",
            "telefono": "not.ilike.*@g.us",
        }
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.delete(url, headers=headers, params=params)
            if response.status_code in [200, 204]:
                deleted = response.json() if response.status_code == 200 else []
                return len(deleted)
            else:
                print(f"[ChatRepo] Error eliminando no asociados ({response.status_code}): {response.text}")
                return 0
        except Exception as e:
            print(f"[ChatRepo] Error de red en delete_unassociated_messages: {e}")
            return 0

    async def delete_all_messages(self) -> int:
        """
        Elimina el historial completo de chats en la tabla mensajes_chat.
        """
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        params = {"id": "neq.00000000-0000-0000-0000-000000000000"}
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.delete(url, headers=headers, params=params)
            if response.status_code in [200, 204]:
                deleted = response.json() if response.status_code == 200 else []
                with _TRACKING_LOCK:
                    _TRACKING_BY_PHONE.clear()
                    _MSG_META_BY_ID.clear()
                _save_tracking_state()
                return len(deleted)
            else:
                print(f"[ChatRepo] Error eliminando todos ({response.status_code}): {response.text}")
                return 0
        except Exception as e:
            print(f"[ChatRepo] Error de red en delete_all_messages: {e}")
            return 0

    async def delete_inactive_messages(self, hours: int = 24) -> int:
        """
        Elimina mensajes con más de N horas (1 día) de antigüedad.
        """
        from datetime import datetime, timezone, timedelta
        cutoff = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
        url = f"{self.base_url}/rest/v1/mensajes_chat"
        params = {"creado_en": f"lt.{cutoff}"}
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            response = await client.delete(url, headers=headers, params=params)
            if response.status_code in [200, 204]:
                deleted = response.json() if response.status_code == 200 else []
                return len(deleted)
            else:
                print(f"[ChatRepo] Error eliminando inactivos ({response.status_code}): {response.text}")
                return 0
        except Exception as e:
            print(f"[ChatRepo] Error de red en delete_inactive_messages: {e}")
            return 0

    # ─── 5. IDEMPOTENCIA EN SUPABASE + CACHÉ RAM O(1) (mensajes_procesados) ────
    def claim_message_in_flight(self, message_id: str) -> bool:
        """
        Reserva un message_id en curso (en vuelo) para evitar ejecuciones concurrentes
        duplicadas sin marcarlo todavía como procesado definitivamente.
        Devuelve True si se obtuvo el lock; False si otro request ya lo está procesando.
        """
        if not message_id:
            return True
        now_ts = _time.time()
        existing_ts = _IN_FLIGHT_MSG_IDS.get(message_id)
        if existing_ts is not None and (now_ts - existing_ts) < _IN_FLIGHT_TTL_SECONDS:
            return False
        _IN_FLIGHT_MSG_IDS[message_id] = now_ts
        if len(_IN_FLIGHT_MSG_IDS) > 2000:
            cutoff = now_ts - _IN_FLIGHT_TTL_SECONDS
            for k_old in [k for k, v in _IN_FLIGHT_MSG_IDS.items() if v < cutoff]:
                _IN_FLIGHT_MSG_IDS.pop(k_old, None)
        return True

    def release_message_claim(self, message_id: str) -> None:
        """Libera la reserva en vuelo tras un error para permitir reintentos del gateway."""
        if message_id:
            _IN_FLIGHT_MSG_IDS.pop(message_id, None)

    async def is_message_processed(self, message_id: str) -> bool:
        """
        Verifica si un message_id ya fue procesado.
        Usa caché O(1) en memoria hidratada desde Supabase al arranque (0ms en ruta caliente).
        """
        if not message_id:
            return False
        import time as _t
        now_ts = _t.time()
        seen_ts = _PROCESSED_MSG_IDS_MEM.get(message_id)
        if seen_ts is not None:
            if (now_ts - seen_ts) < 86400:
                return True
            _PROCESSED_MSG_IDS_MEM.pop(message_id, None)

        if _PROCESSED_HYDRATED:
            return False

        url = f"{self.base_url}/rest/v1/mensajes_procesados"
        params = {"message_id": f"eq.{message_id}", "select": "message_id"}
        try:
            client = get_http_client()
            res = await client.get(url, headers=self.headers, params=params, timeout=3.0)
            if res.status_code == 200:
                data = res.json()
                if len(data) > 0:
                    _PROCESSED_MSG_IDS_MEM[message_id] = now_ts
                    return True
            return False
        except Exception as e:
            print(f"[ChatRepo] Error verificando idempotencia de {message_id}: {e}")
            return False

    async def mark_message_processed(self, message_id: str, background: bool = True) -> bool:
        """
        Registra un message_id inmediatamente en RAM y persiste en Supabase mensajes_procesados
        (en segundo plano por defecto para no bloquear la respuesta del Bot).
        """
        if not message_id:
            return False
        import time as _t
        now_ts = _t.time()
        _IN_FLIGHT_MSG_IDS.pop(message_id, None)
        _PROCESSED_MSG_IDS_MEM[message_id] = now_ts
        if len(_PROCESSED_MSG_IDS_MEM) > 5000:
            cutoff_mem = now_ts - 86400
            for k_old in [k for k, v in _PROCESSED_MSG_IDS_MEM.items() if v < cutoff_mem]:
                _PROCESSED_MSG_IDS_MEM.pop(k_old, None)

        async def _persist():
            url = f"{self.base_url}/rest/v1/mensajes_procesados"
            headers = {**self.headers, "Prefer": "resolution=ignore-duplicates"}
            try:
                client = get_http_client()
                res = await client.post(url, headers=headers, json={"message_id": message_id}, timeout=4.0)
                return res.status_code in [200, 201, 204]
            except Exception as e:
                print(f"[ChatRepo] Error registrando idempotencia de {message_id}: {e}")
                return False

        if background:
            try:
                asyncio.create_task(_persist())
                return True
            except RuntimeError:
                pass
        return await _persist()

    async def clean_old_processed_messages(self, hours: int = 24) -> int:
        """
        Limpia registros de idempotencia mayores a N horas (> 24h).
        """
        from datetime import datetime, timezone, timedelta
        cutoff = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
        url = f"{self.base_url}/rest/v1/mensajes_procesados"
        params = {"procesado_en": f"lt.{cutoff}"}
        headers = {**self.headers, "Prefer": "return=representation"}
        try:
            client = get_http_client()
            res = await client.delete(url, headers=headers, params=params)
            if res.status_code in [200, 204]:
                data = res.json() if res.status_code == 200 else []
                return len(data)
            return 0
        except Exception as e:
            print(f"[ChatRepo] Error limpiando mensajes procesados antiguos: {e}")
            return 0

    # ─── 6. CONTEXTO DE CONVERSACIÓN (contexto_conversacion + caché write-through)
    async def get_contexto(self, phone: str) -> Optional[Dict[str, Any]]:
        """
        Obtiene el contexto de conversación activo para un teléfono (incluyendo variantes).
        Usa caché write-through en RAM (TTL 120s) para evitar round-trips innecesarios a Supabase.
        """
        if not phone:
            return None
        import time as _t
        clean_phone = normalizar_telefono_chat(phone)
        variantes = variantes_telefono_chat(clean_phone)
        if not variantes:
            return None

        now_ts = _t.time()
        cached_entry = _CONTEXTO_CACHE.get(clean_phone)
        if cached_entry is not None:
            ctx_val, cached_at = cached_entry
            if (now_ts - cached_at) < _CONTEXTO_CACHE_TTL:
                if not ctx_val:
                    return None
                exp_str = ctx_val.get("expiracion_en")
                if exp_str:
                    try:
                        exp_dt = datetime.fromisoformat(exp_str.replace("Z", "+00:00"))
                        if datetime.now(timezone.utc) > exp_dt:
                            _CONTEXTO_CACHE[clean_phone] = (None, now_ts)
                            asyncio.create_task(self.delete_contexto(clean_phone))
                            return None
                    except Exception as _exc:
                        logging.getLogger(__name__).warning("[backend/repositories/chat_repo.py:1329] Error no bloqueante: %s", type(_exc).__name__)
                return dict(ctx_val)

        url = f"{self.base_url}/rest/v1/contexto_conversacion"
        params = (
            {"phone": f"eq.{variantes[0]}", "select": "*"}
            if len(variantes) == 1
            else {"phone": f"in.({','.join(variantes)})", "select": "*", "order": "creado_en.desc"}
        )
        try:
            client = get_http_client()
            res = await client.get(url, headers=self.headers, params=params, timeout=3.5)
            if res.status_code == 200:
                data = res.json()
                if not data:
                    _CONTEXTO_CACHE[clean_phone] = (None, _t.time())
                    return None
                ctx = data[0]
                exp_str = ctx.get("expiracion_en")
                if exp_str:
                    try:
                        exp_dt = datetime.fromisoformat(exp_str.replace("Z", "+00:00"))
                        if datetime.now(timezone.utc) > exp_dt:
                            _CONTEXTO_CACHE[clean_phone] = (None, _t.time())
                            await self.delete_contexto(phone)
                            return None
                    except Exception as _exc:
                        logging.getLogger(__name__).warning("[backend/repositories/chat_repo.py:1356] Error no bloqueante: %s", type(_exc).__name__)
                _CONTEXTO_CACHE[clean_phone] = (dict(ctx), _t.time())
                return ctx
            return None
        except Exception as e:
            print(f"[ChatRepo] Error obteniendo contexto para {phone}: {e}")
            return None

    async def set_contexto(self, phone: str, estado: str, viajes_opciones: List[Dict[str, Any]], ttl_minutes: int = 10) -> bool:
        """
        Guarda o actualiza el contexto de conversación con TTL sobre el teléfono canónico
        y actualiza inmediatamente la caché en RAM.
        """
        if not phone:
            return False
        import time as _t
        clean_phone = normalizar_telefono_chat(phone)
        from datetime import timedelta
        expiracion = (datetime.now(timezone.utc) + timedelta(minutes=ttl_minutes)).isoformat()
        payload = {
            "phone": clean_phone,
            "estado": estado,
            "viajes_opciones": viajes_opciones,
            "expiracion_en": expiracion
        }
        _CONTEXTO_CACHE[clean_phone] = (dict(payload), _t.time())
        url = f"{self.base_url}/rest/v1/contexto_conversacion"
        headers = {**self.headers, "Prefer": "resolution=merge-duplicates"}
        try:
            client = get_http_client()
            res = await client.post(url, headers=headers, json=payload, timeout=4.0)
            return res.status_code in [200, 201, 204]
        except Exception as e:
            print(f"[ChatRepo] Error guardando contexto para {clean_phone}: {e}")
            return False

    async def delete_contexto(self, phone: str) -> bool:
        """
        Elimina el contexto de conversación activo inmediatamente en caché RAM y en Supabase.
        """
        if not phone:
            return False
        import time as _t
        clean_phone = normalizar_telefono_chat(phone)
        variantes = variantes_telefono_chat(clean_phone)
        now_ts = _t.time()
        _CONTEXTO_CACHE[clean_phone] = (None, now_ts)
        for v in variantes:
            _CONTEXTO_CACHE[v] = (None, now_ts)
        if not variantes:
            return False
        url = f"{self.base_url}/rest/v1/contexto_conversacion"
        params = (
            {"phone": f"eq.{variantes[0]}"}
            if len(variantes) == 1
            else {"phone": f"in.({','.join(variantes)})"}
        )
        try:
            client = get_http_client()
            res = await client.delete(url, headers=self.headers, params=params, timeout=4.0)
            return res.status_code in [200, 204]
        except Exception as e:
            print(f"[ChatRepo] Error eliminando contexto para {phone}: {e}")
            return False

    # ─── 8. MÉTRICAS DE TIEMPOS DE RESPUESTA (SLA) Y SALUD OPERATIVA ──────────
    async def get_response_metrics(self, hours: int = 24) -> Dict[str, Any]:
        """
        Calcula métricas reales de tiempos de respuesta (SLA) sobre los mensajes de las últimas
        `hours` horas (solo chats 1-a-1 de conductores, excluyendo grupos @g.us), junto con el
        estado de espera actual, desglose por gestor, cola outbox y mapeos LID.
        """
        import asyncio
        from datetime import timedelta

        hours_clamped = max(1, min(int(hours or 24), 168))
        now_utc = datetime.now(timezone.utc)
        since_iso = (now_utc - timedelta(hours=hours_clamped)).isoformat()

        client = get_http_client()

        async def _fetch_msgs():
            try:
                res = await client.get(
                    f"{self.base_url}/rest/v1/mensajes_chat",
                    headers=self.headers,
                    params={
                        "select": "id,pedido_id,telefono,direccion,texto,creado_en",
                        "creado_en": f"gte.{since_iso}",
                        "order": "creado_en.asc",
                        "limit": "1200",
                    },
                    timeout=6.0,
                )
                if res.status_code == 200:
                    return [self._enrich_message(m) for m in (res.json() or [])]
            except Exception as e:
                print(f"[ChatRepo] Error consultando mensajes para métricas SLA: {e}")
            return []

        async def _fetch_outbox():
            try:
                res = await client.get(
                    f"{self.base_url}/rest/v1/whatsapp_outbox",
                    headers=self.headers,
                    params={
                        "select": "status",
                        "created_at": f"gte.{since_iso}",
                        "status": "in.(pending,processing,failed)",
                        "limit": "300",
                    },
                    timeout=3.0,
                )
                if res.status_code == 200:
                    return res.json() or []
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/repositories/chat_repo.py:1472] Error no bloqueante: %s", type(_exc).__name__)
            return []

        async def _fetch_lid_backup():
            try:
                res = await client.get(
                    f"{self.base_url}/rest/v1/whatsapp_gateway_state",
                    headers=self.headers,
                    params={"id": "eq.lid_map_backup", "select": "phone"},
                    timeout=2.5,
                )
                if res.status_code == 200 and res.json():
                    return int(res.json()[0].get("phone") or 0)
            except Exception as _exc:
                logging.getLogger(__name__).warning("[backend/repositories/chat_repo.py:1486] Error no bloqueante: %s", type(_exc).__name__)
            return 0

        msgs, outbox_rows, lids_backup_count = await asyncio.gather(
            _fetch_msgs(), _fetch_outbox(), _fetch_lid_backup()
        )

        by_phone: Dict[str, List[Dict[str, Any]]] = {}
        group_messages_count = 0
        for m in msgs:
            canon = normalizar_telefono_chat(m.get("telefono"))
            if not canon:
                continue
            if canon.endswith("@g.us"):
                group_messages_count += 1
                continue
            by_phone.setdefault(canon, []).append(m)

        def _parse_dt(iso_str: Optional[str]) -> Optional[datetime]:
            if not iso_str:
                return None
            try:
                dt = datetime.fromisoformat(str(iso_str).replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt
            except Exception:
                return None

        response_times_sec: List[float] = []
        gestor_stats: Dict[str, Dict[str, Any]] = {}
        total_driver_msgs = 0
        total_human_replies = 0
        total_bot_replies = 0
        unresolved_lids = 0
        waiting_list: List[Dict[str, Any]] = []

        for phone, thread in by_phone.items():
            # Heurística LID sin resolver: 14+ dígitos numéricos puros
            if phone.isdigit() and len(phone) >= 14:
                unresolved_lids += 1

            pending_since: Optional[datetime] = None
            pending_pedido: Optional[str] = None

            for m in thread:
                dt = _parse_dt(m.get("creado_en"))
                if not dt:
                    continue
                is_in = m.get("direccion") == "entrada"
                if is_in:
                    total_driver_msgs += 1
                    if pending_since is None:
                        pending_since = dt
                        pending_pedido = m.get("pedido_id")
                else:
                    is_bot = bool(m.get("from_bot")) or es_mensaje_bot_py(
                        m.get("texto"),
                        from_bot=bool(m.get("from_bot")),
                        autor_siglas=m.get("autor_siglas"),
                    )
                    if is_bot:
                        total_bot_replies += 1
                        continue

                    total_human_replies += 1
                    siglas = str(m.get("autor_siglas") or "OP").upper()
                    gs = gestor_stats.setdefault(siglas, {"siglas": siglas, "respuestas": 0, "latencies": []})
                    gs["respuestas"] += 1

                    if pending_since is not None:
                        delta = (dt - pending_since).total_seconds()
                        # Ignorar brechas nocturnas > 12h para no distorsionar el SLA operativo
                        if 0 <= delta <= 12 * 3600:
                            response_times_sec.append(delta)
                            gs["latencies"].append(delta)
                        pending_since = None
                        pending_pedido = None

            if pending_since is not None:
                wait_sec = max(0.0, (now_utc - pending_since).total_seconds())
                if wait_sec <= 24 * 3600:
                    waiting_list.append({
                        "phone": phone,
                        "pedido_id": pending_pedido,
                        "wait_seconds": int(round(wait_sec)),
                        "since": pending_since.isoformat(),
                    })

        response_times_sec.sort()
        n_rt = len(response_times_sec)
        avg_sec = int(round(sum(response_times_sec) / n_rt)) if n_rt > 0 else None
        p50_sec = int(round(response_times_sec[n_rt // 2])) if n_rt > 0 else None
        p90_idx = min(n_rt - 1, int(n_rt * 0.9)) if n_rt > 0 else 0
        p90_sec = int(round(response_times_sec[p90_idx])) if n_rt > 0 else None
        under_5m = sum(1 for s in response_times_sec if s <= 300)
        under_15m = sum(1 for s in response_times_sec if s <= 900)
        sla_5m_pct = round((under_5m / n_rt) * 100, 1) if n_rt > 0 else None
        sla_15m_pct = round((under_15m / n_rt) * 100, 1) if n_rt > 0 else None

        waiting_list.sort(key=lambda x: x["wait_seconds"], reverse=True)
        oldest_waiting = waiting_list[0] if waiting_list else None

        by_gestor = []
        for g in gestor_stats.values():
            lats = g["latencies"]
            by_gestor.append({
                "siglas": g["siglas"],
                "respuestas": g["respuestas"],
                "muestras_sla": len(lats),
                "avg_seconds": int(round(sum(lats) / len(lats))) if lats else None,
            })
        by_gestor.sort(key=lambda x: x["respuestas"], reverse=True)

        # Contabilizar salud Outbox obtenida en paralelo
        outbox_pending = 0
        outbox_failed = 0
        for r in (outbox_rows or []):
            st = str(r.get("status") or "").lower()
            if st in ("pending", "processing"):
                outbox_pending += 1
            elif st == "failed":
                outbox_failed += 1

        return {
            "window_hours": hours_clamped,
            "generated_at": now_utc.isoformat(),
            "active_driver_threads": len(by_phone),
            "group_messages": group_messages_count,
            "driver_messages": total_driver_msgs,
            "human_replies": total_human_replies,
            "bot_replies": total_bot_replies,
            "sla_samples": n_rt,
            "avg_response_seconds": avg_sec,
            "p50_response_seconds": p50_sec,
            "p90_response_seconds": p90_sec,
            "sla_under_5m_pct": sla_5m_pct,
            "sla_under_15m_pct": sla_15m_pct,
            "waiting_now_count": len(waiting_list),
            "max_current_wait_seconds": oldest_waiting["wait_seconds"] if oldest_waiting else 0,
            "oldest_waiting": oldest_waiting,
            "by_gestor": by_gestor[:8],
            "health": {
                "unresolved_lids_24h": unresolved_lids,
                "lids_backup_count": lids_backup_count,
                "outbox_pending": outbox_pending,
                "outbox_failed_24h": outbox_failed,
            },
        }

    # ─── 8. VINCULAR / FUSIONAR CHAT @LID ANTIGUO CON TELÉFONO REAL ──────────
    async def merge_lid_conversation(
        self,
        lid_phone: str,
        real_phone: str,
        pedido_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Reasigna todo el historial en mensajes_chat de un ID privado (@lid) al teléfono real,
        unifica el estado de lectura/seguimiento y guarda el mapeo en lid_map_backup (Supabase)
        para que futuros mensajes de ese @lid entren ya resueltos al teléfono real.
        """
        raw_lid = str(lid_phone or "").strip()
        if raw_lid.lower().endswith("@g.us") or str(real_phone or "").strip().lower().endswith("@g.us"):
            raise ValueError("No se pueden fusionar grupos (@g.us).")

        lid_digits = re.sub(r"\D", "", raw_lid.split("@", 1)[0])
        real_clean = normalizar_telefono_chat(real_phone)
        real_digits = re.sub(r"\D", "", real_clean)

        if not lid_digits or len(lid_digits) < 10:
            raise ValueError("El identificador LID de origen no es válido.")
        if not real_digits or len(real_digits) < 8 or len(real_digits) > 13:
            raise ValueError("El teléfono real de destino debe tener entre 8 y 13 dígitos.")
        if lid_digits == real_clean or lid_digits == real_digits:
            raise ValueError("El origen y el destino son el mismo número.")

        lid_variants = list(dict.fromkeys([v for v in (lid_digits, f"+{lid_digits}", normalizar_telefono_chat(lid_digits)) if v]))
        clean_pedido = str(pedido_id).strip() if pedido_id and str(pedido_id).strip() else None

        client = get_http_client()
        msg_url = f"{self.base_url}/rest/v1/mensajes_chat"
        patch_headers = {**self.headers, "Prefer": "return=representation"}
        in_filter = f"in.({','.join(lid_variants)})"

        messages_moved = 0
        try:
            # 1) Mover todos los mensajes del LID al teléfono real
            res_move = await client.patch(
                msg_url,
                headers=patch_headers,
                params={"telefono": in_filter},
                json={"telefono": real_clean},
                timeout=10.0,
            )
            if res_move.status_code in [200, 201]:
                moved_rows = res_move.json() or []
                messages_moved = len(moved_rows)
                # 2) Si se indicó un pedido_id, asociarlo a los mensajes recién movidos sin pedido_id
                if clean_pedido and moved_rows:
                    null_ids = [str(r["id"]) for r in moved_rows if r.get("id") is not None and not r.get("pedido_id")]
                    if null_ids:
                        await client.patch(
                            msg_url,
                            headers=self.headers,
                            params={"id": f"in.({','.join(null_ids[:200])})"},
                            json={"pedido_id": clean_pedido},
                            timeout=8.0,
                        )
            else:
                raise RuntimeError(f"Error actualizando mensajes_chat (HTTP {res_move.status_code}): {res_move.text[:200]}")
        except Exception as e:
            raise RuntimeError(f"No se pudo fusionar el historial en base de datos: {e}")

        # 3) Guardar mapeo lid -> teléfono real en lid_map_backup (Supabase)
        lid_backup_saved = False
        try:
            gw_url = f"{self.base_url}/rest/v1/whatsapp_gateway_state"
            r_get = await client.get(
                gw_url,
                headers=self.headers,
                params={"id": "eq.lid_map_backup", "select": "qr"},
                timeout=5.0,
            )
            lid_map_obj: Dict[str, str] = {}
            if r_get.status_code == 200:
                rows_b = r_get.json() or []
                if rows_b and rows_b[0].get("qr"):
                    parsed_b = json.loads(rows_b[0]["qr"])
                    if isinstance(parsed_b, dict):
                        lid_map_obj = {str(k): str(v) for k, v in parsed_b.items()}
            lid_map_obj[lid_digits] = real_clean
            r_up = await client.post(
                gw_url,
                headers={**self.headers, "Prefer": "resolution=merge-duplicates"},
                json={
                    "id": "lid_map_backup",
                    "status": "synced",
                    "phone": str(len(lid_map_obj)),
                    "qr": json.dumps(lid_map_obj, ensure_ascii=False),
                    "reconnect_attempts": 0,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                },
                timeout=5.0,
            )
            lid_backup_saved = r_up.status_code in [200, 201, 204]
        except Exception as e_lid:
            print(f"[ChatRepo] Advertencia actualizando lid_map_backup al fusionar {lid_digits}->{real_clean}: {e_lid}")

        # 4) Unificar estado local y nube de tracking (leídos / espera)
        _load_tracking_state()
        with _TRACKING_LOCK:
            old_track = None
            for lv in lid_variants:
                popped = _TRACKING_BY_PHONE.pop(lv, None)
                if popped and not old_track:
                    old_track = popped
            if old_track:
                curr = _TRACKING_BY_PHONE.get(real_clean) or {}
                old_ts = str(old_track.get("ultimo_msg_operador_en") or old_track.get("ultimo_msg_chofer_en") or "")
                curr_ts = str(curr.get("ultimo_msg_operador_en") or curr.get("ultimo_msg_chofer_en") or "")
                merged_track = {**curr, **old_track} if old_ts >= curr_ts else {**old_track, **curr}
                if clean_pedido and not merged_track.get("pedido_id"):
                    merged_track["pedido_id"] = clean_pedido
                _TRACKING_BY_PHONE[real_clean] = merged_track
            elif clean_pedido:
                curr = _TRACKING_BY_PHONE.get(real_clean) or {}
                if not curr.get("pedido_id"):
                    curr["pedido_id"] = clean_pedido
                    _TRACKING_BY_PHONE[real_clean] = curr
        _save_tracking_state(sync_cloud=False)
        await _sync_tracking_state_to_supabase_now()

        return {
            "lid_phone": lid_digits,
            "real_phone": real_clean,
            "pedido_id": clean_pedido,
            "messages_moved": messages_moved,
            "lid_backup_saved": lid_backup_saved,
        }

