# ==============================================================================
# WORKER DE INGESTA POR CORREO (IMAP -> POST /api/ingest/excel)
# Pensado para integrarse con Power Automate Estándar (gratis, sin licencia HTTP
# Premium ni OneDrive de escritorio):
#   SharePoint modificado -> Power Automate envía correo con Excel adjunto ->
#   este módulo lee los correos no leídos en RAM, envía cada Excel al backend
#   (/api/ingest/excel) y borra o marca como leído el correo para mantener el
#   buzón y el servidor siempre limpios.
# ==============================================================================

from __future__ import annotations

import asyncio
import email
import hashlib
import imaplib
import os
import re
import time
from collections import deque
from email.header import decode_header
from email.utils import parseaddr
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Set, Tuple

from backend.http_client import get_http_client
from etl import config

ALLOWED_EMAIL_EXCEL_EXTS = {".xlsx", ".xlsb", ".xlsm", ".csv"}

# Deduplicación acotada en RAM por SHA-256 del archivo adjunto
_PROCESSED_HASHES: Set[str] = set()
_PROCESSED_ORDER: Deque[str] = deque()
_MAX_HASH_CACHE = 400

# Control de limpieza periódica de correos antiguos de ingesta (All Mail / Trash / Seen)
_LAST_STALE_PURGE_MONO: float = 0.0
_STALE_PURGE_INTERVAL_SECONDS = 3600.0


def _remember_hash(file_hash: str) -> None:
    if file_hash in _PROCESSED_HASHES:
        return
    _PROCESSED_HASHES.add(file_hash)
    _PROCESSED_ORDER.append(file_hash)
    while len(_PROCESSED_ORDER) > _MAX_HASH_CACHE:
        oldest = _PROCESSED_ORDER.popleft()
        _PROCESSED_HASHES.discard(oldest)


def _decode_mime_text(raw_val: Optional[str]) -> str:
    if not raw_val:
        return ""
    parts: List[str] = []
    for chunk, charset in decode_header(raw_val):
        if isinstance(chunk, bytes):
            enc = charset or "utf-8"
            try:
                parts.append(chunk.decode(enc, errors="replace"))
            except LookupError:
                parts.append(chunk.decode("utf-8", errors="replace"))
        else:
            parts.append(str(chunk))
    return "".join(parts).strip()


def _sender_is_allowed(sender_header: str, allowed_senders: List[str]) -> bool:
    if not allowed_senders:
        return True
    _, addr = parseaddr(sender_header or "")
    addr_low = (addr or sender_header or "").strip().lower()
    if not addr_low:
        return False
    for entry in allowed_senders:
        rule = entry.strip().lower()
        if not rule:
            continue
        if rule.startswith("@"):
            if addr_low.endswith(rule):
                return True
        elif addr_low == rule:
            return True
    return False


def _subject_matches(subject_text: str, required_filter: str) -> bool:
    req = (required_filter or "").strip().lower()
    if not req:
        return True
    return req in (subject_text or "").lower()


def _extract_excel_attachments(
    msg: email.message.Message,
    max_bytes: int,
) -> List[Tuple[str, bytes]]:
    """Extrae adjuntos Excel válidos directamente en memoria RAM (sin escribir en disco)."""
    attachments: List[Tuple[str, bytes]] = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        raw_filename = part.get_filename()
        if not raw_filename:
            continue
        filename = Path(_decode_mime_text(raw_filename)).name.strip()
        if not filename or filename.startswith("~$"):
            continue
        ext = Path(filename).suffix.lower()
        if ext not in ALLOWED_EMAIL_EXCEL_EXTS:
            continue
        payload = part.get_payload(decode=True)
        if not payload:
            continue
        if len(payload) > max_bytes:
            print(
                f"[ETL-IMAP] Adjunto '{filename}' excede el límite permitido "
                f"({len(payload)} bytes > {max_bytes} bytes). Omitido."
            )
            continue
        attachments.append((filename, payload))
    return attachments


