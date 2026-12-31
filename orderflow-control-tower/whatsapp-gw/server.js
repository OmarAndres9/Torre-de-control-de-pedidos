// ==============================================================================
// WHATSAPP GATEWAY (BAILEYS MULTI-DEVICE & FASTAPI INTEGRATION)
// Microservicio local para sincronización bidireccional, escaneo QR y mensajería
// ==============================================================================

import express from 'express';
import axios from 'axios';
import QRCode from 'qrcode';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import WebSocket from 'ws';
if (!globalThis.WebSocket) {
    globalThis.WebSocket = WebSocket;
}
import { createClient } from '@supabase/supabase-js';
import { IncomingRetryQueue } from './incomingRetryQueue.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── 1. Carga de Variables de Entorno (.env en la raíz) ───────────────────────
const ROOT_ENV_PATH = path.resolve(__dirname, '../.env');
if (fs.existsSync(ROOT_ENV_PATH)) {
    dotenv.config({ path: ROOT_ENV_PATH });
} else {
    dotenv.config();
}

const app = express();
app.disable('x-powered-by');

function maskPhoneForLog(raw) {
    const s = String(raw || '').trim();
    if (!s) return '***';
    if (s.toLowerCase().endsWith('@g.us')) {
        const base = s.slice(0, -5);
        return `***${base.slice(-4)}@g.us`;
    }
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 4) return `***${digits.slice(-4)}`;
    return '***';
}

// Rate limiter ligero en memoria por IP para /api/whatsapp/*
const gwRateBuckets = new Map();
const GW_RATE_WINDOW_MS = 60_000;
function gwRateLimiter(req, res, next) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
        .split(',')[0]
        .trim();
    const isSensitive = req.path === '/logout' || req.path === '/restart';
    const isTrustedInternal = safeCompareKey(req.headers['x-internal-api-key'], INTERNAL_API_KEY);
    if (!isSensitive && isTrustedInternal) return next();

    const maxReq = isSensitive ? 10 : 180;
    const bucketKey = `${ip}:${isSensitive ? 'sensitive' : 'general'}`;
    const now = Date.now();
    let entry = gwRateBuckets.get(bucketKey);
    if (!entry || now - entry.windowStart >= GW_RATE_WINDOW_MS) {
        entry = { count: 0, windowStart: now };
        gwRateBuckets.set(bucketKey, entry);
        if (gwRateBuckets.size > 2000) {
            for (const [k, v] of gwRateBuckets.entries()) {
                if (now - v.windowStart >= GW_RATE_WINDOW_MS) gwRateBuckets.delete(k);
            }
        }
    }
    entry.count += 1;
    if (entry.count > maxReq) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ error: 'Demasiadas solicitudes al Gateway. Intenta de nuevo en 1 minuto.' });
    }
    next();
}

// CORS restringido a orígenes autorizados (nunca reflejar cualquier Origin con credentials)
const BASE_ALLOWED_ORIGINS = [
    'http://localhost:3000',
    'http://localhost:5173',
    'http://localhost:8000',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:8000',
];
const extraOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
const ALLOWED_ORIGINS_SET = new Set([...BASE_ALLOWED_ORIGINS, ...extraOrigins]);
const LAN_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2[0-9]|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

function isAllowedOrigin(origin) {
    if (!origin) return false;
    const clean = String(origin).replace(/\/$/, '');
    return ALLOWED_ORIGINS_SET.has(clean) || LAN_ORIGIN_REGEX.test(clean);
}

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Internal-API-Key, Access-Control-Request-Private-Network');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }

    if (req.method === 'OPTIONS') {
        return res.sendStatus(origin && !isAllowedOrigin(origin) ? 403 : 204);
    }
    next();
});

app.use('/api/whatsapp', gwRateLimiter);

app.use(express.json({ limit: '10mb' }));

const PORT = process.env.PORT || process.env.WHATSAPP_GW_PORT || 8080;
function normalizeServiceUrl(rawUrl, fallback) {
    let u = String(rawUrl || '').trim();
    if (!u) return fallback;
    if (!/^https?:\/\//i.test(u)) {
        if (u.startsWith('localhost') || u.startsWith('127.0.0.1') || u.startsWith('backend') || u.startsWith('whatsapp-gw')) {
            u = `http://${u}`;
        } else {
            u = `https://${u}`;
        }
    }
    return u.replace(/\/$/, '');
}
const BACKEND_URL = normalizeServiceUrl(process.env.BACKEND_URL, 'http://127.0.0.1:8000');
const FASTAPI_URL = normalizeServiceUrl(process.env.FASTAPI_URL, BACKEND_URL);
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || '';

function safeCompareKey(provided, expected) {
    if (!provided || !expected) return false;
    const a = Buffer.from(String(provided).trim());
    const b = Buffer.from(String(expected).trim());
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// Cliente de Supabase para subida directa de archivos (Albaranes/POD)
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
let supabase = null;
if (SUPABASE_URL && SUPABASE_KEY) {
    supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
    console.log('[GW] Cliente de Supabase Storage inicializado correctamente.');
} else {
    console.warn('[GW] Variables SUPABASE_URL / SUPABASE_KEY no detectadas en .env');
}

// Manejadores globales para prevenir que excepciones internas de Baileys cierren el proceso
process.on('uncaughtException', (err) => {
    console.error('[GW] Excepción no capturada (prevenida caída):', err?.stack || err?.message || err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[GW] Rechazo no capturado (prevenida caída):', reason?.stack || reason?.message || reason);
});

// Carpeta de sesión y tmp resueltas respecto a __dirname (independiente de cwd)
const authFolder = path.resolve(__dirname, './auth_info_baileys');
const tmpFolder = path.resolve(__dirname, './tmp');
if (!fs.existsSync(authFolder)) fs.mkdirSync(authFolder, { recursive: true });

// Cola persistente en disco para mensajes entrantes que sigan en HTTP 202 tras reintentos rápidos
const incomingRetryQueuePath = process.env.INCOMING_RETRY_QUEUE_PATH
    ? path.resolve(process.env.INCOMING_RETRY_QUEUE_PATH)
    : path.join(authFolder, '_incoming_retry_queue.json');
const incomingRetryQueue = new IncomingRetryQueue(incomingRetryQueuePath);
if (incomingRetryQueue.size() > 0) {
    console.log(`[GW-RETRY-QUEUE] Restaurados ${incomingRetryQueue.size()} mensajes entrantes pendientes desde disco.`);
}

function cleanupOldTmpFiles(maxAgeMs = 24 * 60 * 60 * 1000) {
    try {
        if (!fs.existsSync(tmpFolder)) return;
        const now = Date.now();
        for (const f of fs.readdirSync(tmpFolder)) {
            const full = path.join(tmpFolder, f);
            try {
                const st = fs.statSync(full);
                if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
                    fs.unlinkSync(full);
                }
            } catch (_) {}
        }
    } catch (_) {}
}

// Helper para leer el teléfono guardado en la sesión de disco
function getSavedPhone() {
    try {
        const credsFile = path.join(authFolder, 'creds.json');
        if (fs.existsSync(credsFile)) {
            const data = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
            if (data?.me?.id) {
                return data.me.id.split(':')[0].split('@')[0];
            }
        }
    } catch (_) {}
    return null;
}

let sock = null;
let currentQr = null;
let currentQrDataUrl = null;
let lastDisconnectInfo = null;
let cachedWaVersion = null;
let connectionStatus = fs.existsSync(path.join(authFolder, 'creds.json')) ? 'connecting' : 'disconnected';
let connectedPhone = getSavedPhone();
let reconnectAttempts = 0;
let reconnectTimer = null;
let isStarting = false;
let isRestartingQr = false;
let lastWsActivityAt = Date.now();
let consecutiveHealthFailures = 0;
const MAX_RECONNECT_DELAY_MS = 60000;

function clearAuthFolderSafe() {
    try {
        if (fs.existsSync(authFolder)) {
            const queueBaseName = path.basename(incomingRetryQueuePath);
            for (const entry of fs.readdirSync(authFolder)) {
                if (entry === queueBaseName || entry === `${queueBaseName}.tmp`) continue;
                fs.rmSync(path.join(authFolder, entry), { recursive: true, force: true });
            }
        } else {
            fs.mkdirSync(authFolder, { recursive: true });
        }
        console.log('[GW] Carpeta auth_info_baileys reiniciada para generar QR limpio (cola persistente preservada).');
    } catch (e) {
        console.error('[GW] Error limpiando auth_info_baileys:', e.message);
    }
}

function getBackendCandidates() {
    const candidates = [FASTAPI_URL];
    if (BACKEND_URL && BACKEND_URL !== FASTAPI_URL) {
        candidates.push(BACKEND_URL);
    }
    return candidates;
}

async function saveIncomingSupabaseFallbackPayload(payload) {
    if (!supabase || !payload) return false;
    try {
        const from = payload.telefono;
        const text = payload.texto;
        const albaranUrl = payload.albaran_url || null;
        const msgCreatedIso = payload.creado_en || null;
        console.log(`[GW] Guardando mensaje de ${maskPhoneForLog(from)} directamente en Supabase (fallback DB)...`);
        const cleanPhone = normalizePhoneGateway(from);
        const baseText = String(text || '').trim();
        const fallbackText = albaranUrl
            ? (baseText && !baseText.includes(albaranUrl)
                ? `${baseText}\n${albaranUrl}`
                : (baseText || `📸 Albarán recibido (fallback pendiente de revisión)\n${albaranUrl}`))
            : baseText;
        const { error: insertErr } = await supabase
            .from('mensajes_chat')
            .insert({
                pedido_id: null,
                telefono: cleanPhone,
                direccion: 'entrada',
                texto: fallbackText,
                ...(msgCreatedIso ? { creado_en: msgCreatedIso } : {}),
            });
        if (insertErr) {
            console.error('[GW] Error insertando fallback en Supabase mensajes_chat:', insertErr.message);
            return false;
        }
        console.log(`[GW] Mensaje entrante registrado en Supabase fallback para ${maskPhoneForLog(cleanPhone)} (albaran=${Boolean(albaranUrl)}).`);
        return true;
    } catch (dbErr) {
        console.error('[GW] Excepción en fallback Supabase mensajes_chat:', dbErr.message);
        return false;
    }
}

async function deliverIncomingPayloadToBackends(incomingPayload, maxAttemptsPerCandidate = 2) {
    const backendCandidates = getBackendCandidates();
    const messageId = incomingPayload?.message_id || 'sin-id';
    let delivered = false;
    let inFlight = false;
    let lastStatus = 0;

    for (const candidateUrl of backendCandidates) {
        if (delivered) break;
        for (let attempt = 1; attempt <= maxAttemptsPerCandidate; attempt++) {
            try {
                const resp = await axios.post(`${candidateUrl}/api/chat/incoming`, incomingPayload, {
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Internal-API-Key': INTERNAL_API_KEY
                    },
                    timeout: 8000
                });
                lastStatus = resp.status;
                if (resp.status === 200) {
                    delivered = true;
                    console.log(`[GW] Mensaje entrante entregado a ${candidateUrl} (HTTP 200, intento ${attempt})`);
                    break;
                }
                if (resp.status === 202) {
                    // 202 = otro request lo está procesando; NO se da por entregado todavía
                    inFlight = true;
                    console.log(`[GW] Mensaje ${messageId} en vuelo en ${candidateUrl} (HTTP 202); se programará reintento diferido.`);
                    break;
                }
            } catch (error) {
                const status = error?.response?.status || 0;
                lastStatus = status;
                console.error(`[GW] Error enviando a ${candidateUrl} (intento ${attempt}/${maxAttemptsPerCandidate}, HTTP ${status || 'RED'}):`, error.message);
                if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
                    break;
                }
                if (attempt < maxAttemptsPerCandidate) {
                    await new Promise(r => setTimeout(r, 1500));
                }
            }
        }
    }
    return { delivered, inFlight, status: lastStatus };
}

async function drainIncomingRetryQueue() {
    if (incomingRetryQueue.size() === 0) return;
    const summary = await incomingRetryQueue.processDue(
        (payload) => deliverIncomingPayloadToBackends(payload, 1),
        (payload) => saveIncomingSupabaseFallbackPayload(payload)
    );
    if (summary.processed > 0) {
        console.log(
            `[GW-RETRY-QUEUE] Ciclo completado: procesados=${summary.processed}, entregados=${summary.delivered}, en_vuelo_202=${summary.stillInFlight}, fallidos=${summary.failed}, pendientes=${summary.remaining}`
        );
    }
}

async function restartWhatsAppForFreshQr(forceCleanAuth = true) {
    if (isRestartingQr) {
        console.log('[GW] Reinicio de QR ya en curso; omitiendo llamada duplicada.');
        return;
    }
    isRestartingQr = true;
    try {
        console.log(`[GW] Reiniciando sesión WhatsApp (forceCleanAuth=${forceCleanAuth})...`);
        const wasConnected = connectionStatus === 'connected';
        isStarting = false;
        closeSocketCleanly();
        connectionStatus = 'connecting';
        currentQr = null;
        currentQrDataUrl = null;
        lastDisconnectInfo = null;
        reconnectAttempts = 0;
        if (forceCleanAuth || !wasConnected) {
            connectedPhone = null;
            clearAuthFolderSafe();
        }
        await syncStateToSupabase();
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
            isRestartingQr = false;
            startWhatsApp();
        }, 400);
    } catch (err) {
        isRestartingQr = false;
        throw err;
    }
}

// ─── Sincronización de Estado y QR en Supabase ──────────────────────────────
async function syncStateToSupabase() {
    if (!supabase) return;
    try {
        let qrImage = currentQrDataUrl;
        if (!qrImage && currentQr) {
            try {
                qrImage = await QRCode.toDataURL(currentQr);
                currentQrDataUrl = qrImage;
            } catch (_) {}
        }
        const { error } = await supabase
            .from('whatsapp_gateway_state')
            .upsert({
                id: 'default',
                status: connectionStatus,
                phone: connectedPhone || getSavedPhone(),
                qr: qrImage,
                reconnect_attempts: reconnectAttempts,
                updated_at: new Date().toISOString()
            });
        if (error) {
            console.error('[GW] Error al sincronizar estado con Supabase:', error.message);
        } else {
            console.log(`[GW] Estado sincronizado con Supabase: status=${connectionStatus} phone=${connectedPhone || getSavedPhone()}`);
        }
    } catch (err) {
        console.error('[GW] Excepción sincronizando con Supabase:', err.message);
    }
}

// ─── 2. Mapa LID → Teléfono con persistencia atómica en disco ─────────────────
const LID_MAP_FILE = path.resolve(__dirname, './lid_map.json');
const lidMap = new Map();

