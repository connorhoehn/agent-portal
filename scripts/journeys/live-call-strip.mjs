#!/usr/bin/env node
// A running call is visibly live on its page to every reader (ledger S-4; audit CM-50 to CM-54, CM-1), walked in a browser on the
// default mock world with no media:
//   1 the page huddle: Vera starts it from the footer; Mia sees the strip, joins from it into that same call; both leave, it is gone
//   2 Vera starts a call from the header (it rings the owner and SMEs) and Nora accepts; Nora's call is titled with the
//     initiative's name, not Vera's (the ring carries the page's name: CM-54)
//   3 Mia, who is not in it, sees the strip with both names and Join
//   4 Mia's initiatives list marks the initiative Live
//   5 Mia joins the rung call from the strip and lands in that call (the strip's data-call-id), not a second one
//     (realtime-modules 0.157 admits an authorized reader to a running rung call outside a DM)
//   6 everyone leaves and the strip goes (realtime-modules 0.157 closes a rung call at one seat)
//   7 a #general member who is not in the seeded huddle sees the strip on the channel, and the channel list marks it Live
//   8 Communication's Calls: a running call's row reads "Live" with Join (not "Call back"), and Join opens the conversation
//
// Two (then three) people share one call the way meeting-assistant.mjs does: the SFU session metadata is the only stub (the
// realtime token advertises a stand-in platform API that answers join/end; mic and camera stay off). Seats and the gateway are real.
//
//   JOURNEY_MIDDLEWARE_PORT=4414 JOURNEY_PORTAL_PORT=5414 node scripts/journeys/run-demo-moments.mjs --journey live-call-strip
//
// Exit codes: 0 every step passed, 1 a step failed, 2 the stack is unreachable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const req = createRequire(path.join(ROOT, 'portal', 'package.json'));
const playwright = await import(pathToFileURL(req.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const PORTAL = (process.env.PORTAL_URL ?? 'http://localhost:5166').replace(/\/$/, '');
const MIDDLEWARE = (process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:3966').replace(/\/$/, '');
const OUT = flag('--out') ?? process.env.OUT_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'live-call-strip-'));
const SHOTS = flag('--shots') ?? path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const VERA = { userId: 'u-vera', tenant: 'orgiq', role: 'org-leader' };
const NORA = { userId: 'u-nora', tenant: 'orgiq', role: 'sme' };
const MIA = { userId: 'u-mia', tenant: 'orgiq', role: 'program-owner' };
const SANA = { userId: 'u-sana', tenant: 'social', role: 'participant' };
const LENA = { userId: 'u-lena', tenant: 'social', role: 'moderator' };
const INITIATIVE = '/iq/projects/p-observability';
const PRE_JOIN_KEY = 'orgiq.call-prejoin.v1';
const STAND_IN_SFU = 'http://live-call-strip.test';

class StepFailure extends Error {}
const check = (cond, msg) => { if (!cond) throw new StepFailure(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reachable() {
  for (const [name, url] of [['middleware', `${MIDDLEWARE}/api/health`], ['portal', `${PORTAL}/`]]) {
    try { const r = await fetch(url); if (r.status >= 500) throw new Error(`HTTP ${r.status}`); } catch (e) { return `${name} at ${url}: ${e.message}`; }
  }
  return null;
}
async function shot(page, name, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await sleep(600);
  await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: false });
}

async function main() {
  const down = await reachable();
  if (down) { console.error(`live-call-strip: unreachable: ${down}`); return 2; }
  const r = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' });
  if (r.status !== 200) { console.error(`live-call-strip: POST /api/__mock/reset answered ${r.status}`); return 2; }

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const results = [];
  const errors = [];
  const allErrors = [];
  const contexts = [];

  /** A signed-in person with their own browser context and page, the call's SFU stubbed (see the header). */
  async function person(who, at) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    contexts.push(context);
    const login = await context.request.post(`${PORTAL}/api/session/login`, { data: { userId: who.userId } });
    check(login.status() === 200, `login ${who.userId}: ${login.status()}`);
    const role = await context.request.post(`${PORTAL}/api/session/role`, { data: { tenant: who.tenant, role: who.role } });
    check(role.status() === 200, `role ${who.role}: ${role.status()}`);
    await context.addInitScript(([key]) => localStorage.setItem(key, JSON.stringify({ micOn: false, cameraOn: false, remember: true })), [PRE_JOIN_KEY]);
    await context.route('**/api/session/realtime-token', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), platformApiUrl: STAND_IN_SFU, videoUrl: null } });
    });
    await context.route(`${STAND_IN_SFU}/**`, (route) => {
      const p = new URL(route.request().url()).pathname;
      return route.fulfill({ json: p.endsWith('/join') ? { participantId: `participant-${who.userId}`, token: null } : p.endsWith('/end') ? { ok: true } : { sessionId: 'live-call-strip-signalling-only' } });
    });
    const page = await context.newPage();
    const label = who.userId;
    page.on('pageerror', (e) => { errors.push(`${label}: ${e.message}`); allErrors.push(`${label}: ${e.message}`); });
    // The call this person's browser talks to (its call chat is read once the call is up).
    const p = { who, context, page, api: context.request, callIds: [] };
    page.on('request', (rq) => { const m = /\/api\/calls\/([^/]+)\/chat$/.exec(new URL(rq.url()).pathname); if (m) { const id = decodeURIComponent(m[1]); if (!p.callIds.includes(id)) p.callIds.push(id); } });
    await page.goto(`${PORTAL}${at}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
    return p;
  }
  const live = async (p, q) => (await (await p.api.get(`${PORTAL}/api/calls/live?${q}`)).json()).calls ?? [];
  const waitFor = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new StepFailure(`${what} never happened`); await sleep(400); }
  };
  const step = async (name, fn) => {
    const started = Date.now();
    try {
      const detail = await fn();
      check(errors.length === 0, `page errors: ${errors.join(' | ')}`);
      results.push({ step: name, ok: true, ms: Date.now() - started, detail });
      console.log(`PASS ${name}${detail ? `\n  ${detail}` : ''}`);
    } catch (e) {
      results.push({ step: name, ok: false, ms: Date.now() - started, error: e.message });
      console.log(`FAIL ${name}\n  ${e.message}`);
      if (!(e instanceof StepFailure)) console.log(e.stack);
      errors.length = 0;
    }
  };
  const leave = async (p) => {
    const btn = p.page.getByTestId('call-dock-leave').first();
    if (!await btn.isVisible().catch(() => false)) return 'no Leave';
    await btn.click();
    await p.page.getByTestId('call-dock-leave').first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
    return 'left';
  };


  let vera, nora, mia, sana, lena;
  let stripCallId = null;
  try {
    await step('0: Vera, Nora and Mia open the initiative page', async () => {
      vera = await person(VERA, INITIATIVE);
      nora = await person(NORA, INITIATIVE);
      mia = await person(MIA, INITIATIVE);
      for (const p of [vera, nora, mia]) await p.page.getByTestId('initiative-header').waitFor({ timeout: 30000 });
      return 'three pages open';
    });

    await step('1: the page huddle: Vera starts it from the footer; Mia sees its strip, joins from it, and is in that same call; when both leave it is gone', async () => {
      await vera.page.getByTestId('shell-footer-context').getByRole('button', { name: 'Huddle', exact: true }).click({ timeout: 30000 });
      await vera.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
      await waitFor(async () => (await live(mia, 'lobby=orgiq:initiative:p-observability')).length === 1, 20000, 'the huddle reading live');
      const strip = mia.page.getByTestId('live-call-strip');
      if (!await strip.waitFor({ timeout: 25000 }).then(() => true, () => false)) {
        await shot(mia.page, '1-mia-no-strip'); await shot(vera.page, '1-vera-huddle');
        throw new StepFailure(`the huddle is live (${JSON.stringify(await live(mia, 'lobby=orgiq:initiative:p-observability'))}) but Mia has no strip`);
      }
      const id = await strip.getAttribute('data-call-id');
      await shot(mia.page, '1-mia-huddle-strip');
      await strip.getByRole('button', { name: /Join/ }).first().click();
      const calls = await waitFor(async () => { const c = await live(vera, 'lobby=orgiq:initiative:p-observability'); return c[0]?.participants.length === 2 ? c : null; }, 20000, 'two people in the huddle');
      check(calls.length === 1 && calls[0].callId === id, `the live call is ${calls.map((c) => c.callId).join(', ')}, the strip said ${id}`);
      await shot(mia.page, '1-mia-in-huddle');
      for (const p of [mia, vera]) await leave(p).catch(() => undefined);
      await waitFor(async () => (await live(mia, 'lobby=orgiq:initiative:p-observability')).length === 0, 30000, 'the huddle ending');
      return `one call ${id}: ${calls[0].participants.map((x) => x.displayName).join(', ')}`;
    });

    await step('2: Vera starts a call on the initiative page and Nora accepts', async () => {
      await vera.page.getByTestId('initiative-start-call').click();
      await nora.page.getByRole('button', { name: 'Accept', exact: true }).click({ timeout: 30000 });
      await vera.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
      await nora.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
      await shot(nora.page, '1-nora-in-call');
      const calls = await waitFor(async () => { const c = await live(vera, 'lobby=orgiq:initiative:p-observability'); return c[0]?.participants.length === 2 ? c : null; }, 15000, 'two people in the live call');
      // The callee's call is named by the page, not by whoever rang (CM-54).
      const heading = (await nora.page.getByTestId('initiative-header').innerText({ timeout: 10000 })).split('\n').map((l) => l.trim()).filter(Boolean);
      const title = (await nora.page.getByTestId('call-dock-title').first().innerText({ timeout: 10000 }).catch(() => '')).trim();
      check(title.length > 0 && heading.some((l) => title.includes(l) && l.length > 3) && !/Vera/.test(title), `Nora's call is titled "${title}"; the page header reads "${heading.slice(0, 3).join(' | ')}"`);
      return `live call ${calls[0].callId}: ${calls[0].participants.map((x) => x.displayName).join(', ')}; Nora's call is titled "${title}"`;
    });

    await step('3: Mia, not in the call, sees the strip on the page with both names and Join', async () => {
      const strip = mia.page.getByTestId('live-call-strip');
      await strip.waitFor({ timeout: 25000 });
      stripCallId = await strip.getAttribute('data-call-id');
      const who = await strip.getByTestId('active-call-names').innerText();
      check(/Vera/.test(who) && /Nora/.test(who), `the strip names "${who}"`);
      check(await strip.getByRole('button', { name: /Join/ }).count() >= 1, 'no Join on the strip');
      check(await vera.page.getByTestId('live-call-strip').count() === 0, 'the caller sees her own call\'s strip');
      await shot(mia.page, '2-mia-strip');
      return `strip call ${stripCallId}; "${who}"`;
    });

    await step('4: Mia\'s initiatives list marks the initiative Live', async () => {
      const list = await mia.context.newPage();
      list.on('pageerror', (e) => { errors.push(`u-mia list: ${e.message}`); allErrors.push(`u-mia list: ${e.message}`); });
      await list.goto(`${PORTAL}/iq/projects`, { waitUntil: 'domcontentloaded', timeout: 40000 });
      const marker = list.getByTestId('live-call-marker');
      await marker.first().waitFor({ timeout: 25000 }).catch(() => { throw new StepFailure('no Live marker on the initiatives list'); });
      const markers = await marker.count();
      await shot(list, '3-initiatives-list');
      await list.close();
      return `${markers} Live marker(s) on the initiatives list`;
    });

    await step('5: Mia joins the rung call from the strip and lands in that call, not a second one', async () => {
      const refused = [];
      const before = mia.callIds.length;
      mia.page.on('websocket', (ws) => ws.on('framereceived', (f) => { const t = String(f.payload); if (/not-in-call/.test(t)) refused.push(t.slice(0, 160)); }));
      await mia.page.getByTestId('live-call-strip').getByRole('button', { name: /Join/ }).first().click();
      await mia.page.getByTestId('shell-call-dock').waitFor({ timeout: 30000 });
      await sleep(4000);
      await shot(mia.page, '4-mia-joined');
      const calls = await live(vera, 'lobby=orgiq:initiative:p-observability');
      check(calls.length === 1 && calls[0].callId === stripCallId, `the live call is ${calls.map((c) => c.callId).join(', ')}, the strip said ${stripCallId}`);
      const names = calls[0].participants.map((x) => x.displayName);
      check(names.length === 3, `the call holds ${names.join(', ')} (the gateway refused Mia's accept: ${refused.length ? refused[0] : 'no'})`);
      // The stand-in SFU never carries media, so the dock's media line reads "Connecting…" for everyone; a refused join shows here instead.
      check(await mia.page.getByTestId('live-call-strip-failed').count() === 0, `Mia's join was refused: ${await mia.page.getByTestId('live-call-strip-failed').first().innerText().catch(() => '')}`);
      check(mia.callIds.slice(before).every((id) => id === stripCallId), `Mia's browser talks to ${mia.callIds.slice(before).join(', ')}, the strip said ${stripCallId}`);
      // S-11: Mia was in step 1's huddle; her composer must follow her into this call, not stay on the ended one.
      check(await mia.page.getByText(/This huddle has ended/).count() === 0, `Mia's composer is still bound to the ended huddle: "${(await mia.page.getByTestId('initiative-composer').innerText().catch(() => '')).split('\n').slice(0, 4).join(' | ')}"`);
      return `one call ${stripCallId}: ${names.join(', ')}`;
    });

    await step('6: everyone leaves and the strip goes', async () => {
      const how = [];
      for (const p of [mia, nora, vera]) how.push(`${p.who.userId}: ${await leave(p).catch((e) => e.message)}`);
      await waitFor(async () => (await live(mia, 'lobby=orgiq:initiative:p-observability')).length === 0, 30000, 'the live call ending')
        .catch(async (e) => { throw new StepFailure(`${e.message} (${how.join(', ')}; still live: ${JSON.stringify(await live(mia, 'lobby=orgiq:initiative:p-observability'))})`); });
      await sleep(3000);
      check(await mia.page.getByTestId('live-call-strip').count() === 0, 'the strip is still drawn after the call ended');
      await shot(mia.page, '5-after-leave');
      return 'no live call; no strip';
    });

    await step('7: a #general member not in the seeded huddle sees the strip on the channel, and the channel list marks it Live', async () => {
      sana = await person(SANA, '/social/channels/general');
      const strip = sana.page.getByTestId('live-call-strip');
      await strip.waitFor({ timeout: 30000 }).catch(() => { throw new StepFailure('no strip on #general'); });
      const who = await strip.getByTestId('active-call-names').innerText();
      check(/Mira/.test(who) && /Lena/.test(who), `the strip names "${who}"`);
      const marked = await sana.page.locator('[aria-label="Call in progress"]').first().waitFor({ timeout: 25000 }).then(() => true, () => false);
      check(marked, 'no Live marker on the channel list');
      await shot(sana.page, '7-general-strip');
      return `"${who}"; channel list marked Live`;
    });

    await step('8: Calls (Lena, in the running #general huddle) reads Live with Join, not Call back, and Join opens #general', async () => {
      lena = await person(LENA, '/social/calls');
      const row = lena.page.getByTestId('social-call-log-table').locator('tr', { hasText: 'Live' }).first();
      await row.waitFor({ timeout: 30000 }).catch(() => { throw new StepFailure('no Live row in the call log'); });
      const text = (await row.innerText()).replace(/\s+/g, ' ');
      check(/Join/.test(text) && !/Call back/.test(text), `the row reads "${text}"`);
      await shot(lena.page, '8-calls-pane');
      await row.getByRole('button', { name: 'Join' }).click();
      await lena.page.waitForURL(/\/social\/channels\/general/, { timeout: 15000 });
      check(allErrors.length === 0, `page errors in the walk: ${allErrors.join(' | ')}`);
      return `"${text}"; Join opened ${new URL(lena.page.url()).pathname}`;
    });
  } finally {
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser.close();
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'live-call-strip.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  const fails = results.filter((x) => !x.ok).length;
  console.log(`live-call-strip: ${results.length - fails}/${results.length} passed; fails=${fails}; screenshots in ${SHOTS}`);
  return fails === 0 ? 0 : 1;
}

process.exit(await main());
