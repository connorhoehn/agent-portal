// Ledger P-16 (audit AU-25): the knowledge-base registry's by-id, by-slug and
// upload-link routes are tenant-scoped like its list and create routes. An
// entry of another tenant answers 404, exactly as one that does not exist; the
// cross-tenant admin reaches every tenant.

jest.mock('../../lib/ingest-scheduler.js', () => ({
  listSchedules: () => [], addSchedule: jest.fn(), removeSchedule: jest.fn(), toggleSchedule: jest.fn(), validateCronExpr: () => true,
}));
jest.mock('../../lib/crawl-targets.js', () => ({
  listCrawlTargets: () => [], getCrawlTarget: jest.fn(), addCrawlTarget: jest.fn(), updateCrawlTarget: jest.fn(),
  removeCrawlTarget: jest.fn(), recordTargetRun: jest.fn(),
}));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));
jest.mock('../../config.js', () => ({
  config: {
    region: 'us-east-1',
    mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true },
    aurora: { clusterArn: '', secretArn: '', database: 'orgiq' },
    knowledgeBase: { id: 'KBMOCK0001AB', serviceRoleArn: '' },
    foundation: { documentsBucket: '' },
  },
}));

import express from 'express';
import request from '../../test-support/http.js';
import { kbAdminRouter } from '../kb-admin.js';
import { ingestRouter } from '../ingest.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockCreateKbEntry } from '../../mock/kb-registry.js';
import { insertLink, hashToken } from '../../mock/upload-links.js';

const KB = '/api/admin/kb-registry';

function appAs(role: string, tenant: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { sub: 'u-test', role, tenant }; next(); });
  app.use(KB, kbAdminRouter);
  app.use('/api/ingest', ingestRouter);
  app.use(errorHandler);
  return app;
}

let foreign: { id: string; slug: string };
const FOREIGN_LINK = 'c0000001-0000-4000-8000-000000000001';

beforeEach(() => {
  fixtureRegistry.resetAll('default');
  const row = mockCreateKbEntry({
    name: 'Assessment handbook', slug: 'assessment-handbook', tenant: 'assessment', purpose: 'test',
    description: null, s3Prefix: 'assessment/handbook/', auroraTable: 'kb_assessment_handbook',
    chunkingStrategy: 'FIXED_SIZE', maxTokens: 300, kbServiceRoleArn: null,
  });
  foreign = { id: row.id, slug: row.slug };
  insertLink({
    id: FOREIGN_LINK, tokenHash: hashToken('scope-test-token'), kbSlug: row.slug, label: 'assessment drop',
    createdBy: 'u-other', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), revokedAt: null,
    maxFiles: 5, maxBytes: 1_000_000, filesUsed: 0, bytesUsed: 0, createdAt: new Date().toISOString(), lastUsedAt: null,
  });
});
afterAll(() => fixtureRegistry.resetAll('default'));

describe('a Work hr-admin against an Assessment knowledge base', () => {
  const work = () => appAs('hr-admin', 'orgiq');

  it('cannot read, list, upload into, rename, provision, sync or delete it by id', async () => {
    const app = work();
    const calls: Array<[string, PromiseLike<{ status: number }>]> = ([
      request(app).get(`${KB}/${foreign.id}`),
      request(app).get(`${KB}/${foreign.id}/landing-zone/files`),
      request(app).post(`${KB}/${foreign.id}/landing-zone/upload?filename=a.txt`).set('Content-Type', 'text/plain').send('hello'),
      request(app).patch(`${KB}/${foreign.id}`).send({ name: 'renamed' }),
      request(app).post(`${KB}/${foreign.id}/provision`),
      request(app).post(`${KB}/${foreign.id}/sync`),
      request(app).get(`${KB}/${foreign.id}/jobs`),
      request(app).get(`${KB}/${foreign.id}/docs`),
      request(app).get(`${KB}/${foreign.id}/status`),
      request(app).delete(`${KB}/${foreign.id}`),
    ] as PromiseLike<{ status: number }>[]).map((call, i) => [String(i), call]);
    for (const [i, call] of calls) expect([i, (await call).status]).toEqual([i, 404]);
    // Still there, and still named as it was.
    const admin = await request(appAs('admin', 'orgiq')).get(`${KB}/${foreign.id}`);
    expect(admin.status).toBe(200);
    expect(admin.body.kb.name).toBe('Assessment handbook');
  });

  it('cannot make, list, read or revoke its upload links by slug or link id', async () => {
    const app = work();
    expect((await request(app).post(`${KB}/upload-links`).send({ kbSlug: foreign.slug, label: 'x' })).status).toBe(404);
    expect((await request(app).get(`${KB}/upload-links?kbSlug=${foreign.slug}`)).status).toBe(404);
    const all = await request(app).get(`${KB}/upload-links`);
    expect(all.status).toBe(200);
    expect(all.body.links.map((l: { kbSlug: string }) => l.kbSlug)).not.toContain(foreign.slug);
    expect(all.body.links.length).toBeGreaterThan(0); // its own tenant's links are still listed
    expect((await request(app).get(`${KB}/upload-links/${FOREIGN_LINK}/files`)).status).toBe(404);
    expect((await request(app).delete(`${KB}/upload-links/${FOREIGN_LINK}`)).status).toBe(404);
    expect((await request(appAs('admin', 'orgiq')).delete(`${KB}/upload-links/${FOREIGN_LINK}`)).status).toBe(200);
  });

  it('cannot read its queue or storage, start its sync, or adopt into it by kbSlug', async () => {
    const app = work();
    expect((await request(app).get(`/api/ingest/queue?kbSlug=${foreign.slug}`)).status).toBe(404);
    expect((await request(app).get(`/api/ingest/storage?kbSlug=${foreign.slug}`)).status).toBe(404);
    expect((await request(app).post('/api/ingest/start').send({ kbSlug: foreign.slug })).status).toBe(404);
    expect((await request(app).post(`${KB}/reconcile/adopt`).send({ slug: foreign.slug, kbId: 'KBX' })).status).toBe(404);
  });

  it('is not told its name by the availability check, health or reconcile views', async () => {
    const app = work();
    const check = await request(app).get(`${KB}/check?slug=${foreign.slug}&name=Assessment%20handbook`);
    expect(check.body).toMatchObject({ slugAvailable: false, nameAvailable: false, slugConflict: null, nameConflict: null });
    const health = await request(app).get(`${KB}/health`);
    expect(health.body.kbs.map((k: { slug: string }) => k.slug)).not.toContain(foreign.slug);
    const reconcile = await request(app).get(`${KB}/reconcile`);
    expect(reconcile.body.entries.map((e: { slug: string | null }) => e.slug)).not.toContain(foreign.slug);
  });
});

describe('its own tenant and the cross-tenant admin', () => {
  it('the Assessment caller reads it; the Work caller still reads its own', async () => {
    expect((await request(appAs('hr-admin', 'assessment')).get(`${KB}/${foreign.id}`)).status).toBe(200);
    expect((await request(appAs('hr-admin', 'orgiq')).get('/api/ingest/queue?kbSlug=orgiq-onboarding')).status).toBe(200);
    expect((await request(appAs('admin', 'orgiq')).get(`/api/ingest/queue?kbSlug=${foreign.slug}`)).status).toBe(200);
  });
});