function loadLidMap() {
    if (fs.existsSync(LID_MAP_FILE)) {
        try {
            const data = JSON.parse(fs.readFileSync(LID_MAP_FILE, 'utf8'));
            let migrated = false;
            for (const [k, v] of Object.entries(data)) {
                const cleanLid = String(k).split('@')[0].replace(/\D/g, '');
                const normPhone = normalizePhoneGateway(v);
                if (cleanLid && normPhone && cleanLid !== normPhone) {
                    lidMap.set(cleanLid, normPhone);
                    if (normPhone !== v) migrated = true;
                } else {
                    migrated = true;
                }
            }
            if (migrated) saveLidMap();
            console.log(`[LID Map] Cargados ${lidMap.size} mapeos normalizados desde disco.`);
        } catch (e) {
            console.error('[LID Map] Error cargando lid_map.json:', e.message);
        }
    }
}

let saveLidMapTimer = null;
let cloudSyncLidTimer = null;

function syncLidMapToSupabaseDebounced() {
    if (!supabase || cloudSyncLidTimer) return;
    cloudSyncLidTimer = setTimeout(async () => {
        cloudSyncLidTimer = null;
        try {
            const entries = Array.from(lidMap.entries()).slice(-800);
            const obj = Object.fromEntries(entries);
            await supabase
                .from('whatsapp_gateway_state')
                .upsert({
                    id: 'lid_map_backup',
                    status: 'synced',
                    phone: String(entries.length),
                    qr: JSON.stringify(obj),
                    reconnect_attempts: 0,
                    updated_at: new Date().toISOString(),
                });
        } catch (e) {
            console.warn('[LID Map] Advertencia respaldando LIDs en Supabase:', e.message);
        }
    }, 5000);
}

async function restoreLidMapFromSupabase() {
    if (!supabase) return;
    try {
        const { data, error } = await supabase
            .from('whatsapp_gateway_state')
            .select('qr')
            .eq('id', 'lid_map_backup')
            .maybeSingle();
        if (error || !data?.qr) return;
        const parsed = JSON.parse(data.qr);
        if (!parsed || typeof parsed !== 'object') return;
        let restored = 0;
        for (const [k, v] of Object.entries(parsed)) {
            const cleanLid = String(k).split('@')[0].replace(/\D/g, '');
            const normPhone = normalizePhoneGateway(v);
            if (cleanLid && normPhone && cleanLid !== normPhone && !lidMap.has(cleanLid)) {
                lidMap.set(cleanLid, normPhone);
                restored++;
            }
        }
        if (restored > 0) {
            saveLidMap();
            console.log(`[LID Map] Restaurados ${restored} mapeos LID desde respaldo en Supabase (total: ${lidMap.size}).`);
        }
    } catch (e) {
        console.warn('[LID Map] No se pudo restaurar respaldo LID desde Supabase:', e.message);
    }
}

function saveLidMap() {
    if (saveLidMapTimer) return;
    saveLidMapTimer = setTimeout(() => {
        saveLidMapTimer = null;
        try {
            const obj = {};
            lidMap.forEach((v, k) => { obj[k] = v; });
            const tmpPath = `${LID_MAP_FILE}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
            fs.renameSync(tmpPath, LID_MAP_FILE);
            syncLidMapToSupabaseDebounced();
        } catch (e) {
            console.error('[LID Map] Error guardando lid_map.json atómicamente:', e.message);
        }
    }, 1000);
}

function registerLid(lid, phone) {
    if (!lid || !phone) return;
    const rawLidStr = String(lid).trim();
    // Si trae dominio JID y NO es @lid (ej. @s.whatsapp.net o @g.us), NO contaminar lid_map.json
    if (rawLidStr.includes('@') && !rawLidStr.toLowerCase().endsWith('@lid')) return;
    const cleanLid = rawLidStr.split('@')[0].split(':')[0].replace(/\D/g, '');
    const candidates = buildPhoneCandidates(phone);
    const cleanPhone = candidates.length > 0 ? candidates[0] : String(phone).replace(/[+ \-()]/g, '');
    if (cleanLid && cleanPhone && cleanLid !== cleanPhone && lidMap.get(cleanLid) !== cleanPhone) {
        lidMap.set(cleanLid, cleanPhone);
        console.log(`[LID Map] Registrado: LID ${cleanLid} -> Tel ${cleanPhone}`);
        saveLidMap();
    }
}

function normalizePhoneGateway(rawPhone) {
    const candidates = buildPhoneCandidates(rawPhone);
    return candidates.length > 0 ? candidates[0] : String(rawPhone || '').replace(/[+ \-()]/g, '');
}

// Carga desde disco al arrancar
loadLidMap();
const sentFromAppIds = new Set();
const syncedOutgoingIds = new Map(); // msgId -> timestampMs (evita duplicados en reconexiones/reintentos de WhatsApp)
const recentSentMessages = new Map();
const resolvedJidCache = new Map(); // cleanPhone -> { jid, ts } (TTL 30 min para evitar onWhatsApp repetido)

function findLidJidInMap(cleanPhone) {
    const target = normalizePhoneGateway(cleanPhone);
    if (!target) return null;
    for (const [lid, mappedPhone] of lidMap.entries()) {
        if (normalizePhoneGateway(mappedPhone) === target) {
            return `${lid}@lid`;
        }
    }
    return null;
}

async function resolveLidJidForPhone(cleanPhone) {
    const fromMap = findLidJidInMap(cleanPhone);
    if (fromMap) return fromMap;
    if (!sock) return null;
    try {
        const resList = await sock.onWhatsApp(cleanPhone);
        const found = Array.isArray(resList) ? resList[0] : resList;
        if (found?.lid) {
            registerLid(found.lid, cleanPhone);
            const cleanLid = String(found.lid).split('@')[0].split(':')[0].replace(/\D/g, '');
            if (cleanLid) return `${cleanLid}@lid`;
        }
        if (found?.jid && String(found.jid).endsWith('@lid')) {
            registerLid(found.jid, cleanPhone);
            return String(found.jid);
        }
    } catch (err) {
        console.warn(`[LID Map] No se pudo consultar LID en onWhatsApp para ${cleanPhone}:`, err.message);
    }
    return null;
}

function markSyncedOutgoingId(msgId) {
    if (!msgId) return;
    syncedOutgoingIds.set(msgId, Date.now());
    if (syncedOutgoingIds.size > 4000) {
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        for (const [k, ts] of syncedOutgoingIds.entries()) {
            if (ts < cutoff) syncedOutgoingIds.delete(k);
        }
    }
}

// ─── 2b. Mapa de Nombres de Grupos y Contactos (persistencia en disco) ───────
const CHAT_NAMES_FILE = path.resolve(__dirname, './chat_names_map.json');
const chatNamesMap = new Map();

function loadChatNamesMap() {
    if (fs.existsSync(CHAT_NAMES_FILE)) {
        try {
            const data = JSON.parse(fs.readFileSync(CHAT_NAMES_FILE, 'utf8'));
            for (const [k, v] of Object.entries(data)) {
                if (k && v) chatNamesMap.set(k, String(v));
            }
            console.log(`[ChatNames] Cargados ${chatNamesMap.size} nombres de grupos/contactos.`);
        } catch (e) {
            console.error('[ChatNames] Error leyendo chat_names_map.json:', e.message);
        }
    }
}

let saveChatNamesTimer = null;
function saveChatNamesMapDebounced() {
    if (saveChatNamesTimer) return;
    saveChatNamesTimer = setTimeout(() => {
        saveChatNamesTimer = null;
        try {
            const obj = {};
            chatNamesMap.forEach((v, k) => { obj[k] = v; });
            const tmpPath = `${CHAT_NAMES_FILE}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
            fs.renameSync(tmpPath, CHAT_NAMES_FILE);
        } catch (e) {
            console.error('[ChatNames] Error guardando chat_names_map.json:', e.message);
        }
    }, 1500);
}

function registerChatName(key, name) {
    if (!key || !name) return;
    const cleanKey = String(key).trim().toLowerCase();
    const cleanName = String(name).trim();
    if (!cleanKey || !cleanName) return;
    if (chatNamesMap.get(cleanKey) !== cleanName) {
        chatNamesMap.set(cleanKey, cleanName);
        saveChatNamesMapDebounced();
    }
}

loadChatNamesMap();

function unwrapMessageContent(rawMsg) {
    let curr = rawMsg;
    for (let depth = 0; depth < 4 && curr && typeof curr === 'object'; depth++) {
        if (curr.ephemeralMessage?.message) curr = curr.ephemeralMessage.message;
        else if (curr.viewOnceMessage?.message) curr = curr.viewOnceMessage.message;
        else if (curr.viewOnceMessageV2?.message) curr = curr.viewOnceMessageV2.message;
        else if (curr.viewOnceMessageV2Extension?.message) curr = curr.viewOnceMessageV2Extension.message;
        else if (curr.documentWithCaptionMessage?.message) curr = curr.documentWithCaptionMessage.message;
        else break;
    }
    return curr;
}

function isIgnorableSystemOrReaction(unwrapped) {
    if (!unwrapped || typeof unwrapped !== 'object') return true;
    if (
        unwrapped.protocolMessage ||
        unwrapped.reactionMessage ||
        unwrapped.senderKeyDistributionMessage ||
        unwrapped.pollUpdateMessage ||
        unwrapped.keepInChatMessage ||
        unwrapped.pinInChatMessage
    ) {
        return true;
    }
    return false;
}

