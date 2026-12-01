// Ledger W-2: a dispatched run's page works for the person who dispatched it.
//
//   JOURNEY_MIDDLEWARE_PORT=4402 JOURNEY_PORTAL_PORT=5402 node scripts/journeys/run-demo-moments.mjs --journey w2-run-page
//
// As the org leader (Vera): dispatch a work item (POST /api/bots/dispatch-work, the dispatch deck's call), open its run
// page, see the Steps timeline, follow the change link to the change's own page and read it; then open a seeded failed
// run of the auth service and see Retry. A second org leader who did not dispatch the run cannot read its change.
// Exit 0 when every step passed, 1 when one failed, 2 when the stack was unreachable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(path.join(ROOT, 'portal', 'package.json'));
const playwright = await import(pathToFileURL(req.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const PORTAL = (process.env.PORTAL_URL ?? 'http://localhost:5166').replace(/\/$/, '');
const MIDDLEWARE = (process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:3966').replace(/\/$/, '');
const OUT = flag('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'w2-run-page-'));
fs.mkdirSync(OUT, { recursive: true });

const VERA = { userId: 'u-vera', role: 'org-leader' };
const ITEM = 'wi-auth-e2-b3';
const FAILED = 'sess-auth-07';
const HAIKU = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

class StepFailure extends Error {}
const check = (cond, msg) => { if (!cond) throw new StepFailure(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch { /* not yet */ }
    await sleep(500);
  }
  throw new StepFailure(`timed out waiting for ${what}`);
}

try { const r = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' }); if (r.status !== 200) throw new Error(`HTTP ${r.status}`); }
catch (e) { console.error(`w2-run-page: cannot reset the mock: ${e.message}`); process.exit(2); }

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const api = ctx.request;
const results = [];
const errors = [];
let page;
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const step = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ step: name, ok: true, detail });
    console.log(`PASS ${name}${detail ? `\n  ${detail}` : ''}`);
  } catch (e) {
    await page?.screenshot({ path: path.join(OUT, `failure-${results.length}.png`) }).catch(() => undefined);
    results.push({ step: name, ok: false, error: e.message });
    console.log(`FAIL ${name}\n  ${e.message}`);
  }
};
const signIn = async (who) => {
  check((await api.post(`${PORTAL}/api/session/login`, { data: { userId: who.userId } })).status() === 200, `login ${who.userId}`);
  check((await api.post(`${PORTAL}/api/session/role`, { data: { tenant: 'orgiq', role: who.role } })).status() === 200, `role ${who.role}`);
};

let ref = null;
let changeId = null;
try {
  await signIn(VERA);
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const notFound = [];
  page.on('response', (r) => { if (r.status() === 404 && /\/api\/runs\//.test(r.url())) notFound.push(r.url()); });

  await step('dispatch a work item as the org leader', async () => {
    const sent = await api.post(`${PORTAL}/api/bots/dispatch-work`, {
      data: { workItemId: ITEM, model: HAIKU, confirmOverAllocation: true, confirmOverEnvelope: true, confirmOverUserBudget: true },
    });
    check(sent.status() === 202, `dispatch answered ${sent.status()}: ${(await sent.text()).slice(0, 200)}`);
    const run = (await sent.json()).run;
    ref = run.runId ?? run.jobId;
    const report = await until(`the report of ${ref}`, async () => {
      const got = await api.get(`${PORTAL}/api/runs/${encodeURIComponent(ref)}/report`);
      return got.status() === 200 ? (await got.json()).report : null;
    }, 90000);
    changeId = report.changes.changeRequestId;
    check(changeId, `the run reported no change (outcome ${report.outcome})`);
    return `run ${ref}, outcome ${report.outcome}, change ${changeId}`;
  });

  await step('open its run: the timeline loads and the change link names the change', async () => {
    check(ref, 'no run');
    await page.goto(`${PORTAL}/iq/runs/${encodeURIComponent(ref)}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('run-page').waitFor({ timeout: 30000 });
    await page.getByTestId('run-tab-steps').first().waitFor({ timeout: 20000 });
    await page.getByTestId('run-tab-steps').first().click();
    await sleep(800);
    const link = page.getByTestId('run-change-link');
    await until('the change title on the link', async () => /^Change: /.test((await link.innerText()).trim()), 15000);
    const href = await link.getAttribute('href');
    check(href === `/admin/changes/${encodeURIComponent(changeId)}`, `change link is ${href}`);
    check(notFound.length === 0, `the page read 404 from ${notFound.join(', ')}`);
    const outcome = (await page.getByTestId('run-outcome').innerText()).trim();
    await shot('1-run-page-steps');
    return `link "${(await link.innerText()).trim()}" -> ${href}; outcome chip "${outcome}"`;
  });

  await step('follow the change link and read the change', async () => {
    await page.getByTestId('run-change-link').click();
    await page.waitForURL(/\/admin\/changes\//, { timeout: 15000 });
    await until('the change to render', async () => {
      const t = (await page.locator('body').innerText());
      return /authorship/i.test(t) && !/not open to you|Page not found|Could not load/.test(t);
    }, 20000);
    await shot('2-change-page');
    return `opened ${new URL(page.url()).pathname}`;
  });

  await step('once a reviewer approves the change, the run shows Approved, not Needs review', async () => {
    const sme = await browser.newContext();
    const r = sme.request;
    check((await r.post(`${PORTAL}/api/session/login`, { data: { userId: 'u-nora' } })).status() === 200, 'login u-nora');
    await r.post(`${PORTAL}/api/session/role`, { data: { tenant: 'orgiq', role: 'sme' } });
    const decided = await r.post(`${PORTAL}/api/sdlc/changes/${encodeURIComponent(changeId)}/decide`, { data: { decision: 'approve', note: 'W-2 journey' } });
    const body = (await decided.text()).slice(0, 200);
    await sme.close();
    check(decided.status() === 200, `approve answered ${decided.status()}: ${body}`);
    await page.goto(`${PORTAL}/iq/runs/${encodeURIComponent(ref)}`, { waitUntil: 'domcontentloaded' });
    await until('the Approved chip', async () => (await page.getByTestId('run-outcome').innerText()).trim() === 'Approved', 20000);
    await shot('2b-run-page-approved');
    return 'outcome chip "Approved"';
  });

  await step('a seeded failed run offers Retry', async () => {
    await page.goto(`${PORTAL}/iq/runs/${FAILED}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('run-page').waitFor({ timeout: 30000 });
    await page.getByTestId('run-retry').waitFor({ timeout: 20000 });
    check(notFound.filter((u) => /\/api\/runs\/(job%3A)?sess-auth-07(\/steps)?$/.test(u)).length === 0, `the façade read 404: ${notFound.join(', ')}`);
    await shot('3-failed-run-retry');
    return `outcome "${(await page.getByTestId('run-outcome').innerText()).trim()}", Retry shown`;
  });

  await step('another org leader who did not dispatch it cannot read the change', async () => {
    const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const r = other.request;
    check((await r.post(`${PORTAL}/api/session/login`, { data: { userId: 'u-release' } })).status() === 200, 'login u-release');
    await r.post(`${PORTAL}/api/session/role`, { data: { tenant: 'orgiq', role: 'org-leader' } });
    const me = await (await r.get(`${PORTAL}/api/session/me`)).json();
    const res = await r.get(`${PORTAL}/api/sdlc/changes/${encodeURIComponent(changeId)}`);
    const p2 = await other.newPage();
    await p2.goto(`${PORTAL}/admin/changes/${encodeURIComponent(changeId)}`, { waitUntil: 'domcontentloaded' });
    await until('the lock text', async () => /not open to you/.test(await p2.locator('body').innerText()), 20000);
    const text = (await p2.locator('body').innerText()).replace(/\s+/g, ' ');
    await p2.screenshot({ path: path.join(OUT, '4-change-closed-other-leader.png') });
    await other.close();
    check(res.status() === 404, `GET the change as ${me.role} answered ${res.status()}`);
    check(!/ask an org-leader/i.test(text), 'the lock page sent an org leader to an org-leader');
    return `${me.sub} as ${me.role}: ${res.status()}`;
  });

  if (errors.length) console.log(`page errors: ${errors.join(' | ')}`);
} finally {
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`w2-run-page: ${results.length - failed}/${results.length} passed; screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
