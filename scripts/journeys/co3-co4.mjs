#!/usr/bin/env node
// Ledger CO-4 and CO-3 (audit AG-4, AG-5 to AG-7, AG-10, AG-11, AG-15): agent answers survive a reload,
// and the composer's chip says what it does.
//   CO4.a  Vera asks the initiative's agent a question from the composer (Agent by default, AG-10)
//   CO4.b  she reloads: the question, the answer and its charge line are still in the pane
//   CO4.c  Theo opens the same initiative: none of Vera's transcript reaches him, by page or by session id
//   CO4.d  Vera starts a new conversation: the pane is empty, the agent answers a question the local
//          answers do not cover with text, and a reload keeps the new conversation
//   CO3.*  one list page per tenant: the table input's chip says Filter or Commands (never Agent), and it does it;
//          an unknown phrase says why; Assessment and Access answer the questions their help lists
//   CO9.rejection  a table input's refusal is one whole line in the danger colour, wrapped, not cut (library 2.559.0)
//   CO9.team   the Assessment team page's composer, in Agent mode, answers a question its help offers in place,
//              and says what Agent does for a phrase it does not take
//   CO9.list   a question on the Initiatives list opens the assistant pane beside the list, answered there,
//              and the list stays on screen
//   CO8.run    the Pipelines run page's discussion composer is docked: on screen at 1440x900 without scrolling
//
//   node scripts/journeys/co3-co4.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4432 JOURNEY_PORTAL_PORT=5432 node ../scripts/journeys/run-demo-moments.mjs --journey co3-co4
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5432';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4432';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'co3-co4-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-auth-migration';
const QUESTION = 'Who knows auth best?';
const SECOND = 'What should the team do next on this initiative?';

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, role, tenant) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  if (role) {
    const switched = await context.request.post(`${portal}/api/session/role`, { data: { ...(tenant ? { tenant } : {}), role } });
    assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  } else if (tenant) {
    const switched = await context.request.post(`${portal}/api/session/tenant`, { data: { tenant } });
    assert.equal(switched.status(), 200, `${userId} in ${tenant}: ${switched.status()}`);
  }
  return context;
}
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const json = async (res) => { try { return await res.json(); } catch { return null; } };
const pane = (page) => page.getByTestId('initiative-agent-panel');
const paneText = async (page) => (await pane(page).innerText()).replace(/\s+/g, ' ');

/** Type into the initiative composer and press Enter; wait for the invoke to answer. */
async function ask(page, text) {
  const input = page.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
  await input.click();
  await page.keyboard.type(text);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/agents/orgiq-supervisor/invoke') && r.request().method() === 'POST', { timeout: 30_000 }),
    page.keyboard.press('Enter'),
  ]);
  // A turn ends Complete, Failed or with the pane's no-answer sentence; "Running" covers the gap before the run opens.
  // The first ending the pane shows: "No result" while the stream is still coming was the 2 December bug.
  const ending = pane(page).getByText(/^(Complete|Failed|No result)$/).first();
  await ending.waitFor({ timeout: 60_000 });
  const settled = (await ending.innerText()).trim();
  // The answer the stream carried (agent answer, 2026-12-02): a 200 with no text is not an answer.
  const body = await res.text().catch(() => '');
  const answer = body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return {}; } })
    .filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => e.delta ?? '').join('');
  return { status: res.status(), runId: res.headers()['x-agui-run-id'] ?? null, answerChars: answer.trim().length, settled };
}
const openInitiative = async (context) => {
  const page = await context.newPage();
  await page.goto(`${portal}/iq/projects/${INITIATIVE}?pane=agent`, { waitUntil: 'domcontentloaded' });
  await pane(page).waitFor({ timeout: 40_000 });
  return page;
};

/** Type into a list page's table input and submit; return the chip, the button and the status line. */
async function tableInput(context, url, text) {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  const host = page.getByTestId('collection-command-host').first();
  let chip;
  try {
    await host.waitFor({ timeout: 40_000 });
    // The input's record chip names what it does ("Filter · Decisions"); never "Agent".
    await host.locator('[contenteditable="true"]').first().waitFor({ timeout: 20_000 });
    const label = (await host.innerText()).replace(/\s+/g, ' ');
    chip = /\b((?:Filter|Commands)(?: or ask)?) · /.exec(label)?.[1] ?? `none in "${label.slice(0, 120)}"`;
    if (/\bAgent\b/.test(label)) chip = `Agent shown: ${label.slice(0, 120)}`;
  } catch (e) {
    await shot(page, `debug-${url.replace(/\W+/g, '-')}`);
    await page.close();
    throw e;
  }
  const hostText = (await host.innerText()).replace(/\s+/g, ' ');
  const input = host.locator('[contenteditable="true"]').first();
  await input.click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  const status = host.locator('[data-testid="collection-command-result"], [data-testid="collection-command-answer"]').first();
  await status.waitFor({ timeout: 20_000 });
  const said = (await status.innerText()).replace(/\s+/g, ' ');
  const answered = await host.getByTestId('collection-command-answer').count() > 0;
  return { page, chip, hostText, said, answered };
}

