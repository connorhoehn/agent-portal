// Slide pictures (K-1): each tenant's upload route, the raw body with the file's own type, and the server's refusal sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeckApiError, deckOpPaths, uploadDeckImage } from '../deckApi.ts';

test('each tenant uploads under its own deck route', () => {
  assert.equal(deckOpPaths.images('orgiq', 'idk 1'), '/api/initiative-decks/idk%201/images');
  assert.equal(deckOpPaths.images('assessment', 'd1'), '/api/assessment/decks/d1/images');
  assert.equal(deckOpPaths.images('pipelines', 'd1'), '/api/pipelines/decks/d1/images');
  assert.equal(deckOpPaths.images('social', 'd1'), '/api/chat/decks/d1/images');
});

test('the file goes as the raw body with its own type; a refusal keeps the server\'s sentence', async () => {
  const file = new File([new Uint8Array([0x89, 0x50])], 'office.png', { type: 'image/png' });
  const sent: Array<{ url: string; type: string | null; body: unknown }> = [];
  const ok = (async (url: string, init: RequestInit) => {
    sent.push({ url, type: new Headers(init.headers).get('Content-Type'), body: init.body });
    return new Response(JSON.stringify({ assetId: 'img-1', contentType: 'image/png', width: 4, height: 3, bytes: 2 }), { status: 201 });
  }) as typeof fetch;
  const out = await uploadDeckImage('social', 'sdk-1', file, ok);
  assert.equal(out.assetId, 'img-1');
  assert.deepEqual(sent.map(s => [s.url, s.type, s.body === file]), [['/api/chat/decks/sdk-1/images', 'image/png', true]]);
  const refused = (async () => new Response(JSON.stringify({ error: 'A slide picture must be a PNG or JPEG file.' }), { status: 415 })) as unknown as typeof fetch;
  await assert.rejects(uploadDeckImage('social', 'sdk-1', file, refused), (e: unknown) => e instanceof DeckApiError && /PNG or JPEG/.test(e.message));
});
