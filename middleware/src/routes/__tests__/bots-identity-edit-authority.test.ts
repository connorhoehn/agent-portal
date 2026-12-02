// W-15: a bot's name and target are edited by the roles that may create a bot
// (ManageBots), through the real policy check; anyone else is refused and the
// bot is left as it was.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true }, auth: {} },
}));
// The roles as the Cedar seeds grant them (lib/__tests__/authz-matrix.test.ts
// pins the real matrix): an org leader holds ManageBots, a member does not.
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'org-leader', tenant: 'orgiq', label: 'Org Leader', summary: '', capabilities: ['ViewWorkItems', 'ManageBots'] },
    { id: 'member', tenant: 'orgiq', label: 'Member', summary: '', capabilities: ['ViewWorkItems'] },
  ],
}));
jest.mock('../../lib/bot-scheduler.js', () => ({ registerBot: jest.fn(), unregisterBot: jest.fn() }));
jest.mock('../../providers/agent-jobs.js', () => ({ enqueueJob: jest.fn() }));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));
jest.mock('../../lib/sdlc-pipeline.js', () => ({ dispatchGovernedRun: jest.fn() }));
jest.mock('../../lib/project-runner.js', () => ({ runDevboxShell: jest.fn() }));
jest.mock('../../lib/devbox-arn.js', () => ({ resolveDevboxArn: jest.fn(async () => null), devboxDataClient: jest.fn() }));
jest.mock('../../lib/devbox-fleet.js', () => ({ registerBox: jest.fn(), getBoxBySession: jest.fn() }));
jest.mock('../../lib/ingest-scheduler.js', () => ({ validateCronExpr: jest.fn(() => true) }));

import express from 'express';
import request from '../../test-support/http.js';
import { botsRouter } from '../bots.js';
import { errorHandler } from '../../lib/async-handler.js';
import { MOCK_BOTS } from '../../providers/bots.js';
import { fixtureRegistry } from '../../mock/core/fixture.js';

const BOT_ID = '32970d0a-e28e-5100-8fb0-a5cbb87dac99';

function buildApp(role: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = {
      sub: `u-${role}`, name: role, role, tenant: 'orgiq', grants: { orgiq: [role] }, iat: 0,
    };
    next();
  });
  app.use('/api/bots', botsRouter);
  app.use(errorHandler);
  return app;
}

afterEach(() => fixtureRegistry.resetAll());

describe('W-15 — who may rename or retarget a bot', () => {
  it('refuses a member, who may not create a bot, and leaves the name and target as they were', async () => {
    const was = MOCK_BOTS.find((b) => b.id === BOT_ID)!;
    const other = MOCK_BOTS.find((b) => b.orgProjectId && b.orgProjectId !== was.orgProjectId)!.orgProjectId!;
    const res = await request(buildApp('member')).patch(`/api/bots/${BOT_ID}`).send({ name: 'Not mine to rename', orgProjectId: other, agentProjectId: null });
    expect(res.status).toBe(403);
    const now = (await request(buildApp('org-leader')).get(`/api/bots/${BOT_ID}`)).body.bot;
    expect(now.name).toBe(was.name);
    expect(now.orgProjectId).toBe(was.orgProjectId);
  });

  it('lets an org leader, who may create one, rename it', async () => {
    const res = await request(buildApp('org-leader')).patch(`/api/bots/${BOT_ID}`).send({ name: 'Weekly digest for leads' });
    expect(res.status).toBe(200);
    expect(res.body.bot.name).toBe('Weekly digest for leads');
  });
});
