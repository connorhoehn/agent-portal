#!/usr/bin/env node
// Ledger AT-2 (audit AS-2, AS-3): an assessment closes.
//   AT2.a  the lead (Jonas) publishes a team's result with a note on its "Rounds & reports" tab, confirmed in
//          place; it appears in the publication history with its snapshot
//   AT2.b  publishing a team with a pending N/A request is refused in words on the page, naming the request
//   AT2.c  scoring changes afterwards; the stored publication does not (API and the opened read-only view)
//   AT2.d  Jonas publishes and signs off: the round locks, the header says so
//   AT2.e  an assessor's (Asha's) write to the locked round is refused in words, and her controls are gone
//   AT2.f  Jonas starts the next round with a reason, in place; the previous round's result is still readable
//   AT2.g  the Dashboard's team table shows each team's round
//   AT2.h  the team menu's Reset is now "Start a new round" and lands on the in-place reason form, no dialog
//
//   node scripts/journeys/assessment-at2.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4449 JOURNEY_PORTAL_PORT=5449 node ../scripts/journeys/run-demo-moments.mjs --journey assessment-at2
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5449';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4449';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'at2-'));
fs.mkdirSync(out, { recursive: true });

const TEAM = 'TEAM-002';
const PENDING_TEAM = 'TEAM-001'; // seeded with an N/A request awaiting a lead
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

const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) await ready(page).waitFor({ timeout: 40_000 });
  return page;
};
const openRounds = (context, team) => open(context, `/assessment/teams/${team}?tab=rounds`, (p) => p.getByTestId('team-publications'));
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const pubs = async (context, team) => (await (await context.request.get(`${portal}/api/assessment/teams/${team}/publications`)).json());

/** Open the header bell and wait for an item matching `re`; returns the item. */
async function bellItem(page, re) {
  const bell = page.getByTestId('activity-bell');
  await bell.waitFor({ timeout: 40_000 });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await bell.locator('button').first().click();
    const item = page.getByText(re).first();
    if (await item.isVisible().catch(() => false)) return item;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
  }
  throw new Error(`the bell never showed ${re}`);
}

