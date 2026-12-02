// W-9 (audit WB-41, WB-42, WB-44): an uploaded document on the mock.
//
// Upload a file into a knowledge base's landing zone, press Sync now, and the
// job finishes; the document then shows in the knowledge base's Documents tab
// (answered from the mock, never the Data API), it is found by the tenant's
// search by a phrase from its text, and deleting it removes it from the
// landing zone, the documents list and search. On the real path a refused
// cloud credential reads as a sentence with what to do, not the SDK's text.

const mockFlag = { value: true };

jest.mock('../../config.js', () => ({
  config: {
    get mock() { return { aurora: mockFlag.value, agentcore: mockFlag.value, guardrails: true, cloudwatch: true }; },
    region: 'us-east-1',
    aurora: { clusterArn: '', secretArn: '', database: 'orgiq' },
    knowledgeBase: { id: '', serviceRoleArn: '' },
    foundation: { documentsBucket: '', artifactsBucket: '' },
  },
}));

jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));

import express from 'express';
import request from '../../test-support/http.js';
import { kbAdminRouter } from '../kb-admin.js';
import { errorHandler } from '../../lib/async-handler.js';
import { exec } from '../../providers/aurora.js';
import { freezeClock } from '../../mock/core/clock.js';
import { kbRegistry } from '../../mock/kb-registry.js';
import { landingZoneObjects } from '../../mock/landing-zone.js';
import { kbDocumentRows, kbIngestionJobRows } from '../../mock/knowledge-base.js';
import { projectOrgiqRecord, KB_DOCUMENT_ACL } from '../../lib/search-index/orgiq.js';

const execMock = exec as unknown as jest.Mock;
const KB_ID = 'a0000001-0000-4000-8000-000000000001'; // orgiq-default
const PHRASE = 'the quarterly lighthouse rotation';

let role = 'admin';
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { role, tenant: 'orgiq', sub: 'u-1' }; next(); });
  app.use('/api/admin/kb-registry', kbAdminRouter);
  app.use(errorHandler);
  return app;
}

const restores: Array<() => void> = [];
beforeEach(() => { mockFlag.value = true; role = 'admin'; execMock.mockReset(); });
afterEach(() => {
  while (restores.length) restores.pop()!();
  kbRegistry.reset(); landingZoneObjects.reset(); kbDocumentRows.reset(); kbIngestionJobRows.reset();
});

async function uploadAndSync(app: express.Express) {
  restores.push(freezeClock('2026-11-30T10:00:00.000Z'));
  const up = await request(app)
    .post(`/api/admin/kb-registry/${KB_ID}/landing-zone/upload?filename=lighthouse-notes.md`)
    .set('content-type', 'text/markdown')
    .send(Buffer.from(`# Lighthouse notes\n\nWe agreed on ${PHRASE} for on-call handover.\n`));
  expect(up.status).toBe(200);
  const sync = await request(app).post(`/api/admin/kb-registry/${KB_ID}/sync`).send({});
  expect(sync.status).toBe(200);
  // A few seconds later the mock job has finished, as a real one would.
  restores.push(freezeClock('2026-11-30T10:00:30.000Z'));
  return { key: up.body.file.key as string, jobId: sync.body.jobId as string };
}