let firstSession = null;
try {
  const vera = await signIn('u-vera', 'org-leader');
  const theo = await signIn('u-theo', 'member');

  await step('CO4.a', async () => {
    const page = await openInitiative(vera);
    const first = await ask(page, QUESTION);
    const text = await paneText(page);
    const charge = await page.getByTestId('answer-charge').first().waitFor({ timeout: 10_000 }).then(() => 1, () => 0);
    const file = await shot(page, 'CO4a-vera-asked');
    await page.close();
    return { ok: first.status === 200 && first.settled === 'Complete' && first.answerChars > 0 && text.includes(QUESTION), detail: `invoke ${first.status}, answer ${first.answerChars} chars, run ${first.runId ? 'id returned' : 'no id'}; charge lines ${charge}; ${file}` };
  });

  await step('CO4.b', async () => {
    const page = await openInitiative(vera);
    await pane(page).getByText(QUESTION).first().waitFor({ timeout: 20_000 });
    const text = await paneText(page);
    const charges = await page.getByTestId('answer-charge').allInnerTexts();
    const sessions = await json(await vera.request.get(`${portal}/api/sessions?subject=initiative:${INITIATIVE}`));
    firstSession = sessions?.sessions?.[0]?.sessionId ?? null;
    const charged = await (async () => {
      const events = await json(await vera.request.get(`${portal}/api/sessions/${firstSession}/events`));
      const runId = events?.events?.find((e) => e.role === 'ASSISTANT')?.runId;
      return runId ? (await json(await vera.request.get(`${portal}/api/agents/runs/${runId}/charge`)))?.charge : null;
    })();
    const file = await shot(page, 'CO4b-vera-after-reload');
    await page.close();
    // The charge line shows exactly when the ledger booked one for this answer.
    const chargeOk = charged ? charges.length === 1 && /Charged \$/.test(charges[0]) : charges.length === 0;
    return { ok: text.includes(QUESTION) && /Earlier conversation/.test(text) && !!firstSession && chargeOk,
      detail: `question back after reload ${text.includes(QUESTION)}; status "${/Earlier conversation/.test(text) ? 'Earlier conversation' : '?'}"; booked ${charged ? `$${charged.usd} (${charged.basis})` : 'nothing'}; charge lines ${JSON.stringify(charges)}; ${file}` };
  });

  await step('CO4.c', async () => {
    const page = await openInitiative(theo);
    await page.waitForTimeout(3000);
    const text = await paneText(page);
    const listed = await json(await theo.request.get(`${portal}/api/sessions?subject=initiative:${INITIATIVE}`));
    const byId = await json(await theo.request.get(`${portal}/api/sessions/${firstSession}/events`));
    const file = await shot(page, 'CO4c-theo-same-page');
    await page.close();
    return { ok: !text.includes(QUESTION) && (listed?.sessions ?? []).length === 0 && (byId?.events ?? []).length === 0,
      detail: `Theo's pane shows Vera's question ${text.includes(QUESTION)}; his sessions for the page ${(listed?.sessions ?? []).length}; Vera's session id read as Theo ${(byId?.events ?? []).length} events; ${file}` };
  });

  await step('CO4.d', async () => {
    const page = await openInitiative(vera);
    const at = async (what, p) => { try { return await p; } catch (e) { await shot(page, 'CO4d-failed').catch(() => null); throw new Error(`${what}: ${e.message.split('\n')[0]}`); } };
    await at('the restored question', pane(page).getByText(QUESTION).first().waitFor({ timeout: 20_000 }));
    await at('New conversation', pane(page).getByRole('button', { name: 'New conversation' }).click({ timeout: 20_000 }));
    const cleared = !(await paneText(page)).includes(QUESTION);
    const second = await ask(page, SECOND);
    // The second question is not one the local answers cover: it goes to the agent, and its answer must have text.
    const answered = await pane(page).getByText('Complete', { exact: true }).count() > 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await at('the new question after reload', pane(page).getByText(SECOND).first().waitFor({ timeout: 20_000 }));
    const text = await paneText(page);
    const sessions = await json(await vera.request.get(`${portal}/api/sessions?subject=initiative:${INITIATIVE}`));
    const file = await shot(page, 'CO4d-vera-new-conversation');
    await page.close();
    const newest = sessions?.sessions?.[0]?.sessionId;
    return { ok: answered && second.settled === 'Complete' && second.status === 200 && second.answerChars > 0 && cleared && text.includes(SECOND) && !text.includes(QUESTION) && newest && newest !== firstSession && sessions.sessions.length === 2,
      detail: `invoke ${second.status}, answer ${second.answerChars} chars, pane first said ${second.settled}, then ${answered ? 'Complete' : 'not complete'}; cleared ${cleared}; after reload shows the new question ${text.includes(SECOND)} and not the old ${!text.includes(QUESTION)}; sessions for the page ${sessions?.sessions?.length}; ${file}` };
  });

  // CO-3: one list page per tenant. Work, Pipelines and Social filter and do not answer;
  // Assessment and Access answer the questions their help names.
  await step('CO3.work', async () => {
    const work = await tableInput(vera, '/iq/decisions', 'Which decisions are still waiting on me?');
    const file = await shot(work.page, 'CO3-work-decisions');
    await work.page.close();
    return { ok: !/\bAgent\b/.test(work.chip) && /^(Filter|Commands)$/.test(work.chip) && /To ask a question, use Search/.test(work.said) && !work.answered,
      detail: `chip "${work.chip}"; said "${work.said.slice(0, 220)}"; ${file}` };
  });
  await step('CO3.work-filter', async () => {
    const r = await tableInput(vera, '/iq/decisions', 'search decisions for auth');
    const file = await shot(r.page, 'CO3-work-decisions-search');
    await r.page.close();
    return { ok: /Searching loaded decisions/.test(r.said), detail: `chip "${r.chip}"; said "${r.said.slice(0, 160)}"; ${file}` };
  });

  const kofi = await signIn('u-kofi', null, 'pipelines');
  await step('CO3.pipelines', async () => {
    const r = await tableInput(kofi, '/pipelines/queues', 'Why did the last run fail?');
    const file = await shot(r.page, 'CO3-pipelines-queues');
    await r.page.close();
    return { ok: /^(Filter|Commands)$/.test(r.chip) && /Questions are not answered here/.test(r.said), detail: `chip "${r.chip}"; said "${r.said.slice(0, 200)}"; ${file}` };
  });

  const mira = await signIn('u-mira', 'community-admin', 'social');
  await step('CO3.social', async () => {
    const r = await tableInput(mira, '/social/rooms', 'find design');
    const file = await shot(r.page, 'CO3-social-rooms');
    await r.page.close();
    return { ok: /^(Filter|Commands)$/.test(r.chip) && /Finding|Searching/.test(r.said), detail: `chip "${r.chip}"; said "${r.said.slice(0, 160)}"; ${file}` };
  });

  const asha = await signIn('u-asha', 'assessor', 'assessment');
  await step('CO3.assessment', async () => {
    const r = await tableInput(asha, '/assessment/submissions', 'Which submissions are staged but not committed?');
    const file = await shot(r.page, 'CO3-assessment-submissions');
    await r.page.close();
    return { ok: / or ask$/.test(r.chip) && r.answered, detail: `chip "${r.chip}"; answered ${r.answered}: "${r.said.slice(0, 200)}"; ${file}` };
  });

  const rhea = await signIn('u-rhea', 'requester', 'access');
  await step('CO3.access', async () => {
    const r = await tableInput(rhea, '/access/requests', 'What is the status of my requests?');
    const file = await shot(r.page, 'CO3-access-requests');
    await r.page.close();
    return { ok: / or ask$/.test(r.chip) && r.answered, detail: `chip "${r.chip}"; answered ${r.answered}: "${r.said.slice(0, 200)}"; ${file}` };
  });

  // CO-9: the refusal line, the team page's Agent mode and the Initiatives list pane.
  await step('CO9.rejection', async () => {
    const r = await tableInput(vera, '/iq/decisions', 'Which decisions are still waiting on me?');
    const line = r.page.getByTestId('collection-command-result').first();
    const wrapped = await line.getAttribute('data-wrap');
    await r.page.waitForTimeout(600); // past any entry fade
    const box = await line.evaluate((el) => {
      const text = el.querySelector('span:nth-child(2)') ?? el;
      const cs = getComputedStyle(text);
      let opacity = 1;
      for (let n = text; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
      return { overflow: text.scrollWidth > text.clientWidth + 1, whiteSpace: cs.whiteSpace, color: cs.color, opacity: Math.round(opacity * 100) / 100 };
    });
    const file = await shot(r.page, 'CO9-rejection-line');
    await r.page.close();
    return { ok: wrapped === 'true' && !box.overflow && box.whiteSpace !== 'nowrap' && box.opacity >= 0.9,
      detail: `data-wrap ${wrapped}; cut ${box.overflow}; white-space ${box.whiteSpace}; colour ${box.color}, opacity ${box.opacity}; ${file}` };
  });

  await step('CO9.team', async () => {
    const page = await asha.newPage();
    await page.goto(`${portal}/assessment/teams/TEAM-002`, { waitUntil: 'domcontentloaded' });
    const composer = page.getByTestId('dimension-composer');
    const input = composer.locator('[contenteditable="true"]').first();
    await input.waitFor({ timeout: 40_000 });
    const say = async (text) => {
      await input.click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      const note = page.getByTestId('dimension-composer-note');
      await note.waitFor({ timeout: 20_000 });
      const said = (await note.innerText()).replace(/\s+/g, ' ');
      await note.getByRole('button').first().click().catch(() => null);
      await note.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => null);
      return said;
    };
    const answer = await say('Which exceptions are still open?');
    const unknown = await say('paint the dashboard purple');
    const file = await shot(page, 'CO9-team-agent');
    await page.close();
    return { ok: !/isn.t a command/.test(answer) && answer.length > 20 && /isn.t a command or a question/.test(unknown) && /\/summarize/.test(unknown),
      detail: `answered "${answer.slice(0, 160)}"; unknown said "${unknown.slice(0, 120)}"; ${file}` };
  });

  await step('CO9.list', async () => {
    const page = await vera.newPage();
    await page.goto(`${portal}/iq/projects`, { waitUntil: 'domcontentloaded' });
    const input = page.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
    await input.waitFor({ timeout: 40_000 });
    const before = page.url();
    await input.click();
    await page.keyboard.type('Which initiatives are at risk this month?');
    await page.keyboard.press('Enter');
    const side = page.getByTestId('initiatives-agent-pane');
    await side.waitFor({ timeout: 20_000 });
    const ending = side.getByText(/^(Complete|Failed|No result)$/).first();
    await ending.waitFor({ timeout: 60_000 });
    const settled = (await ending.innerText()).trim();
    const text = (await side.innerText()).replace(/\s+/g, ' ');
    const listVisible = await page.getByRole('table').first().isVisible().catch(() => false);
    const stayed = page.url() === before;
    const file = await shot(page, 'CO9-list-pane');
    await page.close();
    return { ok: settled === 'Complete' && text.includes('Which initiatives are at risk') && listVisible && stayed,
      detail: `pane ${settled}; question in the pane ${text.includes('Which initiatives are at risk')}; list on screen ${listVisible}; stayed on ${new URL(before).pathname}; ${file}` };
  });

  // CO-8 (AG-16): the run page's composer sat ~520px below the fold; docked, it is on screen at once.
  await step('CO8.run', async () => {
    const noor = await signIn('u-noor', null, 'pipelines');
    const listed = await json(await noor.request.get(`${portal}/api/pipelines/runs`));
    const runs = Array.isArray(listed) ? listed : listed?.runs ?? listed?.items ?? [];
    const runId = runs[0]?.id ?? runs[0]?.runId;
    if (!runId) return { ok: false, detail: `no run to open (${JSON.stringify(listed).slice(0, 120)})` };
    const page = await noor.newPage();
    await page.goto(`${portal}/pipelines/runs/${encodeURIComponent(runId)}`, { waitUntil: 'domcontentloaded' });
    const dock = page.getByTestId('pipeline-discussion-panel-composer-dock').first();
    await dock.waitFor({ timeout: 40_000 });
    await page.waitForTimeout(500);
    const box = await dock.boundingBox();
    const scrolled = await page.evaluate(() => window.scrollY);
    const file = await shot(page, 'CO8-run-composer');
    await page.close();
    const onScreen = !!box && box.y >= 0 && box.y + box.height <= 901;
    return { ok: onScreen, detail: `composer ${box ? `${Math.round(box.y)}–${Math.round(box.y + box.height)}` : 'not drawn'} of 900, page scrolled ${scrolled}; ${file}` };
  });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