function formatLocationMessageText(locObj, isLive = false) {
    if (!locObj || typeof locObj !== 'object') return '📍 [Ubicación compartida]';
    const lat = Number(locObj.degreesLatitude);
    const lng = Number(locObj.degreesLongitude);
    const name = String(locObj.name || locObj.caption || '').trim();
    const address = String(locObj.address || '').trim();
    const labelParts = [name, address].filter(Boolean);
    const labelStr = labelParts.length > 0 ? ` (${labelParts.join(' · ')})` : '';
    const prefix = isLive ? '📍 Ubicación en tiempo real' : '📍 Ubicación compartida';
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
        return `${prefix}${labelStr}\nhttps://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
    }
    return `${prefix}${labelStr}`;
}

function extractMessageTextSafe(msg) {
    const unwrapped = unwrapMessageContent(msg?.message);
    if (!unwrapped || isIgnorableSystemOrReaction(unwrapped)) return '';
    if (unwrapped.conversation) return unwrapped.conversation;
    if (unwrapped.extendedTextMessage?.text) return unwrapped.extendedTextMessage.text;
    if (unwrapped.imageMessage) return unwrapped.imageMessage.caption || '📷 [Imagen]';
    if (unwrapped.videoMessage) return unwrapped.videoMessage.caption || '🎥 [Video]';
    if (unwrapped.documentMessage) return `📄 [Documento: ${unwrapped.documentMessage.fileName || 'Archivo'}]`;
    if (unwrapped.audioMessage) return '🎙️ [Nota de voz / Audio]';
    if (unwrapped.locationMessage) return formatLocationMessageText(unwrapped.locationMessage, false);
    if (unwrapped.liveLocationMessage) return formatLocationMessageText(unwrapped.liveLocationMessage, true);
    if (unwrapped.contactMessage) return `👤 [Contacto: ${unwrapped.contactMessage.displayName || 'Tarjeta'}]`;
    return '';
}

const MAX_INCOMING_MEDIA_BYTES = 15 * 1024 * 1024; // 15 MB

function sanitizeFileSegment(str, fallback = 'archivo') {
    const clean = String(str || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64);
    return clean || fallback;
}

const SAFE_MEDIA_EXT_TO_MIME = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.ogg': 'audio/ogg',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
    '.csv': 'text/csv',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

function guessMediaExtension(mimetype = '', originalName = '', kind = 'document') {
    const extFromName = path.extname(String(originalName || '')).toLowerCase().replace(/[^a-z0-9.]/g, '');
    if (extFromName && Object.prototype.hasOwnProperty.call(SAFE_MEDIA_EXT_TO_MIME, extFromName)) {
        return extFromName;
    }
    const m = String(mimetype || '').toLowerCase();
    if (m.includes('png')) return '.png';
    if (m.includes('webp')) return '.webp';
    if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
    if (m.includes('pdf')) return '.pdf';
    if (m.includes('ogg') || m.includes('opus')) return '.ogg';
    if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
    if (m.includes('mp4') || m.includes('m4a')) return kind === 'audio' ? '.m4a' : '.mp4';
    if (m.includes('wav')) return '.wav';
    if (m.includes('spreadsheet') || m.includes('excel')) return '.xlsx';
    if (m.includes('wordprocessing') || m.includes('msword')) return '.docx';
    if (kind === 'image') return '.jpg';
    if (kind === 'audio') return '.ogg';
    return '.pdf';
}

async function downloadAndUploadWhatsAppMedia(msg, ownerKey, options = {}) {
    const unwrapped = unwrapMessageContent(msg?.message);
    if (!unwrapped) return null;

    let kind = null;
    let mediaObj = null;
    let defaultMime = 'application/octet-stream';
    if (unwrapped.imageMessage) {
        kind = 'image';
        mediaObj = unwrapped.imageMessage;
        defaultMime = 'image/jpeg';
    } else if (unwrapped.documentMessage) {
        kind = 'document';
        mediaObj = unwrapped.documentMessage;
        defaultMime = 'application/pdf';
    } else if (unwrapped.audioMessage) {
        kind = 'audio';
        mediaObj = unwrapped.audioMessage;
        defaultMime = 'audio/ogg';
    } else {
        return null;
    }

    const declaredSize = Number(mediaObj?.fileLength?.low ?? mediaObj?.fileLength ?? 0);
    if (declaredSize > MAX_INCOMING_MEDIA_BYTES) {
        console.warn(`[GW-MEDIA] Archivo omitido por tamaño excesivo (${declaredSize} bytes > 15MB).`);
        return null;
    }

    const rawMime = String(mediaObj?.mimetype || defaultMime).split(';')[0].trim().toLowerCase() || defaultMime;
    const originalName = mediaObj?.fileName || '';
    const ext = guessMediaExtension(rawMime, originalName, kind);
    const safeMime = SAFE_MEDIA_EXT_TO_MIME[ext] || 'application/octet-stream';
    const mediaMime = safeMime;
    const msgId = sanitizeFileSegment(msg?.key?.id || 'msg', 'msg');
    const safeOwner = sanitizeFileSegment(ownerKey || 'general', 'general');
    const isDirectAlbaranImage = Boolean(options.isDirectAlbaranImage && kind === 'image');

    const storagePath = isDirectAlbaranImage
        ? `albaran_${safeOwner}_${msgId}_${Date.now()}${ext}`
        : `chat_media/${safeOwner}/${kind}_${msgId}_${Date.now()}${ext}`;

    try {
        console.log(`[GW-MEDIA] Descargando ${kind} (${mediaMime}) de ${maskPhoneForLog(ownerKey)}...`);
        const buffer = await downloadMediaMessage(msg, 'buffer', {});
        if (!buffer || buffer.length === 0) return null;
        if (buffer.length > MAX_INCOMING_MEDIA_BYTES) {
            console.warn(`[GW-MEDIA] Buffer descargado supera 15MB (${buffer.length} bytes), omitiendo subida.`);
            return null;
        }

        let publicUrl = null;
        if (supabase) {
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    const { error } = await supabase.storage
                        .from('albaranes')
                        .upload(storagePath, buffer, {
                            contentType: mediaMime,
                            upsert: true
                        });
                    if (error) throw error;
                    publicUrl = `/api/pedidos/albaranes/${storagePath}`;
                    console.log(`[GW-MEDIA] Subido a bucket privado (${kind}, ${buffer.length} bytes, ruta: ${storagePath})`);
                    break;
                } catch (uploadErr) {
                    console.warn(`[GW-MEDIA] Error subiendo ${kind} (intento ${attempt}/3):`, uploadErr.message);
                    if (attempt < 3) await new Promise(r => setTimeout(r, attempt * 1000));
                }
            }
        }

        if (!publicUrl && isDirectAlbaranImage) {
            try {
                if (!fs.existsSync(tmpFolder)) fs.mkdirSync(tmpFolder, { recursive: true });
                const localPath = path.join(tmpFolder, path.basename(storagePath));
                fs.writeFileSync(localPath, buffer);
                console.warn(`[GW-MEDIA] Respaldo temporal en disco: ${localPath}`);
            } catch (localErr) {
                console.error('[GW-MEDIA] Error guardando respaldo temporal en ./tmp:', localErr.message);
            }
        }

        return {
            kind,
            publicUrl,
            mimetype: mediaMime,
            fileName: originalName || path.basename(storagePath),
        };
    } catch (mediaErr) {
        console.error(`[GW-MEDIA] Error descargando ${kind} de WhatsApp:`, mediaErr.message);
        return null;
    }
}

function extractTimestampMs(rawTs) {
    if (!rawTs) return 0;
    let num = rawTs;
    if (typeof rawTs === 'object' && rawTs !== null) {
        if (typeof rawTs.toNumber === 'function') num = rawTs.toNumber();
        else if (rawTs.low !== undefined) num = Number(rawTs.low);
    }
    num = Number(num);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return num > 1e12 ? num : num * 1000;
}

function normalizeMessageTimestampIso(rawTs) {
    const ms = extractTimestampMs(rawTs);
    if (!ms) return new Date().toISOString();
    return new Date(ms).toISOString();
}

function resolveChatKeyForHistory(rawJid) {
    if (!rawJid || rawJid === 'status@broadcast' || rawJid.endsWith('@broadcast') || rawJid.endsWith('@newsletter')) {
        return null;
    }
    if (rawJid.toLowerCase().endsWith('@g.us')) {
        return { key: rawJid.toLowerCase(), isGroup: true };
    }
    const rawId = rawJid.split('@')[0].split(':')[0];
    if (rawJid.toLowerCase().endsWith('@lid')) {
        const mapped = lidMap.get(rawId.replace(/\D/g, ''));
        if (mapped) return { key: normalizePhoneGateway(mapped), isGroup: false };
        return { key: rawId, isGroup: false };
    }
    return { key: normalizePhoneGateway(rawId), isGroup: false };
}

function harvestGroupParticipantLids(groupMeta) {
    if (!Array.isArray(groupMeta?.participants)) return;
    for (const p of groupMeta.participants) {
        if (!p || typeof p !== 'object') continue;
        const lidCandidate = (p.lid && String(p.lid).toLowerCase().endsWith('@lid'))
            ? p.lid
            : (p.id && String(p.id).toLowerCase().endsWith('@lid') ? p.id : null);
        const pnCandidate = p.phoneNumber || p.pn || (p.id && !String(p.id).toLowerCase().endsWith('@lid') ? p.id : null);
        if (lidCandidate && pnCandidate) {
            registerLid(lidCandidate, String(pnCandidate).split('@')[0].split(':')[0]);
        }
    }
}

function resolveGroupSenderLabel(msg, resolvedPnOverride = null) {
    const partRaw = String(msg?.key?.participant || msg?.participant || '').trim();
    const partPnRaw = String(
        resolvedPnOverride ||
        msg?.key?.participantPn ||
        msg?.participantPn ||
        msg?.key?.senderPn ||
        msg?.sender_pn ||
        ''
    ).trim();

    let cleanPhone = '';
    if (partPnRaw) {
        const pnDigits = partPnRaw.split('@')[0].split(':')[0];
        cleanPhone = normalizePhoneGateway(pnDigits);
        if (partRaw && partRaw.toLowerCase().endsWith('@lid') && cleanPhone) {
            registerLid(partRaw, cleanPhone);
        }
    }

    const partKey = cleanPhone || resolveChatKeyForHistory(partRaw)?.key || partRaw.split('@')[0].split(':')[0];
    const pushName = String(msg?.pushName || '').trim();
    const validPushName = pushName && pushName !== '.' && !/^\d{10,}$/.test(pushName) ? pushName : '';

    if (validPushName && partKey) {
        if (!chatNamesMap.has(String(partKey).toLowerCase())) {
            registerChatName(partKey, validPushName);
        }
    }

    const storedName = partKey ? chatNamesMap.get(String(partKey).toLowerCase()) : null;
    if (validPushName) return validPushName;
    if (storedName) return storedName;
    if (cleanPhone && /^\d{8,15}$/.test(cleanPhone)) return `+${cleanPhone}`;
    if (partKey && /^\d{8,13}$/.test(partKey)) return `+${partKey}`;
    return 'Miembro';
}

function formatGroupSenderPrefix(senderLabel, text) {
    const cleanText = String(text || '');
    if (!cleanText) return cleanText;
    // Evitar doble prefijo si ya viene formateado
    if (/^\[[^\]]{1,48}\]:\s*/.test(cleanText)) return cleanText;
    const label = String(senderLabel || 'Miembro').replace(/[\[\]\r\n]/g, '').trim().slice(0, 40) || 'Miembro';
    return `[${label}]: ${cleanText}`;
}

async function sendHistoryBatchToBackend(items, isLive = false) {
    if (!Array.isArray(items) || items.length === 0) return { imported: 0 };
    const CHUNK_SIZE = 80;
    let totalImported = 0;

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
        const chunk = items.slice(i, i + CHUNK_SIZE);
        let delivered = false;
        let networkUnreachable = true;
        const targets = [FASTAPI_URL];
        if (BACKEND_URL && BACKEND_URL !== FASTAPI_URL) targets.push(BACKEND_URL);

        for (const baseUrl of targets) {
            try {
                const res = await axios.post(
                    `${baseUrl}/api/chat/sync-history-batch`,
                    { items: chunk, is_live: isLive },
                    {
                        headers: {
                            'Content-Type': 'application/json',
                            'X-Internal-API-Key': INTERNAL_API_KEY
                        },
                        timeout: 25000
                    }
                );
                totalImported += Number(res.data?.imported ?? 0);
                delivered = true;
                networkUnreachable = false;
                break;
            } catch (err) {
                // Si el backend respondió o dio timeout tras recibir, NO insertar duplicado ciego en Supabase
                if (err.response || err.code === 'ECONNABORTED') {
                    networkUnreachable = false;
                }
                console.warn(`[GW-HISTORY] Error enviando lote a ${baseUrl}:`, err.message);
            }
        }

        if (!delivered && networkUnreachable && supabase) {
            try {
                const rows = chunk.map(it => ({
                    pedido_id: it.pedido_id || null,
                    telefono: it.telefono,
                    direccion: it.direccion,
                    texto: it.texto,
                    creado_en: it.creado_en || new Date().toISOString()
                }));
                const { error } = await supabase.from('mensajes_chat').insert(rows);
                if (!error) totalImported += rows.length;
            } catch (dbErr) {
                console.error('[GW-HISTORY] Error en fallback Supabase:', dbErr.message);
            }
        }
    }
    return { imported: totalImported };
}

async function fetchAndSyncAllGroups() {
    if (connectionStatus !== 'connected' || !sock) return [];
    try {
        const groups = await sock.groupFetchAllParticipating();
        const groupMetaItems = [];
        for (const [jid, meta] of Object.entries(groups || {})) {
            if (!jid || !jid.endsWith('@g.us')) continue;
            const subject = meta?.subject || jid;
            registerChatName(jid, subject);
            harvestGroupParticipantLids(meta);
            groupMetaItems.push({
                telefono: jid.toLowerCase(),
                es_grupo: true,
                nombre_chat: subject,
                participantes_count: Array.isArray(meta?.participants) ? meta.participants.length : 0
            });
        }
        if (groupMetaItems.length > 0) {
            const targets = [FASTAPI_URL];
            if (BACKEND_URL && BACKEND_URL !== FASTAPI_URL) targets.push(BACKEND_URL);
            for (const baseUrl of targets) {
                try {
                    await axios.post(
                        `${baseUrl}/api/chat/sync-chat-metadata`,
                        { chats: groupMetaItems },
                        { headers: { 'X-Internal-API-Key': INTERNAL_API_KEY }, timeout: 8000 }
                    );
                    break;
                } catch (_) {}
            }
            console.log(`[GW-GROUPS] Sincronizados ${groupMetaItems.length} grupos activos de WhatsApp.`);
        }
        return groupMetaItems;
    } catch (err) {
        console.warn('[GW-GROUPS] No se pudieron consultar grupos:', err.message);
        return [];
    }
}

// ─── Caché acotada de anclas e historial reciente para sincronización bajo demanda ───
const MAX_RECENT_HISTORY_CACHE = 1500;
const MAX_HISTORY_ANCHORS = 400;
const chatHistoryAnchors = new Map(); // chatKey -> { key, timestampMs, updatedAt }
const recentHistoryCache = new Map(); // dedupKey -> normalizedHistoryItem

function normalizeHistoryChatKey(rawPhoneOrJid) {
    const raw = String(rawPhoneOrJid || '').trim();
    if (!raw) return '';
    if (raw.toLowerCase().endsWith('@g.us')) return raw.toLowerCase();
    const cleanDigits = raw.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!cleanDigits) return '';
    return normalizePhoneGateway(cleanDigits);
}

function rememberHistoryAnchor(chatKey, msg) {
    if (!chatKey || !msg?.key?.id || !msg?.key?.remoteJid) return;
    const normKey = normalizeHistoryChatKey(chatKey);
    if (!normKey) return;
    const tsMs = extractTimestampMs(msg.messageTimestamp);
    if (!tsMs) return;
    const existing = chatHistoryAnchors.get(normKey);
    // Conservamos el mensaje más antiguo conocido para poder pedir mensajes anteriores con fetchMessageHistory
    if (!existing || tsMs < existing.timestampMs) {
        chatHistoryAnchors.set(normKey, {
            key: {
                remoteJid: msg.key.remoteJid,
                fromMe: Boolean(msg.key.fromMe),
                id: msg.key.id,
                ...(msg.key.participant ? { participant: msg.key.participant } : {}),
            },
            timestampMs: tsMs,
            updatedAt: Date.now(),
        });
        if (chatHistoryAnchors.size > MAX_HISTORY_ANCHORS) {
            const oldestKey = chatHistoryAnchors.keys().next().value;
            if (oldestKey) chatHistoryAnchors.delete(oldestKey);
        }
    }
}

function rememberHistoryItem(item) {
    if (!item || !item.telefono || !item.texto) return;
    const dedupKey = item.message_id
        ? `id:${item.message_id}`
        : `fb:${item.telefono}|${item.creado_en || ''}|${String(item.texto).slice(0, 60)}`;
    if (recentHistoryCache.has(dedupKey)) return;
    recentHistoryCache.set(dedupKey, item);
    if (recentHistoryCache.size > MAX_RECENT_HISTORY_CACHE) {
        const oldestKey = recentHistoryCache.keys().next().value;
        if (oldestKey) recentHistoryCache.delete(oldestKey);
    }
}

async function syncHistoryOnDemand({ phone = null, count = 50 } = {}) {
    if (connectionStatus !== 'connected' || !sock) {
        throw new Error('WhatsApp no está conectado.');
    }
    const safeCount = Math.max(10, Math.min(Number(count) || 50, 100));
    const targetKey = normalizeHistoryChatKey(phone);

    // 1. Sincronización dirigida a un chat específico
    if (targetKey) {
        const cachedItems = [];
        for (const item of recentHistoryCache.values()) {
            const itemKey = normalizeHistoryChatKey(item.telefono);
            if (
                itemKey === targetKey ||
                (!targetKey.endsWith('@g.us') && !itemKey.endsWith('@g.us') && itemKey.slice(-9) === targetKey.slice(-9))
            ) {
                cachedItems.push(item);
            }
        }

        let importedCached = 0;
        if (cachedItems.length > 0) {
            const resBatch = await sendHistoryBatchToBackend(cachedItems, false);
            importedCached = Number(resBatch?.imported || 0);
        }

        let requestedOlderFromPhone = false;
        let anchor = chatHistoryAnchors.get(targetKey);
        if (!anchor && !targetKey.endsWith('@g.us')) {
            const tail = targetKey.slice(-9);
            for (const [k, v] of chatHistoryAnchors.entries()) {
                if (!k.endsWith('@g.us') && k.slice(-9) === tail) {
                    anchor = v;
                    break;
                }
            }
        }

        if (anchor && typeof sock.fetchMessageHistory === 'function') {
            try {
                await sock.fetchMessageHistory(safeCount, anchor.key, anchor.timestampMs);
                requestedOlderFromPhone = true;
                console.log(`[GW-HISTORY] Solicitados hasta ${safeCount} mensajes anteriores a WhatsApp para ${targetKey}.`);
            } catch (fetchErr) {
                console.warn(`[GW-HISTORY] fetchMessageHistory no disponible/falló para ${targetKey}:`, fetchErr.message);
            }
        }

        const msg = requestedOlderFromPhone
            ? `Historial solicitado a WhatsApp${importedCached > 0 ? ` (+${importedCached} recuperados de caché)` : ''}. Los mensajes antiguos aparecerán en unos segundos.`
            : importedCached > 0
                ? `Se sincronizaron ${importedCached} mensajes del historial de este chat.`
                : 'Chat actualizado. No hay mensajes más antiguos pendientes en WhatsApp para esta sesión.';

        return {
            success: true,
            scope: 'chat',
            target: targetKey,
            replayed_cached: cachedItems.length,
            imported_cached: importedCached,
            requested_older_from_phone: requestedOlderFromPhone,
            message: msg,
        };
    }

    // 2. Sincronización global (grupos + nombres + historial en caché + petición de historial a chats recientes)
    const groups = await fetchAndSyncAllGroups();
    const allCached = Array.from(recentHistoryCache.values());
    let importedCached = 0;
    if (allCached.length > 0) {
        const resBatch = await sendHistoryBatchToBackend(allCached, false);
        importedCached = Number(resBatch?.imported || 0);
    }

    let requestedChatsCount = 0;
    if (typeof sock.fetchMessageHistory === 'function' && chatHistoryAnchors.size > 0) {
        const recentAnchors = Array.from(chatHistoryAnchors.entries())
            .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
            .slice(0, 6);
        for (const [chatKey, anchor] of recentAnchors) {
            try {
                await sock.fetchMessageHistory(Math.min(safeCount, 40), anchor.key, anchor.timestampMs);
                requestedChatsCount += 1;
            } catch (eHist) {
                console.warn(`[GW-HISTORY] Omitiendo fetchMessageHistory global para ${chatKey}:`, eHist.message);
            }
        }
    }

    const parts = [];
    if (groups.length > 0) parts.push(`${groups.length} grupos`);
    if (importedCached > 0) parts.push(`${importedCached} mensajes importados`);
    if (requestedChatsCount > 0) parts.push(`historial solicitado para ${requestedChatsCount} chats recientes`);

    return {
        success: true,
        scope: 'global',
        groups_synced: groups.length,
        replayed_cached: allCached.length,
        imported_cached: importedCached,
        requested_chats_count: requestedChatsCount,
        message: parts.length > 0
            ? `Sincronización completada: ${parts.join(' · ')}.`
            : 'Sincronización completada. Todo el historial disponible ya está al día.',
    };
}

// ─── Resolución dinámica de LID mediante onWhatsApp ───────────────────────────
// Cuando el conductor envía un mensaje y el LID no está en caché, intentamos
// consultar la BD para saber el teléfono real (basado en pushName u otros datos)
async function tryResolveLidFromDB(lid, pushName) {
    const headers = INTERNAL_API_KEY ? { 'X-Internal-API-Key': INTERNAL_API_KEY } : {};
    // Intentar buscar el teléfono en la BD usando el LID como número directamente
    // (por si acaso alguna vez el LID coincide con un teléfono)
    try {
        const res = await axios.get(`${FASTAPI_URL}/api/pedidos/search-test?q=${lid}&role=administrator`, { headers, timeout: 4000 });
        const results = res.data?.results || [];
        if (results.length > 0 && results[0].telefono) {
            return normalizePhoneGateway(results[0].telefono);
        }
    } catch (_) {}

    // Intentar con el pushName si lo tenemos
    if (pushName) {
        try {
            const res = await axios.get(`${FASTAPI_URL}/api/pedidos/search-test?q=${encodeURIComponent(pushName)}&role=administrator`, { headers, timeout: 4000 });
            const results = res.data?.results || [];
            if (results.length > 0 && results[0].telefono) {
                return normalizePhoneGateway(results[0].telefono);
            }
        } catch (_) {}
    }
    return null;
}

// ─── Precarga de mapeos al conectar (con fallback BACKEND_URL y lotes seguros) ───
async function preloadLidMap() {
    if (connectionStatus !== 'connected' || !sock) return;
    console.log('[LID Map] Precargando mapeos para los números de pedidos activos...');
    try {
        const searchQueries = ['34', '6', '57', 'TEST'];
        const phonesSet = new Set();
        const headers = INTERNAL_API_KEY ? { 'X-Internal-API-Key': INTERNAL_API_KEY } : {};
        const targets = [FASTAPI_URL];
        if (BACKEND_URL && BACKEND_URL !== FASTAPI_URL) targets.push(BACKEND_URL);

        for (const query of searchQueries) {
            for (const baseUrl of targets) {
                try {
                    const res = await axios.get(`${baseUrl}/api/pedidos/search-test?q=${query}&role=administrator`, { headers, timeout: 5000 });
                    const results = res.data?.results || [];
                    results.forEach(p => {
                        if (p.telefono) {
                            const norm = normalizePhoneGateway(p.telefono);
                            if (norm && norm.length >= 8) phonesSet.add(norm);
                        }
                    });
                    break;
                } catch (err) {
                    if (baseUrl === targets[targets.length - 1]) {
                        console.warn(`[LID Map] Error buscando q=${query}:`, err.message);
                    }
                }
            }
        }

        // Intentar getLIDsForPNs (disponible en versiones modernas de Baileys)
        try {
            if (sock.signalRepository?.lidMapping?.getLIDsForPNs && phonesSet.size > 0) {
                const phoneJids = [...phonesSet].slice(0, 250).map(p => `${p}@s.whatsapp.net`);
                const mappings = await sock.signalRepository.lidMapping.getLIDsForPNs(phoneJids);
                if (mappings) {
                    const entries = Array.isArray(mappings)
                        ? mappings.map(m => [m.pn, m.lid])
                        : Object.entries(mappings);
                    entries.forEach(([pn, lid]) => {
                        if (pn && lid) registerLid(lid, pn.split('@')[0]);
                    });
                }
            }
        } catch (err) {
            console.warn('[LID Map] getLIDsForPNs no disponible:', err.message);
        }

        // Fallback por lotes controlados de 15 números (máx 120) para evitar throttling de WhatsApp
        const mappedPhones = new Set(lidMap.values());
        const unmapped = [...phonesSet].filter(ph => !mappedPhones.has(ph)).slice(0, 120);
        const BATCH_SIZE = 15;
        let nuevosMapeosOnWa = 0;
        for (let i = 0; i < unmapped.length; i += BATCH_SIZE) {
            const batch = unmapped.slice(i, i + BATCH_SIZE);
            try {
                const results = await sock.onWhatsApp(...batch);
                for (const item of (results || [])) {
                    if (item?.exists) {
                        const jidStr = String(item.jid || '');
                        const lidStr = String(item.lid || '');
                        const phoneClean = jidStr.endsWith('@s.whatsapp.net')
                            ? normalizePhoneGateway(jidStr.split('@')[0])
                            : (batch.length === 1 ? normalizePhoneGateway(batch[0]) : '');
                        if (lidStr && phoneClean) {
                            registerLid(lidStr, phoneClean);
                            nuevosMapeosOnWa++;
                        }
                        if (jidStr.endsWith('@lid') && phoneClean) {
                            registerLid(jidStr, phoneClean);
                            nuevosMapeosOnWa++;
                        }
                    }
                }
            } catch (_) {}
            if (i + BATCH_SIZE < unmapped.length) {
                await new Promise(r => setTimeout(r, 350));
            }
        }
        if (nuevosMapeosOnWa > 0) {
            syncLidMapToSupabaseDebounced();
        }
        console.log(`[LID Map] Precarga completada. Nuevos via onWhatsApp: ${nuevosMapeosOnWa}. Total mapeos: ${lidMap.size}`);
    } catch (error) {
        console.error('[LID Map] Error en precarga general:', error.message);
    }
}

// ─── Inicio de WhatsApp ───────────────────────────────────────────────────────
async function startWhatsApp() {
    if (isStarting) {
        console.log('[GW] Inicialización de WhatsApp ya en curso, omitiendo llamada concurrente.');
        return;
    }
    isStarting = true;

    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }

    if (sock) {
        try {
            sock.ev.removeAllListeners();
            sock.end(undefined);
        } catch (_) {}
        sock = null;
    }

    try {
        if (!fs.existsSync(authFolder)) fs.mkdirSync(authFolder, { recursive: true });
        const { state, saveCreds } = await useMultiFileAuthState(authFolder);

        // Obtener versión actual de WhatsApp Web para evitar rechazos 405 al generar QR nuevo
        if (!cachedWaVersion) {
            try {
                const verRes = await Promise.race([
                    fetchLatestBaileysVersion(),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
                ]);
                if (verRes?.version) {
                    cachedWaVersion = verRes.version;
                    console.log(`[GW] Versión WhatsApp Web detectada: ${cachedWaVersion.join('.')}`);
                }
            } catch (verErr) {
                console.warn('[GW] Usando versión Baileys por defecto (no se pudo consultar última versión):', verErr?.message || verErr);
            }
        }

        sock = makeWASocket({
            ...(cachedWaVersion ? { version: cachedWaVersion } : {}),
            auth: state,
            browser: ['OrderFlow Control Tower', 'Chrome', '120.0.0'],
            printQRInTerminal: false,
            keepAliveIntervalMs: 25000,
            connectTimeoutMs: 30000,
            defaultQueryTimeoutMs: 20000,
            retryRequestDelayMs: 1500,
            syncFullHistory: true,
            markOnlineOnConnect: true
        });

        // Rastrear actividad real del WebSocket subyacente (pongs / frames entrantes) para detectar sockets zombi
        try {
            if (sock?.ws && typeof sock.ws.on === 'function') {
                sock.ws.on('pong', () => {
                    lastWsActivityAt = Date.now();
                    consecutiveHealthFailures = 0;
                });
                sock.ws.on('message', () => {
                    lastWsActivityAt = Date.now();
                    consecutiveHealthFailures = 0;
                });
            }
        } catch (_) {}

        sock.ev.on('creds.update', saveCreds);

        const harvestContactLid = (c) => {
            if (!c) return;
            const idStr = String(c.id || '');
            const lidStr = String(c.lid || '');
            const pnStr = String(c.phoneNumber || (idStr.endsWith('@s.whatsapp.net') ? idStr.split('@')[0] : '') || '');
            if (idStr.endsWith('@lid') && pnStr) {
                registerLid(idStr, pnStr);
            }
            if (lidStr && pnStr) {
                registerLid(lidStr, pnStr);
            }
            const displayName = c.name || c.notify || c.verifiedName;
            if (displayName && idStr) {
                const resolved = resolveChatKeyForHistory(idStr);
                if (resolved) registerChatName(resolved.key, displayName);
            }
        };

        // ── Evento de contactos: la fuente más confiable de LID↔teléfono y nombres ──
        sock.ev.on('contacts.upsert', (contacts) => {
            (contacts || []).forEach(harvestContactLid);
        });

        sock.ev.on('contacts.update', (updates) => {
            (updates || []).forEach(harvestContactLid);
        });

        // Capturar actualizaciones en tiempo real de mapeo LID↔PN si Baileys las emite
        sock.ev.on('lid-mapping.update', (mapping) => {
            try {
                const items = Array.isArray(mapping) ? mapping : [mapping];
                for (const m of items) {
                    if (m?.lid && m?.pn) registerLid(m.lid, String(m.pn).split('@')[0]);
                }
            } catch (_) {}
        });

        // ── Eventos de grupos: mantener actualizados los nombres de grupos ────────
        sock.ev.on('groups.upsert', (groups) => {
            (groups || []).forEach(g => {
                if (g.id?.endsWith('@g.us') && g.subject) {
                    registerChatName(g.id, g.subject);
                }
            });
        });

        sock.ev.on('groups.update', (updates) => {
            (updates || []).forEach(g => {
                if (g.id?.endsWith('@g.us') && g.subject) {
                    registerChatName(g.id, g.subject);
                }
            });
        });

        // ── Sincronización de historial al conectar (Chats + Grupos + Mensajes) ───
        sock.ev.on('messaging-history.set', async ({ contacts, chats, messages: histMsgs }) => {
            try {
                const chatMetaBatch = [];
                if (contacts) {
                    contacts.forEach(c => {
                        if (c.id?.endsWith('@lid') && c.phoneNumber) {
                            registerLid(c.id, c.phoneNumber);
                        }
                        if (c.lid && c.phoneNumber) {
                            registerLid(c.lid, c.phoneNumber);
                        }
                        const displayName = c.name || c.notify || c.verifiedName;
                        if (displayName && c.id) {
                            const resolved = resolveChatKeyForHistory(c.id);
                            if (resolved) {
                                registerChatName(resolved.key, displayName);
                                chatMetaBatch.push({
                                    telefono: resolved.key,
                                    es_grupo: resolved.isGroup,
                                    nombre_chat: displayName
                                });
                            }
                        }
                    });
                }
                if (chats) {
                    chats.forEach(ch => {
                        if (ch.id?.endsWith('@lid') && ch.phoneNumber) {
                            registerLid(ch.id, ch.phoneNumber);
                        }
                        const chName = ch.name || ch.subject || ch.conversationName;
                        const resolved = resolveChatKeyForHistory(ch.id);
                        if (resolved && chName) {
                            registerChatName(resolved.key, chName);
                            chatMetaBatch.push({
                                telefono: resolved.key,
                                es_grupo: resolved.isGroup,
                                nombre_chat: chName
                            });
                        }
                    });
                }

                // Sincronizar metadatos de nombres de grupos/contactos antes de los mensajes
                if (chatMetaBatch.length > 0) {
                    const targets = [FASTAPI_URL];
                    if (BACKEND_URL && BACKEND_URL !== FASTAPI_URL) targets.push(BACKEND_URL);
                    for (const baseUrl of targets) {
                        try {
                            await axios.post(
                                `${baseUrl}/api/chat/sync-chat-metadata`,
                                { chats: chatMetaBatch },
                                { headers: { 'X-Internal-API-Key': INTERNAL_API_KEY }, timeout: 8000 }
                            );
                            break;
                        } catch (_) {}
                    }
                }

                // Procesar e importar historial de mensajes en modo silencioso (sin disparar bot)
                if (Array.isArray(histMsgs) && histMsgs.length > 0) {
                    // Ordenar con extractTimestampMs para soportar objetos Protobuf Long sin NaN
                    const sortedMsgs = [...histMsgs]
                        .filter(m => m?.key?.remoteJid && m.message)
                        .sort((a, b) => extractTimestampMs(b.messageTimestamp) - extractTimestampMs(a.messageTimestamp))
                        .slice(0, 1500)
                        .reverse();

                    const batchItems = [];
                    for (const m of sortedMsgs) {
                        const resolved = resolveChatKeyForHistory(m.key.remoteJid);
                        if (!resolved) continue;
                        let text = extractMessageTextSafe(m);
                        if (!text) continue;

                        const isFromMe = Boolean(m.key.fromMe);
                        if (resolved.isGroup && !isFromMe) {
                            const senderLabel = resolveGroupSenderLabel(m);
                            text = formatGroupSenderPrefix(senderLabel, text);
                        }

                        const histItem = {
                            message_id: m.key.id || null,
                            telefono: resolved.key,
                            es_grupo: resolved.isGroup,
                            nombre_chat: chatNamesMap.get(resolved.key) || (!resolved.isGroup && !isFromMe ? (m.pushName || null) : null),
                            direccion: isFromMe ? 'salida' : 'entrada',
                            texto: text,
                            creado_en: normalizeMessageTimestampIso(m.messageTimestamp)
                        };
                        rememberHistoryAnchor(resolved.key, m);
                        rememberHistoryItem(histItem);
                        batchItems.push(histItem);
                    }

                    if (batchItems.length > 0) {
                        const resSync = await sendHistoryBatchToBackend(batchItems, false);
                        console.log(`[GW-HISTORY] messaging-history.set importó ${resSync.imported}/${batchItems.length} mensajes históricos (chats + grupos).`);
                    }
                }
                console.log(`[LID Map] messaging-history.set procesado. Total mapeos: ${lidMap.size}, nombres: ${chatNamesMap.size}`);
            } catch (err) {
                console.error('[GW-HISTORY] Error procesando messaging-history.set:', err.message);
            }
        });

        // ── Evento de conexión con Backoff Exponencial Robusto ───────────────────
        sock.ev.on('connection.update', async (update) => {
            try {
                const { connection, lastDisconnect, qr } = update;

                if (qr) {
                    connectionStatus = 'qr';
                    currentQr = qr;
                    lastDisconnectInfo = null;
                    try {
                        currentQrDataUrl = await QRCode.toDataURL(qr);
                    } catch (_) {
                        currentQrDataUrl = null;
                    }
                    console.log('[GW] Nuevo código QR generado y listo para escanear.');
                    syncStateToSupabase();
                }

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    const errMsg = lastDisconnect?.error?.message || String(lastDisconnect?.error || '');
                    lastDisconnectInfo = statusCode ? `code=${statusCode}${errMsg ? ` (${errMsg})` : ''}` : (errMsg || null);
                    const isLoggedOut = statusCode === DisconnectReason.loggedOut;
                    const isReplaced = statusCode === DisconnectReason.connectionReplaced;
                    const isRestartRequired = statusCode === DisconnectReason.restartRequired;
                    const isQrExpired = statusCode === 408 && /qr refs attempts ended/i.test(errMsg);
                    const shouldReconnect = !isLoggedOut && !isReplaced && !isQrExpired;

                    console.log('[GW] Conexión cerrada por:', errMsg || lastDisconnect?.error, `(code=${statusCode}), Reconectando:`, shouldReconnect);

                    if (isReplaced) {
                        console.warn('[GW] Sesión reemplazada por otra instancia (440). Deteniendo reconexión automática para evitar loop infinito.');
                        connectionStatus = 'disconnected';
                        currentQr = null;
                        currentQrDataUrl = null;
                        syncStateToSupabase();
                    } else if (isQrExpired) {
                        console.warn('[GW] Código QR expirado por inactividad (408). Pausando reconexión hasta que el usuario solicite un nuevo QR.');
                        connectionStatus = 'disconnected';
                        currentQr = null;
                        currentQrDataUrl = null;
                        lastDisconnectInfo = 'Código QR expirado por inactividad. Pulsa "Forzar nuevo código QR" para generar uno nuevo.';
                        reconnectAttempts = 0;
                        syncStateToSupabase();
                    } else if (isLoggedOut) {
                        console.log('[GW] Sesión cerrada por completo (Logout). Borrando credenciales locales y generando nuevo QR...');
                        connectionStatus = 'connecting';
                        currentQr = null;
                        currentQrDataUrl = null;
                        connectedPhone = null;
                        reconnectAttempts = 0;
                        isStarting = false;
                        clearAuthFolderSafe();
                        syncStateToSupabase();
                        if (reconnectTimer) clearTimeout(reconnectTimer);
                        reconnectTimer = setTimeout(startWhatsApp, 800);
                    } else {
                        connectionStatus = 'connecting';
                        currentQr = null;
                        currentQrDataUrl = null;
                        if (!connectedPhone) connectedPhone = getSavedPhone();
                        syncStateToSupabase();

                        if (shouldReconnect) {
                            reconnectAttempts = isRestartRequired ? 0 : reconnectAttempts + 1;
                            const delay = isRestartRequired
                                ? 800
                                : Math.round(Math.min(3000 * Math.pow(1.5, reconnectAttempts), MAX_RECONNECT_DELAY_MS));
                            console.log(`[GW] Reintentando conexión con WhatsApp en ${Math.round(delay / 1000)}s (intento #${reconnectAttempts})...`);
                            if (reconnectTimer) clearTimeout(reconnectTimer);
                            reconnectTimer = setTimeout(startWhatsApp, delay);
                        }
                    }
                } else if (connection === 'open') {
                    connectionStatus = 'connected';
                    currentQr = null;
                    currentQrDataUrl = null;
                    lastDisconnectInfo = null;
                    reconnectAttempts = 0;
                    lastWsActivityAt = Date.now();
                    consecutiveHealthFailures = 0;
                    if (reconnectTimer) {
                        clearTimeout(reconnectTimer);
                        reconnectTimer = null;
                    }
                    const user = sock?.user?.id ? sock.user.id.split(':')[0].split('@')[0] : getSavedPhone();
                    connectedPhone = user;
                    console.log('🎉 ¡WhatsApp Conectado exitosamente con el número corporativo:', user);
                    syncStateToSupabase();
                    preloadLidMap();
                    fetchAndSyncAllGroups();
                    processOutbox();
                }
            } catch (err) {
                console.error('[GW] Error crítico en connection.update:', err);
            }
        });

        // ── Mensajes entrantes, grupos en vivo e historial 'append' ───────────────
    sock.ev.on('messages.upsert', async (m) => {
        lastWsActivityAt = Date.now();
        consecutiveHealthFailures = 0;
        // 1. Mensajes históricos sincronizados en segundo plano (m.type === 'append') -> modo silencioso
        if (m.type === 'append') {
            const appendItems = [];
            for (const msg of (m.messages || [])) {
                try {
                    if (msg?.key?.fromMe && msg?.key?.id && sentFromAppIds.has(msg.key.id)) continue;
                    const resolved = resolveChatKeyForHistory(msg?.key?.remoteJid);
                    if (!resolved) continue;
                    let text = extractMessageTextSafe(msg);
                    if (!text) continue;
                    const isFromMe = Boolean(msg.key.fromMe);
                    if (resolved.isGroup && !isFromMe) {
                        const senderLabel = resolveGroupSenderLabel(msg);
                        text = formatGroupSenderPrefix(senderLabel, text);
                    }
                    const appItem = {
                        message_id: msg.key.id || null,
                        telefono: resolved.key,
                        es_grupo: resolved.isGroup,
                        nombre_chat: chatNamesMap.get(resolved.key) || (!resolved.isGroup && !isFromMe ? (msg.pushName || null) : null),
                        direccion: isFromMe ? 'salida' : 'entrada',
                        texto: text,
                        creado_en: normalizeMessageTimestampIso(msg.messageTimestamp)
                    };
                    rememberHistoryAnchor(resolved.key, msg);
                    rememberHistoryItem(appItem);
                    appendItems.push(appItem);
                } catch (eApp) {
                    console.warn('[GW-APPEND] Mensaje omitido por error:', eApp.message);
                }
            }
            if (appendItems.length > 0) {
                await sendHistoryBatchToBackend(appendItems, false);
            }
            return;
        }

        if (m.type !== 'notify') return;

        for (const msg of m.messages) {
            try {
            if (!msg?.key?.remoteJid) continue;
            if (msg.key.remoteJid === 'status@broadcast' || msg.key.remoteJid.endsWith('@broadcast') || msg.key.remoteJid.endsWith('@newsletter')) continue;

            const rawJid = msg.key.remoteJid;

            // ── Mensajes en vivo de GRUPOS (@g.us): guardar y mostrar en vivo SIN bot automático ──
            if (rawJid.toLowerCase().endsWith('@g.us')) {
                const msgId = msg.key.id;
                const groupKey = rawJid.toLowerCase();
                if (msg.key.fromMe && (sentFromAppIds.has(msgId) || (msgId && syncedOutgoingIds.has(msgId)))) continue;

                let text = extractMessageTextSafe(msg);
                if (!text) continue;

                // Evitar doble inserción en grupos por race condition del eco fromMe antes de que sendMessage retorne
                if (msg.key.fromMe) {
                    const grpDedupKey = `${groupKey}_${text.trim()}`;
                    const lastGrpSentTs = recentSentMessages.get(grpDedupKey);
                    if (lastGrpSentTs && (Date.now() - lastGrpSentTs) < 25000) {
                        if (msgId) {
                            sentFromAppIds.add(msgId);
                            setTimeout(() => sentFromAppIds.delete(msgId), 10 * 60 * 1000);
                        }
                        continue;
                    }
                    if (msgId) {
                        syncedOutgoingIds.set(msgId, Date.now());
                    }
                }
                let groupName = chatNamesMap.get(groupKey);
                if (!groupName) {
                    try {
                        const gMeta = await sock.groupMetadata(rawJid);
                        if (gMeta?.subject) {
                            groupName = gMeta.subject;
                            registerChatName(groupKey, groupName);
                        }
                        harvestGroupParticipantLids(gMeta);
                    } catch (_) {}
                }

                // Descargar y subir multimedia real recibida en grupos (fotos, PDFs, audios)
                const unwrappedGrp = unwrapMessageContent(msg.message);
                if (unwrappedGrp && (unwrappedGrp.imageMessage || unwrappedGrp.documentMessage || unwrappedGrp.audioMessage)) {
                    const uploadedGrp = await downloadAndUploadWhatsAppMedia(msg, groupKey, { isDirectAlbaranImage: false });
                    if (uploadedGrp?.publicUrl && !text.includes(uploadedGrp.publicUrl)) {
                        text = `${text}\n${uploadedGrp.publicUrl}`;
                    }
                }

                const isFromMe = Boolean(msg.key.fromMe);
                if (!isFromMe) {
                    const partRaw = String(msg.key.participant || msg.participant || '').trim();
                    let resolvedPartPn = msg.key.participantPn || msg.participantPn || null;
                    if (!resolvedPartPn && partRaw.toLowerCase().endsWith('@lid')) {
                        const lidDigits = partRaw.split('@')[0].split(':')[0].replace(/\D/g, '');
                        if (!lidMap.has(lidDigits) && sock?.signalRepository?.lidMapping?.getPNForLID) {
                            try {
                                const pnJid = await sock.signalRepository.lidMapping.getPNForLID(partRaw);
                                if (pnJid) resolvedPartPn = pnJid;
                            } catch (_) {}
                        }
                    }
                    const senderLabel = resolveGroupSenderLabel(msg, resolvedPartPn);
                    text = formatGroupSenderPrefix(senderLabel, text);
                }

                console.log(`[GW-GROUP] [${maskPhoneForLog(groupKey)}] ${isFromMe ? '(Yo)' : '(Entrante)'} len=${String(text || '').length}`);
                const liveGroupItem = {
                    message_id: msgId || null,
                    telefono: groupKey,
                    es_grupo: true,
                    nombre_chat: groupName || groupKey,
                    direccion: isFromMe ? 'salida' : 'entrada',
                    texto: text,
                    creado_en: normalizeMessageTimestampIso(msg.messageTimestamp)
                };
                rememberHistoryAnchor(groupKey, msg);
                rememberHistoryItem(liveGroupItem);
                await sendHistoryBatchToBackend([liveGroupItem], true);
                continue;
            }

            const isLid = rawJid.endsWith('@lid');
            const rawId = rawJid.split('@')[0];
            const resolvedLiveChat = resolveChatKeyForHistory(rawJid);
            if (resolvedLiveChat?.key) {
                rememberHistoryAnchor(resolvedLiveChat.key, msg);
            }

            // ── Sincronizar mensajes enviados directamente desde el celular o WhatsApp Web ──
            if (msg.key.fromMe) {
                const msgId = msg.key.id;
                if (sentFromAppIds.has(msgId) || (msgId && syncedOutgoingIds.has(msgId))) continue; // Ya enviado desde el panel web o ya sincronizado

                let targetPhone = rawId;
                if (isLid) {
                    const directPn = msg.key?.senderPn || msg.sender_pn || msg.msgAttrs?.sender_pn ||
                                     msg.key?.remoteJidAlt || msg.key?.participantAlt ||
                                     msg.key?.participantPn || msg.key?.remoteJidPn || msg.participantPn ||
                                     msg.msgAttrs?.peer_recipient_pn;
                    if (directPn && !String(directPn).toLowerCase().endsWith('@lid')) {
                        const pn = normalizePhoneGateway(String(directPn).split('@')[0]);
                        registerLid(rawId, pn);
                        targetPhone = pn;
                    } else if (lidMap.has(rawId)) {
                        targetPhone = normalizePhoneGateway(lidMap.get(rawId));
                    } else {
                        try {
                            if (sock.signalRepository?.lidMapping?.getPNForLID) {
                                const pnJid = await sock.signalRepository.lidMapping.getPNForLID(rawJid);
                                if (pnJid) {
                                    targetPhone = normalizePhoneGateway(pnJid.split('@')[0]);
                                    registerLid(rawId, targetPhone);
                                }
                            }
                        } catch (_) {}
                        if (targetPhone === rawId) {
                            const resolved = await tryResolveLidFromDB(rawId, msg.pushName);
                            if (resolved) {
                                targetPhone = normalizePhoneGateway(resolved);
                                registerLid(rawId, targetPhone);
                            }
                        }
                    }
                } else {
                    targetPhone = normalizePhoneGateway(rawId);
                }

                const text = extractMessageTextSafe(msg);
                const msgIso = normalizeMessageTimestampIso(msg.messageTimestamp);

                if (text && targetPhone) {
                    // Evitar doble inserción por race condition del eco fromMe cuando Baileys reenvía vía @lid
                    const appDedupKey = `${targetPhone}_${text.trim()}`;
                    const lastAppSentTs = recentSentMessages.get(appDedupKey);
                    if (lastAppSentTs && (Date.now() - lastAppSentTs) < 25000) {
                        markSyncedOutgoingId(msgId);
                        continue;
                    }
                    markSyncedOutgoingId(msgId);
                    console.log(`[GW] [SYNC] Mensaje saliente desde WhatsApp Web/Movil a ${maskPhoneForLog(targetPhone)} (${msgIso}) len=${String(text || '').length}`);
                    const syncPayload = {
                        message_id: msgId || null,
                        telefono: targetPhone,
                        texto: text,
                        creado_en: msgIso,
                    };
                    // Enviar sin bloquear la cola de mensajes entrantes y sin duplicar en Supabase si hubo timeout
                    (async () => {
                        let synced = false;
                        let connectionRefused = false;
                        try {
                            await axios.post(`${FASTAPI_URL}/api/chat/sync-outgoing`, syncPayload, {
                                headers: { 'X-Internal-API-Key': INTERNAL_API_KEY },
                                timeout: 12000,
                            });
                            synced = true;
                        } catch (err) {
                            const code = err?.code || '';
                            connectionRefused = (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH');
                            if (BACKEND_URL && FASTAPI_URL !== BACKEND_URL && connectionRefused) {
                                try {
                                    await axios.post(`${BACKEND_URL}/api/chat/sync-outgoing`, syncPayload, {
                                        headers: { 'X-Internal-API-Key': INTERNAL_API_KEY },
                                        timeout: 12000,
                                    });
                                    synced = true;
                                } catch (_) {}
                            }
                        }
                        // Fallback directo a Supabase SOLO si el backend está realmente caído (ECONNREFUSED),
                        // NUNCA tras un timeout (ECONNABORTED), porque el backend ya lo insertó y duplicaría el mensaje.
                        if (!synced && connectionRefused && supabase) {
                            try {
                                await supabase.from('mensajes_chat').insert({
                                    telefono: normalizePhoneGateway(targetPhone),
                                    direccion: 'salida',
                                    texto: text,
                                    creado_en: msgIso,
                                });
                                console.log(`[GW] [SYNC] Fallback Supabase (backend offline) guardado para ${targetPhone}.`);
                            } catch (dbErr) {
                                console.error('[GW] Error guardando saliente en Supabase:', dbErr.message);
                            }
                        }
                    })();
                }
                continue;
            }

            // ── Resolver LID → teléfono ──────────────────────────────────────
            let from = isLid ? rawId : normalizePhoneGateway(rawId);
            let resolvedJid = rawJid; // JID correcto para responder (puede ser @lid o @s.whatsapp.net)

            if (isLid) {
                // Intento 0: Detección prioritaria de número real en metadatos del mensaje de Baileys
                const directPn = msg.key?.senderPn || msg.sender_pn || msg.msgAttrs?.sender_pn ||
                                 msg.key?.remoteJidAlt || msg.key?.participantAlt ||
                                 msg.key?.participantPn || msg.key?.remoteJidPn || msg.participantPn ||
                                 msg.msgAttrs?.peer_recipient_pn;
                if (directPn && !String(directPn).toLowerCase().endsWith('@lid')) {
                    const pn = normalizePhoneGateway(String(directPn).split('@')[0]);
                    if (pn && pn.length >= 8 && pn.length <= 13) {
                        registerLid(rawId, pn);
                        from = pn;
                        console.log(`[LID Map] LID ${rawId} resuelto inmediatamente por metadatos a: ${from}`);
                    }
                }

                if (lidMap.has(rawId)) {
                    from = normalizePhoneGateway(lidMap.get(rawId));
                    resolvedJid = rawJid; // Seguimos respondiendo al @lid
                    console.log(`[LID Map] LID ${rawId} → ${from} (desde caché)`);
                } else if (from === rawId) {
                    console.log(`[LID Map] LID ${rawId} no en caché, intentando resolución dinámica...`);

                    // Intento 1: signalRepository (si está disponible)
                    try {
                        if (sock.signalRepository?.lidMapping?.getPNForLID) {
                            const pnJid = await sock.signalRepository.lidMapping.getPNForLID(rawJid);
                            if (pnJid) {
                                from = normalizePhoneGateway(pnJid.split('@')[0]);
                                resolvedJid = rawJid;
                                registerLid(rawId, from);
                                console.log(`[LID Map] LID ${rawId} -> ${from} (signalRepository)`);
                            }
                        }
                    } catch (_) {}

                    // Intento 2: consultar la BD por el LID o el pushName
                    if (from === rawId) {
                        const resolved = await tryResolveLidFromDB(rawId, msg.pushName);
                        if (resolved) {
                            from = normalizePhoneGateway(resolved);
                            resolvedJid = rawJid;
                            registerLid(rawId, from);
                            console.log(`[LID Map] LID ${rawId} → ${from} (BD)`);
                        } else {
                            console.warn(`[LID Map] No se pudo resolver LID ${rawId}. El mensaje se guardará con el LID como teléfono.`);
                        }
                    }
                }
            }

            // Si el mensaje llegó por @s.whatsapp.net pero trae senderLid/remoteJidAlt=@lid, aprender ese mapeo
            if (!isLid && from) {
                const learnedLid = msg.key?.senderLid ||
                    (String(msg.key?.remoteJidAlt || '').toLowerCase().endsWith('@lid') ? msg.key.remoteJidAlt : null);
                if (learnedLid) {
                    registerLid(learnedLid, from);
                }
            }

            // ── Extraer texto y/o contenido multimedia (desenvolviendo ephemeral/viewOnce) ──
            const messageId = msg.key.id;
            let text = '';
            let albaranUrl = null;
            const unwrappedMsg = unwrapMessageContent(msg.message);

            if (unwrappedMsg && !isIgnorableSystemOrReaction(unwrappedMsg)) {
                if (unwrappedMsg.conversation) {
                    text = unwrappedMsg.conversation;
                } else if (unwrappedMsg.extendedTextMessage?.text) {
                    text = unwrappedMsg.extendedTextMessage.text;
                } else if (unwrappedMsg.imageMessage) {
                    text = unwrappedMsg.imageMessage.caption || '📷 [Foto / Albarán recibido]';
                    const uploadedImg = await downloadAndUploadWhatsAppMedia(msg, from, { isDirectAlbaranImage: true });
                    if (uploadedImg?.publicUrl) {
                        albaranUrl = uploadedImg.publicUrl;
                        if (!text.includes(uploadedImg.publicUrl)) {
                            text = `${text}\n${uploadedImg.publicUrl}`;
                        }
                    }
                } else if (unwrappedMsg.videoMessage) {
                    text = unwrappedMsg.videoMessage.caption || '🎥 [Video]';
                } else if (unwrappedMsg.documentMessage) {
                    const docName = unwrappedMsg.documentMessage.fileName || 'Archivo';
                    const docCaption = unwrappedMsg.documentMessage.caption ? `${unwrappedMsg.documentMessage.caption} · ` : '';
                    text = `📄 ${docCaption}[Documento: ${docName}]`;
                    const uploadedDoc = await downloadAndUploadWhatsAppMedia(msg, from, { isDirectAlbaranImage: false });
                    if (uploadedDoc?.publicUrl) {
                        text = `${text}\n${uploadedDoc.publicUrl}`;
                        const lowerDoc = `${docName} ${docCaption}`.toLowerCase();
                        const isPdf = uploadedDoc.mimetype.includes('pdf') || lowerDoc.includes('.pdf');
                        if (isPdf && (lowerDoc.includes('albaran') || lowerDoc.includes('albarán') || lowerDoc.includes('cmr') || lowerDoc.includes('pod'))) {
                            albaranUrl = uploadedDoc.publicUrl;
                        }
                    }
                } else if (unwrappedMsg.audioMessage) {
                    text = '🎙️ [Nota de voz / Audio]';
                    const uploadedAudio = await downloadAndUploadWhatsAppMedia(msg, from, { isDirectAlbaranImage: false });
                    if (uploadedAudio?.publicUrl) {
                        text = `🎙️ Nota de voz\n${uploadedAudio.publicUrl}`;
                    }
                } else if (unwrappedMsg.locationMessage) {
                    text = formatLocationMessageText(unwrappedMsg.locationMessage, false);
                } else if (unwrappedMsg.liveLocationMessage) {
                    text = formatLocationMessageText(unwrappedMsg.liveLocationMessage, true);
                } else if (unwrappedMsg.contactMessage) {
                    text = `👤 [Contacto: ${unwrappedMsg.contactMessage.displayName || 'Tarjeta'}]`;
                }
            }

            if (!text && !albaranUrl) {
                console.log('[messages.upsert] Mensaje sin contenido procesable — ignorando.');
                continue;
            }

            console.log(`[Mensaje Recibido de ${maskPhoneForLog(from)}]: len=${String(text || '').length} (MsgId: ${messageId}, media=${Boolean(albaranUrl)})`);

            // ── Enviar directo al backend FastAPI con reintentos en 5xx/red y reintento diferido en 202 (en vuelo) ──
            let incomingProcessed = false;
            let sawInFlight202 = false;
            const msgCreatedIso = normalizeMessageTimestampIso(msg.messageTimestamp);
            const incomingPayload = {
                message_id: messageId,
                pedido_id: null,
                telefono: from,
                texto: text,
                reply_jid: resolvedJid,
                albaran_url: albaranUrl,
                creado_en: msgCreatedIso,
            };

            const firstPass = await deliverIncomingPayloadToBackends(incomingPayload, 2);
            incomingProcessed = firstPass.delivered;
            sawInFlight202 = firstPass.inFlight;

            // Si recibió 202 (en vuelo), reintentar más tarde en segundo plano hasta obtener 200 (procesado o already_processed).
            // Si tras los reintentos rápidos sigue en 202, persistir en cola de disco para reintentar después sin descartar ni duplicar.
            if (!incomingProcessed && sawInFlight202) {
                const retryDelaysMs = [2500, 5000, 10000];
                const runDeferredRetry = (idx) => {
                    setTimeout(async () => {
                        const resRetry = await deliverIncomingPayloadToBackends(incomingPayload, 1);
                        if (resRetry.delivered) return;
                        if (idx + 1 < retryDelaysMs.length) {
                            runDeferredRetry(idx + 1);
                        } else if (resRetry.inFlight) {
                            incomingRetryQueue.enqueue(incomingPayload, {
                                reason: 'in_flight_202_after_deferred',
                                lastStatus: 202,
                            });
                            console.warn(`[GW-RETRY-QUEUE] Mensaje ${messageId} sigue en HTTP 202 tras reintentos diferidos; encolado en disco para reintento posterior (pendientes=${incomingRetryQueue.size()}).`);
                        } else {
                            await saveIncomingSupabaseFallbackPayload(incomingPayload);
                        }
                    }, retryDelaysMs[idx]);
                };
                runDeferredRetry(0);
            } else if (!incomingProcessed) {
                await saveIncomingSupabaseFallbackPayload(incomingPayload);
            }
            } catch (msgErr) {
                console.error('[GW] Error procesando mensaje individual en messages.upsert:', msgErr?.message || msgErr);
            }
        }
    });
    } catch (err) {
        console.error('[GW] Error crítico al inicializar makeWASocket:', err.message);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(startWhatsApp, 5000);
    } finally {
        isStarting = false;
    }
}

