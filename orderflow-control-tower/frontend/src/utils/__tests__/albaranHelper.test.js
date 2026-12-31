import assert from 'node:assert';
import { test } from 'node:test';
import {
  resolverUrlAlbaranAutenticada,
  cargarAlbaranComoBlob,
  extraerMediaDeTextoChat,
} from '../albaranHelper.js';

test('resolverUrlAlbaranAutenticada maneja rutas internas, URLs públicas heredadas, chat_media y blob/data URLs', () => {
  const internal = resolverUrlAlbaranAutenticada('/api/pedidos/albaranes/albaran_123.jpg', '28001');
  assert.deepStrictEqual(internal, {
    fetchUrl: '/api/pedidos/albaranes/albaran_123.jpg',
    requiresAuth: true,
    isDataUrl: false,
  });

  const legacyWithPedido = resolverUrlAlbaranAutenticada(
    'https://demo.supabase.co/storage/v1/object/public/albaranes/albaran_old.pdf',
    '28001'
  );
  assert.deepStrictEqual(legacyWithPedido, {
    fetchUrl: '/api/pedidos/28001/albaran-archivo',
    requiresAuth: true,
    isDataUrl: false,
  });

  // Adjunto de chat heredado (chat_media/...) va siempre a /api/pedidos/albaranes/chat_media/...
  const legacyChatMedia = resolverUrlAlbaranAutenticada(
    'https://demo.supabase.co/storage/v1/object/public/albaranes/chat_media/34600112233/nota.ogg',
    '28001'
  );
  assert.deepStrictEqual(legacyChatMedia, {
    fetchUrl: '/api/pedidos/albaranes/chat_media/34600112233/nota.ogg',
    requiresAuth: true,
    isDataUrl: false,
  });

  const dataUrl = resolverUrlAlbaranAutenticada('data:application/pdf;base64,JVBERi0=');
  assert.strictEqual(dataUrl.isDataUrl, true);
  assert.strictEqual(dataUrl.requiresAuth, false);

  const blobUrl = resolverUrlAlbaranAutenticada('blob:http://localhost:3000/abc-123');
  assert.strictEqual(blobUrl.isDataUrl, true);
  assert.strictEqual(blobUrl.requiresAuth, false);
});

test('extraerMediaDeTextoChat detecta fotos, audios, PDF y documentos en rutas privadas y URLs antiguas', () => {
  const rImg = extraerMediaDeTextoChat('📷 Foto recibida\n/api/pedidos/albaranes/chat_media/34600/foto.jpg');
  assert.strictEqual(rImg.imageUrl, '/api/pedidos/albaranes/chat_media/34600/foto.jpg');

  const rAudio = extraerMediaDeTextoChat('🎙️ Audio adjunto\n/api/pedidos/albaranes/chat_media/34600/nota.ogg');
  assert.strictEqual(rAudio.audioUrl, '/api/pedidos/albaranes/chat_media/34600/nota.ogg');
  assert.strictEqual(rAudio.imageUrl, null);

  const rPdf = extraerMediaDeTextoChat('📄 Albarán\n/api/pedidos/albaranes/chat_media/34600/albaran.pdf');
  assert.strictEqual(rPdf.pdfUrl, '/api/pedidos/albaranes/chat_media/34600/albaran.pdf');
  assert.strictEqual(rPdf.imageUrl, null);

  const rDocLegacy = extraerMediaDeTextoChat('Adjunto: https://demo.supabase.co/storage/v1/object/public/albaranes/chat_media/34600/planilla.xlsx');
  assert.strictEqual(rDocLegacy.docUrl, 'https://demo.supabase.co/storage/v1/object/public/albaranes/chat_media/34600/planilla.xlsx');
  assert.strictEqual(rDocLegacy.imageUrl, null);
});

test('cargarAlbaranComoBlob envía Authorization Bearer y detecta imagen, audio y PDF', async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  globalThis.window = {
    URL: {
      createObjectURL: (blob) => `blob:mock/${blob.type}`,
    },
  };

  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    let mime = 'image/jpeg';
    if (url.includes('albaran-archivo') || url.endsWith('.pdf')) mime = 'application/pdf';
    if (url.endsWith('.ogg')) mime = 'audio/ogg';
    return {
      ok: true,
      status: 200,
      headers: { get: () => mime },
      blob: async () => ({ type: mime }),
    };
  };

  try {
    const resImg = await cargarAlbaranComoBlob('/api/pedidos/albaranes/foto.jpg', '28001', 'tok-secret-qa');
    assert.strictEqual(resImg.isPdf, false);
    assert.strictEqual(resImg.isAudio, false);
    assert.strictEqual(resImg.needsRevoke, true);
    assert.strictEqual(calls[0].opts.headers.Authorization, 'Bearer tok-secret-qa');

    const resPdf = await cargarAlbaranComoBlob(
      'https://demo.supabase.co/storage/v1/object/public/albaranes/doc.pdf',
      '28001',
      'tok-secret-qa'
    );
    assert.strictEqual(resPdf.isPdf, true);
    assert.strictEqual(calls[1].url, '/api/pedidos/28001/albaran-archivo');
    assert.strictEqual(calls[1].opts.headers.Authorization, 'Bearer tok-secret-qa');

    const resAudio = await cargarAlbaranComoBlob(
      'https://demo.supabase.co/storage/v1/object/public/albaranes/chat_media/34600/nota.ogg',
      '28001',
      'tok-secret-qa'
    );
    assert.strictEqual(resAudio.isAudio, true);
    assert.strictEqual(calls[2].url, '/api/pedidos/albaranes/chat_media/34600/nota.ogg');
    assert.strictEqual(calls[2].opts.headers.Authorization, 'Bearer tok-secret-qa');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});
