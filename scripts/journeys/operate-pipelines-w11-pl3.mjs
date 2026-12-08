#!/usr/bin/env node
// Ledger W-11 (audit WB-7, WB-12 to WB-15, WB-48, WB-52, WB-53) and PL-3 (SW-15, SW-23, PA-11, PA-15, PA-28, PA-29).
//   W11.a each Operate page, as the org leader: what it says is deployed, and whether it carries the Demo data mark
//         (never "Live" over fixtures); Prompts, Overview and Architecture name the same fleet
//   W11.b Sessions and Memory each say what they count
//   W11.c Compare with two people from the top of the leaderboard draws their radar
//   W11.d the Automate rail names Graph updates and Code review apart; Observability's list is "Invocations"
//   PL3.a each Pipelines list page at 1440 and 1280: no column clipped (every header cell inside the table's box)
//   PL3.b the work graph opens a run
//   PL3.c no Communication entry in the Pipelines rail, and its old address does not land on a dead end
//   PL3.d a run-report deck (built by the walk) names its run; PL3.e Queues puts the table first; PL3.f the Observability rail keeps help on the title row
//   Ledger PL-1: Pipelines shows only the tenants the viewer holds a grant in. PL3.a, b, d and e walk as Noor Haddad
//   (Pipelines operator + Work member), since the pure Pipelines cast now sees no runs.
//   PL1.a a Pipelines-only operator (Kofi) sees the line naming no workspace and the empty state that says why
//   PL1.b Noor sees Work's runs and no Assessment run, and the line names Work
//   PL1.c the seeded question that names Sienna Garcia reads "Waiting on Sienna Garcia" to Noor, with no Approve;
//         the platform operator, who stands in for any decider, gets Approve (Sienna holds no Pipelines role, so she
//         answers it from Work's Lab card)
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4438 JOURNEY_PORTAL_PORT=5438 node ../scripts/journeys/run-demo-moments.mjs --journey operate-pipelines-w11-pl3
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5438';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4438';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w11-'));
fs.mkdirSync(out, { recursive: true });
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => {
  if (only && !name.startsWith(only)) return;
  try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); }
};

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, tenant, role, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const moved = await context.request.post(`${portal}/api/session/tenant`, { data: { tenant } });
  assert.equal(moved.status(), 200, `${userId} in ${tenant}: ${moved.status()}`);
  if (role) {
    const switched = await context.request.post(`${portal}/api/session/role`, { data: { role } });
    assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  }
  return context;
}
const shot = async (page, name) => { await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false }); return `${name}.png`; };
const settle = (page) => page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
async function open(ctx, url) {
  const page = await ctx.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  await page.locator('main').first().waitFor({ timeout: 40_000 });
  await settle(page);
  return page;
}
const mainText = (page) => page.locator('main').first().innerText().catch(() => '');
const demoMarked = (page) => page.getByTestId('demo-data-mark').first().isVisible().catch(() => false);
const grab = (text, re) => (text.match(re)?.[0] ?? '').replace(/\s+/g, ' ').trim();