function closeSocketCleanly() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    if (sock) {
        try { sock.ev?.removeAllListeners(); } catch (_) {}
        try { sock.end(undefined); } catch (_) {}
        sock = null;
    }
}

// ─── ENDPOINTS ────────────────────────────────────────────────────────────────

// 1. Health check y métricas operativas (ambas rutas /health y /api/whatsapp/health para Docker y servidor)
const healthHandler = (req, res) => {
    const credsFile = path.join(authFolder, 'creds.json');
    const credenciales_validas = fs.existsSync(credsFile);
    res.json({
        status: connectionStatus === 'connected' ? 'connected' : 'disconnected',
        uptime: Math.round(process.uptime()),
        credenciales_validas,
        connection: connectionStatus,
        reconnectAttempts,
        uptimeSeconds: Math.round(process.uptime()),
        memoryUsageMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        lidsCount: lidMap.size,
        pendingIncomingRetries: incomingRetryQueue.size()
    });
};
app.get('/health', healthHandler);
app.get('/api/whatsapp/health', healthHandler);

// Middleware de seguridad entre microservicios para todas las rutas /api/whatsapp/*
app.use('/api/whatsapp', (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    // Solo /health queda público sin datos sensibles
    if (req.path === '/health' || req.path === '/health/') return next();

    const key = req.header('X-Internal-API-Key');
    if (!INTERNAL_API_KEY || !safeCompareKey(key, INTERNAL_API_KEY)) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or missing X-Internal-API-Key' });
    }
    next();
});

