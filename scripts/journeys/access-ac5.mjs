#!/usr/bin/env node
// Piece AC5 (ledger AC-5; audit PA-10, PA-14, PA-17, PA-31): the smaller Access gaps.
//   AC5.a  the access admin (Priya) lands on Requests and sees everyone's open requests, not an empty "mine"
//   AC5.b  Priya files a request for herself; its access-admin step goes to the second admin (Malik), not the
//          Platform Operator
//   AC5.c  Malik approves it on the record page: the button asks in place (no dialog), Approve records the step
//   AC5.e  the item is sensitive (PL-1), so Malik's first approval leaves the request pending at its access-admin
//          step, which Malik (the access admin who is not a party) approves on the record page too
//   AC5.d  that approval was the last step, so it provisions: Priya's bell names the item and her, and gives
//          the expiry as a readable date, with no raw request id or ISO time
//
//   node scripts/journeys/access-ac5.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4428 JOURNEY_PORTAL_PORT=5428 node ../scripts/journeys/run-demo-moments.mjs --journey access-ac5
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5428';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4428';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'ac5-'));
fs.mkdirSync(out, { recursive: true });

// Stewarded by the pipeline admins, who hold no deciding role in Access, so the step escalates to the access admins.
// Sensitive since PL-1, so a second step, the access admins', follows it.
const ITEM = 'role:pipelines:operator';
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
async function bellShows(page, re) {
  const bell = page.getByTestId('activity-bell');
  await bell.waitFor({ timeout: 40_000 });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await bell.locator('button').first().click();
    const item = page.getByText(re).first();
    if (await item.isVisible().catch(() => false)) return await item.innerText();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
  }
  throw new Error(`the bell never showed ${re}`);
}

let requestId = null;
try {
  const priya = await signIn('u-priya', 'access-admin');
  const malik = await signIn('u-malik', 'access-admin');

  await step('AC5.a', async () => {
    const page = await open(priya, '/access/requests', (p) => p.getByTestId('access-requests-table').locator('tbody tr').first());
    const rows = await page.getByTestId('access-requests-table').locator('tbody tr').count();
    const empty = await page.getByText('You have not requested any access yet').count();
    const file = await shot(page, 'AC5a-admin-lands-on-open-requests');
    await page.close();
    return { ok: rows > 0 && empty === 0, detail: `${rows} rows on landing; ${file}` };
  });

  await step('AC5.b', async () => {
    const res = await priya.request.post(`${portal}/api/access/requests`, { data: { itemId: ITEM, duration: '7d', justification: 'Covering the release train while the operators are at the offsite.' } });
    assert.equal(res.status(), 201, `submit answered ${res.status()}: ${await res.text()}`);
    requestId = (await res.json()).id;
    const r = await (await malik.request.get(`${portal}/api/access/requests/${encodeURIComponent(requestId)}`)).json();
    const cur = r.steps.find((s) => s.status === 'current');
    const names = (cur?.eligible ?? []).map((p) => p.displayName);
    return { ok: !!r.can?.decide && names.includes('Malik Adeyemi') && !names.includes('Priya Venkataraman'), detail: `step ${cur?.step} (${cur?.kind}) decided by ${names.join(', ')}` };
  });

  await step('AC5.c', async () => {
    const page = await open(malik, `/access/requests/${encodeURIComponent(requestId)}`, (p) => p.getByTestId('access-request-approve'));
    await page.getByTestId('access-request-approve').click();
    const confirm = page.getByTestId('access-request-approve-confirm');
    await confirm.waitFor({ timeout: 10_000 });
    const dialogs = await page.getByRole('dialog').count();
    const asking = await shot(page, 'AC5c-approve-asks-in-place');
    await confirm.click();
    await page.getByText(/Recorded: approve on step/).waitFor({ timeout: 15_000 });
    const after = await shot(page, 'AC5c-approved');
    await page.close();
    return { ok: dialogs === 0, detail: `${dialogs} dialogs while asking; ${asking}, ${after}` };
  });

  await step('AC5.e', async () => {
    const r = await (await malik.request.get(`${portal}/api/access/requests/${encodeURIComponent(requestId)}`)).json();
    const cur = r.steps.find((s) => s.status === 'current');
    const names = (cur?.eligible ?? []).map((p) => p.displayName);
    const waiting = r.status === 'pending' && cur?.kind === 'access-admin' && names.includes('Malik Adeyemi') && !names.includes('Priya Venkataraman');
    const page = await open(malik, `/access/requests/${encodeURIComponent(requestId)}`, (p) => p.getByTestId('access-request-approve'));
    await page.getByTestId('access-request-approve').click();
    await page.getByTestId('access-request-approve-confirm').click();
    await page.getByText(/Recorded: approve on step/).waitFor({ timeout: 15_000 });
    const file = await shot(page, 'AC5e-access-admin-step-approved');
    await page.close();
    const after = await (await malik.request.get(`${portal}/api/access/requests/${encodeURIComponent(requestId)}`)).json();
    return { ok: waiting && after.status !== 'pending', detail: `after step 1: ${r.status}, step ${cur?.step} (${cur?.kind}) decided by ${names.join(', ')}; after step ${cur?.step}: ${after.status}; ${file}` };
  });

  await step('AC5.d', async () => {
    const page = await open(priya, '/access/requests');
    const title = await bellShows(page, /Operator in Pipelines is active for Priya Venkataraman/);
    const body = await page.getByText(/Your access is active until/).first().innerText();
    const said = `${title} — ${body}`;
    const file = await shot(page, 'AC5d-requester-bell');
    await page.close();
    const raw = /req-\d{4}|\d{4}-\d{2}-\d{2}T\d{2}:/.test(said);
    const readable = /until \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC/.test(body);
    return { ok: !raw && readable, detail: `"${said.replace(/\s+/g, ' ').slice(0, 160)}"; raw id or ISO time on screen: ${raw}; ${file}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AC5: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