// ── W-11 ────────────────────────────────────────────────────────────────────
if (!only || only.startsWith('W11')) {
  const vera = await signIn('u-vera', 'orgiq', 'org-leader');
  const fleet = await (await vera.request.get(`${portal}/api/agents`)).json();
  const deployed = fleet.agents.length;
  const healthy = fleet.agents.filter((a) => a.status === 'healthy').length;

  await step('W11.a Overview: the fleet count, marked as demo data, never "Live from AgentCore"', async () => {
    const page = await open(vera, '/admin/observability/summary');
    await page.getByText('Deployed agents').first().waitFor({ timeout: 20_000 });
    const text = await mainText(page);
    const mark = await demoMarked(page);
    const says = grab(text, /Deployed agents\s+\d+\s+\d+ healthy[^\n]*/i);
    const ok = mark && says.toLowerCase().startsWith(`deployed agents ${deployed} ${healthy} healthy`) && !/Live from AgentCore/.test(text);
    return { ok, detail: `api=${deployed}/${healthy} says="${says}" demo=${mark} ${await shot(page, 'w11-overview')}` };
  });

  await step('W11.a Architecture: Healthy is the same count, marked as demo data', async () => {
    const page = await open(vera, '/iq/agents');
    await page.getByText('Healthy').first().waitFor({ timeout: 20_000 });
    const bar = await page.getByRole('group', { name: 'Fleet summary' }).first().innerText().catch(async () => (await mainText(page)).slice(0, 300));
    const mark = await demoMarked(page);
    const ok = mark && bar.replace(/\s+/g, ' ').includes(`${healthy}/${deployed}`) && !/Online/.test(bar);
    return { ok, detail: `bar="${bar.replace(/\s+/g, ' ').slice(0, 80)}" demo=${mark} ${await shot(page, 'w11-architecture')}` };
  });

  await step('W11.a Prompts: the same fleet, then the subset that reads the library', async () => {
    const page = await open(vera, '/iq/prompt-ops');
    await page.getByText('Deployed agents').first().waitFor({ timeout: 20_000 });
    const text = await mainText(page);
    const says = grab(text, /Deployed agents[\s\S]{0,160}?read this library/);
    const mark = await demoMarked(page);
    const ok = mark && new RegExp(`${deployed}\\s+deployed\\W+${healthy}\\s+healthy\\W+[1-9]\\d*\\s+read this library`).test(says) && !/no runtimes deployed/.test(text);
    return { ok, detail: `says="${says}" demo=${mark} ${await shot(page, 'w11-prompts')}` };
  });

  const OBS = ['oncall', 'invocations', 'cost', 'quality', 'drift', 'guardrail-rules', 'approvals', 'authz', 'invocations/search', 'tools',
    'sessions', 'capability-events', 'memory', 'harness', 'calibration', 'model-compare', 'traffic', 'agents'];
  await step('W11.a every Observability page carries the Demo data mark (the Access log, which records real requests, does not) and none says "Live ·"', async () => {
    const rows = [];
    for (const p of OBS) {
      const page = await open(vera, `/admin/observability/${p}`);
      await page.waitForTimeout(400);
      const mark = await demoMarked(page);
      const live = /\bLive ·/.test(await mainText(page));
      rows.push({ p, mark, live, ok: (p === 'authz' ? !mark : mark) && !live });
      if (p === 'invocations' || p === 'oncall') await shot(page, `w11-obs-${p}`);
      await page.close();
    }
    const bad = rows.filter((r) => !r.ok);
    return { ok: bad.length === 0, detail: `${rows.length - bad.length}/${rows.length} right${bad.length ? `; wrong: ${bad.map((r) => `${r.p}(mark=${r.mark},live=${r.live})`).join(' ')}` : ''}` };
  });

  await step('W11.a On-Call: no alarm fires by itself on an idle mock (WB-53)', async () => {
    const page = await open(vera, '/admin/observability/oncall');
    const text = await mainText(page);
    return { ok: !/Oldest pending approval \d+m old/.test(text), detail: grab(text, /(All signals[^\n]*|Oldest pending approval[^\n]*)/) || 'no alarm line' };
  });

  await step('W11.b Sessions and Memory each say what they count', async () => {
    const s = await open(vera, '/admin/observability/sessions');
    const st = await mainText(s);
    const m = await open(vera, '/admin/observability/memory');
    await m.getByText(/memory events? \(agents reading and writing memory\)/).first().waitFor({ timeout: 20_000 });
    const mt = await mainText(m);
    const ok = /Your conversations with agents/.test(st) && /agents reading and writing memory/.test(mt) && /chat transcripts are under Sessions/.test(mt);
    return { ok, detail: `sessions="${grab(st, /Your conversations[^\n]*/)}" memory="${grab(mt, /\d+ memory events?[^\n]*/)}" ${await shot(s, 'w11-sessions')} ${await shot(m, 'w11-memory')}` };
  });

  await step('W11.c Compare with two people from the top of the leaderboard draws their radar', async () => {
    const board = await (await vera.request.get(`${portal}/api/scores/leaderboard?limit=2`)).json();
    const ids = (board.entries ?? board).slice(0, 2).map((e) => e.personId);
    const page = await open(vera, `/iq/scores/compare?ids=${ids.join(',')}`);
    await page.waitForTimeout(1500);
    const text = await mainText(page);
    const svg = await page.locator('main svg').count();
    const ok = ids.length === 2 && !/No radar data|has a score yet/.test(text) && svg > 0;
    return { ok, detail: `ids=${ids.join(',')} svgs=${svg} empty=${/No radar data|has a score yet/.test(text)} ${await shot(page, 'w11-compare')}` };
  });

  await step('W11.d names: Automate rail says Graph updates and Code review; Observability says Invocations', async () => {
    const page = await open(vera, '/iq/work');
    const nav = await page.locator('nav').allInnerTexts().then((a) => a.join('\n'));
    const obs = await open(vera, '/admin/observability/invocations');
    const heading = await obs.getByRole('heading').allInnerTexts().then((a) => a.join(' | '));
    const ok = /Graph updates/.test(nav) && /Code review/.test(nav) && !/^Changes$/m.test(nav) && /Invocations/.test(heading);
    return { ok, detail: `rail has Graph updates=${/Graph updates/.test(nav)} Code review=${/Code review/.test(nav)} headings="${heading.slice(0, 80)}" ${await shot(page, 'w11-automate-rail')}` };
  });
  await vera.close();
}

