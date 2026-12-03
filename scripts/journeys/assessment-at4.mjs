#!/usr/bin/env node
// Piece AT4-stewardship (ledger AT-4; audit AS-5, AS-25, AS-33, AS-35, AS-40): evidence and exceptions are managed on
// the dimension pane. Before, evidence could not be corrected or withdrawn, nobody could ask for N/A in the page, the
// scorecard never showed a pending or denied request, a decision could not be changed, and a lead could approve a
// request their own run opened.
//   AT4.a  the assessor (Asha) adds evidence on an undecided dimension, corrects it, withdraws it with a reason: the item
//          stays, struck, with who and why
//   AT4.b  the assessor requests N/A with a reason; the pane shows it pending, naming her and the reason
//   AT4.c  the lead who did not ask (Jonas) approves it, then changes the decision to denied with a reason; the pane
//          shows the denial with his name and reason
//   AT4.d  the program lead (Farah) requests N/A on another dimension herself and sees no Approve, only who can decide;
//          the server refuses her approval in a plain sentence
//   AT4.e  the dimension's History tab holds each step: correction, withdrawal, request, approval and the changed decision
//
//   node scripts/journeys/assessment-at4.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4422 JOURNEY_PORTAL_PORT=5422 node ../scripts/journeys/run-demo-moments.mjs --journey assessment-at4
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5422';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4422';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'at4-'));
fs.mkdirSync(out, { recursive: true });

const TEAM = 'TEAM-003';
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
/** A fresh browser context signed in as `userId`, acting in `role` (a lead's picker login starts as an assessor). */
async function signIn(userId, role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { role } });
  assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  return context;
}
const asha = await signIn('u-asha', 'assessor');
const jonas = await signIn('u-jonas', 'lead-assessor');
const farah = await signIn('u-farah', 'lead-assessor');

// Two undecided dimensions with no exception on them, read from the server the walk drives.
const detail = await (await asha.request.get(`${portal}/api/assessment/teams/${TEAM}`)).json();
const exceptions = (await (await asha.request.get(`${portal}/api/assessment/teams/${TEAM}/exceptions`)).json()).exceptions;
const taken = new Set(exceptions.map((e) => e.dimension_id));
const free = detail.dimensions.filter((d) => d.current_level === null && !d.is_na && !taken.has(d.id));
assert.ok(free.length >= 2, `${TEAM} needs two undecided dimensions`);
const [dimA, dimB] = free;