let firstPub = null;
try {
  await step('AT2.a', async () => {
    const page = await openRounds(jonas, TEAM);
    await page.getByTestId('team-publish-note').fill('End of quarter review');
    await page.getByTestId('team-publish-button').click();
    await page.getByTestId('team-publish-confirm').waitFor({ timeout: 10_000 });
    await page.getByTestId('team-publish-confirm-button').click();
    await page.getByTestId('team-publication-detail').waitFor({ timeout: 20_000 });
    const file = await shot(page, 'AT2a-published');
    await page.close();
    const list = await pubs(jonas, TEAM);
    firstPub = list.publications[0];
    return { ok: list.publications.length === 1 && firstPub.note === 'End of quarter review' && firstPub.dimensions.length === 17
      && firstPub.published_by_name === 'Jonas Lindqvist', detail: `${list.publications.length} publication(s), ${firstPub?.dimensions.length} dimensions; ${file}` };
  });

  await step('AT2.b', async () => {
    const page = await openRounds(jonas, PENDING_TEAM);
    await page.getByTestId('team-publish-button').click();
    await page.getByTestId('team-publish-confirm-button').click();
    const refusal = page.getByTestId('team-publish-refusal');
    await refusal.waitFor({ timeout: 20_000 });
    const text = await refusal.innerText();
    const file = await shot(page, 'AT2b-refused-pending');
    await page.close();
    const list = await pubs(jonas, PENDING_TEAM);
    return { ok: /N\/A request on dimension \d+/.test(text) && list.publications.length === 0, detail: `"${text.slice(0, 120)}"; ${file}` };
  });

  await step('AT2.c', async () => {
    const before = firstPub.dimensions.find((d) => d.dimension_id === '1');
    const nextLevel = before.level === 4 ? 2 : 4;
    const applied = await jonas.request.post(`${portal}/api/assessment/teams/${TEAM}/scores/apply`, { data: {
      scores: [{ dimension_id: '1', confidence: 'moderate', rationale: 'AT-2 walk: scoring moves after publishing', suggested_level: nextLevel }],
      relevant_dimension_ids: ['1'],
    } });
    assert.equal(applied.status(), 200, `scores/apply answered ${applied.status()}`);
    const stored = await (await jonas.request.get(`${portal}/api/assessment/teams/${TEAM}/publications/${firstPub.id}`)).json();
    const after = stored.dimensions.find((d) => d.dimension_id === '1');
    const page = await openRounds(jonas, TEAM);
    await page.getByTestId('team-publication-open').first().click();
    await page.getByTestId('team-publication-detail').waitFor({ timeout: 10_000 });
    const file = await shot(page, 'AT2c-publication-unchanged');
    await page.close();
    return { ok: JSON.stringify(after) === JSON.stringify(before), detail: `dimension 1 stored ${before.level}, scored now ${nextLevel}, publication says ${after.level}; ${file}` };
  });

  let signed = null;
  await step('AT2.d', async () => {
    const page = await openRounds(jonas, TEAM);
    await page.getByTestId('team-publish-note').fill('Round 1 signed off');
    await page.getByTestId('team-sign-off-button').click();
    await page.getByTestId('team-publish-confirm').waitFor({ timeout: 10_000 });
    await page.getByTestId('team-publish-confirm-button').click();
    await page.getByTestId('scorecard-round-locked').waitFor({ timeout: 20_000 });
    const chip = await page.getByTestId('scorecard-round').innerText();
    const file = await shot(page, 'AT2d-signed-off-locked');
    await page.close();
    const list = await pubs(jonas, TEAM);
    signed = list.publications.find((p) => p.kind === 'sign_off');
    return { ok: !!signed && !!list.round.signed_off_at && /Signed off/.test(chip), detail: `chip "${chip}", ${list.publications.length} publications; ${file}` };
  });

  await step('AT2.e', async () => {
    const res = await asha.request.post(`${portal}/api/assessment/teams/${TEAM}/evidence`, { data: { dimension_id: '1', excerpt: 'late evidence' } });
    const body = await res.json();
    const page = await open(asha, `/assessment/teams/${TEAM}`, (p) => p.getByTestId('scorecard-round-locked'));
    const addEvidence = await page.getByRole('button', { name: '+ Add evidence' }).count();
    const file = await shot(page, 'AT2e-assessor-locked');
    await page.close();
    return { ok: res.status() === 409 && /Round 1 of .+ is locked/.test(body.error) && addEvidence === 0,
      detail: `${res.status()} "${String(body.error).slice(0, 90)}…", Add evidence buttons ${addEvidence}; ${file}` };
  });

  // AT-2 leftovers: every other writer honours the lock (commit, a resetting
  // clear, a lead change); the page shows no Change lead on a locked round.
  await step('AT2.e2', async () => {
    const listing = await (await jonas.request.get(`${portal}/api/assessment/submissions`)).json();
    const envId = (listing.envelopes ?? []).find((e) => e.team_id === TEAM)?.envelope_id ?? 'ENV-none';
    const commit = await asha.request.post(`${portal}/api/assessment/submissions/commit`, { data: { team_id: TEAM, envelope_ids: [envId] } });
    const clear = await jonas.request.post(`${portal}/api/assessment/submissions/clear`, { data: { targets: [{ team_id: TEAM, envelope_id: envId }], reset: true } });
    const lead = await jonas.request.patch(`${portal}/api/assessment/teams/${TEAM}`, { data: { assessment_lead: 'Someone Else' } });
    const bodies = await Promise.all([commit, clear, lead].map((r) => r.json()));
    const page = await open(jonas, `/assessment/teams/${TEAM}`, (p) => p.getByTestId('scorecard-round-locked'));
    await page.getByRole('button', { name: /Actions for/ }).click();
    const changeLead = await page.getByRole('menuitem', { name: /Change lead/ }).count();
    await page.keyboard.press('Escape');
    await page.close();
    const statuses = [commit, clear, lead].map((r) => r.status());
    const ok = statuses.every((s) => s === 409) && bodies.every((b) => b.gate === 'round-locked' && /Round 1 of .+ is locked/.test(b.error)) && changeLead === 0;
    return { ok, detail: `commit/clear-reset/lead change answered ${statuses.join('/')}, Change lead in menu ${changeLead}` };
  });

  await step('AT2.f', async () => {
    const page = await openRounds(jonas, TEAM);
    await page.getByTestId('team-next-round-reason').fill('Quarterly re-assessment');
    await page.getByTestId('team-next-round-button').click();
    await page.getByTestId('team-next-round-confirm').waitFor({ timeout: 10_000 });
    await page.getByTestId('team-next-round-confirm-button').click();
    await page.getByText('Round 2 opened').first().waitFor({ timeout: 20_000 });
    await page.getByTestId('team-publication-open').last().click();
    await page.getByTestId('team-publication-detail').waitFor({ timeout: 10_000 });
    const file = await shot(page, 'AT2f-round-2-previous-readable');
    await page.close();
    const list = await pubs(jonas, TEAM);
    const old = await (await jonas.request.get(`${portal}/api/assessment/teams/${TEAM}/publications/${signed.id}`)).json();
    return { ok: list.round.number === 2 && list.round.reason === 'Quarterly re-assessment' && JSON.stringify(old) === JSON.stringify(signed),
      detail: `round ${list.round.number} open, round 1 sign-off still readable unchanged; ${file}` };
  });

  await step('AT2.g', async () => {
    const page = await open(jonas, '/assessment/teams', (p) => p.getByTestId('desk-round-chip').first());
    const chips = await page.getByTestId('desk-round-chip').allInnerTexts();
    const file = await shot(page, 'AT2g-dashboard-rounds');
    await page.close();
    return { ok: chips.some((c) => /Round 2 · Open/.test(c)) && chips.some((c) => /Round 1 · Open/.test(c)), detail: `${chips.length} round chips; ${file}` };
  });

  await step('AT2.h', async () => {
    const page = await open(jonas, '/assessment/teams/TEAM-004', (p) => p.getByRole('button', { name: /Actions for/ }));
    await page.getByRole('button', { name: /Actions for/ }).click();
    await page.getByRole('menuitem', { name: 'Start a new round' }).click();
    await page.getByTestId('team-next-round-reason').waitFor({ timeout: 20_000 });
    const dialogs = await page.getByRole('dialog').count();
    const file = await shot(page, 'AT2h-menu-start-round');
    await page.close();
    return { ok: dialogs === 0, detail: `reason form shown, ${dialogs} dialogs; ${file}` };
  });

  // AT-2 leftovers: a publication rings the team's assessors (not the actor), and the item opens it.
  await step('AT2.i', async () => {
    const res = await farah.request.post(`${portal}/api/assessment/teams/TEAM-007/publications`, { data: { note: 'Mid-quarter check' } });
    const pub = (await res.json()).publication;
    const page = await open(jonas, '/assessment/teams');
    const item = await bellItem(page, /Farah Osei published .+'s result/);
    const said = await item.innerText();
    const file = await shot(page, 'AT2i-lead-bell-published');
    await item.click();
    await page.getByTestId('team-publication-detail').waitFor({ timeout: 20_000 });
    const landed = page.url();
    const file2 = await shot(page, 'AT2i-publication-opened');
    await page.close();
    return { ok: res.status() === 201 && landed.includes(`publication=${pub.id}`),
      detail: `"${said.split('\n')[0]}", opened ${landed.replace(portal, '')}; ${file}, ${file2}` };
  });

  // AT-2 leftovers: the portfolio "Publish report" is stored, with a history, and each team's last publication shows.
  await step('AT2.j', async () => {
    const page = await open(farah, '/assessment/reports', (p) => p.getByTestId('reports-last-published'));
    await page.getByRole('button', { name: 'Publish report' }).click();
    const history = page.getByTestId('reports-portfolio-history');
    await history.waitFor({ timeout: 20_000 });
    await history.scrollIntoViewIfNeeded();
    const historyText = await history.innerText();
    const lastText = await page.getByTestId('reports-last-published').innerText();
    const file = await shot(page, 'AT2j-reports-publications');
    await page.close();
    const stored = await (await farah.request.get(`${portal}/api/assessment/reports/publications`)).json();
    const ok = stored.publications.length === 1 && /Farah Osei/.test(historyText) && /Not published yet/.test(lastText)
      && Boolean(stored.latest_by_team['TEAM-007']);
    return { ok, detail: `${stored.publications.length} stored portfolio report(s), ${stored.publications[0]?.teams.filter((t) => t.publication_id).length} teams published in it; ${file}` };
  });

  // AT-2 leftovers: the Evidence tab says which round each entry is from (TEAM-002 is in round 2 since AT2.f).
  await step('AT2.k', async () => {
    await asha.request.post(`${portal}/api/assessment/teams/${TEAM}/intake/text`, { data: { dimension_id: '1', text: 'Round 2 walkthrough notes: the deploy pipeline now gates on tests.' } });
    const page = await open(asha, `/assessment/teams/${TEAM}?tab=evidence`, (p) => p.getByTestId('evidence-round').first());
    const cells = await page.getByTestId('evidence-round').allInnerTexts();
    const before = cells.filter((c) => /Before round 2/.test(c) && /Not counted in round 2/.test(c)).length;
    const current = cells.filter((c) => /^Round 2/.test(c)).length;
    await page.getByTestId('evidence-round').first().scrollIntoViewIfNeeded();
    const file = await shot(page, 'AT2k-evidence-rounds');
    await page.close();
    return { ok: before > 0 && current > 0, detail: `${current} entries from round 2, ${before} from before it marked not counted; ${file}` };
  });
  // S-7 (AS-13): New team and Archive team open in the page, not in dialogs; Archive says what it does.
  await step('AT2.l', async () => {
    const desk = await open(jonas, '/assessment/teams', (p) => p.getByRole('button', { name: '+ New team' }));
    await desk.getByRole('button', { name: '+ New team' }).click();
    const form = desk.getByTestId('new-team-section');
    await form.waitFor({ timeout: 10_000 });
    const deskDialogs = await desk.locator('[role="dialog"], [aria-modal="true"]').count();
    const f1 = await shot(desk, 'AT2l-new-team-in-page');
    await form.getByRole('button', { name: 'Cancel' }).click();
    const formClosed = await form.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await desk.close();
    const page = await open(jonas, `/assessment/teams/${TEAM}`, (p) => p.getByRole('button', { name: /Actions for/ }));
    await page.getByRole('button', { name: /Actions for/ }).click();
    await page.getByRole('menuitem', { name: 'Archive team' }).click();
    const section = page.getByTestId('team-archive-section');
    await section.waitFor({ timeout: 10_000 });
    const said = (await section.getByTestId('team-archive-consequence').innerText()).replace(/\s+/g, ' ');
    const dialogs = await page.locator('[role="dialog"], [aria-modal="true"]').count();
    const f2 = await shot(page, 'AT2l-archive-in-page');
    await section.getByRole('button', { name: 'Keep it' }).click();
    const kept = await section.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await page.close();
    const ok = deskDialogs === 0 && formClosed && dialogs === 0 && kept && /leaves the desk and the lists/.test(said) && /Archived filter/.test(said);
    return { ok, detail: `New team: dialogs ${deskDialogs}, closed on Cancel ${formClosed}; Archive: dialogs ${dialogs}, said "${said.slice(0, 140)}", closed on Keep it ${kept}; ${f1}, ${f2}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AT2: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