// ── PL-3 ────────────────────────────────────────────────────────────────────
const LISTS = ['definitions', 'workflows', 'queues', 'runs', 'approvals', 'artifacts', 'decks', 'agents', 'bots', 'commands', 'logging'];
/** Every table in main: wider than its box (a horizontal scroll), or a header cell cut short or past the right edge. */
const clipped = (page) => page.evaluate(() => {
  const main = document.querySelector('main');
  const right = main.getBoundingClientRect().right;
  const out = [];
  for (const table of main.querySelectorAll('table')) {
    if (!table.offsetParent) continue;
    let box = table.parentElement;
    while (box && box !== main && box.scrollWidth <= box.clientWidth + 1) box = box.parentElement;
    if (box && box !== main) out.push(`scrolls ${box.scrollWidth}>${box.clientWidth}`);
    for (const th of table.querySelectorAll('thead th')) {
      const r = th.getBoundingClientRect();
      const label = th.innerText.trim();
      if (r.right > right + 1) out.push(`"${label}" past the edge`);
      else if (label && th.scrollWidth > th.clientWidth + 1) out.push(`"${label}" cut`);
    }
  }
  return out;
});
const RAW = /\b(agent-run:|job:job-|runbook:|agent:orgiq|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|\d+ events at)\b|(^|\s)(\*|\d+)\s+(\*|\d+)\s+\*\s+\*\s+(\*|\d)(\s|$)/m;

