#!/usr/bin/env node
// Ledger W-8 (audit WB-26, WB-27, WB-30, WB-32, WB-33): bots on the mock, walked by the org leader.
//   W8.a  Vera runs a bot from its list row: Run asks in place what it may spend (an estimate over the bot's per-run
//         budget is in the question, and confirming it is what lets the run spend it), Run now starts it, the row updates
//   W8.a2 while Run asks on a row, the Bot column stays in view (1440 and 1280 wide)
//   W8.b  a bot at its run cap says so on its row, and Run now refuses in a plain sentence
//   W8.c  she edits the bot's schedule and reads it back in words
//   W8.d  she deletes the bot, confirmed in place (refused while its run is in flight); it leaves the list and its past
//         runs are still on record, named for it on Runs
//   W8.e  she finds the bot by name in Work search and opens it; after W8.d deletes it, search no longer finds it
//   W8.f  the Bots table fits at 1440 and 1280 with no sideways scroll, the Bot column pinned (W-15)
//   W8.g  she renames another bot and moves it to another initiative in place on its page; the access log records it (W-15)
//
//   node scripts/journeys/w8-bots.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4431 JOURNEY_PORTAL_PORT=5431 node ../scripts/journeys/run-demo-moments.mjs --journey w8-bots
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5431';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4431';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w8-bots-'));
fs.mkdirSync(out, { recursive: true });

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
const json = async (res) => { try { return await res.json(); } catch { return null; } };

