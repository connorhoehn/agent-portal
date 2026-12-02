#!/usr/bin/env node
// Piece AC2 (ledger AC-2; audit PA-22, PA-23, PA-8, PA-9), beside access-ac134.mjs.
//   AC2.a  Priya asks for Operator in Pipelines for Ines, an author: the policy blocks it, and it is filed as blocked with the reason in plain words
//   AC2.b  Priya filed it, so she cannot override it; Malik overrides it with a written reason, and the request goes to its approvers
//   AC2.c  the request's trail shows the block and the override, with Malik's reason
//   AC2.d  Priya asks for Member of Observability Platform for Rhea, who holds no Work role: the form says so, she adds Work's entry role to the same request, and the record shows it
//   AC2.e  Ines, a Pipelines author with no Work role, opens a Work page: the refusal page offers "Ask for access"; she
//          presses it and the page says it was sent and who decides; reloaded, it shows that state, not a second button (PA-8)
//   AC2.f  Rachel (Work's steward, an approver in Access) approves it on the record page, and Ines, signed in again, gets into Work
//   AC2.g  Priya adds Community admin in Social to the catalog from Configuration ("Add item", in the page), and Rhea requests it (PA-9)
//   AC2.h  Priya adds Pipeline admin in Pipelines as sensitive: it waits, she cannot decide her own, Malik approves it in place
//   AC2.i  Priya retires Moderator in Social with a reason in its row; Rhea's request for it is refused in words; Priya restores it
//   AC2.j  sod-004 allows no override: its page says so, and Priya's request of Operator in Pipelines for Lena (a Social moderator) is refused at submit
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4471 JOURNEY_PORTAL_PORT=5471 node ../scripts/journeys/run-demo-moments.mjs --journey access-ac2
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5471';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4471';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'ac2-'));
fs.mkdirSync(out, { recursive: true });

const HOUR = 3_600_000;
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
const ROLES = { 'u-priya': 'access-admin', 'u-malik': 'access-admin', 'u-rhea': 'requester' };
const JUST = 'Ines covers the release approvals while the operator team is short this month.';
const REASON = 'Two-person review of every definition she approves is in place until the hire.';
const contexts = new Map();
async function signIn(userId) {
  if (contexts.has(userId)) return contexts.get(userId);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { role: ROLES[userId] ?? 'approver' } });
  assert.equal(switched.status(), 200, `${userId} in access: ${switched.status()}`);
  contexts.set(userId, context);
  return context;
}
const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) {
    try { await ready(page).waitFor({ timeout: 40_000 }); } catch (e) {
      await page.screenshot({ path: path.join(out, `fail-${url.replace(/[^a-z0-9]+/gi, '-')}.png`) }).catch(() => {});
      throw e;
    }
  }
  return page;
};
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const api = async (context, method, url, data) => {
  const res = await context.request.fetch(`${portal}${url}`, { method, ...(data ? { data } : {}) });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status(), body };
};
// The library's Select is a listbox: open it, then pick the option by its label.
const pick = async (page, testid, label) => { await page.getByTestId(testid).click(); await page.getByRole('option', { name: label, exact: true }).first().click(); };
const confirmIn = async (page, testid) => { await page.getByTestId(testid).click(); await page.getByTestId(`${testid}-confirm`).click(); };

