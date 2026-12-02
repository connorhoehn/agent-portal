#!/usr/bin/env node
// Ledger AT-6 (audit AS-28, AS-29, AS-37, AS-31, AS-7, AS-43): agent-drafted work is usable in the page.
//   AT6.a  the lead (Jonas) drafts a story from a plan entry; the entry shows it drafting, then the story, read in place
//   AT6.b  he revises it in place; then asks the agent to make it shorter; the history shows both earlier versions
//   AT6.c  he accepts it; the card says who accepted it and when
//   AT6.d  the assessor (Asha) is offered no Accept or Discard
//   AT6.z  on a signed-off round, Accept on a draft is refused in the lock's own words
//
//   node scripts/journeys/assessment-at6.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4472 JOURNEY_PORTAL_PORT=5472 node ../scripts/journeys/run-demo-moments.mjs --journey assessment-at6
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5472';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4472';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'at6-'));
fs.mkdirSync(out, { recursive: true });

const TEAM = 'TEAM-002';
const DIM = '2';
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { role } });
  assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  return context;
}
const asha = await signIn('u-asha', 'assessor');
const jonas = await signIn('u-jonas', 'lead-assessor');

const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) await ready(page).waitFor({ timeout: 40_000 });
  return page;
};
const shot = async (page, name, target) => {
  const file = path.join(out, `${name}.png`);
  if (target) { await target.scrollIntoViewIfNeeded(); await target.screenshot({ path: file }); } else await page.screenshot({ path: file, fullPage: false });
  return path.basename(file);
};
const stories = async (context, team = TEAM) => (await (await context.request.get(`${portal}/api/assessment/teams/${team}/stories`)).json()).stories;
/** The plan entry for DIM, expanded. */
async function openEntry(context) {
  const page = await open(context, `/assessment/teams/${TEAM}?tab=plan`, (p) => p.locator(`[data-testid="plan-entry"][data-dimension="${DIM}"]`));
  const entry = page.locator(`[data-testid="plan-entry"][data-dimension="${DIM}"]`);
  await entry.getByText('What this involves').click();
  return { page, entry };
}

