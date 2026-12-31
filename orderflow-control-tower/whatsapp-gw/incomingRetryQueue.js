// ==============================================================================
// COLA PERSISTENTE DE REINTENTOS PARA MENSAJES ENTRANTES (HTTP 202 / EN VUELO)
// Evita descartar mensajes si tras los reintentos rápidos el backend sigue en 202.
// Garantiza persistencia en disco (sobrevive reinicios) y deduplicación por message_id.
// ==============================================================================

import fs from 'fs';
import path from 'path';

const DEFAULT_BACKOFF_STEPS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const DEFAULT_MAX_QUEUE_SIZE = 500;
const DEFAULT_MAX_NON_INFLIGHT_ATTEMPTS = 5;

export class IncomingRetryQueue {
    constructor(filePath, options = {}) {
        this.filePath = path.resolve(filePath);
        this.backoffStepsMs = Array.isArray(options.backoffStepsMs) && options.backoffStepsMs.length > 0
            ? options.backoffStepsMs
            : DEFAULT_BACKOFF_STEPS_MS;
        this.maxQueueSize = Number(options.maxQueueSize) || DEFAULT_MAX_QUEUE_SIZE;
        this.maxNonInFlightAttempts = Number(options.maxNonInFlightAttempts) || DEFAULT_MAX_NON_INFLIGHT_ATTEMPTS;
        this.nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
        this.logger = options.logger || console;

        /** @type {Map<string, object>} */
        this.items = new Map();
        this._draining = false;
        this._loadFromDisk();
    }