const open = async (context, dim, tab) => {
  const page = await context.newPage();
  await page.goto(`${portal}/assessment/teams/${TEAM}?dimension=${dim.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dimension-exception').or(page.getByRole('tab', { name: 'History' })).first().waitFor({ timeout: 40_000 });
  if (tab) await page.getByRole('tab', { name: tab, exact: true }).first().click();
  return page;
};
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };

try {
  await step('AT4.a', async () => {
    const page = await open(asha, dimA, 'Evidence');
    await page.getByTestId('evidence-add').click();
    await page.getByTestId('evidence-add-form').getByRole('textbox').fill('The team deploys weekly from main.');
    await page.getByTestId('evidence-add-form-submit').click();
    const item = page.locator('[data-testid^="evidence-item-EV-"]').filter({ hasText: 'deploys weekly' }).first();
    await item.waitFor({ timeout: 15_000 });
    await item.getByTestId('evidence-item-correct').click();
    await item.getByTestId('evidence-correct-form').getByRole('textbox').fill('The team deploys twice a week from main.');
    await item.getByTestId('evidence-correct-form-submit').click();
    await item.getByText('Corrected by Asha Nair').waitFor({ timeout: 15_000 });
    await item.getByTestId('evidence-item-withdraw').click();
    await item.getByTestId('evidence-withdraw-form').getByRole('textbox').fill('Recorded against the wrong team.');
    await item.getByTestId('evidence-withdraw-form-submit').click();
    const note = item.getByTestId('evidence-item-withdrawn');
    await note.waitFor({ timeout: 15_000 });
    const said = await note.innerText();
    const struck = await item.getByTestId('evidence-item-text').evaluate((el) => getComputedStyle(el).textDecorationLine);
    const file = await shot(page, 'AT4a-evidence-corrected-withdrawn');
    await page.close();
    return { ok: /Withdrawn by Asha Nair.*wrong team/.test(said) && struck.includes('line-through'), detail: `"${said}"; text ${struck}; ${file}` };
  });

  await step('AT4.b', async () => {
    const page = await open(asha, dimA);
    await page.getByTestId('dimension-request-na').click();
    await page.getByTestId('dimension-request-na-form').getByRole('textbox').fill('The team ships a library and runs no service of its own.');
    await page.getByTestId('dimension-request-na-form-submit').click();
    const pending = page.getByTestId('dimension-exception-requested');
    await pending.waitFor({ timeout: 15_000 });
    const said = await pending.innerText();
    const approve = await page.getByTestId('dimension-exception-approve').count();
    const file = await shot(page, 'AT4b-assessor-requested');
    await page.close();
    return { ok: /requested by Asha Nair.*library/.test(said) && approve === 0, detail: `"${said}"; approve controls ${approve}; ${file}` };
  });

  await step('AT4.c', async () => {
    const page = await open(jonas, dimA);
    await page.getByTestId('dimension-exception-approve').click();
    await page.getByTestId('dimension-exception-approved').waitFor({ timeout: 15_000 });
    const approved = await page.getByTestId('dimension-exception-approved').innerText();
    const f1 = await shot(page, 'AT4c1-lead-approved');
    await page.getByTestId('dimension-exception-change').click();
    await page.getByTestId('dimension-exception-change-form').getByRole('textbox').fill('They also run the docs site in production.');
    await page.getByTestId('dimension-exception-change-form-submit').click();
    const denied = page.getByTestId('dimension-exception-denied');
    await denied.waitFor({ timeout: 15_000 });
    const said = await denied.innerText();
    const f2 = await shot(page, 'AT4c2-lead-changed-to-denied');
    await page.close();
    return { ok: /approved by Jonas Lindqvist/.test(approved) && /denied by Jonas Lindqvist.*docs site/.test(said), detail: `"${approved}" then "${said}"; ${f1}, ${f2}` };
  });

  await step('AT4.d', async () => {
    const page = await open(farah, dimB);
    await page.getByTestId('dimension-request-na').click();
    await page.getByTestId('dimension-request-na-form').getByRole('textbox').fill('No user interface to assess.');
    await page.getByTestId('dimension-request-na-form-submit').click();
    await page.getByTestId('dimension-exception-requested').waitFor({ timeout: 15_000 });
    const approve = await page.getByTestId('dimension-exception-approve').count();
    const who = await page.getByTestId('dimension-exception-who-decides').innerText();
    const file = await shot(page, 'AT4d-own-request-no-approve');
    const res = await farah.request.patch(`${portal}/api/assessment/teams/${TEAM}/exceptions/${dimB.id}`, { data: { status: 'approved' } });
    const body = await res.json();
    await page.close();
    return { ok: approve === 0 && /another lead/.test(who) && res.status() === 409 && /another lead/.test(body.error),
      detail: `approve controls ${approve}; "${who}"; server ${res.status()} "${body.error}"; ${file}` };
  });

  await step('AT4.e', async () => {
    const page = await open(jonas, dimA, 'History');
    await page.getByText('Decision on the N/A request changed to denied').first().waitFor({ timeout: 15_000 });
    const text = await page.locator('main').innerText();
    const want = [/Evidence corrected by Asha Nair/, /Evidence withdrawn by Asha Nair/, /N\/A requested by Asha Nair/, /N\/A exception approved/, /changed to denied by Jonas Lindqvist/];
    const missing = want.filter((re) => !re.test(text)).map(String);
    const file = await shot(page, 'AT4e-history');
    await page.close();
    return { ok: missing.length === 0, detail: `missing ${missing.length ? missing.join(', ') : 'none'}; ${file}` };
  });

  // S-7 (AS-13): the scorecard's Exceptions and "How it was assessed" open under its header, not in a modal or drawer.
  await step('AT4.f Exceptions and How it was assessed open in the page, not in a dialog', async () => {
    const page = await open(jonas, dimA);
    await page.getByRole('button', { name: 'Assessment review actions' }).first().click();
    await page.getByRole('menuitem', { name: 'Exceptions' }).click();
    const exceptions = page.getByTestId('team-exceptions-section');
    await exceptions.waitFor({ timeout: 15_000 });
    const rows = await exceptions.getByRole('row').count();
    const dialogsA = await page.locator('[role="dialog"], [aria-modal="true"]').count();
    const f1 = await shot(page, 'AT4f1-exceptions-in-page');
    await exceptions.getByRole('button', { name: 'Close' }).click();
    const closed = await exceptions.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await page.getByRole('button', { name: 'Assessment review actions' }).first().click();
    await page.getByRole('menuitem', { name: 'How it was assessed' }).click();
    const logs = page.getByTestId('team-scoring-logs-section');
    await logs.waitFor({ timeout: 15_000 });
    const dialogsB = await page.locator('[role="dialog"], [aria-modal="true"]').count();
    const f2 = await shot(page, 'AT4f2-scoring-logs-in-page');
    await page.close();
    return { ok: rows > 1 && dialogsA === 0 && closed && dialogsB === 0,
      detail: `exception rows ${rows}; dialogs ${dialogsA}/${dialogsB}; closed on Close ${closed}; ${f1}, ${f2}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AT4: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