let blockedId = null;
try {
  const priya = await signIn('u-priya');
  const malik = await signIn('u-malik');

  await step('AC2.a', async () => {
    const filed = await api(priya, 'POST', '/api/access/requests', { itemId: 'role:pipelines:operator', beneficiaryId: 'u-ines', justification: JUST, duration: '7d' });
    assert.equal(filed.status, 201, JSON.stringify(filed.body).slice(0, 200));
    blockedId = filed.body.id;
    const page = await open(priya, `/access/requests/${encodeURIComponent(blockedId)}`, (p) => p.getByTestId('access-request-blocked'));
    const text = await page.getByTestId('access-request-blocked').innerText();
    const sod = await page.getByTestId('access-request-sod').innerText();
    const overrideShown = await page.getByTestId('access-request-override').count();
    const file = await shot(page, 'AC2a-blocked');
    await page.close();
    return { ok: filed.body.status === 'blocked' && /access admin who is not part of this request/.test(text) && /Write and approve a pipeline/.test(sod) && overrideShown === 0,
      detail: `status ${filed.body.status}; "${text.slice(0, 90)}"; override control for the filer: ${overrideShown}; ${file}` };
  });

  await step('AC2.b', async () => {
    const page = await open(malik, `/access/requests/${encodeURIComponent(blockedId)}`, (p) => p.getByTestId('access-request-override-reason'));
    await page.getByTestId('access-request-override-reason').fill(REASON);
    await confirmIn(page, 'access-request-override-submit');
    await page.getByText('Override recorded; the request goes to its approvers.').waitFor({ timeout: 20_000 });
    const file = await shot(page, 'AC2b-overridden');
    await page.close();
    const r = (await api(malik, 'GET', `/api/access/requests/${blockedId}`)).body;
    return { ok: r.status === 'submitted' && r.sod.overriddenBy?.id === 'u-malik' && r.steps[0].status === 'current',
      detail: `status ${r.status}; overridden by ${r.sod.overriddenBy?.displayName}; step 1 ${r.steps[0].status}; ${file}` };
  });

  await step('AC2.c', async () => {
    const page = await open(malik, `/access/requests/${encodeURIComponent(blockedId)}`, (p) => p.getByTestId('access-request-events'));
    const events = await page.getByTestId('access-request-events').innerText();
    await page.getByTestId('access-request-events').scrollIntoViewIfNeeded();
    const file = await shot(page, 'AC2c-trail');
    await page.close();
    return { ok: /Blocked by policy/.test(events) && /Policy override/.test(events) && events.includes(REASON.slice(0, 30)),
      detail: `trail: "${events.replace(/\s+/g, ' ').slice(0, 220)}"; ${file}` };
  });
  await step('AC2.d', async () => {
    const page = await open(priya, '/access/requests/new?item=initiative%3Ap-observability&for=u-rhea', (p) => p.getByTestId('access-new-add-entry'));
    const said = await page.getByTestId('access-new-needs-entry').innerText();
    await page.getByTestId('access-new-add-entry').click();
    await page.getByTestId('access-new-entry-added').waitFor({ timeout: 20_000 });
    const file = await shot(page, 'AC2d-entry-added');
    await page.close();
    const filed = await api(priya, 'POST', '/api/access/requests', { itemId: 'initiative:p-observability', beneficiaryId: 'u-rhea', justification: JUST, duration: '30d', withEntry: true });
    const rec = await open(priya, `/access/requests/${encodeURIComponent(filed.body.id)}`, (p) => p.getByTestId('access-request-entry-role'));
    const shown = await rec.getByTestId('access-request-entry-role').innerText();
    const file2 = await shot(rec, 'AC2d-record');
    await rec.close();
    return { ok: /holds no role in Work/.test(said) && filed.status === 201 && /Member in Work/i.test(shown),
      detail: `form: "${said.slice(0, 100)}"; filed ${filed.status}; record: "${shown}"; ${file}, ${file2}` };
  });

  // A person with no Access role, in her own workspace (no role switch).
  async function plainSignIn(userId, tenant) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
    assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
    if (tenant) {
      const sw = await context.request.post(`${portal}/api/session/tenant`, { data: { tenant } });
      assert.equal(sw.status(), 200, `${userId} into ${tenant}: ${sw.status()}`);
    }
    return context;
  }
  let entryId = null;
  await step('AC2.e', async () => {
    const ines = await plainSignIn('u-ines');
    const page = await open(ines, '/iq/projects', (p) => p.getByRole('button', { name: 'Ask for access' }));
    const before = await shot(page, 'AC2e-refusal-offers-ask');
    await page.getByRole('button', { name: 'Ask for access' }).click();
    const sent = page.getByText(/You asked for access to Work\. .+ decides it/);
    await sent.waitFor({ timeout: 20_000 });
    const said = await page.getByTestId('other-workspace').innerText();
    const after = await shot(page, 'AC2e-asked');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await sent.waitFor({ timeout: 40_000 });
    const second = await page.getByRole('button', { name: 'Ask for access' }).count();
    await page.close();
    const state = (await api(ines, 'GET', '/api/access-requests/entry?tenant=orgiq')).body;
    entryId = state.request?.id ?? null;
    await ines.close();
    return { ok: /Rachel Kowalski decides it/.test(said) && second === 0 && state.request?.item?.id === 'role:orgiq:member',
      detail: `"${said.replace(/\s+/g, ' ').slice(0, 200)}"; ask buttons after reload: ${second}; ${state.request?.id} ${state.request?.status}; ${before}, ${after}` };
  });

  await step('AC2.f', async () => {
    const rachel = await plainSignIn('u-rachel', 'access');
    const page = await open(rachel, `/access/requests/${encodeURIComponent(entryId)}`, (p) => p.getByTestId('access-request-approve'));
    await confirmIn(page, 'access-request-approve');
    await page.getByText(/Recorded: approve on step/).waitFor({ timeout: 15_000 });
    await page.close();
    await rachel.close();
    const ines = await plainSignIn('u-ines');
    const into = await ines.request.post(`${portal}/api/session/tenant`, { data: { tenant: 'orgiq' } });
    const work = await open(ines, '/iq/projects', (p) => p.locator('main h1').first());
    const refused = await work.getByTestId('other-workspace').count();
    const file = await shot(work, 'AC2f-ines-in-work');
    await work.close();
    await ines.close();
    return { ok: into.status() === 200 && refused === 0, detail: `switch into Work ${into.status()}; refusal page shown: ${refused}; ${file}` };
  });

  // ── PA-9: the catalog can change ──────────────────────────────────────────
  const rhea = await signIn('u-rhea');
  const RJUST = 'Rhea runs the security-announcements community through the rollout quarter.';
  const configPage = (who) => open(who, '/access/configuration', (p) => p.getByTestId('access-config-items'));
  await step('AC2.g', async () => {
    const page = await configPage(priya);
    await page.getByTestId('access-config-add-open').click();
    await pick(page, 'access-config-add-tenant', 'Social');
    await pick(page, 'access-config-add-role', 'Community admin');
    await pick(page, 'access-config-add-duration', '7 days');
    const form = await shot(page, 'AC2g-add-section');
    await page.getByTestId('access-config-add-submit').click();
    await page.getByTestId('access-config-retire-role:social:community-admin').waitFor({ timeout: 20_000 });
    const file = await shot(page, 'AC2g-added');
    await page.close();
    const filed = await api(rhea, 'POST', '/api/access/requests', { itemId: 'role:social:community-admin', justification: RJUST, duration: '7d' });
    return { ok: filed.status === 201, detail: `Rhea's request ${filed.status} ${filed.body.id ?? JSON.stringify(filed.body).slice(0, 120)}; ${form}, ${file}` };
  });

  await step('AC2.h', async () => {
    const id = 'role:pipelines:pipeline-admin';
    const page = await configPage(priya);
    await page.getByTestId('access-config-add-open').click();
    await pick(page, 'access-config-add-tenant', 'Pipelines');
    await pick(page, 'access-config-add-role', 'Pipeline admin');
    await pick(page, 'access-config-add-duration', '7 days');
    await page.getByTestId('access-config-add-sensitive').click();
    await page.getByTestId('access-config-add-reason').fill('Pipeline admins are granted through Access from now on, not by hand.');
    await page.getByTestId('access-config-add-submit').click();
    await page.getByTestId('access-config-pending-table').waitFor({ timeout: 20_000 });
    const own = await page.getByTestId(`access-config-pending-approve-${id}`).count();
    const ownText = await page.getByTestId('access-config-pending-table').innerText();
    await page.close();
    const early = await api(rhea, 'POST', '/api/access/requests', { itemId: id, justification: RJUST, duration: '7d' });
    const mp = await open(malik, '/access/configuration', (p) => p.getByTestId(`access-config-pending-approve-${id}`));
    const pend = await shot(mp, 'AC2h-waiting-for-malik');
    await confirmIn(mp, `access-config-pending-approve-${id}`);
    await mp.getByText('Change approved').first().waitFor({ timeout: 20_000 });
    await mp.close();
    const cfg = (await api(priya, 'GET', '/api/access/configuration')).body;
    const live = cfg.items.find((i) => i.id === id);
    return { ok: own === 0 && /Another access admin decides it/.test(ownText) && early.status === 409 && live && !live.pendingChange && live.sensitive,
      detail: `Priya's own approve control: ${own}; early request ${early.status} "${String(early.body.error).slice(0, 90)}"; after Malik: pending ${!!live?.pendingChange}, sensitive ${live?.sensitive}; ${pend}` };
  });

  await step('AC2.i', async () => {
    const id = 'role:social:moderator';
    const page = await configPage(priya);
    await page.getByTestId(`access-config-retire-${id}`).click();
    await page.getByTestId(`access-config-retire-reason-${id}`).fill('Moderators are appointed by the community admins now.');
    await confirmIn(page, `access-config-retire-confirm-${id}`);
    await page.getByTestId(`access-config-retired-${id}`).waitFor({ timeout: 20_000 });
    await page.getByTestId(`access-config-retired-${id}`).scrollIntoViewIfNeeded();
    const shown = await page.getByTestId(`access-config-retired-${id}`).innerText();
    const file = await shot(page, 'AC2i-retired');
    const refused = await api(rhea, 'POST', '/api/access/requests', { itemId: id, justification: RJUST, duration: '7d' });
    await confirmIn(page, `access-config-restore-${id}`);
    await page.getByTestId(`access-config-retire-${id}`).waitFor({ timeout: 20_000 });
    await page.close();
    const again = await api(rhea, 'POST', '/api/access/requests', { itemId: id, justification: RJUST, duration: '7d' });
    return { ok: /Priya/.test(shown) && /appointed by the community admins/.test(shown) && refused.status === 409 && /is retired/.test(refused.body.error) && again.status === 201,
      detail: `row: "${shown.replace(/\s+/g, ' ')}"; retired request ${refused.status} "${String(refused.body.error).slice(0, 110)}"; after restore ${again.status}; ${file}` };
  });

  await step('AC2.j', async () => {
    const page = await open(priya, '/access/policies/sod-004', (p) => p.getByTestId('access-policy-override-state'));
    const said = await page.getByTestId('access-policy-override-state').innerText();
    const toggled = await page.getByTestId('access-policy-no-override').isChecked().catch(() => null);
    const file = await shot(page, 'AC2j-no-override-policy');
    await page.close();
    const refused = await api(priya, 'POST', '/api/access/requests', { itemId: 'role:pipelines:operator', beneficiaryId: 'u-lena', justification: JUST, duration: '7d' });
    return { ok: /refused outright; no admin can override it/.test(said) && refused.status === 409 && /"Retain recordings and approve runs" allows no exception/.test(refused.body.error),
      detail: `policy page: "${said}"; toggle on: ${toggled}; Lena's request ${refused.status} "${String(refused.body.error).slice(0, 140)}"; ${file}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AC2: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