if (!only || only.startsWith('PL3')) {
  for (const width of [1440, 1280]) {
    await step(`PL3.a Pipelines list pages at ${width}: no column clipped, no raw ids or cron strings`, async () => {
      const noor = await signIn('u-noor', 'pipelines', null, width);
      const rows = [];
      for (const p of LISTS) {
        const page = await open(noor, `/pipelines/${p}`);
        await page.locator('main table, main [role="table"]').first().waitFor({ timeout: 8_000 }).catch(() => undefined);
        await page.waitForTimeout(300);
        const cut = await clipped(page);
        const raw = (await mainText(page)).match(RAW)?.[0]?.trim();
        rows.push({ p, cut, raw });
        if (cut.length || raw || p === 'runs' || p === 'definitions') await shot(page, `pl3-${width}-${p}`);
        await page.close();
      }
      await noor.close();
      const bad = rows.filter((r) => r.cut.length || r.raw);
      return { ok: bad.length === 0, detail: `${rows.length - bad.length}/${rows.length} clean${bad.length ? `; ${bad.map((r) => `${r.p}: ${[...r.cut, r.raw ? `raw "${r.raw}"` : ''].filter(Boolean).join(', ')}`).join(' | ')}` : ''}` };
    });
  }

  await step('PL3.b the work graph opens a run', async () => {
    const noor = await signIn('u-noor', 'pipelines', null);
    const page = await open(noor, '/pipelines/activity');
    // A run card, once chosen, offers View run in its pane (the activity canvas draws cards as [data-work-node]).
    const cardSel = '[data-work-node^="prun:"], [data-testid^="work-node-prun:"]';
    await page.locator('[data-work-node], [data-testid^="work-node-"]').first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    const ids = await page.locator('[data-work-node]').evaluateAll((els) => els.map((e) => e.getAttribute('data-work-node')));
    const card = page.locator(cardSel).first();
    if (!(await card.count())) { const d = `no run card; cards=[${ids.slice(0, 8).join(' ')}] ${await shot(page, 'pl3-graph')}`; await noor.close(); return { ok: false, detail: d }; }
    const cards = ids.length;
    await card.click();
    await page.getByTestId('activity-inspector').getByRole('button', { name: 'View run' }).waitFor({ timeout: 10_000 });
    await shot(page, 'pl3-graph-selected');
    await page.getByTestId('activity-inspector').getByRole('button', { name: 'View run' }).click();
    await page.waitForURL(/\/pipelines\/runs\/[^/]+/, { timeout: 20_000 });
    await settle(page);
    // S-13: the run opens in the one record frame, the runs list as its flush rail with the open run marked.
    const frame = page.getByTestId('pipeline-run-frame');
    await frame.waitFor({ timeout: 15_000 }).catch(() => undefined);
    await page.getByTestId('pipeline-run').waitFor({ timeout: 15_000 }).catch(() => undefined);
    const framed = await frame.count() > 0;
    const current = framed ? await frame.locator('[aria-current="true"], [aria-current="page"]').count() : 0;
    const detail = `cards=${cards} landed=${new URL(page.url()).pathname} framed=${framed} currentRow=${current} ${await shot(page, 'pl3-graph-run')}`;
    await noor.close();
    return { ok: framed && current > 0, detail };
  });

  await step('PL3.c no Communication in the Pipelines rail or palette, and its old address lands on Runs', async () => {
    const kofi = await signIn('u-kofi', 'pipelines', null);
    const page = await open(kofi, '/pipelines/runs');
    const rail = await page.locator('nav').allInnerTexts().then((a) => a.join('\n'));
    const old = await open(kofi, '/pipelines/communication/channels');
    await old.waitForURL(/\/pipelines\/runs/, { timeout: 20_000 }).catch(() => undefined);
    const text = await mainText(old);
    const ok = !/Communication/.test(rail) && /\/pipelines\/runs/.test(old.url()) && !/Ask an admin for Social access/.test(text);
    const detail = `rail has Communication=${/Communication/.test(rail)} old address→${new URL(old.url()).pathname} ${await shot(old, 'pl3-old-communication')}`;
    await kofi.close();
    return { ok, detail };
  });

  await step('PL3.d a run-report deck prints names, not raw ids', async () => {
    const noor = await signIn('u-noor', 'pipelines', null);
    // The mock starts with no deck: build one from an agent run first.
    const runsBody = await (await noor.request.get(`${portal}/api/pipelines/runs`)).json();
    const runs = runsBody.runs ?? runsBody.items ?? runsBody;
    const run = runs.find((r) => String(r.definitionId ?? '').startsWith('agent:')) ?? runs[0];
    const built = await noor.request.post(`${portal}/api/pipelines/runs/${encodeURIComponent(run.id)}/decks`, { data: {} });
    if (built.status() !== 201) { await noor.close(); return { ok: false, detail: `building a deck for ${run.id} answered ${built.status()}` }; }
    const { deckId } = await built.json();
    const page = await open(noor, '/pipelines/decks');
    await page.getByTestId('pipelines-run-reports-table').waitFor({ timeout: 10_000 }).catch(() => undefined);
    const listText = await mainText(page);
    const deck = await open(noor, `/pipelines/decks/${encodeURIComponent(deckId)}`);
    await deck.waitForTimeout(2500);
    const deckText = await deck.locator('body').innerText();
    const raw = (listText + '\n' + deckText).match(/agent-run:[0-9a-f-]+|job:job-[0-9a-f]+|Definition: agent:|agent:orgiq-[a-z-]+|\b20\d\d-\d\d-\d\d\b/)?.[0];
    const named = listText.includes(run.context?.title ?? '§');
    const detail = `run="${run.context?.title}" listNamesRun=${named} raw=${raw ?? 'none'} ${await shot(page, 'pl3-decks')} ${await shot(deck, 'pl3-deck')}`;
    await noor.close();
    return { ok: !raw && named, detail };
  });

  await step('PL3.e Queues: the table comes first, the in-process warning and counts below it', async () => {
    const noor = await signIn('u-noor', 'pipelines', null);
    const page = await open(noor, '/pipelines/queues');
    await page.getByTestId('pipeline-queues-table').waitFor({ timeout: 10_000 });
    const tableTop = (await page.getByTestId('pipeline-queues-table').boundingBox())?.y ?? Infinity;
    const banner = page.getByText('These queues run inside the app process');
    const bannerTop = (await banner.count()) ? (await banner.first().boundingBox())?.y ?? -1 : Infinity;
    const detail = `table y=${Math.round(tableTop)} banner y=${Math.round(bannerTop)} ${await shot(page, 'pl3-queues')}`;
    await noor.close();
    return { ok: tableTop < bannerTop, detail };
  });

  await step('PL3.f Observability rail: the help button stays on the title row beside the demo-data mark', async () => {
    const vera = await signIn('u-vera', 'orgiq', 'org-leader');
    const page = await open(vera, '/admin/observability/summary');
    const help = page.getByRole('button', { name: 'What are these tabs?' }).first();
    await help.waitFor({ timeout: 10_000 });
    // The rail's title row is the top row of the section rail; the mark, when shown, sits on its own line under it.
    const h = await help.boundingBox();
    const m = await page.getByTestId('demo-data-mark').first().boundingBox();
    const mark = await demoMarked(page);
    const sameRow = !!h && !!m && h.y + h.height <= m.y + 1 && h.y < 100;
    const detail = `help y=${Math.round(h?.y ?? -1)} mark y=${Math.round(m?.y ?? -1)} mark=${mark} ${await shot(page, 'pl3-observability-rail')}`;
    await vera.close();
    return { ok: sameRow && mark, detail };
  });
}


