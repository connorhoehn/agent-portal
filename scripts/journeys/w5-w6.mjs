#!/usr/bin/env node
// Ledger W-5 and W-6 (audit WP-4, WB-4, WB-9, WB-11, WB-46): the member's own work, and the queue and the Inbox.
//   W5.a  Theo (member) changes his own item on Design System API from its page, and moves its status
//   W5.b  Theo posts in that initiative's discussion
//   W5.c  on someone else's item his controls are read-only
//   W6.a  Vera (org leader) dispatches a work item and finds the run in Runs > In flight
//   W6.b  she cancels it there, confirmed in place (no dialog); the run records who and when and no hold is left
//   W6.e  the Inbox counts only what the reader decides, so Theo's and Vera's counts differ (walked before W6.c
//         answers the question that makes them differ)
//   W6.c  she answers an agent question; the Inbox keeps it under Recently answered
//   W6.d  she requeues a failed job from the Queue's Failed filter
//   W6.f  she cancels a job from its own page, confirmed in place (no dialog, W-14: the shared rule, the row's
//         mayCancel); the page says who cancelled it and when
//   W6.g  (W-14) the answered question shows on the computer session that asked it (who, when, what), and a run on
//         that session links to it
//   S13   (S-13) a run has one page: Theo (member) follows a job's old /iq/work address to /iq/runs/:id with its
//         live tabs, report tabs and assistant; a run that is not a queue job is refused him, as is the façade
//
//   node scripts/journeys/w5-w6.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4429 JOURNEY_PORTAL_PORT=5429 node ../scripts/journeys/run-demo-moments.mjs --journey w5-w6
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5429';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4429';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w5-w6-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-design-system-api';
const OWN_ITEM = 'wi-dsapi-e1-s1';
const OTHERS_ITEM = 'wi-dsapi-e1-b3';
const DISPATCH = { workItemId: 'wi-obs-e2-s3', model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' };
const DISPATCH_TITLE = 'Error-budget dashboard per team';
const DISPATCH_INITIATIVE = 'p-observability';
const CONSULT = 'con-mock-1';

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
const itemUrl = (pid, id) => `/iq/projects/${pid}?tab=work&item=${id}`;
/** Every open hold an initiative's spend report lists. */
async function openHolds(context, initiativeId) {
  const res = await context.request.get(`${portal}/api/spend/report?groupBy=initiative&period=month&initiativeId=${initiativeId}`);
  const body = await json(res);
  const found = [];
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v.holds && Array.isArray(v.holds.items)) found.push(...v.holds.items);
    Object.values(v).forEach(walk);
  };
  walk(body);
  return { status: res.status(), holds: found };
}
/** The "Needs your attention" section's own count, and its for-information line. */
async function inboxCounts(context) {
  const caps = await json(await context.request.get(`${portal}/api/session/capabilities`));
  const pending = await json(await context.request.get(`${portal}/api/lab/consults?status=pending`));
  const page = await open(context, '/iq/work', (p) => p.getByTestId('inbox-attention'));
  await page.waitForTimeout(6000);
  const text = (await page.getByTestId('inbox-attention').innerText()).replace(/\s+/g, ' ');
  const count = Number(/Needs your attention\s*(\d+)/.exec(text)?.[1] ?? 0);
  return { page, count, text: `${text} [answers: ${caps?.actions?.DispatchAgentRun}; pending questions ${pending?.consults?.length}]` };
}

