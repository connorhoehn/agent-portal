// GET /api/runs/:ref/booked (routes/session-briefs.ts; P-15, W-8): what the ledger booked for one run and whom it charged,
// mounted at /api as index.ts mounts it, with the actions decided from the REAL seeds/roles/*/*.cedar files.
//   who: an orgiq session holding ViewSessionBrief (every orgiq role); another tenant's session is refused (the suite runs as a dev process, where no session is the demo identity)
//   what: the dispatcher and the bot; the dollar figure only for the budget read tier or the person charged
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => {
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  const root = path.join(__dirname, '..', '..', '..', 'seeds', 'roles');
  const roles = fs.readdirSync(root, { withFileTypes: true }).filter((d: import('node:fs').Dirent) => d.isDirectory()).flatMap((d: import('node:fs').Dirent) =>
    fs.readdirSync(path.join(root, d.name)).filter((f: string) => f.endsWith('.cedar')).map((f: string) => {
      const cedar = fs.readFileSync(path.join(root, d.name, f), 'utf8').replace(/\/\/[^\n]*/g, '');
      const caps = new Set<string>();
      for (const block of cedar.split(/\bpermit\b/).slice(1)) {
        for (const m of (block.split(';')[0] ?? '').matchAll(/OrgIQ::Action::"([^"]+)"/g)) caps.add(m[1]!);
      }
      return { id: f.replace(/\.cedar$/, ''), tenant: d.name, label: '', summary: '', capabilities: [...caps] };
    }));
  return { roleRegistry: () => [...roles, { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] }] };
});
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));
jest.mock('../../providers/identity.js', () => ({
  ...jest.requireActual('../../providers/identity.js'),
  listUsers: jest.fn(async () => [{ id: 'u-vera', displayName: 'Vera Green', grants: {} }]),
}));

import express from 'express';
import request from '../../test-support/http.js';
import { createSessionBriefsRouter } from '../session-briefs.js';
import { errorHandler } from '../../lib/async-handler.js';
import { runbookStore } from '../../lib/runbooks/store-select.js';
import { spendEntries } from '../../mock/spend-ledger.js';
import { liveBotRuns } from '../../mock/bots.js';
import type { BotRun } from '../../providers/bots.js';
import type { Session } from '../../lib/session.js';

const SESSIONS: Record<string, Session> = {
  vera: { sub: 'u-vera', name: 'Vera Green', tenant: 'orgiq', role: 'org-leader', grants: { orgiq: ['org-leader'] }, epoch: 0, iat: 0 } as Session,
  theo: { sub: 'u-theo', name: 'Theo Chang', tenant: 'orgiq', role: 'member', grants: { orgiq: ['member'] }, epoch: 0, iat: 0 } as Session,
  ana: { sub: 'u-ana', name: 'Ana', tenant: 'assessment', role: 'assessor', grants: { assessment: ['assessor'] }, epoch: 0, iat: 0 } as Session,
};
const app = express();
app.use(express.json());
app.use((req, _res, next) => { const s = SESSIONS[String(req.headers['x-as'] ?? '')]; if (s) req.session = structuredClone(s); next(); });
app.use('/api', createSessionBriefsRouter({ store: () => runbookStore(), runTextFor: async () => async () => true /* S-13 is not under test here; session-briefs.test.ts proves it */ }));
app.use(errorHandler);

beforeEach(() => {
  spendEntries.reset(); spendEntries.rows().length = 0;
  liveBotRuns.reset();
  liveBotRuns.rows().push({
    id: 'br-booked-1', botId: null, trigger: 'marketplace', jobId: 'job-booked-1', workItemId: 'w-1', status: 'done',
    costUsd: 0.0341, dispatchedBy: 'u-vera', startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
  } as unknown as BotRun);
});

describe('GET /api/runs/:ref/booked', () => {
  it('the person charged (an org leader) sees the figure, the dispatcher and no bot', async () => {
    const res = await request(app).get('/api/runs/job-booked-1/booked').set('x-as', 'vera');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.booked).toMatchObject({ usd: 0.0341, withheld: false, dispatchedBy: { id: 'u-vera', name: 'Vera Green' }, trigger: 'marketplace' });
  });

  it('a member who was not charged sees who dispatched it, but the figure is withheld', async () => {
    const res = await request(app).get('/api/runs/job-booked-1/booked').set('x-as', 'theo');
    expect(res.status).toBe(200);
    expect(res.body.booked).toMatchObject({ usd: null, withheld: true, dispatchedBy: { id: 'u-vera' } });
  });

  it('a run the ledger never booked answers null', async () => {
    const res = await request(app).get('/api/runs/job-never-booked/booked').set('x-as', 'vera');
    expect(res.status).toBe(200);
    expect(res.body.booked).toBeNull();
  });

  it('another tenant\'s session is refused and learns nothing of the run', async () => {
    const other = await request(app).get('/api/runs/job-booked-1/booked').set('x-as', 'ana');
    expect(other.status).toBe(403);
    expect(JSON.stringify(other.body)).not.toContain('0.0341');
    expect(JSON.stringify(other.body)).not.toContain('u-vera');
  });
});