def _fetch_unread_messages_sync(
    host: str,
    port: int,
    user: str,
    password: str,
    folder: str,
    allowed_senders: List[str],
    subject_filter: str,
    max_bytes: int,
    max_messages_per_cycle: int = 15,
) -> List[Dict[str, Any]]:
    """
    Lee mensajes UNSEEN desde IMAP en memoria RAM usando UIDs estables.
    No modifica banderas todavía: el marcado como leído/borrado se aplica solo
    después de que el backend confirme la ingesta.
    """
    items: List[Dict[str, Any]] = []
    conn: Optional[imaplib.IMAP4_SSL] = None
    try:
        conn = imaplib.IMAP4_SSL(host=host, port=port, timeout=20)
        conn.login(user, password)
        status_sel, _ = conn.select(folder, readonly=True)
        if status_sel != "OK":
            print(f"[ETL-IMAP] No se pudo abrir la carpeta IMAP '{folder}'.")
            return items

        status_search, data = conn.uid("SEARCH", None, "UNSEEN")
        if status_search != "OK" or not data or not data[0]:
            return items

        uids = data[0].split()
        if not uids:
            return items

        # Procesar en orden cronológico (más antiguo primero, respetando el orden de cambios)
        for uid_bytes in uids[:max_messages_per_cycle]:
            uid_str = uid_bytes.decode("ascii", errors="ignore")
            st_fetch, msg_data = conn.uid("FETCH", uid_str, "(BODY.PEEK[])")
            if st_fetch != "OK" or not msg_data:
                continue
            raw_email: Optional[bytes] = None
            for part_tuple in msg_data:
                if isinstance(part_tuple, tuple) and len(part_tuple) >= 2 and isinstance(part_tuple[1], (bytes, bytearray)):
                    raw_email = bytes(part_tuple[1])
                    break
            if not raw_email:
                continue

            msg = email.message_from_bytes(raw_email)
            sender = _decode_mime_text(msg.get("From"))
            subject = _decode_mime_text(msg.get("Subject"))

            if not _sender_is_allowed(sender, allowed_senders):
                print(f"[ETL-IMAP] Correo UID {uid_str} ignorado por remitente no autorizado: '{sender}'")
                continue
            if not _subject_matches(subject, subject_filter):
                continue

            attachments = _extract_excel_attachments(msg, max_bytes=max_bytes)
            if not attachments:
                continue

            items.append({
                "uid": uid_str,
                "sender": sender,
                "subject": subject,
                "attachments": attachments,
            })
        return items
    finally:
        if conn is not None:
            try:
                conn.logout()
            except Exception:
                pass


def _parse_imap_list_line(raw_line: Any) -> Tuple[str, str]:
    """Extrae (atributos, nombre_carpeta) de una línea de respuesta IMAP LIST."""
    if isinstance(raw_line, (bytes, bytearray)):
        line = raw_line.decode("utf-8", errors="replace")
    else:
        line = str(raw_line or "")
    m = re.match(r'^\(([^)]*)\)\s+"[^"]*"\s+(.+)$', line.strip())
    if not m:
        return "", ""
    attrs = m.group(1)
    folder_raw = m.group(2).strip()
    return attrs, folder_raw


def _quote_imap_mailbox(mailbox: str) -> str:
    clean = str(mailbox or "").strip()
    if not clean:
        return clean
    if clean.startswith('"') and clean.endswith('"'):
        return clean
    if any(ch in clean for ch in (" ", "[", "]", "/")):
        escaped = clean.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{escaped}"'
    return clean


def _detect_special_folders(conn: imaplib.IMAP4_SSL) -> Dict[str, Optional[str]]:
    """
    Detecta dinámicamente las carpetas especiales IMAP (\\Trash y \\All)
    independientemente del idioma de Gmail ([Gmail]/Papelera, [Gmail]/Trash,
    [Gmail]/Todos, [Gmail]/All Mail, etc.).
    """
    detected: Dict[str, Optional[str]] = {"trash": None, "all_mail": None}
    try:
        st, lines = conn.list()
        if st != "OK" or not lines:
            return detected
        for raw_line in lines:
            attrs, folder_raw = _parse_imap_list_line(raw_line)
            if not folder_raw:
                continue
            attrs_low = attrs.lower()
            folder_q = _quote_imap_mailbox(folder_raw)
            if "\\trash" in attrs_low and not detected["trash"]:
                detected["trash"] = folder_q
            if "\\all" in attrs_low and not detected["all_mail"]:
                detected["all_mail"] = folder_q
    except Exception:
        pass
    return detected