describe('an uploaded document on the mock (W-9)', () => {
  it('the sync job finishes and the document is listed on the Documents tab without touching the Data API', async () => {
    const app = buildApp();
    const { jobId } = await uploadAndSync(app);

    const jobs = await request(app).get(`/api/admin/kb-registry/${KB_ID}/jobs`);
    const job = jobs.body.jobs.find((j: { jobId: string }) => j.jobId === jobId);
    expect(job.status).toBe('COMPLETE');
    expect(job.documentsIndexed).toBeGreaterThanOrEqual(1);

    const docs = await request(app).get(`/api/admin/kb-registry/${KB_ID}/docs`);
    expect(docs.status).toBe(200);
    expect(docs.body.degraded).toBeUndefined();
    expect(execMock).not.toHaveBeenCalled();
    expect(docs.body.documents.map((d: { title: string }) => d.title)).toContain('lighthouse-notes.md');
    expect(docs.body.total).toBe(docs.body.documents.length);
  });

  it('the document is found by a phrase from its text, behind the knowledge reader acl', async () => {
    const app = buildApp();
    await uploadAndSync(app);
    const docs = await request(app).get(`/api/admin/kb-registry/${KB_ID}/docs`);
    const id = docs.body.documents.find((d: { title: string }) => d.title === 'lighthouse-notes.md').id;

    const doc = await projectOrgiqRecord('orgiq', 'knowledge', `kbdoc-${id}`);
    expect(doc).not.toBeNull();
    expect(doc!.text).toContain(PHRASE);
    expect(doc!.acl).toBe(KB_DOCUMENT_ACL);
    expect(doc!.record.href).toContain(KB_ID);
  });

  it('an uploader deletes it: it leaves the landing zone, the documents list and search', async () => {
    const app = buildApp();
    const { key } = await uploadAndSync(app);
    const docs = await request(app).get(`/api/admin/kb-registry/${KB_ID}/docs`);
    const id = docs.body.documents.find((d: { title: string }) => d.title === 'lighthouse-notes.md').id;

    const del = await request(app).delete(`/api/admin/kb-registry/${KB_ID}/landing-zone/files`).query({ key });
    expect(del.status).toBe(200);

    const files = await request(app).get(`/api/admin/kb-registry/${KB_ID}/landing-zone/files`);
    expect(files.body.files.map((f: { key: string }) => f.key)).not.toContain(key);
    const after = await request(app).get(`/api/admin/kb-registry/${KB_ID}/docs`);
    expect(after.body.documents.map((d: { title: string }) => d.title)).not.toContain('lighthouse-notes.md');
    expect(await projectOrgiqRecord('orgiq', 'knowledge', `kbdoc-${id}`)).toBeNull();
  });

  it('refuses a key outside the knowledge base, and a key that is not there', async () => {
    const app = buildApp();
    const outside = await request(app).delete(`/api/admin/kb-registry/${KB_ID}/landing-zone/files`).query({ key: 'orgiq-onboarding/x.md' });
    expect(outside.status).toBe(400);
    const missing = await request(app).delete(`/api/admin/kb-registry/${KB_ID}/landing-zone/files`).query({ key: 'orgiq/2026-11-30/nope.md' });
    expect(missing.status).toBe(404);
  });
});

describe('Sync now from the knowledge base page', () => {
  it('starts a sync when the button posts no body at all', async () => {
    const app = express();
    // No express.json(): the page's bodiless POST leaves req.body undefined.
    app.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { role: 'admin', tenant: 'orgiq', sub: 'u-1' }; next(); });
    app.use('/api/admin/kb-registry', kbAdminRouter);
    app.use(errorHandler);
    const res = await request(app).post(`/api/admin/kb-registry/${KB_ID}/sync`);
    expect(res.status).toBe(200);
    expect(res.body.jobId).toMatch(/^IJMOCK/);
  });
});

describe('the Documents tab on the real path', () => {
  it('says a refused cloud credential in plain words with what to do', async () => {
    mockFlag.value = false;
    execMock.mockReset();
    // The registry lookup answers first, then the document listing is refused.
    execMock.mockImplementation(async (sql: string) => {
      if (/FROM\s+documents/i.test(sql)) {
        throw Object.assign(new Error('The security token included in the request is invalid.'), { name: 'UnrecognizedClientException' });
      }
      return [{
        id: KB_ID, slug: 'orgiq-default', tenant: 'orgiq', name: 'Halyard', purpose: 'default', s3_prefix: 'orgiq/',
        status: 'ACTIVE', bedrock_kb_id: 'KB1', data_source_id: 'DS1',
      }];
    });
    const res = await request(buildApp()).get(`/api/admin/kb-registry/${KB_ID}/docs`);
    expect(res.body.degraded).toBe(true);
    expect(res.body.error).not.toMatch(/security token/i);
    expect(res.body.error).toMatch(/credentials/i);
    expect(res.body.error).toMatch(/sign in again|refresh/i);
  });
});