let filename = null;
try {
  await step('AT6.a', async () => {
    const { page, entry } = await openEntry(jonas);
    await entry.getByTestId('draft-story').click();
    await entry.getByTestId('story-drafting').waitFor({ timeout: 10_000 });
    const card = entry.getByTestId('story-card').first();
    await card.waitFor({ timeout: 30_000 });
    const body = await card.getByTestId('story-body').innerText();
    const file = await shot(page, 'AT6a-story-drafted', card);
    await page.close();
    const list = (await stories(jonas)).filter((s) => s.dimension_id === DIM);
    filename = list[0]?.filename ?? null;
    return { ok: list.length === 1 && /Kubernetes Operator/.test(body) && /Acceptance criteria/.test(body), detail: `${list.length} story; "${list[0]?.title}"; ${file}` };
  });

  await step('AT6.b', async () => {
    const { page, entry } = await openEntry(jonas);
    const card = entry.getByTestId('story-card').first();
    await card.getByTestId('story-edit').click();
    const area = card.getByTestId('story-edit-form').locator('textarea');
    const text = await area.inputValue();
    await area.fill(text.replace('## Summary', '## Summary\n\nAgreed with the team on the 2 December call.'));
    await card.getByTestId('story-edit-form-submit').click();
    await card.getByText('Revised once').waitFor({ timeout: 10_000 });
    await card.getByTestId('story-ask').click();
    await card.getByTestId('story-ask-form').locator('textarea').fill('Shorter, and name the repository in each criterion');
    await card.getByTestId('story-ask-form-submit').click();
    await card.getByText('Revised 2 times').waitFor({ timeout: 10_000 });
    await card.getByText('Earlier versions').click();
    await card.getByTestId('story-history-entry').nth(1).waitFor({ timeout: 10_000 });
    const lines = await card.getByTestId('story-history-entry').allInnerTexts();
    const file = await shot(page, 'AT6b-story-history', card);
    await page.close();
    return { ok: lines.length === 2 && /asked the agent/.test(lines[0]) && /edited it in place/.test(lines[1]), detail: `${lines.length} earlier versions; ${file}` };
  });

  await step('AT6.d', async () => {
    const { page, entry } = await openEntry(asha);
    const card = entry.getByTestId('story-card').first();
    await card.waitFor({ timeout: 20_000 });
    const accept = await card.getByTestId('story-accept').count();
    const discard = await card.getByTestId('story-discard').count();
    const edit = await card.getByTestId('story-edit').count();
    await page.close();
    return { ok: accept === 0 && discard === 0 && edit === 1, detail: `assessor sees accept ${accept}, discard ${discard}, edit ${edit}` };
  });

  await step('AT6.c', async () => {
    const { page, entry } = await openEntry(jonas);
    const card = entry.getByTestId('story-card').first();
    await card.getByTestId('story-accept').click();
    await card.getByTestId('story-decision').waitFor({ timeout: 10_000 });
    const sentence = await card.getByTestId('story-decision').innerText();
    const file = await shot(page, 'AT6c-story-accepted', card);
    await page.close();
    const st = (await stories(jonas)).find((s) => s.filename === filename);
    return { ok: st?.review_state === 'accepted' && /Accepted by Jonas Lindqvist/.test(sentence), detail: `"${sentence}"; ${file}` };
  });

  // AT-6 (AS-37): a summary has somewhere to go. An assessor saves the
  // drafted evidence summary; the card says where it went and offers no
  // Revise; the team's Rounds & reports tab shows it as a round note.
  await step('AT6.e', async () => {
    const started = await asha.request.post(`${portal}/api/assessment/teams/${TEAM}/dimensions/${DIM}/drafts/evidence-summary`, { data: {} });
    assert.equal(started.status(), 202, `summary draft answered ${started.status()}`);
    const { runId } = await started.json();
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const d = await (await asha.request.get(`${portal}/api/assessment/drafts/${runId}`)).json();
      if (d.phase === 'completed' || d.phase === 'failed') break;
      await new Promise((res) => setTimeout(res, 500));
    }
    const page = await open(asha, `/assessment/teams/${TEAM}?dimension=${DIM}`, (p) => p.getByTestId('evidence-draft-save-summary').first());
    const card = page.locator('[data-testid="evidence-draft-card"][data-kind="assessment.evidence-summary"]').first();
    await card.getByTestId('evidence-draft-save-summary').click();
    await card.getByTestId('evidence-draft-message').waitFor({ timeout: 10_000 });
    const said = await card.getByTestId('evidence-draft-message').innerText();
    const revise = await card.getByTestId('evidence-draft-revise').count();
    const file = await shot(page, 'AT6e-summary-saved', card);
    await page.close();
    const rounds = await open(asha, `/assessment/teams/${TEAM}?tab=rounds`, (p) => p.getByTestId('team-round-notes'));
    const notes = rounds.getByTestId('team-round-notes');
    await notes.getByTestId('round-notes-table').getByText('Asha Nair').first().waitFor({ timeout: 10_000 });
    const file2 = await shot(rounds, 'AT6e-round-notes', notes);
    await rounds.close();
    const listed = await (await asha.request.get(`${portal}/api/assessment/teams/${TEAM}/publications`)).json();
    const ok = /Saved to round 1's notes/.test(said) && revise === 0 && listed.notes?.length === 1 && listed.notes[0].saved_by_name === 'Asha Nair';
    return { ok, detail: `"${said}"; revise ${revise}; ${listed.notes?.length} note; ${file}, ${file2}` };
  });

  // AT-6 (AS-31): "Fetch links" collects something. On Notifications
  // Service's submission page an assessor fetches both seeded links; the mock
  // serves canned pages, and the page shows each title and extract. A private
  // address is refused with 400 and the reason.
  await step('AT6.f', async () => {
    const page = await open(asha, '/assessment/submissions', (p) => p.getByText('Notifications Service').first());
    await page.getByText('Notifications Service').first().click();
    const links = page.getByTestId('assessment-submission-links');
    await links.waitFor({ timeout: 20_000 });
    await links.getByTestId('fetch-links-all').click();
    await links.getByTestId('fetch-links-captures').getByText('Pipeline #4821').first().waitFor({ timeout: 20_000 });
    await links.getByTestId('fetch-links-captures').getByText('release runbook').first().waitFor({ timeout: 20_000 });
    const said = await links.getByTestId('fetch-links-collected').innerText();
    const file = await shot(page, 'AT6f-links-collected', links);
    await page.close();
    const { envelopes } = await (await asha.request.get(`${portal}/api/assessment/submissions`)).json();
    const env = envelopes.find((r) => r.team_id === 'TEAM-005' && r.links?.length);
    const refused = await asha.request.post(`${portal}/api/assessment/submissions/TEAM-005/${env?.envelope_id}/links/fetch`, { data: { url: 'http://169.254.169.254/latest/meta-data/' } });
    const body = await refused.json();
    const kept = env?.links?.filter((l) => l.fetched).length;
    return { ok: /Collected 2 of 2/.test(said) && refused.status() === 400 && kept === 2, detail: `"${said}"; ${kept} kept on the envelope; private address answered ${refused.status()} "${body.error}"; ${file}` };
  });

  // AT-6 (AS-7, AS-43): Process from the submission's own page. The card
  // shows the run while it runs, then says what processing produced (levels
  // set, claimed levels, N/A requests) with a link to the team's scorecard.
  await step('AT6.g', async () => {
    const page = await open(asha, '/assessment/submissions', (p) => p.getByText('Notifications Service').first());
    await page.getByText('Notifications Service').first().click();
    const section = page.getByTestId('assessment-submission-processing');
    await section.waitFor({ timeout: 20_000 });
    await section.getByRole('button', { name: /Process/ }).click();
    await section.locator('[data-testid="submission-run-card"][data-status="running"]').waitFor({ timeout: 10_000 });
    const running = await shot(page, 'AT6g-processing-running', section);
    await section.locator('[data-testid="submission-run-card"][data-status="completed"]').waitFor({ timeout: 30_000 });
    const said = await section.getByTestId('submission-run-summary').innerText();
    const link = await section.getByTestId('submission-run-scorecard').getAttribute('href');
    const file = await shot(page, 'AT6g-processing-done', section);
    await page.close();
    const ok = /^Notifications Service: read \d+ dimensions? from the submission; set (no levels|levels on \d+); recorded \d+ claimed levels?; opened \d+ N\/A requests? and \d+ follow-ups?\.$/.test(said)
      && /\/assessment\/teams\/TEAM-005$/.test(link ?? '');
    return { ok, detail: `"${said}"; link ${link}; ${running}, ${file}` };
  });

  await step('AT6.z', async () => {
    // A second draft for another entry; once it is written the team's round is signed off, and Accept is refused in words.
    const plan = await (await jonas.request.get(`${portal}/api/assessment/teams/${TEAM}/recommendations`)).json();
    const other = (plan.recommendations ?? []).find((r) => r.dimension_id !== DIM);
    assert.ok(other, 'no second plan entry');
    const run = await jonas.request.post(`${portal}/api/assessment/runs`, { data: { command: 'develop-jira-story', team_id: TEAM, args: { dimension: other.dimension_id } } });
    assert.equal(run.status(), 202, `draft answered ${run.status()}`);
    const { run_id: runId } = await run.json();
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const r = await (await jonas.request.get(`${portal}/api/assessment/runs/${runId}`)).json();
      if (r.status !== 'running') break;
      await new Promise((res) => setTimeout(res, 1000));
    }
    const draft = (await stories(jonas)).find((s) => s.dimension_id === other.dimension_id);
    assert.ok(draft, 'the second draft was not written');
    const pub = await jonas.request.post(`${portal}/api/assessment/teams/${TEAM}/publications`, { data: { sign_off: true, note: 'Round closed' } });
    assert.equal(pub.status(), 201, `sign-off answered ${pub.status()}`);
    const page = await open(jonas, `/assessment/teams/${TEAM}?tab=stories`, (p) => p.locator(`[data-story="${draft.filename}"]`));
    const card = page.locator(`[data-story="${draft.filename}"]`);
    await card.getByTestId('story-accept').click();
    await card.getByTestId('story-error').waitFor({ timeout: 10_000 });
    const text = await card.getByTestId('story-error').innerText();
    const file = await shot(page, 'AT6z-locked-refused', card);
    await page.close();
    const after = (await stories(jonas)).find((s) => s.filename === draft.filename);
    return { ok: /is locked/.test(text) && after.review_state === 'draft', detail: `"${text.slice(0, 120)}…"; ${file}` };
  });
  // AT-6 (AS-7): processing on a signed-off round (TEAM-002, signed off in AT6.z) is refused in the lock's sentence.
  await step('AT6.h', async () => {
    const page = await open(jonas, '/assessment/submissions', (p) => p.getByText('Kubernetes Operator').first());
    await page.getByText('Kubernetes Operator').first().click();
    const section = page.getByTestId('assessment-submission-processing');
    await section.waitFor({ timeout: 20_000 });
    await section.getByRole('button', { name: /Process/ }).click();
    await section.getByText(/is locked/).first().waitFor({ timeout: 10_000 });
    const text = await section.getByText(/is locked/).first().innerText();
    const file = await shot(page, 'AT6h-processing-locked', section);
    await page.close();
    return { ok: /signed off by Jonas Lindqvist/.test(text), detail: `"${text.slice(0, 110)}…"; ${file}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AT6: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