def _search_uids_by_subject(
    conn: imaplib.IMAP4_SSL,
    subject_filter: str,
    seen_only: bool = False,
) -> List[str]:
    """Busca UIDs en la carpeta actualmente seleccionada filtrando por asunto (y opcionalmente SEEN)."""
    req = (subject_filter or "").strip().replace('"', "")
    criteria_parts: List[str] = []
    if seen_only:
        criteria_parts.append("SEEN")
    if req:
        criteria_parts.extend(["SUBJECT", f'"{req}"'])
    if not criteria_parts:
        criteria_parts = ["ALL"]
    try:
        st, data = conn.uid("SEARCH", None, *criteria_parts)
        if st == "OK" and data and data[0]:
            return [u.decode("ascii", errors="ignore") for u in data[0].split() if u]
    except Exception:
        pass
    return []


def _purge_trash_matching(
    conn: imaplib.IMAP4_SSL,
    trash_folder: str,
    subject_filter: str,
) -> int:
    """Vacía definitivamente de la Papelera los correos de ingesta para liberar cuota real en Gmail."""
    purged = 0
    try:
        st_sel, _ = conn.select(trash_folder, readonly=False)
        if st_sel != "OK":
            return 0
        uids = _search_uids_by_subject(conn, subject_filter=subject_filter, seen_only=False)
        if not uids:
            return 0
        uid_set = ",".join(uids)
        conn.uid("STORE", uid_set, "+FLAGS", r"(\Deleted)")
        conn.expunge()
        purged = len(uids)
    except Exception as e:
        print(f"[ETL-IMAP] Advertencia vaciando papelera '{trash_folder}': {e}")
    return purged


def _finalize_messages_sync(
    host: str,
    port: int,
    user: str,
    password: str,
    folder: str,
    uids_to_finalize: List[Tuple[str, str]],
    subject_filter: str = "",
) -> None:
    """
    Aplica la acción post-ingesta a cada UID:
      - 'delete': borra definitivamente (en Gmail mueve a \\Trash, borra de INBOX
                  y vacía \\Trash para liberar espacio real de almacenamiento).
      - 'read':   marca \\Seen solamente.
    """
    if not uids_to_finalize:
        return
    conn: Optional[imaplib.IMAP4_SSL] = None
    try:
        conn = imaplib.IMAP4_SSL(host=host, port=port, timeout=20)
        conn.login(user, password)
        special = _detect_special_folders(conn)
        trash_folder = special.get("trash")

        status_sel, _ = conn.select(folder, readonly=False)
        if status_sel != "OK":
            print(f"[ETL-IMAP] No se pudo abrir '{folder}' en modo escritura para limpiar correos.")
            return

        need_expunge = False
        moved_to_trash = False
        for uid_str, action in uids_to_finalize:
            try:
                conn.uid("STORE", uid_str, "+FLAGS", r"(\Seen)")
                if action == "delete":
                    if trash_folder:
                        st_cp, _ = conn.uid("COPY", uid_str, trash_folder)
                        if st_cp == "OK":
                            moved_to_trash = True
                    conn.uid("STORE", uid_str, "+FLAGS", r"(\Deleted)")
                    need_expunge = True
            except Exception as e:
                print(f"[ETL-IMAP] Advertencia actualizando flags de UID {uid_str}: {e}")

        if need_expunge:
            conn.expunge()

        if moved_to_trash and trash_folder:
            purged = _purge_trash_matching(conn, trash_folder, subject_filter=subject_filter)
            if purged > 0:
                print(f"[ETL-IMAP] Limpieza permanente: {purged} correo(s) eliminado(s) definitivamente de papelera (espacio liberado).")
    finally:
        if conn is not None:
            try:
                conn.logout()
            except Exception:
                pass