    _ensureDir() {
        const dir = path.dirname(this.filePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }

    _loadFromDisk() {
        try {
            if (!fs.existsSync(this.filePath)) return;
            const raw = fs.readFileSync(this.filePath, 'utf8');
            if (!raw || !raw.trim()) return;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;
            for (const entry of parsed) {
                if (!entry || !entry.message_id || !entry.payload) continue;
                this.items.set(String(entry.message_id), {
                    message_id: String(entry.message_id),
                    payload: entry.payload,
                    attempts: Number(entry.attempts) || 0,
                    nonInFlightFailures: Number(entry.nonInFlightFailures) || 0,
                    enqueuedAt: Number(entry.enqueuedAt) || this.nowFn(),
                    nextRetryAt: Number(entry.nextRetryAt) || this.nowFn(),
                    lastStatus: entry.lastStatus ?? 202,
                    reason: entry.reason || 'in_flight_202',
                });
            }
        } catch (err) {
            this.logger.warn(`[GW-RETRY-QUEUE] No se pudo cargar cola persistente (${this.filePath}): ${err?.message || err}`);
        }
    }

    _persistToDisk() {
        try {
            this._ensureDir();
            const serialized = JSON.stringify(Array.from(this.items.values()), null, 2);
            const tmpPath = `${this.filePath}.tmp`;
            fs.writeFileSync(tmpPath, serialized, 'utf8');
            try {
                fs.renameSync(tmpPath, this.filePath);
            } catch (_) {
                fs.writeFileSync(this.filePath, serialized, 'utf8');
                try { fs.unlinkSync(tmpPath); } catch (_) {}
            }
        } catch (err) {
            this.logger.error(`[GW-RETRY-QUEUE] Error persistiendo cola en ${this.filePath}: ${err?.message || err}`);
        }
    }

    _nextDelayMs(attempts) {
        const idx = Math.min(Math.max(0, attempts), this.backoffStepsMs.length - 1);
        return this.backoffStepsMs[idx];
    }

    size() {
        return this.items.size;
    }

    has(messageId) {
        return this.items.has(String(messageId || ''));
    }

    getAll() {
        return Array.from(this.items.values());
    }

    /**
     * Encola un mensaje entrante (deduplicando por message_id) y lo persiste en disco.
     */
    enqueue(payload, meta = {}) {
        if (!payload || typeof payload !== 'object') return false;
        const msgId = String(payload.message_id || meta.message_id || '').trim();
        if (!msgId) return false;

        const now = this.nowFn();
        const existing = this.items.get(msgId);
        if (existing) {
            existing.payload = { ...existing.payload, ...payload, message_id: msgId };
            existing.lastStatus = meta.lastStatus ?? existing.lastStatus;
            existing.reason = meta.reason || existing.reason;
            existing.nextRetryAt = Math.min(existing.nextRetryAt, now + this._nextDelayMs(existing.attempts));
            this._persistToDisk();
            return false;
        }

        // Acotar tamaño máximo eliminando el registro más antiguo si se supera el límite
        if (this.items.size >= this.maxQueueSize) {
            const oldestKey = this.items.keys().next().value;
            if (oldestKey) this.items.delete(oldestKey);
        }

        const initialDelay = typeof meta.initialDelayMs === 'number'
            ? Math.max(0, meta.initialDelayMs)
            : this._nextDelayMs(0);

        this.items.set(msgId, {
            message_id: msgId,
            payload: { ...payload, message_id: msgId },
            attempts: 0,
            nonInFlightFailures: 0,
            enqueuedAt: now,
            nextRetryAt: now + initialDelay,
            lastStatus: meta.lastStatus ?? 202,
            reason: meta.reason || 'in_flight_202',
        });
        this._persistToDisk();
        return true;
    }

    /**
     * Reintenta los mensajes vencidos usando deliverFn(payload).
     * - delivered=true (HTTP 200 processed o already_processed): elimina de la cola.
     * - inFlight=true (HTTP 202): mantiene en cola con backoff exponencial (nunca descarta).
     * - Error no-202: reintenta hasta maxNonInFlightAttempts y luego delega a fallbackFn si existe.
     */
    async processDue(deliverFn, fallbackFn = null) {
        if (this._draining || this.items.size === 0) {
            return { processed: 0, delivered: 0, stillInFlight: 0, failed: 0, remaining: this.items.size };
        }
        this._draining = true;
        let processed = 0;
        let delivered = 0;
        let stillInFlight = 0;
        let failed = 0;
        let dirty = false;

        try {
            const now = this.nowFn();
            const dueItems = Array.from(this.items.values())
                .filter(item => item.nextRetryAt <= now)
                .sort((a, b) => a.enqueuedAt - b.enqueuedAt);

            for (const item of dueItems) {
                processed += 1;
                let res = { delivered: false, inFlight: false };
                try {
                    res = (await deliverFn(item.payload)) || { delivered: false, inFlight: false };
                } catch (err) {
                    res = { delivered: false, inFlight: false, error: err?.message || String(err) };
                }

                if (res.delivered) {
                    this.items.delete(item.message_id);
                    delivered += 1;
                    dirty = true;
                    continue;
                }

                item.attempts += 1;
                const retryNow = this.nowFn();

                if (res.inFlight) {
                    // Sigue en 202 (en vuelo): NO descartar nunca; reprogramar con backoff
                    item.lastStatus = 202;
                    item.nonInFlightFailures = 0;
                    item.nextRetryAt = retryNow + this._nextDelayMs(item.attempts);
                    stillInFlight += 1;
                    dirty = true;
                    continue;
                }

                // Fallo distinto de 202 (5xx/red)
                item.lastStatus = res.status ?? 0;
                item.nonInFlightFailures += 1;
                failed += 1;
                dirty = true;

                if (item.nonInFlightFailures >= this.maxNonInFlightAttempts) {
                    let fallbackConfirmed = false;
                    if (typeof fallbackFn === 'function') {
                        try {
                            fallbackConfirmed = (await fallbackFn(item.payload)) === true;
                        } catch (fbErr) {
                            this.logger.error(`[GW-RETRY-QUEUE] Error ejecutando fallback para ${item.message_id}: ${fbErr?.message || fbErr}`);
                        }
                    }
                    if (fallbackConfirmed) {
                        this.items.delete(item.message_id);
                    } else {
                        item.nextRetryAt = retryNow + this._nextDelayMs(item.attempts);
                    }
                } else {
                    item.nextRetryAt = retryNow + this._nextDelayMs(item.attempts);
                }
            }

            if (dirty) {
                this._persistToDisk();
            }
        } finally {
            this._draining = false;
        }

        return { processed, delivered, stillInFlight, failed, remaining: this.items.size };
    }
}
