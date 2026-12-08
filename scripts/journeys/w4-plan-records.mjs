#!/usr/bin/env node
// Ledger W-4 (audit WP-6, WP-7, WP-8, WP-13): plan records can be managed after they are made.
//   W4.a  Vera (org leader) renames an initiative by clicking its title in the page header (type, Enter); the Details pane has no second name editor
//   W4.i  at 1440 and 1280 the header shows the whole title with its buttons on the same row, and the edit field stays inside the title cell
//   W4.b  she closes it with a reason, confirmed in place; the page and the list say it is closed, and new work is refused
//   W4.c  she reopens it; it goes back to the status it had
//   W4.m  Theo (member) sees none of those controls, and the server refuses each write
//   W4.d  Vera renames the active sprint in its header and completes it, confirmed in place; its unfinished items go to the backlog and the initiative's history says who
//   W4.e  she changes a planned sprint's dates in place and starts it; a second start is refused while one is active, and none starts on a closed initiative
//   W4.n  Theo sees no sprint controls, the sprint read says he may not, and the server refuses each sprint write
//   W4.f  Vera raises a decision on an initiative's Decisions tab (title, context, two options, a decider); it lists there
//   W4.g  she raises one from a work item's Brief; it is linked to that item
//   W4.h  she reopens a decided decision with a reason, confirmed in place; it waits again and its history says why
//   W4.o  Theo sees neither Raise nor Reopen, and the server refuses both
//   W4.t  the decided decision's header names who decided it (Vera), not its assigned decider, and no longer says what it needs (WP-13)
//   W4.p  the Designs page says designs are opened by agents and cannot be started here (WP-9)
//   W4.r  Vera (an Access approver) adds a contributor: Add contributor lists herself and her reports, says who files for anyone else, and opens the Access request with the initiative and the person chosen (WP-10)
//   W4.w  at 390x844 Runbooks lands on its first runbook at the full width under a back control; back shows the list at the full width, a chosen runbook fills the width again, and back shows the list; at 1440 the rail sits beside the record (S-8)
//   W4.s  Theo (no Access role) is told who can add a contributor; the server offers him nobody (WP-10)
//   W4.u  Vera cancels a mistaken item with a reason, asked in place; it leaves the sprint board and the
//         sprint's count drops; its page says who cancelled it and why; a cancel with no reason is refused;
//         Reopen puts it back (WP-21)
//   W4.v  at 1440x900 the raise-a-decision form's Raise it button is inside the viewport and nothing covers
//         it (elementFromPoint at its centre), on the Decisions tab and on a work item's Brief
//   W4.q  Vera comments on a design in its Discussion tab; the comment shows in the thread; Theo reads it with no composer (WP-9)
//
//   node scripts/journeys/w4-plan-records.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4445 JOURNEY_PORTAL_PORT=5445 node ../scripts/journeys/run-demo-moments.mjs --journey w4-plan-records
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5445';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4445';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w4-'));
fs.mkdirSync(out, { recursive: true });

const INITIATIVE = 'p-design-system-api';
const NEW_NAME = 'Design System API v2';
const REASON = 'Folded into the platform programme';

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
/** W4.v: is this button fully in the viewport, with nothing (the composer) drawn over its centre? */
async function unobscured(page, testId) {
  const button = page.getByTestId(testId);
  await button.scrollIntoViewIfNeeded();
  return button.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const inside = r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.width > 0;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const top = hit === el || el.contains(hit);
    const over = hit && !top ? (hit.getAttribute('data-testid') || hit.tagName.toLowerCase()) : null;
    return { ok: inside && top, detail: `${Math.round(r.top)}-${Math.round(r.bottom)} of ${window.innerHeight}${over ? `, covered by ${over}` : ''}` };
  });
}
const json = async (res) => { try { return await res.json(); } catch { return null; } };
const project = async (context) => json(await context.request.get(`${portal}/api/graph/projects/${INITIATIVE}`));
/** The initiative page with its Details pane open. */
async function details(context) {
  const page = await open(context, `/iq/projects/${INITIATIVE}`, (p) => p.getByTestId('initiative-details-trigger'));
  await page.getByTestId('initiative-details-trigger').click();
  await page.getByTestId('initiative-facts').waitFor({ timeout: 20_000 });
  return page;
}

/** The Sprints lens with one sprint open. */
async function sprintPage(context, id) {
  return open(context, `/iq/projects?lens=sprints&sprintWindow=any&sprint=${encodeURIComponent(id)}`, (p) => p.getByRole('tablist', { name: 'Sprint detail sections' }));
}
const sprintRow = async (context, id) => (await json(await context.request.get(`${portal}/api/sprints?scope=all&initiative=p-observability`)))?.sprints?.find((r) => r.id === id);
const newSprint = async (context, name, startsOn, endsOn) => (await json(await context.request.post(`${portal}/api/sprints`, { data: { initiativeId: 'p-observability', name, startsOn, endsOn } })))?.sprint;

