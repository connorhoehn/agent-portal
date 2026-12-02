#!/usr/bin/env node
// Piece AT5-told (ledger AT-5; audit AS-26, AS-36, AS-38, AS-39): nobody was told. The bell carried nothing about
// assessment work, "waiting on you" was the same number for everyone, two people on one scorecard overwrote each other
// silently, and changing the target level re-graded every team with no confirmation and no record.
//   AT5.a  the assessor (Asha) requests N/A on a dimension; the lead's (Jonas's) bell shows it
//   AT5.b  Jonas decides it; Asha's bell shows the decision
//   AT5.c  Jonas and Farah open one scorecard; Jonas opens Change lead, Farah saves a new lead, Jonas's page says Farah
//          changed it, and Jonas's save from the Change lead section he opened before is refused naming her (AT-10: the
//          section sits under the team header in the page, not in a dialog)
//   AT5.d  the program lead (Farah) changes the target level, reads how many teams change headline, confirms, and the
//          page says she changed it; a team that changed shows the change in its history
//   AT5.e  the dimension list shows the "N/A asked" mark on a pending request
//   AT5.f  the Feedback page's "waiting on you" differs between Jonas and Farah
//   AT5.g  (AT-10) a pending N/A request's review task names the tenant's leads, not the platform operator
//
//   node scripts/journeys/assessment-at5.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4425 JOURNEY_PORTAL_PORT=5425 node ../scripts/journeys/run-demo-moments.mjs --journey assessment-at5
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5425';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4425';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'at5-'));
fs.mkdirSync(out, { recursive: true });

const TEAM = 'TEAM-003';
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
const asha = await signIn('u-asha', 'assessor');
const jonas = await signIn('u-jonas', 'lead-assessor');
const farah = await signIn('u-farah', 'program-lead');

const detail = await (await asha.request.get(`${portal}/api/assessment/teams/${TEAM}`)).json();
const exceptions = (await (await asha.request.get(`${portal}/api/assessment/teams/${TEAM}/exceptions`)).json()).exceptions;
const taken = new Set(exceptions.map((e) => e.dimension_id));
const free = detail.dimensions.filter((d) => d.current_level === null && !d.is_na && !taken.has(d.id));
assert.ok(free.length >= 2, `${TEAM} needs two undecided dimensions`);
const [dimA, dimB] = free;

const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) await ready(page).waitFor({ timeout: 40_000 });
  return page;
};
const openDim = (context, dim) => open(context, `/assessment/teams/${TEAM}?dimension=${dim.id}`,
  (p) => p.getByTestId('dimension-exception').or(p.getByRole('tab', { name: 'History' })).first());
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
/** Open the header bell and wait for an item matching `re`; returns its text. */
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
const requestNa = async (page, reason) => {
  await page.getByTestId('dimension-request-na').click();
  await page.getByTestId('dimension-request-na-form').getByRole('textbox').fill(reason);
  await page.getByTestId('dimension-request-na-form-submit').click();
  await page.getByTestId('dimension-exception-requested').waitFor({ timeout: 15_000 });
};