// 2. Estado de conexión, QR y diagnóstico de LIDs
app.get('/api/whatsapp/status', async (req, res) => {
    let qrImage = currentQrDataUrl;
    if (!qrImage && currentQr) {
        try {
            qrImage = await QRCode.toDataURL(currentQr);
            currentQrDataUrl = qrImage;
        } catch (_) {}
    }
    res.json({ 
        status: connectionStatus, 
        phone: connectedPhone, 
        qr: qrImage,
        reconnectAttempts,
        uptimeSeconds: Math.round(process.uptime()),
        lidsCount: lidMap.size,
        chatNamesCount: chatNamesMap.size,
        pendingIncomingRetries: incomingRetryQueue.size(),
        lastError: lastDisconnectInfo,
    });
});

// 2d. Precarga manual de mapeos LID bajo demanda
app.post('/api/whatsapp/preload-lids', async (req, res) => {
    try {
        if (connectionStatus !== 'connected' || !sock) {
            return res.status(400).json({ error: 'WhatsApp no está conectado.' });
        }
        await preloadLidMap();
        syncLidMapToSupabaseDebounced();
        res.json({ success: true, lidsCount: lidMap.size });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 2e. Registro manual de mapeo LID -> teléfono real (al vincular/fusionar chats desde la web)
app.post('/api/whatsapp/register-lid', async (req, res) => {
    try {
        const { lid, phone } = req.body || {};
        if (!lid || !phone) {
            return res.status(400).json({ error: 'Se requieren lid y phone.' });
        }
        registerLid(String(lid), String(phone));
        syncLidMapToSupabaseDebounced();
        res.json({ success: true, lidsCount: lidMap.size });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// 3. Reiniciar conexión y forzar nuevo código QR (limpiando sesión corrupta/pendiente)
app.post('/api/whatsapp/restart', async (req, res) => {
    try {
        const forceNewQr = req.body?.force_new_qr !== false;
        await restartWhatsAppForFreshQr(forceNewQr);
        res.json({ success: true, message: 'Sesión reiniciada, generando nuevo código QR...' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Construye candidatos E.164 ordenados (priorizando prefijos España 34 / Colombia 57)
function buildPhoneCandidates(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (!digits) return [];
    if (digits.startsWith('00') && digits.length > 4) {
        digits = digits.slice(2);
    }
    const cands = [];
    const pushUnique = (val) => {
        if (val && !cands.includes(val)) cands.push(val);
    };
    if (digits.length === 9 && /^[6789]/.test(digits)) {
        pushUnique(`34${digits}`);
        pushUnique(`351${digits}`);
        pushUnique(digits);
    } else if (digits.length === 10 && digits.startsWith('3')) {
        pushUnique(`57${digits}`);
        pushUnique(digits);
    } else {
        pushUnique(digits);
    }
    return cands;
}

// Resuelve el JID canónico de envío para un teléfono o grupo @g.us
async function resolveTargetJidForSend(phone, reply_jid = null) {
    const rawPhoneStr = String(phone || '').trim();
    const isGroupTarget = rawPhoneStr.toLowerCase().endsWith('@g.us');

    let cleanPhone = rawPhoneStr.toLowerCase();
    let jid = null;

    if (isGroupTarget) {
        jid = rawPhoneStr.toLowerCase();
        cleanPhone = jid;
        return { jid, cleanPhone, isGroupTarget: true };
    }

    const rawDigitsOnly = rawPhoneStr.split('@')[0].replace(/\D/g, '');
    const isExplicitLidInput = rawPhoneStr.toLowerCase().endsWith('@lid') || rawDigitsOnly.length >= 14;

    // Si nos pasan un @lid sin teléfono real conocido, intentamos resolverlo en lidMap a su teléfono real;
    // si no existe en lidMap, entonces sí enviamos al @lid explícito.
    if (isExplicitLidInput) {
        const mappedPhone = lidMap.get(rawDigitsOnly);
        if (!mappedPhone) {
            const lidJid = rawPhoneStr.toLowerCase().endsWith('@lid') ? rawPhoneStr.toLowerCase() : `${rawDigitsOnly}@lid`;
            return { jid: lidJid, cleanPhone: rawDigitsOnly, isGroupTarget: false };
        }
        cleanPhone = normalizePhoneGateway(mappedPhone);
    }

    const candidates = buildPhoneCandidates(isExplicitLidInput ? cleanPhone : rawPhoneStr);
    if (candidates.length === 0) {
        throw new Error('Teléfono de destino inválido.');
    }
    cleanPhone = candidates[0];

    // Solo reutilizar reply_jid si es un JID canónico de teléfono (@s.whatsapp.net) o grupo (@g.us).
    // Nunca forzar @lid cuando ya tenemos teléfono real, porque WhatsApp Web lo muestra como "Usuario desconocido / Chat limitado".
    if (reply_jid && (String(reply_jid).endsWith('@s.whatsapp.net') || String(reply_jid).endsWith('@g.us'))) {
        jid = String(reply_jid);
    }

    // Prioridad 2: caché rápida de JIDs ya resueltos (@s.whatsapp.net o @lid verificado) (TTL 30 min)
    if (!jid) {
        const cached = resolvedJidCache.get(cleanPhone);
        if (cached && cached.jid && (String(cached.jid).endsWith('@s.whatsapp.net') || String(cached.jid).endsWith('@lid')) && (Date.now() - cached.ts) < 30 * 60 * 1000) {
            jid = cached.jid;
        }
    }

    // Prioridad 3: onWhatsApp probando candidatos en orden para obtener el JID canónico @s.whatsapp.net
    // y aprender su @lid asociado en lidMap (para mapear las respuestas entrantes del conductor).
    let checkedSuccessfully = false;
    if (!jid) {
        for (const cand of candidates) {
            try {
                const resList = await sock.onWhatsApp(cand);
                checkedSuccessfully = true;
                const found = Array.isArray(resList) ? resList[0] : resList;
                if (found?.exists && found?.jid) {
                    const foundJidStr = String(found.jid);
                    const canonicalPhone = foundJidStr.endsWith('@s.whatsapp.net')
                        ? normalizePhoneGateway(foundJidStr.split('@')[0])
                        : normalizePhoneGateway(cand);
                    // Enviar siempre al JID de teléfono @s.whatsapp.net para evitar "Usuario desconocido / Chat limitado"
                    jid = foundJidStr.endsWith('@s.whatsapp.net')
                        ? foundJidStr
                        : `${canonicalPhone}@s.whatsapp.net`;
                    if (found.lid && canonicalPhone) {
                        registerLid(found.lid, canonicalPhone);
                        console.log(`[LID Map] LID aprendido al enviar via onWhatsApp: ${found.lid} -> ${canonicalPhone}`);
                    } else if (foundJidStr.endsWith('@lid') && canonicalPhone) {
                        registerLid(foundJidStr, canonicalPhone);
                    }
                    cleanPhone = canonicalPhone || cleanPhone;
                    resolvedJidCache.set(cleanPhone, { jid, ts: Date.now() });
                    console.log(`[LID Map] JID canónico resuelto via onWhatsApp: ${jid}`);
                    break;
                }
            } catch (err) {
                console.error(`[LID Map] Error en onWhatsApp (${cand}):`, err.message);
            }
        }
        if (!jid && checkedSuccessfully) {
            throw new Error(`Número ${cleanPhone} no registrado en WhatsApp.`);
        }
    }

    // Fallback ante fallo transitorio de onWhatsApp: usar JID E.164 con prefijo de país
    if (!jid) jid = `${cleanPhone}@s.whatsapp.net`;
    resolvedJidCache.set(cleanPhone, { jid, ts: Date.now() });
    return { jid, cleanPhone, isGroupTarget: false };
}

// Función centralizada para enviar mensaje directo vía Baileys (soporta teléfonos y grupos @g.us)
async function sendWhatsAppMessageInternal({ phone, text, pedido_id, reply_jid, from_bot, simulate_typing_ms = 0 }) {
    if (connectionStatus !== 'connected' || !sock) {
        throw new Error('WhatsApp no está conectado.');
    }
    if (!phone || !text) {
        throw new Error('Faltan phone o text.');
    }

    const { jid, cleanPhone } = await resolveTargetJidForSend(phone, reply_jid);

    // Deduplicación en memoria (TTL 20s) para evitar ráfagas repetidas por doble clic
    const msgDedupKey = `${cleanPhone}_${text.trim()}`;
    const now = Date.now();
    if (recentSentMessages.has(msgDedupKey)) {
        const lastSentTime = recentSentMessages.get(msgDedupKey);
        if (now - lastSentTime < 20000) {
            console.log(`[GW] [DEDUP] Mensaje duplicado omitido para ${cleanPhone} (enviado hace ${Math.round((now - lastSentTime) / 1000)}s)`);
            return { jid: jid || `${cleanPhone}@s.whatsapp.net`, messageId: 'dedup-skipped' };
        }
    }
    recentSentMessages.set(msgDedupKey, now);
    setTimeout(() => recentSentMessages.delete(msgDedupKey), 25000);

    // Simulación opcional de presencia humana ("escribiendo...") para envíos discretos anti-spam
    const typingMs = Math.min(Math.max(Number(simulate_typing_ms) || 0, 0), 8000);
    if (typingMs >= 500) {
        try {
            if (typeof sock.presenceSubscribe === 'function') {
                await sock.presenceSubscribe(jid).catch(() => {});
            }
            if (typeof sock.sendPresenceUpdate === 'function') {
                await sock.sendPresenceUpdate('composing', jid);
                await new Promise((resolve) => setTimeout(resolve, typingMs));
                await sock.sendPresenceUpdate('paused', jid).catch(() => {});
            }
        } catch (presErr) {
            console.warn(`[GW] Advertencia simulando estado escribiendo para ${jid}: ${presErr.message}`);
        }
    }

    let targetJid = jid;
    let sentResult;
    try {
        console.log(`[GW] Enviando mensaje a ${targetJid}...`);
        sentResult = await sock.sendMessage(targetJid, { text });
    } catch (sendErr) {
        const errMsg = String(sendErr?.message || sendErr || '').toLowerCase();
        const statusCode = sendErr?.output?.statusCode || sendErr?.data;
        const isBadRequestOnPn = (errMsg.includes('bad-request') || statusCode === 400) && String(targetJid).endsWith('@s.whatsapp.net');
        if (isBadRequestOnPn) {
            const lidJid = await resolveLidJidForPhone(cleanPhone);
            if (lidJid && lidJid !== targetJid) {
                console.warn(`[GW] bad-request en ${targetJid}; reintentando automáticamente vía LID ${lidJid}...`);
                try {
                    sentResult = await sock.sendMessage(lidJid, { text });
                    targetJid = lidJid;
                    resolvedJidCache.set(cleanPhone, { jid: lidJid, ts: Date.now() });
                } catch (lidErr) {
                    recentSentMessages.delete(msgDedupKey);
                    throw lidErr;
                }
            } else {
                recentSentMessages.delete(msgDedupKey);
                throw sendErr;
            }
        } else {
            recentSentMessages.delete(msgDedupKey);
            throw sendErr;
        }
    }
    jid = targetJid;
    if (sentResult?.key?.id) {
        sentFromAppIds.add(sentResult.key.id);
        setTimeout(() => sentFromAppIds.delete(sentResult.key.id), 10 * 60 * 1000);
    }

    // Registrar mensaje saliente en la BD solo si no proviene del bot (el bot ya lo registra directamente en backend)
    if (!from_bot) {
        try {
            await axios.post(`${FASTAPI_URL}/api/chat/send`, {
                pedido_id: pedido_id || null,
                telefono: cleanPhone,
                texto: text
            }, { 
                headers: { 'X-Internal-API-Key': INTERNAL_API_KEY },
                timeout: 3000
            });
        } catch (err) {
            // Si FastAPI local no responde, insertar directamente en Supabase si está disponible
            if (supabase) {
                try {
                    await supabase.from('mensajes_chat').insert({
                        pedido_id: pedido_id || null,
                        telefono: cleanPhone,
                        direccion: 'salida',
                        texto: text
                    });
                } catch (dbErr) {
                    console.error('[GW] Error registrando saliente en Supabase:', dbErr.message);
                }
            }
        }
    }

    return { jid, messageId: sentResult?.key?.id };
}

function validateAllowedMediaUrl(rawUrl) {
    const cleanRaw = String(rawUrl || '').trim();
    // 0. Resolver ruta relativa interna del backend (/api/pedidos/albaranes/...)
    if (cleanRaw.startsWith('/api/pedidos/albaranes/')) {
        const internalBase = (FASTAPI_URL || BACKEND_URL || '').replace(/\/+$/, '');
        if (!internalBase) {
            throw new Error('No hay URL de backend configurada para descargar media_url interna.');
        }
        return { url: `${internalBase}${cleanRaw}`, isInternalBackend: true, isSupabaseStorage: false };
    }

    let parsed;
    try {
        parsed = new URL(cleanRaw);
    } catch (_) {
        throw new Error('media_url inválida.');
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
        throw new Error('Esquema de media_url no permitido.');
    }

    // 1. Permitir únicamente Supabase Storage oficial configurado en el entorno
    if (SUPABASE_URL) {
        try {
            const supaParsed = new URL(SUPABASE_URL);
            if (
                parsed.protocol === 'https:' &&
                parsed.hostname.toLowerCase() === supaParsed.hostname.toLowerCase() &&
                parsed.pathname.startsWith('/storage/v1/object/')
            ) {
                return { url: parsed.toString(), isInternalBackend: false, isSupabaseStorage: true };
            }
        } catch (_) {}
    }

    // 2. Permitir únicamente endpoint interno de albaranes del propio backend configurado
    const allowedBackends = [FASTAPI_URL, BACKEND_URL].filter(Boolean);
    for (const base of allowedBackends) {
        try {
            const bParsed = new URL(base);
            if (
                parsed.hostname.toLowerCase() === bParsed.hostname.toLowerCase() &&
                parsed.port === bParsed.port &&
                parsed.pathname.startsWith('/api/pedidos/albaranes/')
            ) {
                return { url: parsed.toString(), isInternalBackend: true, isSupabaseStorage: false };
            }
        } catch (_) {}
    }

    throw new Error('media_url bloqueada por política de seguridad (solo Supabase Storage o albaranes del backend).');
}

// Función centralizada para enviar adjuntos (imagen, PDF/documento, audio) vía Baileys
async function sendWhatsAppMediaInternal({ phone, media_url, media_type = 'image', mimetype = '', filename = '', caption = '', reply_jid = null }) {
    if (connectionStatus !== 'connected' || !sock) {
        throw new Error('WhatsApp no está conectado.');
    }
    if (!phone || !media_url) {
        throw new Error('Faltan phone o media_url.');
    }

    const { url: validatedMediaUrl, isInternalBackend, isSupabaseStorage } = validateAllowedMediaUrl(media_url);
    const { jid, cleanPhone } = await resolveTargetJidForSend(phone, reply_jid);

    // Deduplicación en memoria (TTL 20s)
    const mediaDedupKey = `media_${cleanPhone}_${validatedMediaUrl}`;
    const now = Date.now();
    if (recentSentMessages.has(mediaDedupKey)) {
        const lastSentTime = recentSentMessages.get(mediaDedupKey);
        if (now - lastSentTime < 20000) {
            console.log(`[GW-MEDIA] [DEDUP] Adjunto duplicado omitido para ${cleanPhone}`);
            return { jid, messageId: 'dedup-skipped' };
        }
    }
    recentSentMessages.set(mediaDedupKey, now);
    setTimeout(() => recentSentMessages.delete(mediaDedupKey), 25000);

    // Descargar bytes del archivo únicamente desde origen autorizado (sin redirecciones arbitrarias)
    let downloadUrl = validatedMediaUrl;
    const dlHeaders = {};
    if (isInternalBackend && INTERNAL_API_KEY) {
        dlHeaders['X-Internal-API-Key'] = INTERNAL_API_KEY;
    } else if (isSupabaseStorage && SUPABASE_KEY && !validatedMediaUrl.includes('/storage/v1/object/sign/')) {
        // En bucket privado, /storage/v1/object/public/albaranes/... devuelve error; usar endpoint autenticado /storage/v1/object/albaranes/...
        downloadUrl = validatedMediaUrl.replace('/storage/v1/object/public/albaranes/', '/storage/v1/object/albaranes/');
        dlHeaders['apikey'] = SUPABASE_KEY;
        dlHeaders['Authorization'] = `Bearer ${SUPABASE_KEY}`;
    }
    const dlRes = await axios.get(downloadUrl, {
        headers: dlHeaders,
        responseType: 'arraybuffer',
        timeout: 25000,
        maxContentLength: MAX_INCOMING_MEDIA_BYTES,
        maxRedirects: 0,
    });
    const buffer = Buffer.from(dlRes.data);
    if (!buffer || buffer.length === 0) {
        throw new Error('El archivo multimedia descargado está vacío.');
    }

    const effectiveMime = String(mimetype || dlRes.headers?.['content-type'] || '').split(';')[0].trim();
    const kind = String(media_type || '').toLowerCase() || (effectiveMime.startsWith('image/') ? 'image' : effectiveMime.startsWith('audio/') ? 'audio' : 'document');
    const cleanCaption = String(caption || '').trim();

    let messagePayload;
    if (kind === 'image') {
        messagePayload = {
            image: buffer,
            mimetype: effectiveMime || 'image/jpeg',
            ...(cleanCaption ? { caption: cleanCaption } : {}),
        };
    } else if (kind === 'audio') {
        messagePayload = {
            audio: buffer,
            mimetype: effectiveMime || 'audio/ogg; codecs=opus',
            ptt: false,
        };
    } else {
        messagePayload = {
            document: buffer,
            mimetype: effectiveMime || 'application/pdf',
            fileName: filename || 'documento.pdf',
            ...(cleanCaption ? { caption: cleanCaption } : {}),
        };
    }

    console.log(`[GW-MEDIA] Enviando ${kind} (${buffer.length} bytes) a ${jid}...`);
    const sentResult = await sock.sendMessage(jid, messagePayload);
    if (sentResult?.key?.id) {
        sentFromAppIds.add(sentResult.key.id);
        setTimeout(() => sentFromAppIds.delete(sentResult.key.id), 10 * 60 * 1000);
    }

    return { jid, messageId: sentResult?.key?.id };
}

// 2b. Sincronizar lista de grupos y nombres de WhatsApp bajo demanda
app.post('/api/whatsapp/sync-groups', async (req, res) => {
    try {
        if (connectionStatus !== 'connected' || !sock) {
            return res.status(400).json({ error: 'WhatsApp no está conectado.' });
        }
        const groups = await fetchAndSyncAllGroups();
        res.json({ success: true, count: groups.length, groups });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 2b-bis. Sincronizar historial de chats (global o de un chat específico) bajo demanda
app.post('/api/whatsapp/sync-history', async (req, res) => {
    try {
        const { phone = null, count = 50 } = req.body || {};
        const result = await syncHistoryOnDemand({ phone, count });
        res.json(result);
    } catch (error) {
        const isNotConnected = String(error?.message || '').toLowerCase().includes('conectado');
        res.status(isNotConnected ? 400 : 500).json({ error: error.message || 'Error sincronizando historial.' });
    }
});

// 2. Enviar mensaje directo al conductor o grupo (HTTP Endpoint)
app.post('/api/whatsapp/send-direct', async (req, res) => {
    const { phone, text, pedido_id, reply_jid, from_bot, simulate_typing_ms } = req.body;
    try {
        const result = await sendWhatsAppMessageInternal({ phone, text, pedido_id, reply_jid, from_bot, simulate_typing_ms });
        res.json({ success: true, jid: result.jid, messageId: result.messageId, message: 'Mensaje enviado.' });
    } catch (error) {
        console.error('[GW] Error enviando mensaje HTTP:', error.message);
        res.status(error.message.includes('conectado') ? 400 : 500).json({ error: error.message });
    }
});

// 2c. Enviar archivo multimedia (imagen, PDF, documento, audio) al conductor o grupo
app.post('/api/whatsapp/send-media', async (req, res) => {
    const { phone, media_url, media_type, mimetype, filename, caption, pedido_id, reply_jid } = req.body || {};
    try {
        const result = await sendWhatsAppMediaInternal({
            phone,
            media_url,
            media_type,
            mimetype,
            filename,
            caption,
            pedido_id,
            reply_jid,
        });
        res.json({ success: true, jid: result.jid, messageId: result.messageId, message: 'Adjunto enviado.' });
    } catch (error) {
        console.error('[GW-MEDIA] Error enviando adjunto HTTP:', error.message);
        res.status(error.message.includes('conectado') ? 400 : 500).json({ error: error.message });
    }
});

// 3. Procesadores asíncronos desacoplados de cola Outbox en Supabase:
// - processSystemCommandsOutbox: comandos pesados (sync historial/grupos/QR) nunca bloquean mensajes de gestores.
// - processOutbox: despacha hasta 4 chats distintos en paralelo (preservando orden estricto dentro del mismo chat).
let isProcessingSystemCmds = false;
async function processSystemCommandsOutbox() {
    if (!supabase || isProcessingSystemCmds) return 0;
    isProcessingSystemCmds = true;
    let processedCount = 0;
    try {
        const { data: sysCmds, error } = await supabase
            .from('whatsapp_outbox')
            .select('*')
            .eq('status', 'pending')
            .eq('phone', 'SYSTEM_COMMAND')
            .order('created_at', { ascending: true })
            .limit(5);

        if (error || !sysCmds || sysCmds.length === 0) return 0;
        processedCount = sysCmds.length;

        for (const item of sysCmds) {
            try {
                console.log(`[GW-OUTBOX] Procesando comando de sistema: ${item.text}...`);
                if (item.text === 'COMMAND_SYNC_GROUPS') {
                    await fetchAndSyncAllGroups();
                } else if (item.text === 'COMMAND_SYNC_HISTORY' || String(item.text || '').startsWith('COMMAND_SYNC_HISTORY:')) {
                    const targetPhone = String(item.text || '').includes(':')
                        ? String(item.text).slice('COMMAND_SYNC_HISTORY:'.length).trim()
                        : null;
                    await syncHistoryOnDemand({ phone: targetPhone || null, count: 50 });
                } else if (item.text === 'COMMAND_PRELOAD_LIDS') {
                    await preloadLidMap();
                    syncLidMapToSupabaseDebounced();
                } else if (item.text === 'COMMAND_RELOAD_LIDS') {
                    await restoreLidMapFromSupabase();
                } else if (item.text === 'COMMAND_LOGOUT') {
                    if (sock) {
                        try { await sock.logout(); } catch (_) {}
                    }
                    await restartWhatsAppForFreshQr(true);
                } else if (item.text === 'COMMAND_RESTART' || item.text === 'COMMAND_FORCE_QR') {
                    await restartWhatsAppForFreshQr(true);
                }

                await supabase
                    .from('whatsapp_outbox')
                    .update({ status: 'sent', processed_at: new Date().toISOString() })
                    .eq('id', item.id);
            } catch (err) {
                console.error(`[GW-OUTBOX] Error comando de sistema ${item.id}:`, err.message);
                await supabase
                    .from('whatsapp_outbox')
                    .update({ status: 'failed', error: err.message, processed_at: new Date().toISOString() })
                    .eq('id', item.id);
            }
        }
    } catch (e) {
        console.error('[GW-OUTBOX] Excepción en bucle system commands:', e.message);
    } finally {
        isProcessingSystemCmds = false;
    }
    return processedCount;
}

let isProcessingOutbox = false;
async function processOutbox() {
    if (!supabase || isProcessingOutbox) return 0;
    if (connectionStatus !== 'connected' || !sock) return 0;
    isProcessingOutbox = true;
    let processedCount = 0;
    try {
        const { data: normalPending, error } = await supabase
            .from('whatsapp_outbox')
            .select('*')
            .eq('status', 'pending')
            .neq('phone', 'SYSTEM_COMMAND')
            .order('created_at', { ascending: true })
            .limit(12);

        if (error) {
            if (!error.message?.includes('does not exist')) {
                console.error('[GW-OUTBOX] Error consultando outbox:', error.message);
            }
            return 0;
        }

        const pending = normalPending || [];
        if (pending.length === 0) return 0;
        processedCount = pending.length;

        // Agrupar por teléfono para mantener orden estricto por chat, pero despachar hasta 4 chats distintos en paralelo
        const byPhone = new Map();
        for (const item of pending) {
            const key = String(item.phone || '').trim();
            if (!byPhone.has(key)) byPhone.set(key, []);
            byPhone.get(key).push(item);
        }

        const phoneQueues = Array.from(byPhone.values());
        const MAX_PARALLEL_CHATS = 4;

        const dispatchSingleItem = async (item) => {
            try {
                const { data: claimed } = await supabase
                    .from('whatsapp_outbox')
                    .update({ status: 'processing' })
                    .eq('id', item.id)
                    .eq('status', 'pending')
                    .select('id');
                if (!claimed || claimed.length === 0) return;

                console.log(`[GW-OUTBOX] Despachando mensaje encolado ${item.id} para ${maskPhoneForLog(item.phone)}...`);
                if (typeof item.text === 'string' && item.text.startsWith('__MEDIA_PAYLOAD__:')) {
                    const mediaMeta = JSON.parse(item.text.slice('__MEDIA_PAYLOAD__:'.length));
                    await sendWhatsAppMediaInternal({
                        phone: item.phone,
                        media_url: mediaMeta.media_url,
                        media_type: mediaMeta.media_type,
                        mimetype: mediaMeta.mimetype,
                        filename: mediaMeta.filename,
                        caption: mediaMeta.caption || '',
                        pedido_id: item.pedido_id,
                        reply_jid: item.reply_jid,
                    });
                } else {
                    await sendWhatsAppMessageInternal({
                        phone: item.phone,
                        text: item.text,
                        pedido_id: item.pedido_id,
                        reply_jid: item.reply_jid,
                        from_bot: true,
                    });
                }
                await supabase
                    .from('whatsapp_outbox')
                    .update({ status: 'sent', processed_at: new Date().toISOString() })
                    .eq('id', item.id);
                console.log(`[GW-OUTBOX] Mensaje ${item.id} enviado exitosamente a WhatsApp.`);
            } catch (err) {
                console.error(`[GW-OUTBOX] Error enviando mensaje ${item.id}:`, err.message);
                await supabase
                    .from('whatsapp_outbox')
                    .update({ status: 'failed', error: err.message, processed_at: new Date().toISOString() })
                    .eq('id', item.id);
            }
        };

        for (let i = 0; i < phoneQueues.length; i += MAX_PARALLEL_CHATS) {
            const slice = phoneQueues.slice(i, i + MAX_PARALLEL_CHATS);
            await Promise.allSettled(
                slice.map(async (itemsForPhone) => {
                    for (const item of itemsForPhone) {
                        await dispatchSingleItem(item);
                    }
                })
            );
        }
    } catch (e) {
        console.error('[GW-OUTBOX] Excepción en bucle outbox:', e.message);
    } finally {
        isProcessingOutbox = false;
    }
    return processedCount;
}

// Planificadores con espera progresiva (backoff adaptativo) para reducir consultas en inactividad
// manteniendo respuesta rápida (700ms) y orden estricto por chat cuando hay tráfico.
const OUTBOX_BACKOFF_STEPS_MS = [700, 1500, 3000, 6000, 10000];
const SYSCMD_BACKOFF_STEPS_MS = [2000, 4000, 8000, 15000];
let outboxBackoffIdx = 0;
let sysCmdBackoffIdx = 0;
let outboxPollTimer = null;
let sysCmdPollTimer = null;

function scheduleOutboxPoll(delayMs) {
    if (outboxPollTimer) clearTimeout(outboxPollTimer);
    outboxPollTimer = setTimeout(async () => {
        const count = await processOutbox();
        if (count > 0) {
            outboxBackoffIdx = 0;
        } else {
            outboxBackoffIdx = Math.min(outboxBackoffIdx + 1, OUTBOX_BACKOFF_STEPS_MS.length - 1);
        }
        scheduleOutboxPoll(OUTBOX_BACKOFF_STEPS_MS[outboxBackoffIdx]);
    }, delayMs);
}

function wakeOutboxPoller() {
    outboxBackoffIdx = 0;
    if (supabase) scheduleOutboxPoll(OUTBOX_BACKOFF_STEPS_MS[0]);
}

function scheduleSysCmdPoll(delayMs) {
    if (sysCmdPollTimer) clearTimeout(sysCmdPollTimer);
    sysCmdPollTimer = setTimeout(async () => {
        const count = await processSystemCommandsOutbox();
        if (count > 0) {
            sysCmdBackoffIdx = 0;
        } else {
            sysCmdBackoffIdx = Math.min(sysCmdBackoffIdx + 1, SYSCMD_BACKOFF_STEPS_MS.length - 1);
        }
        scheduleSysCmdPoll(SYSCMD_BACKOFF_STEPS_MS[sysCmdBackoffIdx]);
    }, delayMs);
}

// 4. Logout / Desconectar (sin race condition y con regeneración inmediata de QR)
app.post('/api/whatsapp/logout', async (req, res) => {
    try {
        console.log('[GW] Solicitud directa de desvinculación (Logout)...');
        const oldSock = sock;
        if (oldSock) {
            // Desacoplar listeners ANTES de logout para evitar doble restart en connection.update
            try { oldSock.ev?.removeAllListeners(); } catch (_) {}
            try {
                await Promise.race([
                    oldSock.logout(),
                    new Promise((resolve) => setTimeout(resolve, 1500)),
                ]);
            } catch (err) {
                console.warn('[GW] Advertencia en sock.logout():', err?.message || err);
            }
        }
        await restartWhatsAppForFreshQr(true);
        res.json({ success: true, status: 'connecting', message: 'Sesión desvinculada. Generando nuevo código QR...' });
    } catch (e) {
        console.error('[GW] Error general en logout:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// 3b. Recuperación automática de filas atascadas en 'processing' tras caída inesperada
async function recoverStuckOutboxItems() {
    if (!supabase) return;
    try {
        const cutoffIso = new Date(Date.now() - 90 * 1000).toISOString();
        const { data, error } = await supabase
            .from('whatsapp_outbox')
            .update({ status: 'pending' })
            .eq('status', 'processing')
            .lt('created_at', cutoffIso)
            .select('id');
        if (!error && Array.isArray(data) && data.length > 0) {
            console.warn(`[GW-OUTBOX] Recuperados ${data.length} mensajes atascados en 'processing' -> 'pending'.`);
            wakeOutboxPoller();
        }
    } catch (e) {
        console.warn('[GW-OUTBOX] Advertencia en recoverStuckOutboxItems:', e.message);
    }
}

// ─── Arranque ─────────────────────────────────────────────────────────────────
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor de WhatsApp local corriendo en http://0.0.0.0:${PORT}`);
    cleanupOldTmpFiles();
    setInterval(cleanupOldTmpFiles, 6 * 60 * 60 * 1000);
    // Drenar cola persistente de mensajes entrantes (HTTP 202) tras arranque y de forma periódica
    setTimeout(() => { drainIncomingRetryQueue().catch(() => {}); }, 3000);
    setInterval(() => { drainIncomingRetryQueue().catch(() => {}); }, 15000);
    // Restaurar respaldo LID en paralelo sin retrasar la generación de QR/conexión
    restoreLidMapFromSupabase();
    startWhatsApp();
    if (supabase) {
        recoverStuckOutboxItems();
        setInterval(recoverStuckOutboxItems, 60000);
        scheduleSysCmdPoll(SYSCMD_BACKOFF_STEPS_MS[0]);
        scheduleOutboxPoll(OUTBOX_BACKOFF_STEPS_MS[0]);
        setInterval(async () => {
            if (connectionStatus !== 'connected') return;

            // Watchdog anti-zombi: verificar que el WebSocket de Baileys siga realmente abierto y vivo
            const ws = sock?.ws;
            const wsClosed = !sock || !ws || Boolean(ws.isClosed) || (typeof ws.readyState === 'number' && ws.readyState !== 1);
            if (wsClosed) {
                console.warn('[GW-WATCHDOG] WebSocket de Baileys cerrado silenciosamente mientras estado=connected. Reconectando...');
                connectionStatus = 'connecting';
                consecutiveHealthFailures = 0;
                closeSocketCleanly();
                syncStateToSupabase();
                reconnectTimer = setTimeout(startWhatsApp, 1000);
                return;
            }

            // Si pasaron >90s sin tráfico ni pong real del WebSocket, hacer sonda activa ligera
            const idleMs = Date.now() - lastWsActivityAt;
            if (idleMs > 90000) {
                let probeOk = false;
                try {
                    if (typeof ws.ping === 'function') {
                        ws.ping();
                    }
                    await Promise.race([
                        sock.sendPresenceUpdate('available'),
                        new Promise((_, reject) => setTimeout(() => reject(new Error('presence_timeout')), 10000)),
                    ]);
                    probeOk = true;
                } catch (probeErr) {
                    console.warn(`[GW-WATCHDOG] Sonda de salud falló (${probeErr?.message || probeErr}) [fallo #${consecutiveHealthFailures + 1}]`);
                }

                if (probeOk) {
                    lastWsActivityAt = Date.now();
                    consecutiveHealthFailures = 0;
                } else {
                    consecutiveHealthFailures += 1;
                    if (consecutiveHealthFailures >= 2) {
                        console.warn('[GW-WATCHDOG] Socket zombi confirmado tras 2 sondas fallidas. Forzando reconexión limpia...');
                        connectionStatus = 'connecting';
                        consecutiveHealthFailures = 0;
                        closeSocketCleanly();
                        syncStateToSupabase();
                        reconnectTimer = setTimeout(startWhatsApp, 1200);
                        return;
                    }
                }
            }

            syncStateToSupabase();
        }, 30000);
    }
});