if (!only || only.startsWith('PL1')) {
  await step('PL1.a a Pipelines-only operator: the line names no workspace and the empty state says why', async () => {
    const kofi = await signIn('u-kofi', 'pipelines', null);
    const body = await (await kofi.request.get(`${portal}/api/pipelines/runs?limit=200`)).json();
    const page = await open(kofi, '/pipelines/runs');
    const empty = page.getByTestId('pipelines-runs-no-tenant');
    await empty.waitFor({ timeout: 15_000 }).catch(() => undefined);
    const line = (await page.getByTestId('pipelines-in-view').innerText().catch(() => '')).trim();
    const said = (await empty.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const table = await page.getByTestId('pipelines-runs-table').count();
    const button = await page.getByTestId('pipelines-runs-request-access').count();
    const detail = `api runs=${(body.runs ?? []).length} line="${line}" empty="${said.slice(0, 140)}" table=${table} requestButton=${button} ${await shot(page, 'pl1-kofi-runs')}`;
    await kofi.close();
    const ok = (body.runs ?? []).length === 0 && /^Showing no workspace/.test(line)
      && said.includes('You hold a Pipelines role only. Runs appear here for the tenants where you also hold a role; ask an access admin.')
      && table === 0 && button === 0; // Kofi holds no Access role, so no form to send him to
    return { ok, detail };
  });

  await step("PL1.b a Pipelines operator with a Work role sees Work's runs and no Assessment run", async () => {
    const noor = await signIn('u-noor', 'pipelines', null);
    const body = await (await noor.request.get(`${portal}/api/pipelines/runs?limit=200`)).json();
    const tenants = [...new Set((body.runs ?? []).map((r) => r.context?.tenant))];
    const page = await open(noor, '/pipelines/runs');
    await page.getByTestId('pipelines-runs-table').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(500);
    const line = (await page.getByTestId('pipelines-in-view').innerText().catch(() => '')).trim();
    const text = await page.getByTestId('pipelines-runs-table').innerText();
    const detail = `api runs=${(body.runs ?? []).length} tenants=[${tenants}] line="${line}" tableNamesAssessment=${/\bAssessment\b/.test(text)} ${await shot(page, 'pl1-noor-runs')}`;
    await noor.close();
    return { ok: (body.runs ?? []).length > 0 && tenants.length === 1 && tenants[0] === 'orgiq' && line === 'Showing Work, where you hold a role' && !/\bAssessment\b/.test(text), detail };
  });

  await step('PL1.c a question that names its decider: "Waiting on Sienna Garcia" to Noor, Approve to a stand-in decider', async () => {
    const q = '/pipelines/approvals/' + encodeURIComponent('consult:con-mock-1');
    const noor = await signIn('u-noor', 'pipelines', null);
    const page = await open(noor, q);
    await page.getByTestId('pipelines-approval-record').waitFor({ timeout: 15_000 });
    const waiting = (await page.getByTestId('pipelines-approval-waiting-on').innerText().catch(() => '')).trim();
    const noorButtons = await page.getByTestId('pipelines-approval-approve').count() + await page.getByTestId('pipelines-approval-reject').count();
    const noorShot = await shot(page, 'pl1-noor-question');
    await noor.close();
    const op = await signIn('u-operator', 'pipelines', 'admin');
    const opPage = await open(op, q);
    await opPage.getByTestId('pipelines-approval-record').waitFor({ timeout: 15_000 });
    const approve = await opPage.getByTestId('pipelines-approval-approve').count();
    const opWaiting = await opPage.getByTestId('pipelines-approval-waiting-on').count();
    const detail = `noor: "${waiting}" buttons=${noorButtons} ${noorShot}; operator: approve=${approve} waitingLine=${opWaiting} ${await shot(opPage, 'pl1-operator-question')}`;
    await op.close();
    return { ok: /^Waiting on Sienna Garcia/.test(waiting) && noorButtons === 0 && approve === 1 && opWaiting === 0, detail };
  });
}

await browser.close();
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
