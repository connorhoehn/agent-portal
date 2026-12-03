#!/usr/bin/env node
// Ledger W-16: in Work a person does not type into forms. Each thing only a form made before is created by a short
// instruction in the composer: the agent's card proposes it, Apply makes it through the form's own route as the
// person, and the new record is on the page. The forms are still there, but only as a quiet "fill in by hand" link.
//   W16.a  the menu's New epic puts "Add an epic called" in the composer (no form opens); finished and applied, the epic is in the work list
//   W16.b  "Add a story to the Cognito epic for …": the story is under that epic
//   W16.c  "Start a sprint called … for two weeks, goal …": the sprint is on the initiative's sprint board
//   W16.d  "We need to decide on …": the decision is on the Decisions tab
//   W16.e  on a work item, the brief's "Ask: add context" prefills "Link the … decision to …" (the form is its "by hand" link);
//          "Link the sunset legacy auth decision to …" applied, the decision shows on the brief as context
//   W16.f  "Note on the brief of …: …" on the item: the note is in its discussion
//   W16.g  "Make Nora the lead": the header names her as the owner
//   W16.h  the forms are not the primary control: the by-hand openers are small link buttons, the Sprints list has no + New sprint
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4492 JOURNEY_PORTAL_PORT=5492 node ../scripts/journeys/run-demo-moments.mjs --journey w16-by-instruction
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5448';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4448';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w16-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-auth-migration';
const ITEM = 'wi-auth-e2-b3'; // "Logout leaves the legacy shim cookie alive"
const ITEM_TITLE = 'Logout leaves the legacy shim cookie alive';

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
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const pane = (page) => page.getByTestId('initiative-agent-panel');
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');