try {
  const vera = await signIn('u-vera', 'org-leader');
  const theo = await signIn('u-theo', 'member');
  let statusBefore = null;

  await step('W4.a', async () => {
    statusBefore = (await project(vera))?.status;
    const page = await details(vera);
    // One place to rename: the page header's title (ui-components 2.554.0 onTitleChange), not the Details pane.
    const paneEditors = await page.getByTestId('initiative-name-edit').count();
    await page.getByRole('button', { name: /^Initiative name: .*Click to edit/ }).first().click();
    const box = page.getByRole('textbox', { name: 'Initiative name' });
    await box.fill(NEW_NAME);
    await box.press('Enter');
    await page.getByTestId('initiative-header').getByText(NEW_NAME).first().waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4a-renamed');
    await page.close();
    const p = await project(vera);
    const recorded = p?.history?.[0];
    return { ok: p?.name === NEW_NAME && recorded?.kind === 'edited' && paneEditors === 0, detail: `name "${p?.name}", ${paneEditors} Details-pane name editors, recorded ${recorded?.kind} "${recorded?.detail}" by ${recorded?.byName}; ${f}` };
  });

  // The editable title lays out like a read-only one (ui-components 2.554.1 InlineEditableText bare):
  // at 1440 and 1280 the whole title shows with the header's buttons on its row, and the edit field stays inside its cell.
  await step('W4.i', async () => {
    const page = await open(vera, `/iq/projects/${INITIATIVE}`, (p) => p.getByTestId('initiative-header'));
    const notes = [];
    let ok = true;
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(300);
      const header = page.getByTestId('initiative-header');
      const read = await header.evaluate((h) => {
        const title = h.querySelector('h1, h2');
        const actions = h.querySelector('[data-testid="initiative-header-actions"]');
        const t = title?.getBoundingClientRect(); const a = actions?.getBoundingClientRect();
        return { text: title?.textContent ?? '', clipped: title ? title.scrollWidth > title.clientWidth + 1 : true,
          sameRow: !!(t && a && Math.abs((t.top + t.height / 2) - (a.top + a.height / 2)) < 12), titleH: t?.height ?? 0 };
      });
      const f1 = await shot(page, `W4i-header-${width}`);
      await page.getByRole('button', { name: /^Initiative name: .*Click to edit/ }).first().click();
      const box = page.getByRole('textbox', { name: 'Initiative name' });
      await box.waitFor({ timeout: 10_000 });
      const edit = await header.evaluate((h) => {
        const input = h.querySelector('input, textarea');
        const cell = h.querySelector('h1, h2');
        const actions = h.querySelector('[data-testid="initiative-header-actions"]');
        const i = input?.getBoundingClientRect(); const c = cell?.getBoundingClientRect(); const a = actions?.getBoundingClientRect();
        const inside = !!(i && c && i.left >= c.left - 1 && i.right <= c.right + 1);
        const clearOfActions = !a || !i || i.right <= a.left + 1 || i.bottom <= a.top + 1 || i.top >= a.bottom - 1;
        return { inside, clearOfActions, headerScrolls: h.scrollWidth > h.clientWidth + 1 };
      });
      const f2 = await shot(page, `W4i-header-${width}-editing`);
      await box.press('Escape');
      const good = !read.clipped && read.sameRow && edit.inside && edit.clearOfActions && !edit.headerScrolls;
      ok = ok && good;
      notes.push(`${width}: "${read.text}" clipped=${read.clipped} sameRow=${read.sameRow} edit inside=${edit.inside} clearOfActions=${edit.clearOfActions} headerScrolls=${edit.headerScrolls} (${f1}, ${f2})`);
    }
    await page.close();
    return { ok, detail: notes.join('; ') };
  });

  // S-7 (WP-12): New epic and New sprint open as sections of the page, not dialogs. W-16: the forms are reached by
  // their quiet "fill in by hand" links (New epic in the menu now asks the agent).
  await step('W4.x', async () => {
    // The by-hand link sits under the work table, so on the Work tab; the initiative opens on its Overview.
    const page = await open(vera, `/iq/projects/${INITIATIVE}?tab=work`, (p) => p.getByTestId('work-new-epic-by-hand'));
    await page.getByTestId('work-new-epic-by-hand').click();
    const epic = page.getByTestId('initiative-new-work-section');
    await epic.waitFor({ timeout: 10_000 });
    const epicDialogs = await page.locator('[role="dialog"], [aria-modal="true"]').count();
    const f1 = await shot(page, 'W4x-new-epic-in-page');
    await epic.getByRole('button', { name: /^Cancel/ }).click();
    const epicClosed = await epic.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await page.close();
    const lens = await open(vera, '/iq/projects?lens=sprints', (p) => p.getByTestId('sprints-new-by-hand'));
    await lens.getByTestId('sprints-new-by-hand').click();
    const sprint = lens.getByTestId('new-sprint-section');
    await sprint.waitFor({ timeout: 10_000 });
    const sprintDialogs = await lens.locator('[role="dialog"], [aria-modal="true"]').count();
    const f2 = await shot(lens, 'W4x-new-sprint-in-page');
    await sprint.getByRole('button', { name: 'Cancel' }).click();
    const sprintClosed = await sprint.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await lens.close();
    return { ok: epicDialogs === 0 && epicClosed && sprintDialogs === 0 && sprintClosed,
      detail: `New epic: dialogs ${epicDialogs}, closed on Cancel ${epicClosed}; New sprint: dialogs ${sprintDialogs}, closed on Cancel ${sprintClosed}; ${f1}, ${f2}` };
  });

  // S-7 (WP-12): the "my envelope" stat opens its breakdown as a section under the stat line, not a drawer.
  // Only a caller who can dispatch has an envelope stat; anyone else has nothing to open, which is reported, not failed.
  await step('W4.y', async () => {
    const lens = await open(vera, '/iq/projects?lens=sprints', (p) => p.getByTestId('sprints-new-by-hand'));
    const tile = lens.getByRole('button', { name: /envelope/i }).first();
    if (!(await tile.count())) { await lens.close(); return { ok: true, detail: 'no openable envelope stat for this persona on the mock (nothing to open)' }; }
    await tile.click();
    const section = lens.getByTestId('envelope-section');
    const shown = await section.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const dialogs = await lens.locator('[role="dialog"], [aria-modal="true"]').count();
    const f = await shot(lens, 'W4y-envelope-in-page');
    await lens.getByRole('button', { name: 'Close', exact: true }).first().click();
    const closed = await section.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
    await lens.close();
    return { ok: shown && dialogs === 0 && closed, detail: `envelope section shown ${shown}, dialogs ${dialogs}, closed ${closed}; ${f}` };
  });

  await step('W4.b', async () => {
    const page = await details(vera);
    await page.getByTestId('initiative-close-open').click();
    await page.getByTestId('initiative-close-reason').fill(REASON);
    await page.getByTestId('initiative-close-form').getByRole('button', { name: 'Close initiative' }).click();
    await page.getByRole('button', { name: 'Close it' }).click();
    const notice = page.getByTestId('initiative-closed-notice');
    await notice.waitFor({ timeout: 20_000 });
    const text = (await notice.innerText()).replace(/\s+/g, ' ');
    const f1 = await shot(page, 'W4b-closed');
    const newEpicOffered = await page.getByText('New epic', { exact: true }).count();
    await page.close();
    const list = await open(vera, '/iq/projects', (p) => p.getByText('Closed', { exact: true }).first());
    const f2 = await shot(list, 'W4b-list-closed');
    await list.close();
    const refused = await vera.request.post(`${portal}/api/graph/work-items`, { data: { projectId: INITIATIVE, type: 'epic', title: 'After closing' } });
    const refusedBody = await json(refused);
    return { ok: text.includes(REASON) && /Vera/.test(text) && refused.status() === 409 && refusedBody?.code === 'INITIATIVE_CLOSED' && newEpicOffered === 0,
      detail: `notice "${text}"; new work ${refused.status()} ${refusedBody?.code}; New epic offered ${newEpicOffered}; ${f1}, ${f2}` };
  });

  await step('W4.c', async () => {
    const page = await details(vera);
    await page.getByTestId('initiative-reopen').click();
    await page.getByRole('button', { name: 'Reopen', exact: true }).click();
    await page.getByTestId('initiative-close-open').waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4c-reopened');
    await page.close();
    const p = await project(vera);
    return { ok: p?.status === statusBefore && p?.closure === null && p?.history?.[0]?.kind === 'reopened',
      detail: `status ${statusBefore} -> closed -> ${p?.status}; history ${p?.history?.map((h) => h.kind).join(', ')}; ${f}` };
  });

  await step('W4.u', async () => {
    const SPRINT = 'spr-obs-s3';
    const board = await json(await vera.request.get(`${portal}/api/graph/work?sprint=${SPRINT}&limit=200`));
    const items = Array.isArray(board) ? board : (board?.items ?? []);
    const victim = items.find((i) => i.status === 'open');
    if (!victim) return { ok: false, detail: `no open item in ${SPRINT} (${items.length} read)` };
    const before = await sprintRow(vera, SPRINT);
    const bare = await vera.request.patch(`${portal}/api/graph/work-items/${victim.id}`, { data: { status: 'cancelled' } });
    const bareBody = await json(bare);
    const page = await open(vera, `/iq/projects/p-observability?tab=work&item=${encodeURIComponent(victim.id)}`, (p) => p.getByTestId('work-item-detail'));
    const status = page.getByTestId('work-item-header').getByRole('combobox', { name: /status/i })
      .or(page.getByTestId('work-item-header').getByRole('button', { name: /^status/i })).first();
    if ((await status.evaluate((e) => e.tagName)) === 'SELECT') await status.selectOption('cancelled');
    else { await status.click(); await page.getByRole('option', { name: 'Cancelled' }).or(page.getByRole('menuitemradio', { name: 'Cancelled' })).first().click(); }
    await page.getByTestId('work-item-cancel-ask').waitFor({ timeout: 20_000 });
    await page.getByTestId('work-item-cancel-reason').fill('Opened by mistake: a duplicate of the collector rollout');
    const f1 = await shot(page, 'W4u-cancel-asking');
    await page.getByTestId('work-item-cancel-confirm').click();
    await page.getByRole('button', { name: 'Cancel it', exact: true }).click();
    await page.getByTestId('work-item-cancelled').waitFor({ timeout: 20_000 });
    const said = await page.getByTestId('work-item-cancelled').innerText();
    const f2 = await shot(page, 'W4u-cancelled');
    await page.close();
    const after = await sprintRow(vera, SPRINT);
    const sp = await sprintPage(vera, SPRINT);
    await sp.getByTestId('sprint-board-quick-cancelled').waitFor({ timeout: 20_000 });
    const onBoard = await sp.getByText(victim.title, { exact: true }).count();
    const f3 = await shot(sp, 'W4u-board-without');
    await sp.getByTestId('sprint-board-quick-cancelled').click();
    await sp.getByText(victim.title, { exact: true }).first().waitFor({ timeout: 20_000 });
    const f4 = await shot(sp, 'W4u-board-show-cancelled');
    await sp.close();
    const page2 = await open(vera, `/iq/projects/p-observability?tab=work&item=${encodeURIComponent(victim.id)}`, (p) => p.getByTestId('work-item-reopen'));
    await page2.getByTestId('work-item-reopen').click();
    await page2.getByTestId('work-item-cancelled').waitFor({ state: 'detached', timeout: 20_000 });
    await page2.close();
    const reread = await json(await vera.request.get(`${portal}/api/graph/work?sprint=${SPRINT}&limit=200`));
    const reopened = (Array.isArray(reread) ? reread : (reread?.items ?? [])).find((i) => i.id === victim.id);
    const restored = await sprintRow(vera, SPRINT);
    return {
      ok: bare.status() === 400 && /reason/i.test(bareBody?.error ?? '')
        && /Cancelled by .+ on /.test(said) && /Opened by mistake/.test(said) && /mistaken item is removed/.test(said)
        && after.itemCount === before.itemCount - 1 && onBoard === 0
        && reopened?.status === 'open' && /Opened by mistake/.test(reopened?.cancelReason ?? '') && restored.itemCount === before.itemCount,
      detail: `no reason ${bare.status()} "${bareBody?.error}"; page "${said.replace(/\s+/g, ' ').slice(0, 160)}"; count ${before.itemCount} -> ${after.itemCount} -> ${restored.itemCount}; on board ${onBoard}; reopened ${reopened?.status}, reason kept ${!!reopened?.cancelReason}; ${f1}, ${f2}, ${f3}, ${f4}`,
    };
  });

  await step('W4.m', async () => {
    const page = await details(theo);
    const controls = await page.getByTestId('initiative-name-edit').count() + await page.getByRole('button', { name: /^Initiative name: .*Click to edit/ }).count() + await page.getByTestId('initiative-close-open').count() + await page.getByTestId('initiative-reopen').count();
    const f = await shot(page, 'W4m-member-details');
    await page.close();
    const p = await project(theo);
    const statuses = [];
    for (const body of [{ name: 'Theo was here' }, { status: 'closed', reason: 'no' }, { status: 'open' }]) {
      statuses.push((await theo.request.patch(`${portal}/api/graph/projects/${INITIATIVE}`, { data: body })).status());
    }
    return { ok: controls === 0 && p?.manage?.edit === false && p?.manage?.close === false && statuses.every((s) => s === 403),
      detail: `controls ${controls}; manage ${JSON.stringify(p?.manage)}; writes ${statuses.join(', ')}; ${f}` };
  });
  await step('W4.d', async () => {
    const before = await sprintRow(vera, 'spr-obs-s3');
    const open = before.itemCount - before.doneItemCount;
    const page = await sprintPage(vera, 'spr-obs-s3');
    await page.getByTestId('sprint-name-edit').click();
    const box = page.getByRole('textbox', { name: 'Sprint name' });
    await box.fill('Sprint 11 — Span metrics');
    await box.press('Enter');
    await page.getByTestId('sprint-name-edit').getByText('Sprint 11 — Span metrics').waitFor({ timeout: 20_000 });
    await page.getByTestId('sprint-complete').click();
    const f1 = await shot(page, 'W4d-complete-asking');
    await page.getByRole('button', { name: 'Complete', exact: true }).click();
    await page.getByTestId('sprint-complete').waitFor({ state: 'detached', timeout: 20_000 });
    const f2 = await shot(page, 'W4d-completed');
    await page.close();
    const after = await sprintRow(vera, 'spr-obs-s3');
    const h = (await json(await vera.request.get(`${portal}/api/graph/projects/p-observability`)))?.history?.[0];
    return { ok: after?.status === 'done' && after?.name === 'Sprint 11 — Span metrics' && h?.kind === 'sprint_completed' && new RegExp(`${open} unfinished`).test(h?.detail ?? '') && after.itemCount === after.doneItemCount,
      detail: `status ${before.status} -> ${after?.status}; ${open} open before, ${after?.itemCount - after?.doneItemCount} left in it; recorded ${h?.kind} "${h?.detail}" by ${h?.byName}; ${f1}, ${f2}` };
  });

  await step('W4.e', async () => {
    const planned = await newSprint(vera, 'Sprint 12 — Trace sampling', '2026-12-07', '2026-12-18');
    const page = await sprintPage(vera, planned.id);
    // W-4 leftovers: a sprint created on the mock names its initiative, never its id.
    const named = (await page.getByText('Observability Platform').count()) > 0 && (await page.getByText('p-observability', { exact: true }).count()) === 0;
    await page.getByTestId('sprint-dates-edit').click();
    await page.getByTestId('sprint-ends-edit').fill('2026-12-21');
    await page.getByTestId('sprint-dates-save').click();
    await page.getByTestId('sprint-dates-edit').waitFor({ timeout: 20_000 });
    await page.getByTestId('sprint-start').click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByTestId('sprint-complete').waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4e-started');
    await page.close();
    const row = await sprintRow(vera, planned.id);
    const second = await newSprint(vera, 'Sprint 13', '2026-12-22', '2027-01-05');
    const refused = await vera.request.patch(`${portal}/api/sprints/${second.id}`, { data: { status: 'active' } });
    const refusedBody = await json(refused);
    await vera.request.patch(`${portal}/api/graph/projects/p-observability`, { data: { status: 'closed', reason: 'walk' } });
    await vera.request.patch(`${portal}/api/sprints/${planned.id}`, { data: { status: 'completed' } });
    const onClosed = await vera.request.patch(`${portal}/api/sprints/${second.id}`, { data: { status: 'active' } });
    const onClosedBody = await json(onClosed);
    await vera.request.patch(`${portal}/api/graph/projects/p-observability`, { data: { status: 'open' } });
    return { ok: named && row?.orgProjectName === 'Observability Platform' && row?.status === 'active' && row?.endsOn === '2026-12-21' && refused.status() === 409 && /already has an active sprint/.test(refusedBody?.error ?? '') && onClosed.status() === 409 && onClosedBody?.code === 'INITIATIVE_CLOSED',
      detail: `initiative "${row?.orgProjectName}" (named on the page: ${named}); status ${row?.status}, ends ${row?.endsOn}; second start ${refused.status()} "${refusedBody?.error}"; on a closed initiative ${onClosed.status()} ${onClosedBody?.code}; ${f}` };
  });

  await step('W4.n', async () => {
    const page = await open(theo, '/iq/projects?lens=sprints', (p) => p.locator('main').first());
    await page.waitForTimeout(1500);
    const controls = await page.getByTestId('sprint-manage').count() + await page.getByTestId('sprint-name-edit').count();
    const f = await shot(page, 'W4n-member-sprints');
    await page.close();
    const mine = (await json(await theo.request.get(`${portal}/api/sprints?scope=mine`)))?.sprints ?? [];
    const statuses = [];
    for (const body of [{ name: 'Theo was here' }, { status: 'completed' }, { startsOn: '2026-12-01', endsOn: '2026-12-02' }]) {
      statuses.push((await theo.request.patch(`${portal}/api/sprints/spr-auth-s2`, { data: body })).status());
    }
    return { ok: controls === 0 && mine.every((r) => r.manage?.edit === false) && statuses.every((s) => s === 403),
      detail: `controls ${controls}; ${mine.length} sprints read, manage.edit ${[...new Set(mine.map((r) => r.manage?.edit))].join('/') || 'none'}; writes ${statuses.join(', ')}; ${f}` };
  });
  const LLM = 'p-llm-platform';
  const decisionsOf = async (context) => (await json(await context.request.get(`${portal}/api/graph/projects/${LLM}/decisions`))) ?? [];
  const decisionRead = async (context, id) => json(await context.request.get(`${portal}/api/graph/decisions/${id}`));
  let decidedId = null;
  let unobscuredF = null;
  let unobscuredG = null;
  let shotV = null;

  await step('W4.f', async () => {
    const page = await open(vera, `/iq/projects/${LLM}?tab=decisions`, (p) => p.getByTestId('raise-decision-open'));
    await page.getByTestId('raise-decision-open').click();
    await page.getByTestId('raise-decision-title').fill('Which judge model scores the canary');
    await page.getByTestId('raise-decision-context').fill('The rubric is ready; the judge is not chosen.');
    await page.getByTestId('raise-decision-option-1').fill('Keep the current judge');
    await page.getByTestId('raise-decision-option-2').fill('Switch to the larger judge');
    const picker = page.getByTestId('raise-decision-decider');
    if ((await picker.evaluate((e) => e.tagName)) === 'SELECT') await picker.selectOption({ label: 'Caleb Turner' });
    else { await picker.click(); await page.getByRole('option', { name: 'Caleb Turner' }).first().click(); }
    await page.setViewportSize({ width: 1440, height: 900 });
    unobscuredF = await unobscured(page, 'raise-decision-submit');
    const f1 = await shot(page, 'W4f-raise-form');
    await page.getByTestId('raise-decision-submit').click();
    await page.getByTestId('raise-decision-open').waitFor({ timeout: 20_000 });
    await page.getByText('Which judge model scores the canary').first().waitFor({ timeout: 20_000 });
    const f2 = await shot(page, 'W4f-raised');
    await page.close();
    const row = (await decisionsOf(vera)).find((d) => d.topic === 'Which judge model scores the canary');
    const d = row ? await decisionRead(vera, row.id) : null;
    const decider = d?.participants?.find((p) => p.role === 'decider')?.name;
    return { ok: !!d && d.status === 'open' && d.options?.length === 2 && decider === 'Caleb Turner' && /rubric is ready/.test(d.summary ?? ''),
      detail: `listed ${!!row}; status ${d?.status}; options ${d?.options?.map((o) => o.label).join(' | ')}; decider ${decider}; ${f1}, ${f2}` };
  });

  await step('W4.g', async () => {
    const page = await open(vera, `/iq/projects/${LLM}?tab=work&item=wi-llm-e1-s2`, (p) => p.getByTestId('item-raise-decision-open'));
    await page.getByTestId('item-raise-decision-open').click();
    await page.getByTestId('item-raise-decision-title').fill('Do we gate the rubric on human review');
    unobscuredG = await unobscured(page, 'item-raise-decision-submit');
    shotV = await shot(page, 'W4v-item-raise-form');
    await page.getByTestId('item-raise-decision-submit').click();
    await page.getByTestId('item-raise-decision-open').waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4g-raised-from-item');
    await page.close();
    const row = (await decisionsOf(vera)).find((d) => d.topic === 'Do we gate the rubric on human review');
    return { ok: row?.workItemId === 'wi-llm-e1-s2', detail: `linked to ${row?.workItemId}; ${f}` };
  });

  await step('W4.v', async () => ({
    ok: !!unobscuredF?.ok && !!unobscuredG?.ok,
    detail: `Decisions tab: ${unobscuredF?.detail ?? 'not reached'}; work item Brief: ${unobscuredG?.detail ?? 'not reached'}; ${shotV}`,
  }));

  await step('W4.h', async () => {
    const created = await json(await vera.request.post(`${portal}/api/graph/decisions`, { data: { initiativeId: LLM, statement: 'Ship the canary on Fridays', state: 'resolved', source: 'manual' } }));
    decidedId = created?.id;
    const page = await open(vera, `/iq/decisions/${decidedId}`, (p) => p.getByTestId('decision-reopen-open'));
    await page.getByTestId('decision-reopen-open').click();
    await page.getByTestId('decision-reopen-reason').fill('Fridays clash with the release freeze');
    await page.getByTestId('decision-reopen-form').getByRole('button', { name: 'Reopen decision' }).click();
    await page.getByRole('button', { name: 'Reopen it' }).click();
    await page.getByTestId('decision-history').getByText('Reopened').waitFor({ timeout: 20_000 });
    const f = await shot(page, 'W4h-reopened');
    await page.close();
    const d = await decisionRead(vera, decidedId);
    const e = d?.history?.find((h) => h.kind === 'reopened');
    return { ok: d?.status === 'open' && e?.rationale === 'Fridays clash with the release freeze',
      detail: `status ${d?.status}; recorded ${e?.kind} by ${e?.by?.name}: "${e?.rationale}"; ${f}` };
  });

  await step('W4.o', async () => {
    await vera.request.post(`${portal}/api/graph/decisions/${decidedId}/decide`, { data: { outcome: 'resolved', rationale: 'Thursdays then' } });
    const tab = await open(theo, `/iq/projects/${LLM}?tab=decisions`, (p) => p.getByText('Ship the canary on Fridays').first());
    const raise = await tab.getByTestId('raise-decision-open').count();
    const f1 = await shot(tab, 'W4o-member-decisions');
    await tab.close();
    const rec = await open(theo, `/iq/decisions/${decidedId}`, (p) => p.getByTestId('decision-history'));
    const reopen = await rec.getByTestId('decision-reopen-open').count();
    const f2 = await shot(rec, 'W4o-member-decision');
    await rec.close();
    const raised = await theo.request.post(`${portal}/api/graph/decisions`, { data: { initiativeId: LLM, statement: 'Theo was here', state: 'waiting', source: 'manual' } });
    const reopened = await theo.request.post(`${portal}/api/graph/decisions/${decidedId}/reopen`, { data: { reason: 'no' } });
    return { ok: raise === 0 && reopen === 0 && raised.status() === 403 && reopened.status() === 403,
      detail: `Raise ${raise}, Reopen ${reopen}; raise ${raised.status()}, reopen ${reopened.status()}; ${f1}, ${f2}` };
  });

  await step('W4.t', async () => {
    const page = await open(vera, `/iq/decisions/${decidedId}`, (p) => p.getByTestId('decision-header-facts'));
    const facts = await page.getByTestId('decision-header-facts').innerText();
    const f = await shot(page, 'W4t-decided-header');
    await page.close();
    const d = await decisionRead(vera, decidedId);
    return { ok: /Decided by\s*Vera Green/.test(facts) && !/Needs/.test(facts) && d?.decidedBy?.name === 'Vera Green',
      detail: `header "${facts.replace(/\s+/g, ' ')}"; server decidedBy ${d?.decidedBy?.name}; ${f}` };
  });

  await step('W4.p', async () => {
    const page = await open(vera, '/iq/designs', (p) => p.getByTestId('designs-origin'));
    const said = await page.getByTestId('designs-origin').innerText();
    const f = await shot(page, 'W4p-designs-origin');
    const create = await page.getByRole('button', { name: /new design|start a design/i }).count();
    await page.close();
    return { ok: create === 0 && /cannot be started here/.test(said), detail: `"${said.slice(0, 60)}…", create controls ${create}; ${f}` };
  });

  await step('W4.q', async () => {
    const DESIGN = 'des-auth-rotation';
    const COMMENT = 'Rotation every 90 days clashes with the audit window';
    const page = await open(vera, `/iq/designs/${DESIGN}`, (p) => p.getByTestId('design-thread-discussion'));
    const pane = page.getByTestId('design-thread-discussion');
    const box = pane.getByRole('textbox').first();
    await box.waitFor({ timeout: 20_000 });
    await box.click();
    await box.fill(COMMENT);
    await box.press('Enter');
    await pane.getByText(COMMENT).first().waitFor({ timeout: 20_000 });
    const f1 = await shot(page, 'W4q-design-comment');
    await page.close();
    const member = await open(theo, `/iq/designs/${DESIGN}`, (p) => p.getByTestId('design-thread-discussion'));
    const mpane = member.getByTestId('design-thread-discussion');
    await mpane.getByText(COMMENT).first().waitFor({ timeout: 20_000 });
    const readOnly = await mpane.getByText(/cannot comment on designs|can read this discussion/i).count();
    const f2 = await shot(member, 'W4q-member-design-comment');
    await member.close();
    return { ok: readOnly > 0, detail: `comment posted and read by Theo; read-only notice ${readOnly}; ${f1}, ${f2}` };
  });

  await step('W4.r', async () => {
    const AUTH = 'p-observability';
    const offer = await json(await vera.request.get(`${portal}/api/graph/projects/${AUTH}/add-contributor`));
    if (!offer?.people?.length) return { ok: false, detail: `server offers nobody: ${JSON.stringify(offer)}` };
    const page = await open(vera, `/iq/projects/${AUTH}?tab=contributors`, (p) => p.getByTestId('add-contributor-open'));
    await page.getByTestId('add-contributor-open').click();
    const picker = page.getByTestId('add-contributor-person');
    await picker.waitFor({ timeout: 20_000 });
    const note = await page.getByTestId('add-contributor-note').innerText();
    await picker.click();
    const options = page.getByRole('option');
    await options.first().waitFor({ timeout: 10_000 });
    const names = await options.allInnerTexts();
    const pick = names.find((n) => !/Vera Green/.test(n)) ?? names[0];
    await page.getByRole('option', { name: pick }).click();
    const f1 = await shot(page, 'W4r-add-contributor');
    await page.getByTestId('add-contributor-request').click();
    await page.waitForURL(/\/access\/requests\/new\?/, { timeout: 40_000 });
    const url = new URL(page.url());
    await page.getByText('Member of Observability Platform').first().waitFor({ timeout: 40_000 });
    await page.getByText(pick.trim()).first().waitFor({ timeout: 20_000 });
    const f2 = await shot(page, 'W4r-access-request-prefilled');
    await page.close();
    await vera.request.post(`${portal}/api/session/tenant`, { data: { tenant: 'orgiq' } });
    await vera.request.post(`${portal}/api/session/role`, { data: { role: 'org-leader' } });
    return { ok: url.searchParams.get('item') === `initiative:${AUTH}` && !!url.searchParams.get('for') && /manager or an access admin/.test(note),
      detail: `offered ${names.length} (${names.join(', ')}); chose ${pick}; opened ${url.pathname}${url.search}; note "${note.slice(0, 50)}…"; ${f1}, ${f2}` };
  });

  await step('W4.s', async () => {
    const page = await open(theo, '/iq/projects/p-auth-migration?tab=contributors', (p) => p.getByTestId('add-contributor-open'));
    await page.getByTestId('add-contributor-open').click();
    const note = page.getByTestId('add-contributor-note');
    await note.waitFor({ timeout: 20_000 });
    const said = await note.innerText();
    const pickers = await page.getByTestId('add-contributor-person').count();
    const f = await shot(page, 'W4s-member-add-contributor');
    await page.close();
    const read = await json(await theo.request.get(`${portal}/api/graph/projects/p-auth-migration/add-contributor`));
    return { ok: pickers === 0 && read?.scope === 'none' && read?.people?.length === 0 && /access admin/.test(said),
      detail: `"${said}"; picker ${pickers}; server scope ${read?.scope}; ${f}` };
  });

  // S-8 (ui-components 2.555.0): at phone width a list-rail page shows its list at the full width, a chosen
  // record at the full width under a back control, and the back control shows the list again.
  await step('W4.w', async () => {
    const page = await open(vera, '/iq/runbooks', (p) => p.locator('[data-list-rail] [data-narrow]').first());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const frame = page.locator('[data-list-rail] [data-narrow]').first();
    const measure = () => frame.evaluate((f) => {
      const rail = f.querySelector('nav[data-testid$="-rail"]')?.getBoundingClientRect();
      const pane = f.querySelector('[data-testid$="-pane"]')?.getBoundingClientRect();
      const back = f.querySelector('[data-testid$="-narrow-back"]')?.getBoundingClientRect();
      return { showing: f.getAttribute('data-narrow'), railW: Math.round(rail?.width ?? 0), paneW: Math.round(pane?.width ?? 0), back: !!back && back.width > 0,
        sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    // The library opens its first runbook, so the page lands on a record: back shows the list.
    const landed = await measure();
    if (landed.showing === 'record') await page.locator('[data-list-rail] [data-testid$="-narrow-back"]').first().click();
    await page.waitForTimeout(400);
    const list = await measure();
    const f1 = await shot(page, 'W4w-phone-list');
    await page.locator('[data-list-rail] li[data-row-id] [data-ui-row-main]').nth(1).click();
    await page.waitForFunction(() => document.querySelector('[data-list-rail] [data-narrow]')?.getAttribute('data-narrow') === 'record', null, { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    const record = await measure();
    const f2 = await shot(page, 'W4w-phone-record');
    await page.locator('[data-list-rail] [data-testid$="-narrow-back"]').first().click();
    await page.waitForTimeout(400);
    const back = await measure();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
    const wide = await measure();
    const f3 = await shot(page, 'W4w-desktop');
    await page.close();
    const ok = list.showing === 'list' && list.railW >= 370 && !list.sideways
      && record.showing === 'record' && record.paneW >= 370 && record.railW === 0 && record.back && !record.sideways
      && back.showing === 'list' && back.railW >= 370 && wide.railW > 0 && wide.railW < 400 && wide.paneW > 600;
    return { ok, detail: `landed ${landed.showing}; list ${JSON.stringify(list)}; record ${JSON.stringify(record)}; back ${JSON.stringify(back)}; 1440 ${JSON.stringify(wide)}; ${f1}, ${f2}, ${f3}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`W4: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