try {
  await step('AT5.a', async () => {
    const page = await openDim(asha, dimA);
    await requestNa(page, 'The team ships a library and runs no service of its own.');
    await page.close();
    const lead = await open(jonas, '/assessment/teams');
    const said = await bellShows(lead, /Asha Nair asked for N\/A/);
    const file = await shot(lead, 'AT5a-lead-bell-na-request');
    await lead.close();
    return { ok: /Team|for/.test(said), detail: `"${said}"; ${file}` };
  });

  await step('AT5.b', async () => {
    const page = await openDim(jonas, dimA);
    await page.getByTestId('dimension-exception-approve').click();
    await page.getByTestId('dimension-exception-approved').waitFor({ timeout: 15_000 });
    await page.close();
    const mine = await open(asha, '/assessment/teams');
    const said = await bellShows(mine, /Jonas Lindqvist approved N\/A/);
    const file = await shot(mine, 'AT5b-assessor-bell-decision');
    await mine.close();
    return { ok: true, detail: `"${said}"; ${file}` };
  });

  await step('AT5.c', async () => {
    const scorecard = (p) => p.getByRole('button', { name: /Actions for/ });
    const jp = await open(jonas, `/assessment/teams/${TEAM}`, scorecard);
    const fp = await open(farah, `/assessment/teams/${TEAM}`, scorecard);
    // Jonas starts an edit first.
    await scorecard(jp).click();
    await jp.getByRole('menuitem', { name: 'Change lead' }).click();
    const jDialog = jp.getByTestId('team-change-lead-section');
    assert.equal(await jp.getByRole('dialog').count(), 0, 'Change lead opened a dialog');
    await jDialog.getByRole('textbox').fill('Lucas Kim');
    // Farah saves hers.
    await scorecard(fp).click();
    await fp.getByRole('menuitem', { name: 'Change lead' }).click();
    const fSection = fp.getByTestId('team-change-lead-section');
    await fSection.getByRole('textbox').fill('Mira Okafor');
    await fSection.getByRole('button', { name: 'Save' }).click();
    await fSection.waitFor({ state: 'hidden', timeout: 15_000 });
    const notice = jp.getByTestId('scorecard-live-notice');
    await notice.waitFor({ timeout: 20_000 });
    const noticed = await notice.innerText();
    // Jonas's save from the dialog he opened before her change.
    await jDialog.getByRole('button', { name: 'Save' }).click();
    const refused = jDialog.getByTestId('lead-save-conflict');
    await refused.waitFor({ timeout: 15_000 });
    const said = await refused.innerText();
    const file = await shot(jp, 'AT5c-stale-save-refused');
    const lead = (await (await jonas.request.get(`${portal}/api/assessment/teams/${TEAM}`)).json()).team.assessment_lead;
    await jp.close(); await fp.close();
    return { ok: /Farah Osei changed this team/.test(noticed) && /Farah Osei/.test(said) && lead === 'Mira Okafor',
      detail: `notice "${noticed}"; refusal "${said}"; lead now ${lead}; ${file}` };
  });

  await step('AT5.d', async () => {
    const page = await open(farah, '/assessment/configuration', (p) => p.getByLabel('Target level'));
    const picker = page.getByLabel('Target level');
    const current = (await picker.innerText()).trim();
    const next = /Level 4/.test(current) ? 'Level 2' : 'Level 4';
    await picker.click();
    await page.getByRole('option', { name: next, exact: true }).click();
    const held = page.waitForResponse((r) => r.url().includes('/api/assessment/configuration') && r.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const first = await held;
    const gate = await first.json();
    const ask = page.getByTestId('target-change-confirm');
    await ask.waitFor({ timeout: 15_000 });
    const asked = await ask.innerText();
    const f1 = await shot(page, 'AT5d1-target-change-asks');
    await page.getByTestId('target-change-confirm-button').click();
    const line = page.getByTestId('configuration-last-changed');
    await line.filter({ hasText: 'Farah Osei' }).waitFor({ timeout: 15_000 });
    const changed = await line.innerText();
    const f2 = await shot(page, 'AT5d2-target-change-saved');
    await page.close();
    const team = gate.teams?.[0]?.team_id;
    assert.ok(team, 'the 409 named no team');
    const hist = await open(farah, `/assessment/teams/${team}?dimension=1`, (p) => p.getByRole('tab', { name: 'History' }).first());
    await hist.getByRole('tab', { name: 'History', exact: true }).first().click();
    const entry = hist.getByText(/Target level changed from Level/).first();
    await entry.waitFor({ timeout: 15_000 });
    const recorded = await entry.innerText();
    const f3 = await shot(hist, 'AT5d3-team-history-target-change');
    await hist.close();
    const n = gate.teams_changing;
    return { ok: first.status() === 409 && n > 0 && asked.includes(`${n} team`) && /Last changed by Farah Osei/.test(changed) && /Farah Osei/.test(recorded),
      detail: `409 naming ${n} teams: "${asked.split('\n')[0]}"; "${changed}"; ${team} history "${recorded.slice(0, 120)}"; ${f1}, ${f2}, ${f3}` };
  });

  await step('AT5.e', async () => {
    const page = await openDim(asha, dimB);
    await requestNa(page, 'No user interface to assess.');
    const mark = page.getByTestId('dimension-rail-na-mark').filter({ hasText: 'N/A asked' }).first();
    await mark.waitFor({ timeout: 15_000 });
    const file = await shot(page, 'AT5e-rail-na-asked');
    await page.close();
    return { ok: true, detail: `"N/A asked" in the dimension list; ${file}` };
  });

  await step('AT5.f', async () => {
    const waiting = async (context, who) => {
      const page = await open(context, '/assessment/feedback', (p) => p.getByLabel('Queue summary').filter({ hasText: 'waiting on you' }));
      const text = await page.getByLabel('Queue summary').innerText();
      const m = /(\d+)\s*waiting on you|waiting on you\s*(\d+)/i.exec(text.replace(/\n/g, ' '));
      const file = await shot(page, `AT5f-feedback-${who}`);
      await page.close();
      return { n: m ? Number(m[1] ?? m[2]) : 0, file };
    };
    const j = await waiting(jonas, 'jonas');
    const f = await waiting(farah, 'farah');
    return { ok: j.n !== f.n && j.n > 0 && f.n > 0, detail: `Jonas ${j.n}, Farah ${f.n}; ${j.file}, ${f.file}` };
  });
  await step('AT5.g', async () => {
    const tasks = (await (await jonas.request.get(`${portal}/api/assessment/feedback`)).json()).tasks;
    const review = tasks.find((t) => t.task_id === `review-na-${TEAM}-${dimB.id}`);
    assert.ok(review, 'no review task for the pending N/A request');
    const page = await open(jonas, '/assessment/feedback', (p) => p.getByLabel('Queue summary'));
    const file = await shot(page, 'AT5g-review-task-owners');
    await page.close();
    return { ok: !/Platform Operator/.test(review.owner_name) && /Jonas Lindqvist/.test(review.owner_name),
      detail: `owners "${review.owner_name}"; ${file}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AT5: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