const get = async (context, url) => (await context.request.get(`${portal}${url}`)).json();
async function workRows(context) {
  const walk = (nodes) => nodes.flatMap((n) => [n, ...walk(n.children ?? [])]);
  return walk(await get(context, `/api/graph/projects/${INITIATIVE}/work`));
}
const openInitiative = async (context) => {
  const page = await context.newPage();
  await page.goto(`${portal}/iq/projects/${INITIATIVE}?pane=agent`, { waitUntil: 'domcontentloaded' });
  await pane(page).waitFor({ timeout: 40_000 });
  return page;
};
/** Type a request and wait for the proposal route to answer; return the newest action turn. */
async function act(page, said) {
  const input = page.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
  await input.click();
  await page.keyboard.type(said);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/graph/projects/${INITIATIVE}/actions/proposal`), { timeout: 30_000 }),
    page.keyboard.press('Enter'),
  ]);
  const body = await res.json();
  if (body.kind !== 'proposal') return { body, turn: null };
  const turn = pane(page).getByTestId('agent-action-turn').last();
  await turn.waitFor({ timeout: 20_000 });
  return { body, turn };
}

/** Apply the newest card and wait for its applied line. */
async function apply(page, turn) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/actions/apply'), { timeout: 30_000 }),
    turn.getByRole('button', { name: 'Apply' }).click(),
  ]);
  await turn.getByTestId('agent-action-applied').waitFor({ timeout: 20_000 });
  return (await res.json()).results ?? [];
}
const composerText = (page) => page.evaluate(() => document.querySelector('[data-testid="initiative-composer"] [contenteditable="true"]')?.textContent ?? '');
async function clearComposer(page) {
  const input = page.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
  await input.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.press('Backspace');
}
/** One instruction, typed, proposed, applied: the card line and the apply result. */
async function byInstruction(page, said) {
  await clearComposer(page);
  const { body, turn } = await act(page, said);
  if (!turn) return { line: `no card (${body.kind}${body.note ? `: ${body.note}` : ''})`, results: [] };
  const line = body.operations?.[0]?.line ?? '';
  const refusal = body.operations?.[0]?.refusal;
  if (refusal) return { line, refusal, results: [] };
  return { line, results: await apply(page, turn) };
}

try {
  const vera = await signIn('u-vera', 'org-leader');
  const vPage = await openInitiative(vera);

  await step('W16.a', async () => {
    await vPage.getByTestId('initiative-header-menu-trigger').click();
    await vPage.getByRole('menuitem', { name: 'New epic', exact: true }).click();
    await vPage.waitForFunction(() => /Add an epic called/.test(document.querySelector('[data-testid="initiative-composer"] [contenteditable="true"]')?.textContent ?? ''), null, { timeout: 10_000 });
    const prefilled = await composerText(vPage);
    const formOpened = await vPage.getByTestId('initiative-new-work-section').count();
    const f1 = await shot(vPage, 'W16-a-prefilled');
    const input = vPage.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
    await input.click();
    await vPage.keyboard.press('End');
    await vPage.keyboard.type('Session hardening');
    const [res] = await Promise.all([
      vPage.waitForResponse((r) => r.url().includes(`/api/graph/projects/${INITIATIVE}/actions/proposal`), { timeout: 30_000 }),
      vPage.keyboard.press('Enter'),
    ]);
    const body = await res.json();
    const turn = pane(vPage).getByTestId('agent-action-turn').last();
    await turn.waitFor({ timeout: 20_000 });
    const line = body.operations?.[0]?.line ?? '';
    const results = await apply(vPage, turn);
    const epic = (await workRows(vera)).find((n) => n.type === 'epic' && n.title === 'Session hardening');
    await vPage.reload({ waitUntil: 'domcontentloaded' });
    const shown = await vPage.getByText('Session hardening').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const f2 = await shot(vPage, 'W16-a-epic-on-page');
    return { ok: /^Add an epic called/.test(prefilled.trim()) && formOpened === 0 && line === 'Add epic "Session hardening"' && results[0]?.ok === true && !!epic && shown,
      detail: `composer "${prefilled.trim()}"; form opened ${formOpened}; card "${line}"; epic ${epic?.id ?? 'missing'}; on the page ${shown}; ${f1}, ${f2}` };
  });

  await step('W16.b', async () => {
    await pane(vPage).waitFor({ timeout: 40_000 });
    const { line, results, refusal } = await byInstruction(vPage, 'Add a story to the Cognito epic for Rotate the JWKS cache');
    const story = (await workRows(vera)).find((n) => n.title === 'Rotate the JWKS cache');
    const file = await shot(vPage, 'W16-b-story');
    return { ok: results[0]?.ok === true && story?.type === 'story' && story?.parentId === 'wi-auth-e1',
      detail: `card "${line}"${refusal ? ` refused "${refusal}"` : ''}; story ${story?.id ?? 'missing'} under ${story?.parentId}; ${file}` };
  });

  await step('W16.c', async () => {
    const { line, results, refusal } = await byInstruction(vPage, 'Start a sprint called Cutover wave 1 for two weeks, goal move the first three tenants');
    const board = await get(vera, '/api/sprints?scope=all');
    const rows = Array.isArray(board) ? board : board.sprints ?? board.rows ?? [];
    const sprint = rows.find((s) => s.name === 'Cutover wave 1');
    const file = await shot(vPage, 'W16-c-sprint');
    return { ok: results[0]?.ok === true && !!sprint, detail: `card "${line}"${refusal ? ` refused "${refusal}"` : ''}; said "${results[0]?.said}"; sprint ${sprint?.id ?? 'missing'}; ${file}` };
  });

  await step('W16.d', async () => {
    const { line, results } = await byInstruction(vPage, 'We need to decide on the session lifetime, with options 8 hours or 24 hours');
    await vPage.goto(`${portal}/iq/projects/${INITIATIVE}?tab=decisions&pane=agent`, { waitUntil: 'domcontentloaded' });
    const shown = await vPage.getByText('the session lifetime').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const quiet = await vPage.getByTestId('raise-decision-open').innerText().catch(() => '');
    const file = await shot(vPage, 'W16-d-decision');
    return { ok: results[0]?.ok === true && shown && /by hand/.test(quiet), detail: `card "${line}"; on the Decisions tab ${shown}; form opener "${quiet}"; ${file}` };
  });

  await step('W16.e', async () => {
    await vPage.goto(`${portal}/iq/projects/${INITIATIVE}?tab=work&item=${ITEM}&pane=agent`, { waitUntil: 'domcontentloaded' });
    const ask = vPage.getByTestId('brief-action-decisions');
    await ask.waitFor({ timeout: 40_000 }).catch(async (e) => { await shot(vPage, 'W16-e-no-brief-action'); throw e; });
    const label = await ask.innerText();
    const byHand = await vPage.getByTestId('brief-action-decisions-by-hand').count();
    // The Prepare-job questions open only when asked (the menu's Prepare job), so they never cover the composer here.
    const deckOnArrival = await vPage.getByTestId('initiative-composer-prompts').first().waitFor({ timeout: 4_000 }).then(() => 1, () => 0);
    await ask.click();
    await vPage.waitForFunction(() => /^Link the … decision to/.test((document.querySelector('[data-testid="initiative-composer"] [contenteditable="true"]')?.textContent ?? '').trim()), null, { timeout: 10_000 })
      .catch(async () => {
        const f = await shot(vPage, 'W16-e-no-prefill');
        const seen = await vPage.evaluate(() => [...document.querySelectorAll('[contenteditable="true"]')].map((e) => `${e.closest('[data-testid]')?.getAttribute('data-testid')}: ${e.textContent}`).join(' | '));
        throw new Error(`no prefill; editors: ${seen}; ${f}`);
      });
    const prefilled = (await composerText(vPage)).trim();
    const f1 = await shot(vPage, 'W16-e-context-prefilled');
    const { line, results } = await byInstruction(vPage, 'Link the sunset legacy auth decision to the logout cookie bug');
    const list = await get(vera, `/api/graph/projects/${INITIATIVE}/decisions`);
    const linked = list.find((d) => d.id === 'd-legacy-auth');
    await vPage.reload({ waitUntil: 'domcontentloaded' });
    const shown = await vPage.getByText('Sunset legacy auth service').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const f2 = await shot(vPage, 'W16-e-context-on-brief');
    return { ok: /^Ask/.test(label) && byHand === 1 && deckOnArrival === 0 && prefilled === `Link the … decision to ${ITEM_TITLE}` && results[0]?.ok === true && linked?.workItemId === ITEM && shown,
      detail: `row action "${label}", by-hand link ${byHand}; job questions on arrival ${deckOnArrival}; composer "${prefilled}"; card "${line}"; decision on ${linked?.workItemId}; on the brief ${shown}; ${f1}, ${f2}` };
  });

  await step('W16.f', async () => {
    await pane(vPage).waitFor({ timeout: 40_000 });
    const { line, results } = await byInstruction(vPage, 'Note on the brief of the logout cookie bug: repro needs a warm session');
    const comments = await get(vera, `/api/graph/work-items/${ITEM}/comments`);
    const noted = JSON.stringify(comments).includes('repro needs a warm session');
    const file = await shot(vPage, 'W16-f-note');
    return { ok: results[0]?.ok === true && noted, detail: `card "${line}"; note in the item's discussion ${noted}; ${file}` };
  });

  await step('W16.g', async () => {
    await vPage.goto(`${portal}/iq/projects/${INITIATIVE}?pane=agent`, { waitUntil: 'domcontentloaded' });
    await pane(vPage).waitFor({ timeout: 40_000 });
    const { line, results } = await byInstruction(vPage, 'Make Nora the lead');
    const project = await get(vera, `/api/graph/projects/${INITIATIVE}`);
    const file = await shot(vPage, 'W16-g-lead');
    return { ok: results[0]?.ok === true && project.ownerId === 'p-004', detail: `card "${line}"; owner now ${project.ownerId} (${project.ownerName}); ${file}` };
  });

  await step('W16.h', async () => {
    await vPage.goto(`${portal}/iq/projects/${INITIATIVE}?tab=work`, { waitUntil: 'domcontentloaded' });
    const links = vPage.getByTestId('work-by-hand');
    await links.waitFor({ timeout: 40_000 });
    const epicLink = vPage.getByTestId('work-new-epic-by-hand');
    const look = await epicLink.evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), border: getComputedStyle(el).borderTopWidth, bg: getComputedStyle(el).backgroundColor }));
    const newButtons = await vPage.getByRole('button', { name: /^\+?\s*New (epic|story|sprint)$/ }).count();
    const f1 = await shot(vPage, 'W16-h-work-by-hand');
    const lens = await vera.newPage();
    await lens.goto(`${portal}/iq/projects?lens=sprints`, { waitUntil: 'domcontentloaded' });
    await lens.getByTestId('sprints-new-by-hand').waitFor({ timeout: 40_000 });
    const plusNew = await lens.getByRole('button', { name: '+ New sprint' }).count();
    await lens.getByTestId('sprints-new-by-hand').click();
    const formWorks = await lens.getByTestId('new-sprint-section').waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const f2 = await shot(lens, 'W16-h-sprints-by-hand');
    await lens.close();
    const quiet = look.size <= 14 && (look.border === '0px' || look.bg === 'rgba(0, 0, 0, 0)');
    return { ok: quiet && newButtons === 0 && plusNew === 0 && formWorks,
      detail: `by-hand link ${look.size}px, border ${look.border}, background ${look.bg}; New … buttons on the page ${newButtons}; + New sprint ${plusNew}; sprint form still opens ${formWorks}; ${f1}, ${f2}` };
  });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
