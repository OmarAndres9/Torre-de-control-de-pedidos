import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { IncomingRetryQueue } from '../incomingRetryQueue.js';

function makeTempQueuePath(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-retry-queue-'));
    return path.join(dir, `${name}.json`);
}

test('enqueue persiste en disco y sobrevive reinicio del gateway sin duplicar message_id', () => {
    const queueFile = makeTempQueuePath('persist');
    let now = 1_000_000;
    const q1 = new IncomingRetryQueue(queueFile, {
        backoffStepsMs: [1000, 2000, 5000],
        nowFn: () => now,
    });

    const payload = {
        message_id: 'wamid-202-persist-1',
        telefono: '34600111222',
        texto: 'Llego al muelle en 10 min',
        albaran_url: null,
    };

    assert.equal(q1.enqueue(payload, { lastStatus: 202 }), true);
    // Re-encolar el mismo message_id NO duplica entradas
    assert.equal(q1.enqueue(payload, { lastStatus: 202 }), false);
    assert.equal(q1.size(), 1);
    assert.equal(fs.existsSync(queueFile), true);

    // Simular reinicio del proceso cargando una nueva instancia desde el mismo archivo
    const q2 = new IncomingRetryQueue(queueFile, {
        backoffStepsMs: [1000, 2000, 5000],
        nowFn: () => now,
    });
    assert.equal(q2.size(), 1);
    assert.equal(q2.has('wamid-202-persist-1'), true);
    assert.equal(q2.getAll()[0].payload.texto, 'Llego al muelle en 10 min');
});

test('mientras el backend responde 202 no descarta el mensaje; al responder 200 lo entrega y limpia sin duplicar', async () => {
    const queueFile = makeTempQueuePath('retry-202');
    let now = 2_000_000;
    const q = new IncomingRetryQueue(queueFile, {
        backoffStepsMs: [1000, 2000, 4000],
        nowFn: () => now,
    });

    const payload = {
        message_id: 'wamid-202-loop-2',
        telefono: '34600999888',
        texto: 'Foto del albarán enviada',
        albaran_url: '/api/pedidos/albaranes/a1.pdf',
    };
    q.enqueue(payload, { lastStatus: 202, initialDelayMs: 0 });

    let calls = 0;
    const seenIds = [];
    const deliverFn = async (p) => {
        calls += 1;
        seenIds.push(p.message_id);
        // Primeros 3 intentos siguen devolviendo 202 (en vuelo)
        if (calls <= 3) {
            return { delivered: false, inFlight: true, status: 202 };
        }
        // En el 4º intento el backend responde 200 (processed o already_processed)
        return { delivered: true, inFlight: false, status: 200 };
    };

    // Intento 1 -> 202 (permanece en cola y en disco)
    let r = await q.processDue(deliverFn);
    assert.equal(r.stillInFlight, 1);
    assert.equal(r.remaining, 1);
    assert.equal(q.has('wamid-202-loop-2'), true);

    // Antes de vencer el backoff no vuelve a disparar
    r = await q.processDue(deliverFn);
    assert.equal(r.processed, 0);
    assert.equal(calls, 1);

    // Intento 2 -> 202 (NO descartado)
    now += 2500;
    r = await q.processDue(deliverFn);
    assert.equal(r.stillInFlight, 1);
    assert.equal(r.remaining, 1);

    // Intento 3 -> 202 (NO descartado)
    now += 5000;
    r = await q.processDue(deliverFn);
    assert.equal(r.stillInFlight, 1);
    assert.equal(r.remaining, 1);

    // Intento 4 -> 200 (entregado y limpiado de memoria + disco)
    now += 5000;
    r = await q.processDue(deliverFn);
    assert.equal(r.delivered, 1);
    assert.equal(r.remaining, 0);
    assert.equal(q.size(), 0);
    assert.deepEqual(seenIds, [
        'wamid-202-loop-2',
        'wamid-202-loop-2',
        'wamid-202-loop-2',
        'wamid-202-loop-2',
    ]);

    // Verificar que en disco también quedó vacía
    const qReload = new IncomingRetryQueue(queueFile, { nowFn: () => now });
    assert.equal(qReload.size(), 0);

    // Una nueva pasada ya no vuelve a enviar nada (cero duplicados)
    now += 10_000;
    r = await q.processDue(deliverFn);
    assert.equal(r.processed, 0);
    assert.equal(calls, 4);
});

test('si el guardado de respaldo falla o lanza error, conserva el mensaje y reintenta hasta confirmar éxito', async () => {
    const queueFile = makeTempQueuePath('fallback-confirm');
    let now = 3_000_000;
    const q = new IncomingRetryQueue(queueFile, {
        backoffStepsMs: [1000, 2000],
        maxNonInFlightAttempts: 2,
        nowFn: () => now,
        logger: { warn: () => {}, error: () => {} },
    });

    const payload = {
        message_id: 'wamid-fallback-3',
        telefono: '34600777666',
        texto: 'Albarán enviado',
        albaran_url: '/api/pedidos/albaranes/a3.pdf',
    };
    q.enqueue(payload, { lastStatus: 202, initialDelayMs: 0 });

    const deliverAlways500 = async () => ({ delivered: false, inFlight: false, status: 500 });
    let fallbackAttempts = 0;
    const fallbackFn = async () => {
        fallbackAttempts += 1;
        if (fallbackAttempts === 1) return false;
        if (fallbackAttempts === 2) throw new Error('Supabase temporalmente caído');
        return true;
    };

    // Intento 1 (500): aún por debajo de maxNonInFlightAttempts -> sigue en cola
    await q.processDue(deliverAlways500, fallbackFn);
    assert.equal(fallbackAttempts, 0);
    assert.equal(q.has('wamid-fallback-3'), true);

    // Intento 2 (500): alcanza límite, fallback devuelve false -> NO se borra
    now += 3000;
    await q.processDue(deliverAlways500, fallbackFn);
    assert.equal(fallbackAttempts, 1);
    assert.equal(q.has('wamid-fallback-3'), true);
    assert.equal(new IncomingRetryQueue(queueFile, { nowFn: () => now }).has('wamid-fallback-3'), true);

    // Intento 3 (500): fallback lanza excepción -> NO se borra
    now += 3000;
    await q.processDue(deliverAlways500, fallbackFn);
    assert.equal(fallbackAttempts, 2);
    assert.equal(q.has('wamid-fallback-3'), true);

    // Intento 4 (500): fallback confirma true -> ahora sí se borra de memoria y disco
    now += 3000;
    await q.processDue(deliverAlways500, fallbackFn);
    assert.equal(fallbackAttempts, 3);
    assert.equal(q.size(), 0);
    assert.equal(new IncomingRetryQueue(queueFile, { nowFn: () => now }).size(), 0);
});
