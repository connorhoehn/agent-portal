#!/usr/bin/env node
// scripts/walk-signed-out.mjs : the signed-out walk (ledger P-20).
//
// Boots the middleware in the local strict profile (`npm run dev:mock:strict`,
// middleware/src/lib/strict-local.ts: the mock world, no demo identity) on its
// own port, then:
//
//   1. walks every route in the wire inventory
//      (middleware/src/mock/core/wire/snapshots/routes.json) with NO cookie and
//      expects a refusal from each, except the routes listed in PUBLIC below,
//      which answer anyone on purpose. A refusal is any answer that serves
//      nothing: 401/403 from a gate, or a 4xx/503 from a route that checks its
//      input, its token door (/api/drop, /api/interview-invite), its service
//      secret (/internal/*) or its feature flag before it reaches the session
//      check. A 2xx/3xx outside PUBLIC, any other 5xx, or no answer fails;
//      the summary counts gate refusals and early refusals apart;
//   2. signs in as members of the mock cast (src/scripts/mint-strict-session.ts)
//      and checks the identity administration a signed-in admin performs is
//      backed by the mock: create a user, edit their grants, read them back;
//      and that a member is refused the same writes.
//
//   node scripts/walk-signed-out.mjs            (STRICT_WALK_PORT, default 3995)
//   node scripts/walk-signed-out.mjs --print    also list every route's status
//
// Exit 0 only when every check held. Never touches a server it did not start:
// it refuses a port that is already in use, and stops the one it started.

import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MW = join(ROOT, 'middleware');
const PORT = Number(process.env.STRICT_WALK_PORT || 3995);
const BASE = `http://127.0.0.1:${PORT}`;
const PRINT = process.argv.includes('--print');
const KEY = randomBytes(32).toString('hex');
const SCRATCH = mkdtempSync(join(tmpdir(), 'walk-signed-out-'));

// Routes that answer a caller with no cookie on purpose. Each entry is
// `METHOD path` exactly as the inventory writes it; a new one is a reviewable
// decision, never a pattern.
const PUBLIC = new Map([
  // Liveness and readiness probes (load balancer, compose healthchecks).
  ['GET /api/health', 'liveness probe'],
  ['GET /health', 'liveness probe'],
  ['GET /livez', 'liveness probe'],
  // Which sign-in the portal offers (SSO or none): no identity, no data.
  ['GET /api/auth/config', 'sign-in options for the login screen'],
  // Signing out clears a cookie; with none it clears nothing.
  ['POST /api/auth/logout', 'sign-out is idempotent'],
  ['POST /api/session/logout', 'sign-out is idempotent'],
]);

const GATE_REFUSAL = new Set([401, 403]);
const isEarlyRefusal = (status) => (status >= 400 && status < 500) || status === 503;

function portInUse() {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim() !== '';
  } catch { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(method, path, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `orgiq.session=${cookie}`;
  const init = { method, headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) };
  if (!['GET', 'HEAD'].includes(method)) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  try {
    const res = await fetch(BASE + path, init);
    const text = await res.text().catch(() => '');
    return { status: res.status, text };
  } catch (err) {
    return { status: 0, text: String(err?.message ?? err) };
  }
}

function concrete(path) {
  return path.replace(/:[A-Za-z0-9_]+\??/g, 'x').replace(/\*/g, 'x');
}

function mint(userId, tenant, role) {
  const args = ['tsx', 'src/scripts/mint-strict-session.ts', userId, ...(tenant ? [tenant] : []), ...(role ? [role] : [])];
  return execFileSync('npx', args, {
    cwd: MW, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AUTH_STRICT_LOCAL: 'true', MOCK_AURORA: 'true', INSECURE_DEV_MODE: '', NODE_ENV: 'development', SESSION_SIGNING_KEY_DEV: KEY },
  }).trim().split('\n').pop();
}

const failures = [];
const fail = (line) => { failures.push(line); console.log(`FAIL  ${line}`); };
const pass = (line) => console.log(`PASS  ${line}`);

if (portInUse()) {
  console.error(`walk-signed-out: port ${PORT} is in use; set STRICT_WALK_PORT to a free port`);
  process.exit(2);
}