try {
  const vera = await signIn('u-vera', 'org-leader');
  const roster = (await json(await vera.request.get(`${portal}/api/bots`)))?.bots ?? [];
  // An initiative bot (its runs are queue jobs), live, that Vera may manage, preferring one with a run on Runs
  // (a run report) so W8.d can read that run's bot after the bot is deleted.
  const reports = (await json(await vera.request.get(`${portal}/api/run-reports?limit=200`)))?.reports ?? [];
  const reported = new Map(reports.filter((r) => r.bot).map((r) => [r.bot.id, r.runRef]));
  const live = (b) => b.orgProjectId && !b.agentProjectId && b.enabled && !b.pausedReason && b.manageable && b.trigger === 'cron';
  const bot = roster.find((b) => live(b) && reported.has(b.id)) ?? roster.find(live)
    ?? roster.find((b) => b.enabled && !b.pausedReason && b.manageable);
  assert.ok(bot, 'no live bot Vera may manage');
  const getBot = async () => json(await vera.request.get(`${portal}/api/bots/${bot.id}`));
  const page = await vera.newPage();
  await page.goto(`${portal}/admin/bots`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('bots-table').waitFor({ timeout: 40_000 });
  const row = () => page.getByRole('row').filter({ hasText: bot.name }).first();
  // Work search for the bot's name, limited to bots: what the API answers and the row the page shows.
  const searchBots = async () => {
    const q = encodeURIComponent(bot.name);
    const found = ((await json(await vera.request.get(`${portal}/api/search?q=${q}&type=bot&limit=20`)))?.results ?? []).filter((r) => r.type === 'bot' && r.id === bot.id);
    await page.goto(`${portal}/iq/search?q=${q}&type=bot`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('search-results').waitFor({ timeout: 40_000 });
    return { found: found.length > 0, hit: page.getByTestId('search-results').getByText(bot.name, { exact: true }).first() };
  };

  // W-15: the list fits with nothing asked (no sideways scroll, no header cut) at both widths.
  await step('W8.f the Bots table fits at 1440 and 1280 with no sideways scroll, Bot column pinned', async () => {
    const seen = [];
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(400);
      const m = await page.getByTestId('bots-table').evaluate((el) => {
        const table = el.tagName === 'TABLE' ? el : el.querySelector('table');
        // The nearest box that clips or scrolls the table: every header cell must end inside it.
        let box = table.parentElement;
        while (box && box !== document.body && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
        const edge = Math.min(box.getBoundingClientRect().right, window.innerWidth);
        const past = [...table.querySelectorAll('thead th')].filter((th) => th.getBoundingClientRect().right > edge + 1).map((th) => th.innerText.trim() || '(actions)');
        const scrolls = box.scrollWidth > box.clientWidth + 1 ? `${box.scrollWidth}>${box.clientWidth}` : null;
        const cut = [...table.querySelectorAll('thead th')].filter((th) => th.innerText.trim() && th.scrollWidth > th.clientWidth + 1).map((th) => th.innerText.trim());
        const first = table.querySelector('tbody tr td');
        return { scrolls, cut: [...cut, ...past.map((p) => `${p} past the edge`)], pinned: first ? getComputedStyle(first).position === 'sticky' : false };
      });
      seen.push({ width, ...m, file: await shot(page, `W8f-bots-table-${width}`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    return { ok: seen.every((s) => !s.scrolls && s.cut.length === 0 && s.pinned), detail: seen.map((s) => `${s.width}: scrolls ${s.scrolls ?? 'no'}; cut [${s.cut.join(', ')}]; pinned ${s.pinned} (${s.file})`).join('; ') };
  });

  // The question is wide; the table may scroll sideways to show it, but the Bot column stays pinned in view.
  await step('W8.a2 while Run asks, the Bot column stays in view at 1440 and 1280 wide', async () => {
    const seen = [];
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await row().getByRole('button', { name: 'Run', exact: true }).click();
      await row().getByRole('group', { name: /^Run / }).waitFor({ timeout: 10_000 });
      await page.waitForTimeout(300);
      const link = row().getByRole('link', { name: bot.name });
      const visible = await link.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + r.height / 2);
        return r.width > 0 && hit != null && (hit === el || el.contains(hit));
      });
      const file = await shot(page, `W8a2-bot-column-in-view-${width}`);
      seen.push({ width, visible, file });
      await row().getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    return { ok: seen.every((s) => s.visible), detail: seen.map((s) => `${s.width}: Bot in view ${s.visible} (${s.file})`).join('; ') };
  });

  await step('W8.a Run from the list row confirms in place, names the spend, and the row updates', async () => {
    const before = (await getBot())?.bot;
    const rowBefore = await row().innerText();
    await row().getByRole('button', { name: 'Run', exact: true }).click();
    const question = row().getByRole('group', { name: /^Run (now, (spending up to|with no spending limit)|at an estimated \$[\d.]+, over its \$[\d.]+ run budget\?)/ });
    await question.waitFor({ timeout: 10_000 });
    const asked = await question.getAttribute('aria-label') ?? await question.innerText();
    const asking = await shot(page, 'W8a-run-confirm-in-row');
    await row().getByRole('button', { name: 'Run now' }).click();
    const toast = page.getByText(/^(Run started|Not run|Could not start)$/).first();
    const said = await toast.waitFor({ timeout: 20_000 }).then(() => toast.locator('xpath=..').innerText(), () => '');
    const started = said.startsWith('Run started');
    // No reload: the list refreshes itself after the run.
    let rowAfter = rowBefore;
    for (let i = 0; i < 20 && rowAfter === rowBefore; i += 1) { await page.waitForTimeout(500); rowAfter = await row().innerText(); }
    const after = (await getBot())?.bot;
    const file = await shot(page, 'W8a-row-updated');
    return {
      ok: started && rowAfter !== rowBefore && after.todayRunCount === before.todayRunCount + 1,
      detail: `asked "${asked.replace(/\s+/g, ' ').slice(0, 90)}"; toast "${said.replace(/\s+/g, ' ').slice(0, 160)}"; runs today ${before.todayRunCount} -> ${after.todayRunCount}; row changed ${rowAfter !== rowBefore}; ${asking}, ${file}`,
    };
  });

  await step('W8.b a bot at its run cap says so on its row and refuses in words', async () => {
    const now = (await getBot())?.bot;
    const patched = await vera.request.patch(`${portal}/api/bots/${bot.id}`, { data: { maxRunsPerDay: Math.max(1, now.todayRunCount) } });
    assert.equal(patched.status(), 200, `PATCH maxRunsPerDay: ${patched.status()}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('bots-table').waitFor({ timeout: 40_000 });
    const chip = await row().getByText("at today's run cap").waitFor({ timeout: 15_000 }).then(() => true, () => false);
    await row().getByRole('button', { name: 'Run', exact: true }).click();
    await row().getByRole('button', { name: 'Run now' }).click();
    const refusal = page.getByText(/has used its \d+ runs? for today/).first();
    const said = await refusal.waitFor({ timeout: 15_000 }).then(() => refusal.innerText(), () => '');
    const file = await shot(page, 'W8b-run-cap-refused');
    return { ok: chip && said !== '', detail: `chip ${chip}; said "${said.slice(0, 110)}"; ${file}` };
  });

  await step('W8.c she edits the schedule and reads it back in words', async () => {
    await page.goto(`${portal}/admin/bots/${bot.id}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: 'Schedule' }).click({ timeout: 40_000 });
    const panel = page.getByTestId('bot-schedule');
    await panel.getByRole('button', { name: 'edit' }).click();
    await panel.getByLabel('Runs').click();
    await page.getByRole('option', { name: 'On a schedule' }).click();
    const cron = panel.getByLabel(/Schedule \(cron, UTC\)/);
    await cron.fill('30 6 * * 2,4');
    const preview = await panel.getByText('Reads as: Tuesdays and Thursdays at 06:30 UTC', { exact: false }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const editing = await shot(page, 'W8c-schedule-edit');
    await panel.getByRole('button', { name: 'Save schedule' }).click();
    const words = await panel.getByText('Tuesdays and Thursdays at 06:30 UTC', { exact: true }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const stored = (await getBot())?.bot?.cronExpr;
    const file = await shot(page, 'W8c-schedule-in-words');
    return { ok: preview && words && stored === '30 6 * * 2,4', detail: `preview ${preview}; reads in words ${words}; stored "${stored}"; ${editing}, ${file}` };
  });

  await step('W8.e1 she finds the bot by name in Work search and opens it', async () => {
    const { found, hit } = await searchBots();
    const shown = await hit.waitFor({ timeout: 20_000 }).then(() => true, () => false);
    const file = await shot(page, 'W8e-search-finds-the-bot');
    if (shown) await hit.click();
    const opened = shown && await page.waitForURL(new RegExp(`/admin/bots/${encodeURIComponent(bot.id)}$`), { timeout: 20_000 }).then(() => true, () => false);
    const named = opened && await page.getByText(bot.name).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
    return { ok: found && shown && opened && named, detail: `API finds it ${found}; row shown ${shown}; opened its page ${opened}; page names it ${named}; ${file}` };
  });

  await step('W8.d she deletes the bot in place; it leaves the list and its past runs stay', async () => {
    const runsBefore = (await json(await vera.request.get(`${portal}/api/bots/${bot.id}/runs`)))?.runs ?? [];
    const question = page.getByRole('group', { name: `Delete ${bot.name} and keep its past runs?` });
    const askDelete = async () => {
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await question.waitFor({ timeout: 10_000 });
    };
    // The run she started in W8.a is still running (no machine works the mock's queue), so the
    // first delete is refused in words; she cancels that run and deletes again.
    await askDelete();
    const asking = await shot(page, 'W8d-delete-confirm-in-place');
    await question.getByRole('button', { name: 'Delete bot' }).click();
    const refusal = page.getByText(/is still running\. Cancel it on Runs or let it finish/).first();
    const refused = await refusal.waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const refusedFile = await shot(page, 'W8d-delete-refused-while-running');
    for (const run of runsBefore.filter((r) => r.status === 'running')) {
      const cancelled = await vera.request.post(`${portal}/api/bots/runs/${run.id}/cancel`, { data: {} });
      assert.equal(cancelled.status(), 200, `cancel run ${run.id}: ${cancelled.status()}`);
    }
    await askDelete();
    await question.getByRole('button', { name: 'Delete bot' }).click();
    await page.waitForURL(/\/admin\/bots$/, { timeout: 20_000 });
    await page.getByTestId('bots-table').waitFor({ timeout: 40_000 });
    const gone = await page.getByRole('row').filter({ hasText: bot.name }).count() === 0;
    const listFile = await shot(page, 'W8d-list-without-bot');
    const runsAfter = (await json(await vera.request.get(`${portal}/api/bots/${bot.id}/runs`)))?.runs ?? [];
    // Its past run on Runs still names the bot that made it, marked deleted, and so does that run's page.
    const deletedName = `${bot.name} (deleted)`;
    await page.goto(`${portal}/iq/runs`, { waitUntil: 'domcontentloaded' });
    const named = await page.getByText(deletedName).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const runsFile = await shot(page, 'W8d-runs-still-name-the-bot');
    const ref = reported.get(bot.id);
    let runPage = false;
    let runFile = 'no run report for this bot';
    if (ref) {
      await page.goto(`${portal}/iq/runs/${encodeURIComponent(ref)}`, { waitUntil: 'domcontentloaded' });
      runPage = await page.getByText(deletedName).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
      runFile = await shot(page, 'W8d-run-page-names-the-bot');
    }
    return {
      ok: refused && gone && runsAfter.length === runsBefore.length && runsAfter.length > 0 && named && runPage,
      detail: `refused while running ${refused}; gone from list ${gone}; its runs ${runsBefore.length} -> ${runsAfter.length}; Runs names it "${deletedName}" ${named}; its run page ${runPage}; ${asking}, ${refusedFile}, ${listFile}, ${runsFile}, ${runFile}`,
    };
  });

  await step('W8.e2 once deleted, Work search no longer finds the bot', async () => {
    const { found, hit } = await searchBots();
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
    const shown = await hit.isVisible().catch(() => false);
    const file = await shot(page, 'W8e-search-after-delete');
    return { ok: !found && !shown, detail: `API finds it ${found}; row shown ${shown}; ${file}` };
  });

  // W-15: another bot, renamed and moved to another initiative in place on its page; the access log records it.
  await step('W8.g she renames a bot and moves it to another initiative in place, and the change is recorded', async () => {
    const other = roster.find((b) => b.id !== bot.id && b.manageable && b.orgProjectId);
    assert.ok(other, 'no second bot Vera may manage');
    const initiatives = (await json(await vera.request.get(`${portal}/api/graph/projects`))) ?? [];
    const to = initiatives.find((p) => p.id !== other.orgProjectId);
    assert.ok(to, 'no other initiative to move to');
    const newName = `${other.name} (moved)`;
    await page.goto(`${portal}/admin/bots/${other.id}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('bot-identity-edit').click({ timeout: 40_000 });
    const form = page.getByTestId('bot-identity-form');
    await form.getByLabel('Name').fill(newName);
    await form.getByLabel('Works for').selectOption(`org:${to.id}`).catch(async () => {
      await form.getByLabel('Works for').click();
      await page.getByRole('option', { name: `Initiative · ${to.name}` }).click();
    });
    const editing = await shot(page, 'W8g-rename-move-edit');
    await form.getByRole('button', { name: 'Save name and target' }).click();
    await form.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
    const header = await page.getByText(`Works for ${to.name}`).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const stored = (await json(await vera.request.get(`${portal}/api/bots/${other.id}`)))?.bot;
    const file = await shot(page, 'W8g-renamed-moved');
    const events = (await json(await vera.request.get(`${portal}/api/observability/authz?action=ManageBots`)))?.events ?? [];
    const recorded = Array.isArray(events) && events.some((e) => (e.reason ?? '').includes(`renamed "${other.name}" to "${newName}"`));
    return {
      ok: stored?.name === newName && stored?.orgProjectId === to.id && header && recorded,
      detail: `stored name "${stored?.name}" initiative ${stored?.orgProjectId === to.id}; header reads it ${header}; recorded ${recorded}; ${editing}, ${file}`,
    };
  });
  // S-7 (WB-28): "+ New bot" opens the wizard as a section of the page above the roster, not a modal.
  await step('W8.h New bot opens in the page, not in a dialog, and Cancel closes it', async () => {
    await page.goto(`${portal}/admin/bots`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('bots-table').waitFor({ timeout: 40_000 });
    await page.getByRole('button', { name: '+ New bot' }).first().click();
    const section = page.getByTestId('bot-create-section');
    await section.waitFor({ timeout: 10_000 });
    const heading = (await section.getByRole('heading').first().innerText()).trim();
    const dialogs = await page.locator('[role="dialog"], [aria-modal="true"]').count();
    const tableToo = await page.getByTestId('bots-table').isVisible();
    const file = await shot(page, 'W8h-new-bot-in-page');
    await section.getByRole('button', { name: 'Cancel' }).click();
    const closed = await section.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    return {
      ok: /^New bot — Step 1 of 5/.test(heading) && dialogs === 0 && tableToo && closed,
      detail: `heading "${heading}"; dialogs ${dialogs}; table visible ${tableToo}; closed on Cancel ${closed}; ${file}`,
    };
  });
  await page.close();
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`W8: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
