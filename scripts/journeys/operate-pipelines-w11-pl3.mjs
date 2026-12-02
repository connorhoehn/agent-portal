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
// (Added with the PL-3 commit.)

await browser.close();
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