const server = spawn('npm', ['run', '-s', 'dev:mock:strict'], {
  cwd: MW, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, PORT: String(PORT), SESSION_SIGNING_KEY_DEV: KEY,
    VOICE_LOG_DIR: join(SCRATCH, 'voice'), ORGIQ_PRESENCE_CONFIG: join(SCRATCH, 'presence.json'),
    INSECURE_DEV_MODE: '', AUTH_DEMO_MODE: '',
  },
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);
process.on('SIGINT', () => { stop(); process.exit(130); });

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    if (server.exitCode !== null) break;
    up = (await request('GET', '/api/health')).status === 200;
    if (!up) await sleep(2000);
  }
  if (!up) {
    console.error('walk-signed-out: the strict server did not come up; its log ends:');
    console.error(serverLog.split('\n').slice(-15).join('\n'));
    process.exit(1);
  }
  pass(`strict profile booted on :${PORT} with no INSECURE_DEV_MODE`);

  // 0. The session read names nobody: no demo identity.
  const who = await request('GET', '/api/session/me');
  GATE_REFUSAL.has(who.status)
    ? pass(`GET /api/session/me names nobody (${who.status})`)
    : fail(`GET /api/session/me hands a cookie-less caller ${who.status}: ${who.text.slice(0, 160)}`);

  // 1. The route inventory, signed out.
  const { routes } = JSON.parse(readFileSync(join(MW, 'src/mock/core/wire/snapshots/routes.json'), 'utf8'));
  const counts = { gate: 0, early: 0, public: 0 };
  const open = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    const { status } = await request(r.method, concrete(r.path));
    if (PRINT) console.log(`  ${status}  ${key}`);
    if (PUBLIC.has(key)) { if (status >= 200 && status < 400) { counts.public++; continue; } }
    if (GATE_REFUSAL.has(status)) { counts.gate++; continue; }
    if (isEarlyRefusal(status)) { counts.early++; continue; }
    open.push(`${status}  ${key}  (${r.source})`);
  }
  const inventory = new Set(routes.map((r) => `${r.method} ${r.path}`));
  const stale = [...PUBLIC.keys()].filter((k) => !inventory.has(k));
  stale.length === 0 ? pass(`every PUBLIC route is in the inventory (${PUBLIC.size})`) : fail(`PUBLIC names routes the inventory no longer has: ${stale.join(', ')}`);
  if (open.length === 0) pass(`${routes.length} routes signed out: ${counts.gate} refused at a gate (401/403), ${counts.early} refused earlier (input, token, service secret, flag), ${counts.public} public by decision`);
  else {
    fail(`${open.length} of ${routes.length} routes answered a caller with no cookie without refusing:`);
    for (const line of open) console.log(`      ${line}`);
  }

  // 2. Identity administration on the mock cast, signed in.
  const admin = mint('u-operator', 'orgiq', 'admin');
  const member = mint('u-theo', 'orgiq', 'member');
  const id = `u-strict-walk-${randomBytes(3).toString('hex')}`;
  const denied = await request('POST', '/api/identity/users', { cookie: member, body: { id, displayName: 'Strict Walk' } });
  GATE_REFUSAL.has(denied.status) ? pass(`a member is refused user creation (${denied.status})`) : fail(`a member creating a user got ${denied.status}`);
  const created = await request('POST', '/api/identity/users', { cookie: admin, body: { id, displayName: 'Strict Walk', grants: { orgiq: ['member'] } } });
  created.status === 201 ? pass('an admin creates a user on the mock (201)') : fail(`admin user creation got ${created.status}: ${created.text.slice(0, 200)}`);
  const edited = await request('PUT', `/api/identity/users/${id}/grants`, { cookie: admin, body: { grants: { orgiq: ['member', 'sme'] } } });
  edited.status === 200 ? pass('an admin edits that user\'s grants on the mock (200)') : fail(`admin grant edit got ${edited.status}: ${edited.text.slice(0, 200)}`);
  const memberEdit = await request('PUT', `/api/identity/users/${id}/grants`, { cookie: member, body: { grants: { orgiq: ['admin'] } } });
  GATE_REFUSAL.has(memberEdit.status) ? pass(`a member is refused a grant edit (${memberEdit.status})`) : fail(`a member editing grants got ${memberEdit.status}`);
  const list = await request('GET', '/api/identity/users', { cookie: admin });
  let roles = null;
  try { roles = (JSON.parse(list.text).users ?? JSON.parse(list.text)).find?.((u) => u.id === id)?.grants?.orgiq ?? null; } catch { /* reported below */ }
  JSON.stringify(roles?.slice().sort()) === JSON.stringify(['member', 'sme'])
    ? pass('the edited grants read back from the mock directory')
    : fail(`the edited grants did not read back (${list.status}): ${JSON.stringify(roles)}`);
} finally {
  stop();
  for (let i = 0; i < 20 && portInUse(); i++) await sleep(500);
}

console.log(failures.length === 0 ? '\nwalk-signed-out: ALL PASS' : `\nwalk-signed-out: ${failures.length} FAILED`);
process.exit(failures.length === 0 ? 0 : 1);
