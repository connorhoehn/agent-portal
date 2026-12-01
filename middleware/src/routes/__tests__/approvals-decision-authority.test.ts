// P-24 (AU-4): the approval-decision route refuses a caller without the
// authority before it looks the approval up, and only answers inside its
// tenant, so a missing id and a real one look the same to an outsider.

jest.mock('../../config.js', () => ({
  config: {
    region: 'us-east-1',
    aurora: { clusterArn: '', secretArn: '', database: 'orgiq' },
    mock: { aurora: true },
    auth: { policyStoreId: undefined },
    cognito: {},
  },
}));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'org-leader', tenant: 'orgiq', label: 'Org Leader', summary: '',
      capabilities: ['ViewObservability', 'ApproveTransaction'] },
    { id: 'sme', tenant: 'orgiq', label: 'SME', summary: '',
      capabilities: ['ViewObservability'] },
    { id: 'community-member', tenant: 'social', label: 'Member', summary: '',
      capabilities: [] },
  ],
}));

jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import express from 'express';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { approvalsRouter } from '../approvals.js';
import { approvalRequests } from '../../mock/observability.js';

function buildApp(role: string, tenant: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = {
      sub: `u-${role}`, name: role, role, tenant,
      grants: { [tenant]: [role] }, iat: 0,
    };
    next();
  });
  app.use('/api/observability/approvals', approvalsRouter);
  app.use(errorHandler);
  return app;
}

afterEach(() => { approvalRequests.reset(); });

describe('POST /api/observability/approvals/:id/decision authority', () => {
  it('refuses another tenant the same way for a missing id and a real one', async () => {
    const app = buildApp('community-member', 'social');
    const pending = approvalRequests.rows().find((r) => r.status === 'PENDING');
    const missing = await request(app).post('/api/observability/approvals/no-such-id/decision').send({ decision: 'APPROVED' });
    const real = await request(app).post(`/api/observability/approvals/${pending?.approval_id}/decision`).send({ decision: 'APPROVED' });
    expect(missing.status).toBe(403);
    expect(real.status).toBe(403);
  });

  it('refuses an in-tenant role without the action before the lookup', async () => {
    const app = buildApp('sme', 'orgiq');
    const missing = await request(app).post('/api/observability/approvals/no-such-id/decision').send({ decision: 'APPROVED' });
    expect(missing.status).toBe(403);
    const bad = await request(app).post('/api/observability/approvals/no-such-id/decision').send({ decision: 'maybe' });
    expect(bad.status).toBe(403);
  });

  it('still tells the approver an id does not exist', async () => {
    const app = buildApp('org-leader', 'orgiq');
    const missing = await request(app).post('/api/observability/approvals/no-such-id/decision').send({ decision: 'APPROVED' });
    expect(missing.status).toBe(404);
  });
});
