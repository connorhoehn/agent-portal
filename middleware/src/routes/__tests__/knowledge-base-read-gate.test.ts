// Ledger P-18 (audit WB-43): the knowledge base's document and source lists
// are read by the Knowledge page's audience (org-leader, hr-admin, admin),
// not by every Work member.

jest.mock('../../config.js', () => ({
  config: {
    region: 'us-east-1',
    mock: { aurora: true, agentcore: true },
    auth: { sessionSigningSecretArn: '', policyStoreId: '' },
    knowledgeBase: { id: 'kb-test' },
  },
}));
jest.mock('../../providers/knowledge-base.js', () => ({
  listIngestedDocs: jest.fn(async () => [{ title: 'Doc' }]),
  countIngestedDocs: jest.fn(async () => 1),
  listDataSourcesWithStatus: jest.fn(async () => []),
  startSync: jest.fn(),
}));

import express from 'express';
import request from '../../test-support/http.js';
import { knowledgeBaseRouter } from '../knowledge-base.js';
import { errorHandler } from '../../lib/async-handler.js';

function appAs(role: string) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub: 'u-test', role, tenant: 'orgiq', grants: { orgiq: [role] }, iat: 0 };
    next();
  });
  app.use('/api/knowledge-base', knowledgeBaseRouter);
  app.use(errorHandler);
  return app;
}

describe('the knowledge base lists are read by the Knowledge page audience', () => {
  it.each(['member', 'sme', 'program-owner'])('refuses a %s', async (role) => {
    expect((await request(appAs(role)).get('/api/knowledge-base/documents')).status).toBe(403);
    expect((await request(appAs(role)).get('/api/knowledge-base/data-sources')).status).toBe(403);
  });

  it.each(['org-leader', 'hr-admin', 'admin'])('serves a %s', async (role) => {
    const res = await request(appAs(role)).get('/api/knowledge-base/documents');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });
});
