// Candidates' name search (routes/interviews/search.ts, ledger S-5), mounted as index.ts mounts the tenant with the real
// Cedar seeds: each role finds exactly the candidates and openings its pages would open, and nothing outside its scope.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));
jest.mock('../../lib/role-registry.js', () => {
  // The role → action matrix the open-mode authz derives from the Cedar seeds, read from every
  // tenant's actual files (role-registry.ts itself cannot load under jest: import.meta.url).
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
jest.mock('../../providers/identity.js', () => ({ ...jest.requireActual('../../providers/identity.js'), listUsers: jest.fn() }));

import express from 'express';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { listUsers, type UserInfo } from '../../providers/identity.js';
import { interviewsFlagGate, interviewsRouter } from '../interviews.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import type { Session } from '../../lib/session.js';

const u = (id: string, displayName: string, grants: Record<string, string[]>): UserInfo =>
  ({ id, displayName, email: null, personId: null, epoch: 0, grants });
const USERS: UserInfo[] = [
  u('u-greta', 'Greta Lindqvist', { interviews: ['recruiter'] }),
  u('u-hugo', 'Hugo Marchetti', { interviews: ['interviewer'] }),
  u('u-wen', 'Wen Zhao', { interviews: ['interviewer'] }),
  u('u-amara', 'Amara Okafor', { interviews: ['hiring-manager'] }),
  u('u-priya', 'Priya Venkataraman', { access: ['access-admin'] }),
  u('u-operator', 'Platform Operator', { orgiq: ['admin'], interviews: ['admin'] }),
];

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = String(req.headers['x-user'] ?? '');
  const me = USERS.find((x) => x.id === id);
  if (me) {
    const tenant = String(req.headers['x-tenant'] ?? 'interviews');
    const role = String(req.headers['x-role'] ?? me.grants[tenant]?.[0] ?? 'none');
    req.session = { sub: id, tenant, role, grants: me.grants, iat: 0, epoch: 0 } as Session;
  }
  next();
});
app.use('/api/interviews', requireTenant('interviews'), interviewsFlagGate, interviewsRouter);
app.use(errorHandler);

const API = '/api/interviews';
const who = (id: string, tenant = 'interviews', role?: string) => {
  const set = (r: ReturnType<ReturnType<typeof request>['get']>) => { r.set('x-user', id).set('x-tenant', tenant); return role ? r.set('x-role', role) : r; };
  return {
    get: (p: string) => set(request(app).get(`${API}${p}`)),
    post: (p: string, body: unknown) => set(request(app).post(`${API}${p}`)).send(body as object),
    put: (p: string, body: unknown) => set(request(app).put(`${API}${p}`)).send(body as object),
  };
};
const GRETA = who('u-greta');
const HUGO = who('u-hugo');
const WEN = who('u-wen');
const AMARA = who('u-amara');

beforeEach(() => {
  (listUsers as jest.Mock).mockResolvedValue(USERS);
  delete process.env['INTERVIEWS_ENABLED'];
  fixtureRegistry.resetAll('default');
});


const OPERATOR = who('u-operator', 'interviews', 'admin');
type Row = { type: string; id: string; title: string; href: string; kind: string; subtitle?: string };
const find = async (as: typeof GRETA, q: string): Promise<Row[]> => {
  const res = await as.get(`/search?q=${encodeURIComponent(q)}&limit=50`);
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toBe('private, no-store');
  return res.body.results as Row[];
};
const everyone = async (): Promise<Array<{ id: string; name: string }>> => {
  const items = (await GRETA.get('/candidates')).body.items as Array<{ candidate: { id: string; name: string } }>;
  return [...new Map(items.map((r) => [r.candidate.id, r.candidate])).values()];
};

describe('Candidates search', () => {
  it('finds a candidate by name and an opening by title, linking to the pages that open them', async () => {
    const rows = await find(GRETA, 'aiko');
    expect(rows).toEqual([expect.objectContaining({ type: 'candidate', title: 'Aiko Tanaka', kind: 'Candidate', href: '/interviews/candidates/cand-s52jevud' })]);
    expect(rows[0]!.subtitle).toContain('iOS Engineer');
    const openings = await find(GRETA, 'engineer');
    expect(openings.map((r) => r.title)).toEqual(expect.arrayContaining(['Senior Backend Engineer', 'iOS Engineer']));
    expect(openings.every((r) => r.type === 'opening' && r.href.startsWith('/interviews/openings/'))).toBe(true);
    // Word starts, not fragments: "gineer" names nothing.
    expect(await find(GRETA, 'gineer')).toEqual([]);
  });

  it('puts the exact name first', async () => {
    const [first] = await find(GRETA, 'iOS Engineer');
    expect(first).toMatchObject({ type: 'opening', title: 'iOS Engineer' });
  });

  it('an empty query finds nothing, and the limits are checked', async () => {
    expect((await GRETA.get('/search?q=')).body).toMatchObject({ results: [], total: 0 });
    expect((await GRETA.get('/search?q=a&limit=0')).status).toBe(400);
    expect((await GRETA.get(`/search?q=${'x'.repeat(201)}`)).status).toBe(400);
  });

  it.each([['an interviewer', HUGO], ['another interviewer', WEN], ['a hiring manager', AMARA]])('%s finds exactly the candidates whose profile they may open', async (_label, as) => {
    const seen = new Set<boolean>();
    for (const c of await everyone()) {
      const opens = (await as.get(`/candidates/${c.id}`)).status === 200;
      const found = (await find(as, c.name)).some((r) => r.type === 'candidate' && r.id === c.id);
      expect([c.name, found]).toEqual([c.name, opens]);
      seen.add(opens);
    }
    // Both sides are exercised: some candidates are theirs, some are not.
    expect([...seen].sort()).toEqual([false, true]);
  });

  it('a hiring manager finds their own openings and not the others', async () => {
    const titles = (await find(AMARA, 'engineer')).filter((r) => r.type === 'opening').map((r) => r.title);
    expect(titles).toContain('Senior Backend Engineer');
    expect(titles).not.toContain('iOS Engineer');
    expect(await find(AMARA, 'aiko')).toEqual([]);
  });

  it('the admin finds openings but no candidates, whose profile page does not open for them', async () => {
    const rows = await find(OPERATOR, 'engineer');
    expect(rows.some((r) => r.type === 'opening')).toBe(true);
    expect(await find(OPERATOR, 'aiko')).toEqual([]);
  });

  it('is refused outside the tenant and while the tenant is off', async () => {
    expect((await who('u-priya', 'access').get('/search?q=aiko')).status).toBe(403);
    process.env['INTERVIEWS_ENABLED'] = 'false';
    expect((await GRETA.get('/search?q=aiko')).status).toBe(404);
  });
});