def _purge_stale_ingesta_emails_sync(
    host: str,
    port: int,
    user: str,
    password: str,
    folder: str,
    subject_filter: str,
) -> int:
    """
    Limpieza periódica (al arrancar y cada hora cuando IMAP_POST_ACTION=delete):
    Elimina definitivamente correos antiguos/ya leídos de ingesta que hayan quedado
    en INBOX, [Gmail]/Todos (All Mail) o [Gmail]/Papelera (Trash) liberando cuota real.
    """
    if not (subject_filter or "").strip():
        return 0
    conn: Optional[imaplib.IMAP4_SSL] = None
    total_purged = 0
    try:
        conn = imaplib.IMAP4_SSL(host=host, port=port, timeout=20)
        conn.login(user, password)
        special = _detect_special_folders(conn)
        trash_folder = special.get("trash")
        all_mail_folder = special.get("all_mail")

        # 1. Mover correos SEEN antiguos de INBOX y All Mail a Papelera (y borrar de su carpeta)
        folders_to_sweep: List[str] = [folder]
        if all_mail_folder and all_mail_folder != folder:
            folders_to_sweep.append(all_mail_folder)

        for target_f in folders_to_sweep:
            try:
                st_sel, _ = conn.select(target_f, readonly=False)
                if st_sel != "OK":
                    continue
                seen_uids = _search_uids_by_subject(conn, subject_filter=subject_filter, seen_only=True)
                if not seen_uids:
                    continue
                uid_set = ",".join(seen_uids)
                if trash_folder:
                    conn.uid("COPY", uid_set, trash_folder)
                conn.uid("STORE", uid_set, "+FLAGS", r"(\Deleted)")
                conn.expunge()
                if not trash_folder:
                    total_purged += len(seen_uids)
            except Exception as e:
                print(f"[ETL-IMAP] Advertencia limpiando correos antiguos en '{target_f}': {e}")

        # 2. Vaciar definitivamente esos correos de Papelera
        if trash_folder:
            total_purged += _purge_trash_matching(conn, trash_folder, subject_filter=subject_filter)

        if total_purged > 0:
            print(f"[ETL-IMAP] Mantenimiento automático: {total_purged} correo(s) antiguo(s) de ingesta purgado(s) definitivamente.")
        return total_purged
    except Exception as e:
        print(f"[ETL-IMAP] Advertencia en limpieza periódica del buzón: {e}")
        return 0
    finally:
        if conn is not None:
            try:
                conn.logout()
            except Exception:
                pass


