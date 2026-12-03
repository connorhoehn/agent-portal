#!/usr/bin/env node
// Ledger CO-2 (audit AG-1, AG-3): the initiative's agent proposes typed changes as a card, and Apply makes them as the person.
//   CO2.a  Vera (org leader) asks the agent to move an item and raise its priority: a card lists both, nothing has changed
//   CO2.b  she clicks Apply: the item moved and its priority rose, and its history says it was her, through the agent
//   CO2.c  she asks it to raise a decision with two options and applies it: the decision is on the initiative
//   CO2.d  Theo (member) asks for the same move: the card says plainly he cannot, offers no Apply, and nothing changed
//   CO2.e  Theo asks it to raise a decision: refused in plain words, no decision added
//   CO2.f  a question is still answered as a question (the agent's answer, with text, no card)
//   CO2.g  the ⌘K palette lists the registry's actions on the initiative; a row puts a sentence to finish in the composer
//
//   node scripts/journeys/co2-record-actions.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4448 JOURNEY_PORTAL_PORT=5448 node ../scripts/journeys/run-demo-moments.mjs --journey co2-record-actions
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
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'co2-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-auth-migration';
const ITEM = 'wi-auth-e2-b3'; // "Logout leaves the legacy shim cookie alive": open, medium
const MOVE = 'Move the logout cookie bug to in progress and raise its priority to high';
const RAISE = 'Raise a decision on the session cache TTL with options 5 minutes or 1 hour';
const THEO_RAISE = 'Raise a decision on the cookie domain with options auth subdomain or apex domain';
const QUESTION = 'Who knows auth best?';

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

