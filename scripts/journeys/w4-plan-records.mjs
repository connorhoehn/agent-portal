#!/usr/bin/env node
// Ledger W-4 (audit WP-6, WP-7, WP-8, WP-13): plan records can be managed after they are made.
//   W4.a  Vera (org leader) renames an initiative in place in its Details pane (click the name, type, Enter)
//   W4.b  she closes it with a reason, confirmed in place; the page and the list say it is closed, and new work is refused
//   W4.c  she reopens it; it goes back to the status it had
//   W4.m  Theo (member) sees none of those controls, and the server refuses each write
//
//   node scripts/journeys/w4-plan-records.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4445 JOURNEY_PORTAL_PORT=5445 node ../scripts/journeys/run-demo-moments.mjs --journey w4-plan-records
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5445';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4445';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w4-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-design-system-api';
const NEW_NAME = 'Design System API v2';
const REASON = 'Folded into the platform programme';

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { role } });
  assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  return context;
}
const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) await ready(page).waitFor({ timeout: 40_000 });
  return page;
};
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const json = async (res) => { try { return await res.json(); } catch { return null; } };
const project = async (context) => json(await context.request.get(`${portal}/api/graph/projects/${INITIATIVE}`));
/** The initiative page with its Details pane open. */
async function details(context) {
  const page = await open(context, `/iq/projects/${INITIATIVE}`, (p) => p.getByTestId('initiative-details-trigger'));
  await page.getByTestId('initiative-details-trigger').click();
  await page.getByTestId('initiative-facts').waitFor({ timeout: 20_000 });
  return page;
}

try {
  const vera = await signIn('u-vera', 'org-leader');
  const theo = await signIn('u-theo', 'member');
  let statusBefore = null;

  await step('W4.a', async () => {
    statusBefore = (await project(vera))?.status;
    const page = await details(vera);
    await page.getByTestId('initiative-name-edit').click();
    const box = page.getByRole('textbox', { name: 'Initiative name' });
    await box.fill(NEW_NAME);
    await box.press('Enter');
    await page.getByTestId('initiative-header').getByText(NEW_NAME).first().waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4a-renamed');
    await page.close();
    const p = await project(vera);
    const recorded = p?.history?.[0];
    return { ok: p?.name === NEW_NAME && recorded?.kind === 'edited', detail: `name "${p?.name}", recorded ${recorded?.kind} "${recorded?.detail}" by ${recorded?.byName}; ${f}` };
  });

  await step('W4.b', async () => {
    const page = await details(vera);
    await page.getByTestId('initiative-close-open').click();
    await page.getByTestId('initiative-close-reason').fill(REASON);
    await page.getByTestId('initiative-close-form').getByRole('button', { name: 'Close initiative' }).click();
    await page.getByRole('button', { name: 'Close it' }).click();
    const notice = page.getByTestId('initiative-closed-notice');
    await notice.waitFor({ timeout: 20_000 });
    const text = (await notice.innerText()).replace(/\s+/g, ' ');
    const f1 = await shot(page, 'W4b-closed');
    const newEpicOffered = await page.getByText('New epic', { exact: true }).count();
    await page.close();
    const list = await open(vera, '/iq/projects', (p) => p.getByText('Closed', { exact: true }).first());
    const f2 = await shot(list, 'W4b-list-closed');
    await list.close();
    const refused = await vera.request.post(`${portal}/api/graph/work-items`, { data: { projectId: INITIATIVE, type: 'epic', title: 'After closing' } });
    const refusedBody = await json(refused);
    return { ok: text.includes(REASON) && /Vera/.test(text) && refused.status() === 409 && refusedBody?.code === 'INITIATIVE_CLOSED' && newEpicOffered === 0,
      detail: `notice "${text}"; new work ${refused.status()} ${refusedBody?.code}; New epic offered ${newEpicOffered}; ${f1}, ${f2}` };
  });

  await step('W4.c', async () => {
    const page = await details(vera);
    await page.getByTestId('initiative-reopen').click();
    await page.getByRole('button', { name: 'Reopen', exact: true }).click();
    await page.getByTestId('initiative-close-open').waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4c-reopened');
    await page.close();
    const p = await project(vera);
    return { ok: p?.status === statusBefore && p?.closure === null && p?.history?.[0]?.kind === 'reopened',
      detail: `status ${statusBefore} -> closed -> ${p?.status}; history ${p?.history?.map((h) => h.kind).join(', ')}; ${f}` };
  });

  await step('W4.m', async () => {
    const page = await details(theo);
    const controls = await page.getByTestId('initiative-name-edit').count() + await page.getByTestId('initiative-close-open').count() + await page.getByTestId('initiative-reopen').count();
    const f = await shot(page, 'W4m-member-details');
    await page.close();
    const p = await project(theo);
    const statuses = [];
    for (const body of [{ name: 'Theo was here' }, { status: 'closed', reason: 'no' }, { status: 'open' }]) {
      statuses.push((await theo.request.patch(`${portal}/api/graph/projects/${INITIATIVE}`, { data: body })).status());
    }
    return { ok: controls === 0 && p?.manage?.edit === false && p?.manage?.close === false && statuses.every((s) => s === 403),
      detail: `controls ${controls}; manage ${JSON.stringify(p?.manage)}; writes ${statuses.join(', ')}; ${f}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`W4: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