let runId = null;
let holdId = null;
try {
  const theo = await signIn('u-theo', 'member');
  const vera = await signIn('u-vera', 'org-leader');

  await step('W5.a', async () => {
    const page = await open(theo, itemUrl(INITIATIVE, OWN_ITEM), (p) => p.getByTestId('work-item-priority'));
    const priority = page.getByTestId('work-item-priority');
    const enabled = await priority.isEnabled();
    // The library's Select is a combobox button: open it and pick the option.
    const current = await priority.getAttribute('value');
    const next = current === 'high' ? 'medium' : 'high';
    await priority.click();
    const [patched] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/graph/work-items/${OWN_ITEM}`) && r.request().method() === 'PATCH', { timeout: 15_000 }),
      page.getByRole('option', { name: new RegExp(`^${next} priority$`, 'i') }).click(),
    ]);
    const after = await json(patched);
    const status = (after?.item ?? after)?.status;
    const target = status === 'in_progress' ? 'in_review' : 'in_progress';
    const moved = await theo.request.patch(`${portal}/api/graph/work-items/${OWN_ITEM}`, { data: { status: target } });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('work-item-priority').waitFor({ timeout: 40_000 });
    const file = await shot(page, 'W5a-theo-own-item');
    await page.close();
    return { ok: enabled && patched.status() === 200 && moved.status() === 200, detail: `priority control enabled ${enabled}; ${current} -> ${next} answered ${patched.status()}; status ${status} -> ${target} answered ${moved.status()}; ${file}` };
  });

  await step('W5.b', async () => {
    const res = await theo.request.post(`${portal}/api/graph/projects/${INITIATIVE}/discussion/comments`, { data: { body: 'Picked up the token export story; the first pass of the schema is in review today.', workItemId: OWN_ITEM, clientDeliveryId: `w5-walk-${Date.now()}` } });
    const page = await open(theo, `/iq/projects/${INITIATIVE}`);
    await page.waitForTimeout(3000);
    const file = await shot(page, 'W5b-theo-initiative');
    await page.close();
    return { ok: res.status() === 201, detail: `discussion post answered ${res.status()}${res.status() === 201 ? '' : ` (${(await res.text()).slice(0, 160)})`}; ${file}` };
  });

  await step('W5.c', async () => {
    const page = await open(theo, itemUrl(INITIATIVE, OTHERS_ITEM), (p) => p.getByTestId('work-item-priority'));
    const enabled = await page.getByTestId('work-item-priority').isEnabled();
    const res = await theo.request.patch(`${portal}/api/graph/work-items/${OTHERS_ITEM}`, { data: { priority: 'high' } });
    const file = await shot(page, 'W5c-theo-others-item-read-only');
    await page.close();
    return { ok: !enabled && res.status() === 403, detail: `priority control enabled ${enabled}; a PATCH answered ${res.status()}; ${file}` };
  });

  await step('W6.a', async () => {
    const res = await vera.request.post(`${portal}/api/bots/dispatch-work`, { data: DISPATCH });
    const body = await json(res);
    assert.equal(res.status(), 202, `dispatch answered ${res.status()}: ${JSON.stringify(body).slice(0, 200)}`);
    runId = body.run.id;
    holdId = body.run.outcome?.holdId ?? null;
    const page = await open(vera, '/iq/runs', (p) => p.getByTestId('iq-runs-in-flight-table').getByText(DISPATCH_TITLE).first());
    const row = page.getByTestId('iq-runs-in-flight-table').locator('tr', { hasText: DISPATCH_TITLE }).first();
    const rowText = (await row.innerText()).replace(/\s+/g, ' ');
    const file = await shot(page, 'W6a-runs-in-flight');
    await page.close();
    // The hold is on the initiative's spend report while the run goes, so its absence after the cancel means something.
    const { holds } = await openHolds(vera, DISPATCH_INITIATIVE);
    const listed = holds.some((h) => h.id === holdId);
    return { ok: /Vera/.test(rowText) && !!holdId && listed, detail: `row "${rowText.slice(0, 120)}"; hold ${holdId ? 'held' : 'missing'}, on the spend report ${listed}; ${file}` };
  });

  await step('W6.b', async () => {
    const page = await open(vera, '/iq/runs', (p) => p.getByTestId('iq-runs-in-flight-table').getByText(DISPATCH_TITLE).first());
    const row = page.getByTestId('iq-runs-in-flight-table').locator('tr', { hasText: DISPATCH_TITLE }).first();
    await row.getByTestId('run-cancel').click();
    const confirm = page.getByTestId('run-cancel-confirm');
    await confirm.waitFor({ timeout: 10_000 });
    const dialogs = await page.getByRole('dialog').count();
    const asking = await shot(page, 'W6b-cancel-asks-in-place');
    const [answered] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/bots/runs/${runId}/cancel`), { timeout: 15_000 }),
      confirm.click(),
    ]);
    await page.getByText('Run cancelled').first().waitFor({ timeout: 15_000 });
    const onRuns = page.url().includes('/iq/runs');
    const after = await shot(page, 'W6b-cancelled');
    await page.close();
    const runs = await json(await vera.request.get(`${portal}/api/bots/marketplace-runs?orgProjectId=${DISPATCH_INITIATIVE}`));
    const run = (runs?.runs ?? []).find((r) => r.id === runId);
    const active = await json(await vera.request.get(`${portal}/api/bots/active-runs`));
    const stillActive = (active?.runs ?? []).some((r) => r.id === runId);
    const { status: reportStatus, holds } = await openHolds(vera, DISPATCH_INITIATIVE);
    const holdLeft = holds.some((h) => h.id === holdId);
    const itemPage = await open(vera, `${itemUrl(DISPATCH_INITIATIVE, DISPATCH.workItemId)}`, (p) => p.getByTestId('work-item-detail'));
    await itemPage.getByRole('tab', { name: 'Activity' }).click().catch(() => {});
    const noted = await itemPage.getByText(/Run cancelled by Vera/).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const traced = await itemPage.getByText('Agent run cancelled').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const item = await shot(itemPage, 'W6b-work-item-activity');
    await itemPage.close();
    const ok = answered.status() === 200 && dialogs === 0 && onRuns && run?.status === 'failed' && run?.outcome?.cancelledBy === 'u-vera'
      && !!run?.outcome?.cancelledAt && !stillActive && reportStatus === 200 && !holdLeft && noted && traced;
    return { ok, detail: `cancel ${answered.status()}, ${dialogs} dialogs, stayed on Runs ${onRuns}; run ${run?.status} by ${run?.outcome?.cancelledBy} at ${run?.outcome?.cancelledAt}; still active ${stillActive}; report ${reportStatus}, ${holds.length} open holds, ours left ${holdLeft}; item note ${noted}, Activity says cancelled ${traced}; ${asking}, ${after}, ${item}` };
  });

  await step('W6.e', async () => {
    const t = await inboxCounts(theo);
    const tf = await shot(t.page, 'W6e-theo-inbox');
    await t.page.close();
    const v = await inboxCounts(vera);
    const vf = await shot(v.page, 'W6e-vera-inbox');
    await v.page.close();
    return { ok: t.count !== v.count, detail: `Theo ${t.count} ("${t.text.slice(0, 220)}"); Vera ${v.count} ("${v.text.slice(0, 220)}"); ${tf}, ${vf}` };
  });
  await step('W6.c', async () => {
    const answer = 'The smallest tenant goes first: it rehearses the rollback with the least at stake.';
    const res = await vera.request.post(`${portal}/api/lab/consults/${CONSULT}/answer`, { data: { answer } });
    const page = await open(vera, '/iq/work', (p) => p.getByTestId('inbox-recently-answered-table'));
    const row = page.getByTestId('inbox-recently-answered-table').locator('tr', { hasText: 'smallest tenant goes first' }).first();
    await row.waitFor({ timeout: 20_000 });
    const text = (await row.innerText()).replace(/\s+/g, ' ');
    await row.scrollIntoViewIfNeeded();
    const file = await shot(page, 'W6c-recently-answered');
    await page.close();
    return { ok: res.status() === 200 && /Vera/.test(text), detail: `answer ${res.status()}; row "${text.slice(0, 160)}"; ${file}` };
  });

  await step('W6.d', async () => {
    const page = await open(vera, '/iq/work/queue?status=failed', (p) => p.getByTestId('job-requeue').first());
    const buttons = await page.getByTestId('job-requeue').count();
    const [answered] = await Promise.all([
      page.waitForResponse((r) => /\/api\/work\/jobs\/[^/]+\/requeue$/.test(r.url()), { timeout: 15_000 }),
      page.getByTestId('job-requeue').first().click(),
    ]);
    await page.waitForTimeout(1500);
    const file = await shot(page, 'W6d-requeued');
    await page.close();
    return { ok: answered.status() < 300, detail: `${buttons} requeue buttons on Failed; requeue answered ${answered.status()}; ${file}` };
  });


  await step('W6.f', async () => {
    // The job page cancels in place under the shared rule and names who cancelled it and when.
    const list = await json(await vera.request.get(`${portal}/api/work/jobs?limit=100`));
    const target = (list?.jobs ?? []).find((j) => j.mayCancel && j.status === 'queued') ?? (list?.jobs ?? []).find((j) => j.mayCancel);
    assert.ok(target, 'no job Vera may cancel');
    const page = await open(vera, `/iq/runs/${encodeURIComponent(target.id)}`, (p) => p.getByTestId('job-cancel'));
    await page.getByTestId('job-cancel').click();
    const asking = await shot(page, 'W6f-job-cancel-asks');
    const dialogs = await page.getByRole('dialog').count();
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/work/jobs/${target.id}`) && r.request().method() === 'DELETE', { timeout: 15_000 }),
      page.getByTestId('job-cancel-confirm').click(),
    ]);
    const line = await page.getByText(/Cancelled by Vera Green/).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const file = await shot(page, 'W6f-job-page-cancelled');
    await page.close();
    return { ok: res.status() === 200 && dialogs === 0 && line, detail: `cancel ${res.status()} on a ${target.status} job, ${dialogs} dialogs; page names Vera ${line}; ${asking}, ${file}` };
  });

  await step('W6.g', async () => {
    // The seeded question W6.c answered belongs to box 0002's session: its page lists the answer.
    const box = await open(vera, '/iq/computers?computer=box-mock-0002', (p) => p.getByTestId('computer-session-answers-table'));
    const seeded = box.getByTestId('computer-session-answers-table').locator('tr', { hasText: 'smallest tenant goes first' }).first();
    await seeded.waitFor({ timeout: 20_000 });
    const seededText = (await seeded.innerText()).replace(/\s+/g, ' ');
    await seeded.scrollIntoViewIfNeeded();
    const f1 = await shot(box, 'W6g-session-answers');
    await box.close();
    // The seeded run on that session (mock/agent-jobs.ts, the first failed auth-service run) links to the session's answers.
    const jobs = (await json(await vera.request.get(`${portal}/api/work/jobs?limit=200`)))?.jobs ?? [];
    const job = jobs.find((j) => j.sessionId === 'sess-mock-auth-migration-0002-0000-0000-000000000002');
    assert.ok(job, 'no run on box 0002\'s session');
    const page = await open(vera, `/iq/runs/${encodeURIComponent(job.id)}`, (p) => p.getByTestId('job-session-answers-link'));
    await page.getByTestId('job-session-answers-link').click();
    const row = page.getByTestId('computer-session-answers-table').locator('tr', { hasText: 'smallest tenant goes first' }).first();
    await row.waitFor({ timeout: 20_000 });
    const text = (await row.innerText()).replace(/\s+/g, ' ');
    await row.scrollIntoViewIfNeeded();
    const f2 = await shot(page, 'W6g-run-to-session-answers');
    const landed = page.url();
    await page.close();
    return { ok: /Vera/.test(seededText) && /Vera/.test(text) && /computer=box-mock-0002/.test(landed),
      detail: `box 0002 row "${seededText.slice(0, 120)}"; run ${job.id} on ${job.boxId}: row "${text.slice(0, 120)}"; ${f1}, ${f2}` };
  });

  await step('S13', async () => {
    // One run, one page (ledger S-13): a member opens a queue job at /iq/runs/:id, with its live tabs, report tabs and
    // the Run assistant; the old /iq/work/:jobId address lands there; a run that is not a queue job stays refused.
    const jobs = (await json(await theo.request.get(`${portal}/api/work/jobs?limit=100`)))?.jobs ?? [];
    const job = jobs.find((j) => !j.textHidden && j.status === 'done') ?? jobs.find((j) => !j.textHidden);
    assert.ok(job, 'no job Theo reads');
    const page = await open(theo, `/iq/work/${encodeURIComponent(job.id)}?tab=activity`, (p) => p.getByTestId('run-page'));
    const landed = new URL(page.url());
    const tabs = (await page.getByRole('tab').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    const assistant = await page.getByTestId('job-conversation').count();
    const f1 = await shot(page, 'S13-member-run-page');
    await page.close();
    // A run that is not a queue job (an agent run, from the façade Vera reads): Theo is refused it.
    const other = ((await json(await vera.request.get(`${portal}/api/runs?limit=200`)))?.runs ?? []).find((r) => r.context?.table !== 'agent_jobs');
    assert.ok(other, 'no run that is not a queue job');
    const fleet = await open(theo, `/iq/runs/${encodeURIComponent(other.id)}`, (p) => p.getByTestId('no-access'));
    const f2 = await shot(fleet, 'S13-member-refused-fleet-run');
    await fleet.close();
    const facade = (await theo.request.get(`${portal}/api/runs/job:${encodeURIComponent(job.id)}`)).status();
    const ok = landed.pathname === `/iq/runs/${job.id}` && landed.searchParams.get('tab') === 'activity'
      && ['Summary', 'Activity', 'Report'].every((t) => tabs.some((x) => x.startsWith(t))) && assistant > 0 && facade === 403;
    return { ok, detail: `${job.id} → ${landed.pathname}${landed.search}; tabs ${tabs.join(', ')}; assistant ${assistant}; other run refused; façade ${facade}; ${f1}, ${f2}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`W5-W6: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