async function item(context, id = ITEM) {
  const res = await context.request.get(`${portal}/api/graph/projects/${INITIATIVE}/work`);
  const walk = (nodes) => nodes.flatMap((n) => [n, ...walk(n.children ?? [])]);
  return walk(await res.json()).find((n) => n.id === id);
}
const RUNBOOK = 'wi-auth-e2-s2'; // "Tenant-by-tenant cutover runbook with rollback": open
const REFRESH = 'wi-auth-e1-b4'; // "Refresh loop when a grant is revoked mid-session": in progress
const CANCEL_WITH_REASON = 'Cancel the cutover runbook story, it duplicates the SSO one';
const CANCEL_BARE = 'Cancel the refresh loop bug';
async function history(context) {
  const res = await context.request.get(`${portal}/api/graph/work-items/${ITEM}/comments`);
  const body = await res.json();
  return (body.comments ?? body).map((c) => c.body);
}
async function decisions(context) {
  const res = await context.request.get(`${portal}/api/graph/projects/${INITIATIVE}/decisions`);
  return (await res.json()).map((d) => d.title ?? d.topic ?? '');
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

try {
  const vera = await signIn('u-vera', 'org-leader');
  const vPage = await openInitiative(vera);

  await step('CO2.a', async () => {
    const before = await item(vera);
    const { body, turn } = await act(vPage, MOVE);
    const card = turn.getByTestId('agent-action-proposal');
    await card.waitFor({ timeout: 20_000 });
    const said = await text(card);
    const after = await item(vera);
    const file = await shot(vPage, 'CO2-a-vera-card');
    const ok = body.operations.length === 2 && /Move to In progress on bug "Logout leaves the legacy shim cookie alive"/.test(said)
      && /Set priority to high/.test(said) && /Apply/.test(said) && after.status === before.status && after.priority === before.priority;
    return { ok, detail: `card "${said.slice(0, 220)}"; item still ${after.status}/${after.priority}; ${file}` };
  });

  await step('CO2.b', async () => {
    const turn = pane(vPage).getByTestId('agent-action-turn').last();
    await Promise.all([
      vPage.waitForResponse((r) => r.url().includes('/actions/apply'), { timeout: 30_000 }),
      turn.getByRole('button', { name: 'Apply' }).click(),
    ]);
    const done = turn.getByTestId('agent-action-applied');
    await done.waitFor({ timeout: 20_000 });
    const said = await text(done);
    const after = await item(vera);
    const notes = await history(vera);
    const note = notes.find((n) => /through the agent/.test(n)) ?? 'none';
    const file = await shot(vPage, 'CO2-b-vera-applied');
    return { ok: after.status === 'in_progress' && after.priority === 'high' && /Vera Green moved it to In progress and set its priority to high through the agent/.test(note),
      detail: `"${said.slice(0, 160)}"; item ${after.status}/${after.priority}; history "${note}"; ${file}` };
  });

  await step('CO2.c', async () => {
    const { body, turn } = await act(vPage, RAISE);
    const card = turn.getByTestId('agent-action-proposal');
    await card.waitFor({ timeout: 20_000 });
    const line = body.operations[0]?.line ?? '';
    await Promise.all([
      vPage.waitForResponse((r) => r.url().includes('/actions/apply'), { timeout: 30_000 }),
      turn.getByRole('button', { name: 'Apply' }).click(),
    ]);
    await turn.getByTestId('agent-action-applied').waitFor({ timeout: 20_000 });
    const list = await decisions(vera);
    const file = await shot(vPage, 'CO2-c-vera-decision');
    return { ok: /Raise a decision "the session cache TTL" with options "5 minutes" and "1 hour"/.test(line) && list.some((t) => /session cache TTL/.test(t)),
      detail: `line "${line}"; decisions now include it: ${list.some((t) => /session cache TTL/.test(t))}; ${file}` };
  });

  // CO-2 slice 2: a cancel can be asked. With a reason it is proposed and applies; without one the card asks for it.
  await step('CO2.h', async () => {
    const { body, turn } = await act(vPage, CANCEL_WITH_REASON);
    await turn.getByTestId('agent-action-proposal').waitFor({ timeout: 20_000 });
    const line = body.operations?.[0]?.line ?? '';
    await Promise.all([
      vPage.waitForResponse((r) => r.url().includes('/actions/apply'), { timeout: 30_000 }),
      turn.getByRole('button', { name: 'Apply' }).click(),
    ]);
    await turn.getByTestId('agent-action-applied').waitFor({ timeout: 20_000 });
    const after = await item(vera, RUNBOOK);
    const file = await shot(vPage, 'CO2-h-vera-cancel-with-reason');
    return { ok: /^Cancel story "Tenant-by-tenant cutover runbook with rollback": it duplicates the SSO one$/.test(line) && after.status === 'cancelled',
      detail: `line "${line}"; item now ${after.status}; ${file}` };
  });

  await step('CO2.i', async () => {
    const { body, turn } = await act(vPage, CANCEL_BARE);
    const card = turn.getByTestId('agent-action-proposal');
    await card.waitFor({ timeout: 20_000 });
    const reason = turn.getByTestId('agent-action-reason');
    await reason.waitFor({ timeout: 10_000 });
    // Apply shows but is disabled until the reason is given (ui-components 2.555.0 confirmDisabled).
    const applyBefore = await turn.getByRole('button', { name: 'Apply' }).isEnabled().catch(() => false) ? 1 : 0;
    const applyShown = await turn.getByRole('button', { name: 'Apply' }).count();
    const asked = await text(turn);
    const file = await shot(vPage, 'CO2-i-vera-cancel-asks-why');
    await reason.fill('Fixed by the session rewrite');
    let applyAfter = false;
    for (let i = 0; i < 40 && !applyAfter; i++) { applyAfter = await turn.getByRole('button', { name: 'Apply' }).isEnabled().catch(() => false); if (!applyAfter) await vPage.waitForTimeout(250); }
    const before = await item(vera, REFRESH);
    return { ok: body.operations?.[0]?.needsReason?.field === 'cancelReason' && applyBefore === 0 && applyShown === 1 && !!applyAfter && /Why is it cancelled\?/.test(asked) && before.status !== 'cancelled',
      detail: `needsReason ${JSON.stringify(body.operations?.[0]?.needsReason)}; Apply shown ${applyShown}, enabled before the reason ${applyBefore}, after ${!!applyAfter}; "${asked.slice(0, 200)}"; item still ${before.status}; ${file}` };
  });

  // CO-2 slice 2: a proposal survives a reload. Pending comes back pending; applied comes back as a record.
  await step('CO2.j', async () => {
    const reloadPane = async () => {
      await vPage.reload({ waitUntil: 'domcontentloaded' });
      await pane(vPage).waitFor({ timeout: 40_000 });
      const turns = pane(vPage).getByTestId('agent-action-turn');
      await turns.first().waitFor({ timeout: 30_000 });
      return turns;
    };
    let turns = await reloadPane();
    const count = await turns.count();
    const pending = turns.last();
    await pending.getByTestId('agent-action-reason').waitFor({ timeout: 20_000 });
    const pendingSaid = await text(pending);
    const file1 = await shot(vPage, 'CO2-j1-reload-pending');
    await pending.getByTestId('agent-action-reason').fill('Fixed by the session rewrite');
    await Promise.all([
      vPage.waitForResponse((r) => r.url().includes('/actions/apply'), { timeout: 30_000 }),
      pending.getByRole('button', { name: 'Apply' }).click(),
    ]);
    await pending.getByTestId('agent-action-applied').waitFor({ timeout: 20_000 });
    const cancelled = (await item(vera, REFRESH)).status;
    turns = await reloadPane();
    const last = turns.last();
    await last.getByTestId('agent-action-applied').waitFor({ timeout: 20_000 });
    const record = await text(last);
    const by = await text(last.getByTestId('agent-action-applied-by'));
    const applyLeft = await last.getByRole('button', { name: 'Apply' }).count();
    const file2 = await shot(vPage, 'CO2-j2-reload-applied');
    return { ok: count >= 4 && /Cancel the refresh loop bug/.test(pendingSaid) && cancelled === 'cancelled' && /Done: Cancel bug/.test(record) && /Applied by Vera Green/.test(by) && applyLeft === 0,
      detail: `${count} turns after reload; pending "${pendingSaid.slice(0, 120)}"; item ${cancelled}; after the second reload "${record.slice(0, 140)}" / "${by}"; Apply buttons ${applyLeft}; ${file1}, ${file2}` };
  });

  const theo = await signIn('u-theo', 'member');
  const tPage = await openInitiative(theo);
  await step('CO2.d', async () => {
    const before = await item(theo);
    const { turn } = await act(tPage, MOVE);
    // The proposal card itself says nothing can be applied (VoiceConfirmCard refusals + nothingToConfirm, ui-components 2.554.0).
    const refused = turn.locator('[data-testid="agent-action-proposal"][data-nothing-to-confirm]');
    await refused.waitFor({ timeout: 20_000 });
    const listed = await turn.getByTestId('agent-action-proposal-refusals').count();
    const said = await text(refused);
    const applyButtons = await turn.getByRole('button', { name: 'Apply' }).count();
    const after = await item(theo);
    const file = await shot(tPage, 'CO2-d-theo-refused');
    return { ok: /you can't\./.test(said) && /Nothing here can be applied by you/.test(said) && applyButtons === 0 && listed > 0
      && after.status === before.status && after.priority === before.priority,
    detail: `"${said.slice(0, 240)}"; Apply buttons ${applyButtons}; item ${after.status}/${after.priority}; ${file}` };
  });

  await step('CO2.e', async () => {
    const before = (await decisions(theo)).length;
    const { turn } = await act(tPage, THEO_RAISE);
    // The proposal card itself says nothing can be applied (VoiceConfirmCard refusals + nothingToConfirm, ui-components 2.554.0).
    const refused = turn.locator('[data-testid="agent-action-proposal"][data-nothing-to-confirm]');
    await refused.waitFor({ timeout: 20_000 });
    const listed = await turn.getByTestId('agent-action-proposal-refusals').count();
    const said = await text(refused);
    const after = (await decisions(theo)).length;
    const file = await shot(tPage, 'CO2-e-theo-decision-refused');
    return { ok: /you can't\./.test(said) && listed > 0 && after === before, detail: `"${said.slice(0, 220)}"; decisions ${before} → ${after}; ${file}` };
  });

  await step('CO2.f', async () => {
    const turnsBefore = await pane(vPage).getByTestId('agent-action-turn').count();
    const input = vPage.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
    await input.click();
    await vPage.keyboard.type(QUESTION);
    const [res] = await Promise.all([
      vPage.waitForResponse((r) => r.url().includes('/api/agents/orgiq-supervisor/invoke') && r.request().method() === 'POST', { timeout: 30_000 }),
      vPage.keyboard.press('Enter'),
    ]);
    // The first ending the pane shows: "No result" while the stream is still coming was the 2 December bug.
    const ending = pane(vPage).getByText(/^(Complete|Failed|No result)$/).first();
    await ending.waitFor({ timeout: 60_000 });
    const settled = (await ending.innerText()).trim();
    const turnsAfter = await pane(vPage).getByTestId('agent-action-turn').count();
    // A 200 is not an answer: the stream must carry text (agent answer, 2026-12-02).
    const body = await res.text().catch(() => '');
    const answer = body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return {}; } })
      .filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => e.delta ?? '').join('').trim();
    const complete = await pane(vPage).getByText('Complete', { exact: true }).count() > 0;
    const file = await shot(vPage, 'CO2-f-vera-question');
    return { ok: res.status() === 200 && answer.length > 0 && settled === 'Complete' && complete && turnsAfter === turnsBefore,
      detail: `invoke ${res.status()}, answer ${answer.length} chars, pane first said ${settled}, then ${complete ? 'Complete' : 'not complete'}; action cards ${turnsBefore} → ${turnsAfter}; ${file}` };
  });

  await step('CO2.g', async () => {
    await vPage.keyboard.press('Escape');
    await vPage.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    const dialog = vPage.getByRole('dialog').last();
    await dialog.waitFor({ timeout: 10_000 });
    await vPage.keyboard.type('Ask the agent');
    const row = dialog.getByText('Ask the agent: Raise a decision').first();
    await row.waitFor({ timeout: 10_000 });
    const listed = (await text(dialog)).match(/Ask the agent: [A-Z][^A-Z]*/g) ?? [];
    const file = await shot(vPage, 'CO2-g-palette');
    await row.click();
    const input = vPage.locator('[data-testid="initiative-composer"] [contenteditable="true"]').first();
    await vPage.waitForFunction(() => /Raise a decision on/.test(document.querySelector('[data-testid="initiative-composer"] [contenteditable="true"]')?.textContent ?? ''), null, { timeout: 10_000 });
    const draft = await text(input);
    return { ok: listed.length >= 4 && /^Raise a decision on/.test(draft), detail: `${listed.length} rows (${listed.slice(0, 3).join('; ')}); composer "${draft}"; ${file}` };
  });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