async def _upload_attachment_to_backend(
    filename: str,
    file_bytes: bytes,
    fastapi_url: str,
    api_key: str,
) -> Tuple[bool, bool, str]:
    """
    Envía un archivo Excel en RAM al endpoint interno POST /api/ingest/excel.
    Retorna (ok, is_permanent_client_error, detail_msg).
    """
    url = f"{fastapi_url.rstrip('/')}/api/ingest/excel"
    headers: Dict[str, str] = {}
    if api_key:
        headers["X-API-Key"] = api_key

    client = get_http_client()
    files = {
        "file": (
            filename,
            file_bytes,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
    }
    try:
        resp = await client.post(url, headers=headers, files=files, timeout=120.0)
        if resp.status_code == 200:
            data = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
            msg = data.get("mensaje") or f"Ingestado correctamente ({len(file_bytes)} bytes)"
            return True, False, msg
        body_txt = (resp.text or "")[:240]
        is_permanent = resp.status_code in (400, 413, 415, 422)
        return False, is_permanent, f"HTTP {resp.status_code}: {body_txt}"
    except Exception as e:
        return False, False, f"Error de red hacia {url}: {e}"


async def poll_imap_inbox_once() -> Dict[str, int]:
    """
    Ejecuta una ronda completa de revisión IMAP:
      1. Verifica configuración obligatoria en .env (cero secretos hardcodeados).
      2. Descarga correos UNSEEN con adjuntos Excel en RAM.
      3. Deduplica por SHA-256 y envía cada archivo a POST /api/ingest/excel.
      4. Borra o marca como leído cada correo procesado.
    """
    stats = {"emails_leidos": 0, "archivos_ingestados": 0, "duplicados_omitidos": 0, "errores": 0}

    host = getattr(config, "IMAP_HOST", "")
    port = int(getattr(config, "IMAP_PORT", 993) or 993)
    user = getattr(config, "IMAP_USER", "")
    password = getattr(config, "IMAP_PASSWORD", "")
    folder = getattr(config, "IMAP_FOLDER", "INBOX") or "INBOX"
    allowed_senders = getattr(config, "IMAP_ALLOWED_SENDERS", []) or []
    subject_filter = getattr(config, "IMAP_SUBJECT_FILTER", "") or ""
    post_action = getattr(config, "IMAP_POST_ACTION", "delete") or "delete"
    max_mb = int(getattr(config, "IMAP_MAX_ATTACHMENT_MB", 25) or 25)
    max_bytes = max(1, max_mb) * 1024 * 1024

    if not host or not user or not password:
        print(
            "[ETL-IMAP] Ingesta IMAP activa pero faltan credenciales en .env "
            "(IMAP_HOST, IMAP_USER, IMAP_PASSWORD). Ciclo omitido."
        )
        return stats

    fastapi_url = os.getenv("FASTAPI_URL", "http://backend:8000").strip() or "http://backend:8000"
    api_key = os.getenv("INTERNAL_API_KEY", "").strip()
    if not api_key:
        print("[ETL-IMAP] Advertencia: INTERNAL_API_KEY no está configurada en .env; /api/ingest/excel puede devolver 401.")

    global _LAST_STALE_PURGE_MONO
    loop = asyncio.get_running_loop()

    # Limpieza periódica (al arrancar y cada hora) de correos antiguos/ya leídos de ingesta
    # en INBOX, Todos (All Mail) y Papelera (Trash) para liberar espacio real en Gmail.
    now_mono = time.monotonic()
    if (
        post_action == "delete"
        and subject_filter
        and (_LAST_STALE_PURGE_MONO == 0.0 or (now_mono - _LAST_STALE_PURGE_MONO) >= _STALE_PURGE_INTERVAL_SECONDS)
    ):
        _LAST_STALE_PURGE_MONO = now_mono
        try:
            await loop.run_in_executor(
                None,
                _purge_stale_ingesta_emails_sync,
                host,
                port,
                user,
                password,
                folder,
                subject_filter,
            )
        except Exception as e:
            print(f"[ETL-IMAP] Advertencia ejecutando limpieza periódica: {e}")

    try:
        messages = await loop.run_in_executor(
            None,
            _fetch_unread_messages_sync,
            host,
            port,
            user,
            password,
            folder,
            allowed_senders,
            subject_filter,
            max_bytes,
        )
    except Exception as e:
        print(f"[ETL-IMAP] Error conectando al servidor IMAP ({host}:{port}): {e}")
        stats["errores"] += 1
        return stats

    if not messages:
        return stats

    def _filename_priority(fname: str) -> int:
        low = (fname or "").lower()
        if "transpor" in low or "asignado" in low:
            return 0
        if (
            "consolidado" in low
            or "contrastac" in low
            or "tablas_hermanas" in low
            or "tablas hermanas" in low
            or "estado_actual" in low
            or "estado actual" in low
            or "bitacora" in low
        ):
            return 1
        return 2

    # Procesar primero correos de TMS / Fichero de contrastación antes que Zonas en la misma ronda
    messages_sorted = sorted(
        messages,
        key=lambda m: min((_filename_priority(att[0]) for att in m.get("attachments", [])), default=2),
    )

    uids_to_finalize: List[Tuple[str, str]] = []
    for item in messages_sorted:
        stats["emails_leidos"] += 1
        uid = item["uid"]
        sender = item["sender"]
        subject = item["subject"]
        attachments: List[Tuple[str, bytes]] = item["attachments"]

        attachments_sorted = sorted(attachments, key=lambda att: _filename_priority(att[0]))
        all_ok_or_permanent = True

        for fname, fbytes in attachments_sorted:
            fhash = hashlib.sha256(fbytes).hexdigest()
            if fhash in _PROCESSED_HASHES:
                print(f"[ETL-IMAP] Adjunto '{fname}' (UID {uid}) sin cambios respecto a la última ingesta. Omitido.")
                stats["duplicados_omitidos"] += 1
                continue

            ok, is_permanent, detail = await _upload_attachment_to_backend(
                filename=fname,
                file_bytes=fbytes,
                fastapi_url=fastapi_url,
                api_key=api_key,
            )
            if ok:
                _remember_hash(fhash)
                stats["archivos_ingestados"] += 1
                print(f"[ETL-IMAP] OK '{fname}' (de '{sender}' · asunto '{subject}'): {detail}")
            else:
                stats["errores"] += 1
                print(f"[ETL-IMAP] Error procesando '{fname}' (UID {uid}): {detail}")
                if not is_permanent:
                    all_ok_or_permanent = False

        if all_ok_or_permanent:
            uids_to_finalize.append((uid, post_action))

    if uids_to_finalize:
        try:
            await loop.run_in_executor(
                None,
                _finalize_messages_sync,
                host,
                port,
                user,
                password,
                folder,
                uids_to_finalize,
                subject_filter,
            )
        except Exception as e:
            print(f"[ETL-IMAP] Advertencia finalizando/limpiando correos procesados: {e}")

    return stats
