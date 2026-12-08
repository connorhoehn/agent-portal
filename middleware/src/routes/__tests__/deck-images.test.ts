// Deck pictures (ledger K-1): the upload check (type, size, metadata stripped,
// content-hash id), the stores (memory and disk; S3 is never reached here), and
// the routes on an assessment review deck: whoever may save uploads, whoever may
// open the deck reads the bytes through the deck route, another tenant is
// refused, and a slide naming the picture is drawn with it in the preview and
// the PowerPoint file.

jest.mock('../../lib/live-principal.js', () => ({
  ...jest.requireActual('../../lib/live-principal.js'),
  currentLiveSession: async (session: unknown) => session,
}));
jest.mock('../../config.js', () => ({
  config: { auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: ['ViewAssessment', 'ScoreAssessment', 'RunAssessmentAgent'] },
    { id: 'assessment-reader', tenant: 'assessment', label: 'Reader', summary: '', capabilities: ['ViewAssessment'] },
    { id: 'sme', tenant: 'orgiq', label: 'SME', summary: '', capabilities: ['DispatchAgentRun'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import express from 'express';
import JSZip from 'jszip';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import type { Session } from '../../lib/session.js';
import { completeRun, getRun } from '../../providers/assessment.js';
import { mockDeckRunResult } from '../../providers/assessment-decks.js';
import { assessmentDecksFixture, assessmentDeckRevisionsFixture } from '../../mock/assessment-decks.js';
import { hidePptxNodeDetection } from '../../test-support/pptxTestEnv.js';
import {
  checkDeckImageUpload, deckAssetStoreFromEnv, diskDeckAssetStore, memoryDeckAssetStore, removeDeckAssets, setDeckAssetStoreForTests, specAssetIds,
} from '../../lib/deck-shared/assets.js';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A w x h RGB PNG of one colour, with a text chunk standing in for metadata. */
function png(w = 4, h = 3, rgb: [number, number, number] = [200, 40, 40], text = 'Comment\0taken at home'): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('tEXt', Buffer.from(text, 'latin1')),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A JPEG skeleton (SOI, APP0, an EXIF APP1, SOF0, SOS + data): enough for the header checks. */
function jpeg(): Buffer {
  const seg = (marker: number, payload: Buffer) => { const l = Buffer.alloc(2); l.writeUInt16BE(payload.length + 2); return Buffer.concat([Buffer.from([0xff, marker]), l, payload]); };
  const sof = Buffer.from([8, 0, 20, 0, 30, 1, 1, 0x11, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    seg(0xe1, Buffer.from('Exif\0\0GPS 47.6N 122.3W', 'latin1')), seg(0xc0, sof), seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0x34, 0xff, 0xd9])]);
}

describe('deck pictures — the upload check', () => {
  it('keeps a PNG without its text chunks and names it by the hash of what is stored', () => {
    const a = checkDeckImageUpload('image/png', png());
    const b = checkDeckImageUpload('image/png', png(4, 3, [200, 40, 40], 'Author\0someone else'));
    if (!a.ok || !b.ok) throw new Error('refused');
    expect(a.assetId).toMatch(/^img-[0-9a-f]{32}$/);
    expect(a.asset.bytes.includes(Buffer.from('taken at home'))).toBe(false);
    expect(a.assetId).toBe(b.assetId); // same pixels, different metadata: one asset
    expect({ width: a.width, height: a.height }).toEqual({ width: 4, height: 3 });
  });

  it('drops a JPEG’s EXIF segment and reads its size', () => {
    const out = checkDeckImageUpload('image/jpeg', jpeg());
    if (!out.ok) throw new Error(out.reason);
    expect(out.asset.bytes.includes(Buffer.from('GPS'))).toBe(false);
    expect(out.asset.bytes.includes(Buffer.from('JFIF'))).toBe(true);
    expect({ width: out.width, height: out.height }).toEqual({ width: 30, height: 20 });
  });

  it('refuses another type, a type that does not match the bytes, an oversized file or picture, and damaged bytes', () => {
    expect(checkDeckImageUpload('image/svg+xml', Buffer.from('<svg/>'))).toMatchObject({ ok: false, status: 415 });
    expect(checkDeckImageUpload('image/png', jpeg())).toMatchObject({ ok: false, status: 415 });
    expect(checkDeckImageUpload('image/png', Buffer.alloc(6 * 1024 * 1024))).toMatchObject({ ok: false, status: 413 });
    expect(checkDeckImageUpload('image/png', png(7000, 1))).toMatchObject({ ok: false, status: 413 });
    expect(checkDeckImageUpload('image/png', png().subarray(0, 40))).toMatchObject({ ok: false, status: 400 });
    expect(checkDeckImageUpload('image/png', Buffer.alloc(0))).toMatchObject({ ok: false, status: 400 });
  });
});

describe('deck pictures — the stores', () => {
  it('memory is the default under jest; s3 needs a bucket; an unknown store is refused', () => {
    expect(deckAssetStoreFromEnv({ JEST_WORKER_ID: '1' }).kind).toBe('memory');
    expect(deckAssetStoreFromEnv({ DECK_ASSET_STORE: 'disk', DECK_ASSET_DIR: tmpdir() }).kind).toBe('disk');
    expect(() => deckAssetStoreFromEnv({ DECK_ASSET_STORE: 's3' })).toThrow(/DECK_ASSET_BUCKET/);
    expect(deckAssetStoreFromEnv({ DECK_ASSET_STORE: 's3', DECK_ASSET_BUCKET: 'b' }).kind).toBe('s3'); // built, never called
    expect(() => deckAssetStoreFromEnv({ DECK_ASSET_STORE: 'ftp' })).toThrow();
  });

  it.each([['memory'], ['disk']])('%s keeps each deck apart and removes a deck’s pictures with it', async (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'deck-assets-'));
    try {
      const store = kind === 'memory' ? memoryDeckAssetStore() : diskDeckAssetStore(root);
      const pic = checkDeckImageUpload('image/png', png());
      if (!pic.ok) throw new Error('refused');
      await store.put('social', 'sdk-a', pic.assetId, pic.asset);
      expect(await store.get('social', 'sdk-a', pic.assetId)).toEqual(pic.asset);
      expect(await store.get('social', 'sdk-b', pic.assetId)).toBeNull();
      expect(await store.get('orgiq', 'sdk-a', pic.assetId)).toBeNull();
      expect(await store.count('social', 'sdk-a')).toBe(1);
      await expect(store.put('social', '../escape', pic.assetId, pic.asset)).rejects.toThrow();
      expect(await store.removeDeck('social', 'sdk-a')).toBe(1);
      expect(await store.get('social', 'sdk-a', pic.assetId)).toBeNull();
      if (kind === 'disk') expect(existsSync(join(root, 'social', 'sdk-a'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// ─── Routes ──────────────────────────────────────────────────────────────────

let restoreRelease: () => void;
beforeAll(() => { restoreRelease = hidePptxNodeDetection(); });
afterAll(() => restoreRelease());
beforeEach(() => {
  setDeckAssetStoreForTests(memoryDeckAssetStore());
  assessmentDecksFixture.reset(); assessmentDeckRevisionsFixture.reset();
  assessmentDecksFixture.rows().splice(0); assessmentDeckRevisionsFixture.rows().splice(0);
});
afterEach(() => setDeckAssetStoreForTests(null));

function appAs(session: Partial<Session>) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((req, _res, next) => { req.session = { sub: 'u-test', iat: 0, grants: {}, ...session } as Session; next(); });
  app.use('/api/assessment', assessmentRouter);
  app.use(errorHandler);
  return app;
}
const as = (role: string) => appAs({ role: role as Session['role'], tenant: 'assessment', sub: `u-${role}` });

async function reviewDeck(app: express.Express): Promise<{ deckId: string; head: string; spec: DeckSpec }> {
  const res = await request(app).post('/api/assessment/teams/TEAM-002/decks').send({});
  expect(res.status).toBe(202);
  const run = (await getRun(res.body.runId))!;
  expect((await completeRun(res.body.runId, { status: 'completed', deck_result: await mockDeckRunResult(run) })).ok).toBe(true);
  const head = (await request(app).get(`/api/assessment/decks/${res.body.deckId}`)).body.activeRevisionId as string;
  const spec = (await request(app).get(`/api/assessment/decks/${res.body.deckId}/revisions/${head}/spec`)).body as DeckSpec;
  return { deckId: res.body.deckId, head, spec };
}

describe('deck pictures — routes', () => {
  it('an assessor uploads; a reader reads the bytes through the deck; a reader cannot upload; another tenant is refused', async () => {
    const assessor = as('assessor');
    const { deckId } = await reviewDeck(assessor);
    const up = await request(assessor).post(`/api/assessment/decks/${deckId}/images`).set('Content-Type', 'image/png').send(png());
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ assetId: expect.stringMatching(/^img-/), contentType: 'image/png', width: 4, height: 3 });
    const again = await request(assessor).post(`/api/assessment/decks/${deckId}/images`).set('Content-Type', 'image/png').send(png());
    expect(again.status).toBe(200);
    expect(again.body.assetId).toBe(up.body.assetId);

    const read = await request(as('assessment-reader')).get(`/api/assessment/decks/${deckId}/images/${up.body.assetId}`).buffer(true);
    expect(read.status).toBe(200);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['cache-control']).toBe('private, no-store');
    expect(read.headers['x-content-type-options']).toBe('nosniff');

    expect((await request(as('assessment-reader')).post(`/api/assessment/decks/${deckId}/images`).set('Content-Type', 'image/png').send(png())).status).toBe(403);
    const outsider = appAs({ role: 'sme' as Session['role'], tenant: 'orgiq', sub: 'u-nora' });
    expect((await request(outsider).get(`/api/assessment/decks/${deckId}/images/${up.body.assetId}`)).status).toBe(403);
    expect((await request(outsider).post(`/api/assessment/decks/${deckId}/images`).set('Content-Type', 'image/png').send(png())).status).toBe(403);
  });

  it('an unknown picture, another deck’s picture, a bad id and a wrong type answer as they should', async () => {
    const assessor = as('assessor');
    const a = await reviewDeck(assessor);
    const b = await reviewDeck(assessor);
    const up = await request(assessor).post(`/api/assessment/decks/${a.deckId}/images`).set('Content-Type', 'image/png').send(png());
    expect((await request(assessor).get(`/api/assessment/decks/${b.deckId}/images/${up.body.assetId}`)).status).toBe(404);
    expect((await request(assessor).get(`/api/assessment/decks/${a.deckId}/images/img-${'0'.repeat(32)}`)).status).toBe(404);
    expect((await request(assessor).get(`/api/assessment/decks/${a.deckId}/images/..%2Fetc`)).status).toBe(404);
    expect((await request(assessor).post(`/api/assessment/decks/${a.deckId}/images`).set('Content-Type', 'image/gif').send(Buffer.from('GIF89a'))).status).toBe(415);
    expect((await request(assessor).post(`/api/assessment/decks/deck-00000000-0000-0000-0000-000000000000/images`).set('Content-Type', 'image/png').send(png())).status).toBe(404);
  });

  it('a slide naming the picture draws it in the preview and carries it in the PowerPoint file', async () => {
    const assessor = as('assessor');
    const { deckId, head, spec } = await reviewDeck(assessor);
    const up = await request(assessor).post(`/api/assessment/decks/${deckId}/images`).set('Content-Type', 'image/png').send(png(40, 30, [20, 120, 220]));
    const slide = { id: 'pic', layout: 'image', title: 'The new office', image: { alt: 'The new office', assetId: up.body.assetId }, sources: spec.slides[0]!.sources };
    const withPicture = { ...spec, slides: [spec.slides[0]!, slide, ...spec.slides.slice(1)] } as DeckSpec;
    expect(specAssetIds(withPicture)).toEqual([up.body.assetId]);

    const drawn = await request(assessor).post(`/api/assessment/decks/${deckId}/preview`).send({ spec: withPicture });
    expect(drawn.status).toBe(200);
    const missing = (drawn.body.findings as Array<{ kind: string }>).filter((f) => f.kind === 'image-missing');
    expect(missing).toEqual([]);
    const placeholder = await request(assessor).post(`/api/assessment/decks/${deckId}/preview`).send({ spec: { ...withPicture, slides: withPicture.slides.map((s) => (s.id === 'pic' ? { ...s, image: { alt: 'The new office' } } : s)) } });
    expect(placeholder.body.slides[1].svg).not.toBe(drawn.body.slides[1].svg);
    expect((placeholder.body.findings as Array<{ kind: string; slideId: string }>).some((f) => f.kind === 'image-missing' && f.slideId === 'pic')).toBe(true);

    const saved = await request(assessor).post(`/api/assessment/decks/${deckId}/revisions`).send({ spec: withPicture, baseRevisionId: head });
    expect(saved.status).toBe(201);
    const file = await request(assessor).get(`/api/assessment/decks/${deckId}/revisions/${saved.body.id}/file`).buffer(true)
      .parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(file.status).toBe(200);
    const zip = await JSZip.loadAsync(file.body as Buffer);
    expect(Object.keys(zip.files).some((n) => n.startsWith('ppt/media/'))).toBe(true);
  }, 30_000); // three renders and a PowerPoint file: slow under the full suite's load

  it('removing a deck’s pictures never throws, even when the store fails', async () => {
    setDeckAssetStoreForTests({ ...memoryDeckAssetStore(), removeDeck: () => Promise.reject(new Error('store down')) });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(removeDeckAssets('social', 'sdk-x')).resolves.toBe(0);
    warn.mockRestore();
  });
});
