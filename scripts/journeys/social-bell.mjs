#!/usr/bin/env node
// The Social bell with three people (ledger S-1: audit CM-3, CM-4, CM-5, CM-13, CM-29).
//
//   JOURNEY_MIDDLEWARE_PORT=4411 JOURNEY_PORTAL_PORT=5411 node scripts/journeys/run-demo-moments.mjs --journey social-bell
//
// Mira posts three plain messages and one mention in #general through her own
// gateway socket (in her signed-in page). Sana, a #general member sitting in
// Social's direct messages, gets exactly one new bell item, the mention; she
// clicks it, lands on the message, and her bell no longer counts it. Theo, also
// a #general member and mentioned too, sits in Work: his header bell shows
// nothing new (Social's items are the footer Social bell's). Mira deletes the
// mention, and no bell (Sana's, Theo's header or footer, after a reload too)
// still shows its text. Exit 0 when every check holds, 1 otherwise.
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
const OUT = flag('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'social-bell-'));
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });

const STAMP = Date.now().toString(36);
const PLAIN = [1, 2, 3].map((n) => `Plain update ${n} for the release train (${STAMP})`);
const MENTION = `@Sana Iqbal @Theo Chang can you two take the Thursday notes? (${STAMP})`;
const GENERAL = 'social:ch:general';

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function shot(page, name) {
  const file = path.join(OUT, 'shots', `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`      shot ${file}`);
}

async function signIn(browser, userId, tenant, role) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const login = await ctx.request.post(`${PORTAL}/api/session/login`, { data: { userId } });
  if (login.status() !== 200) throw new Error(`login ${userId}: ${login.status()}`);
  const r = await ctx.request.post(`${PORTAL}/api/session/role`, { data: { tenant, role } });
  if (r.status() !== 200) throw new Error(`role ${tenant}/${role} for ${userId}: ${r.status()}`);
  return ctx;
}

/** The bell button's accessible name, e.g. "Activity, 2 unread". */
async function bellLabel(page, testId) {
  const bell = page.locator(`[data-testid="${testId}"] button`).first();
  await bell.waitFor({ state: 'visible', timeout: 20_000 });
  return (await bell.getAttribute('aria-label')) ?? (await bell.innerText());
}
const unread = (label) => Number(/,\s*(\d+) unread/.exec(label ?? '')?.[1] ?? 0);

/** Open a bell, return the page's visible text with it open, then close it. */
async function bellText(page, testId, shotName) {
  await page.locator(`[data-testid="${testId}"] button`).first().click();
  await sleep(600);
  if (shotName) await shot(page, shotName);
  // The open panel's own text (its "Notifications" heading's nearest box that also holds the Unread/All tabs).
  const text = await page.evaluate(() => {
    // The smallest box whose text starts with the panel's "Notifications" heading and holds its All tab.
    const boxes = [...document.querySelectorAll('body *')]
      .filter((el) => /^\s*Notifications\b/.test(el.innerText ?? '') && /\bAll\b/.test(el.innerText ?? ''))
      .sort((a, b) => a.innerText.length - b.innerText.length);
    return boxes[0]?.innerText ?? document.body.innerText;
  });
  await page.keyboard.press('Escape');
  await sleep(200);
  return text;
}

/** Mira's gateway socket, opened inside her signed-in page (her own realtime token). */
async function openSocket(page) {
  await page.evaluate(async ({ channel, fallback }) => {
    const response = await fetch('/api/session/realtime-token', { credentials: 'include' });
    if (!response.ok) throw new Error(`realtime token ${response.status}`);
    const { token, gatewayUrl } = await response.json();
    // As the portal does: the token's gateway wins over the configured one (the journey's middleware).
    const url = new URL(gatewayUrl ?? fallback);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/$/, '').replace(/\/ws$/, '')}/ws`;
    const ws = new WebSocket(url.href, ['bearer-token-v1', token]);
    window.__bellFrames = [];
    ws.onmessage = ({ data }) => { try { window.__bellFrames.push(JSON.parse(String(data))); } catch { /* ignore */ } };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('socket refused')); });
    ws.send(JSON.stringify({ service: 'chat', action: 'join', channel }));
    window.__bellSocket = ws;
  }, { channel: GENERAL, fallback: MIDDLEWARE });
  await sleep(800);
}
const sendFrame = (page, frame) => page.evaluate((f) => window.__bellSocket.send(JSON.stringify(f)), frame);
async function messageIdOf(page, text) {
  for (let i = 0; i < 50; i++) {
    const id = await page.evaluate((t) => window.__bellFrames.find((f) => f.type === 'chat' && f.action === 'message' && f.message?.message === t)?.message?.id ?? null, text);
    if (id) return id;
    await sleep(100);
  }
  return null;
}

const reset = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' });
if (reset.status !== 200) { console.error(`mock reset answered ${reset.status}`); process.exit(1); }

const browser = await chromium.launch();
try {
  // Theo sits in Work (an initiative page); Sana sits in Social's direct messages, not in #general.
  const theoCtx = await signIn(browser, 'u-theo', 'orgiq', 'member');
  const theo = await theoCtx.newPage();
  await theo.goto(`${PORTAL}/iq/projects`, { waitUntil: 'domcontentloaded' });
  const sanaCtx = await signIn(browser, 'u-sana', 'social', 'participant');
  const sana = await sanaCtx.newPage();
  await sana.goto(`${PORTAL}/social/dms`, { waitUntil: 'domcontentloaded' });
  const miraCtx = await signIn(browser, 'u-mira', 'social', 'community-admin');
  const mira = await miraCtx.newPage();
  await mira.goto(`${PORTAL}/social/dms`, { waitUntil: 'domcontentloaded' });
  await sleep(4_000);

  const theoHeaderBefore = await bellLabel(theo, 'activity-bell');
  const sanaBefore = await bellLabel(sana, 'activity-bell');
  console.log(`      before: Theo header "${theoHeaderBefore}", Sana "${sanaBefore}"`);

  await openSocket(mira);
  for (const text of PLAIN) { await sendFrame(mira, { service: 'chat', action: 'send', channel: GENERAL, message: text }); await sleep(150); }
  await sendFrame(mira, { service: 'chat', action: 'send', channel: GENERAL, message: MENTION });
  const mentionId = await messageIdOf(mira, MENTION);
  check('Mira posted three plain messages and one mention', !!mentionId && !!(await messageIdOf(mira, PLAIN[2])));
  await sleep(2_500);

  // Sana: one new item, the mention.
  const sanaAfter = await bellLabel(sana, 'activity-bell');
  check('Sana has exactly one new bell item', unread(sanaAfter) === unread(sanaBefore) + 1, `"${sanaBefore}" → "${sanaAfter}"`);
  const sanaText = await bellText(sana, 'activity-bell', '1-sana-bell-after-posts');
  check('it is the mention, and no plain message is in her bell', sanaText.includes('Mira Okafor mentioned you in #general') && !PLAIN.some((p) => sanaText.includes(p)));

  // Theo in Work: nothing new in the header bell; the mention is in the footer's Social bell.
  const theoHeaderAfter = await bellLabel(theo, 'activity-bell');
  check("Theo's Work header bell shows nothing new", unread(theoHeaderAfter) === unread(theoHeaderBefore), `"${theoHeaderBefore}" → "${theoHeaderAfter}"`);
  const theoHeaderText = await bellText(theo, 'activity-bell', '2-theo-header-bell');
  check("Theo's header bell lists no Social message", !theoHeaderText.includes(STAMP) && !theoHeaderText.includes('Social · '));
  const theoFooterText = await bellText(theo, 'shell-social-activity', '3-theo-footer-social-bell');
  check("Theo's footer Social bell carries the mention", theoFooterText.includes('Mira Okafor mentioned you in #general'));

  // Sana clicks the item: she lands on the message, and her bell clears it.
  await sana.locator('[data-testid="activity-bell"] button').first().click();
  await sleep(500);
  await sana.getByText('Mira Okafor mentioned you in #general').first().click();
  await sana.waitForURL(/\/social\/channels\/general/, { timeout: 10_000 }).catch(() => undefined);
  await sleep(3_000);
  const landedUrl = sana.url();
  check('the item lands on the message (?message=<id>)', landedUrl.includes(`message=${encodeURIComponent(mentionId ?? 'none')}`), landedUrl.replace(PORTAL, ''));
  const marked = await sana.evaluate((id) => {
    const row = document.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (!row) return { found: false };
    const r = row.getBoundingClientRect();
    return { found: true, inView: r.top >= 0 && r.bottom <= window.innerHeight };
  }, mentionId ?? '');
  check('the message is on screen', marked.found && marked.inView, JSON.stringify(marked));
  await shot(sana, '4-sana-landed-on-message');
  const sanaRead = await bellLabel(sana, 'activity-bell');
  // Reading #general resolves every #general item at or before her cursor: the mention and any seeded one.
  const sanaReadText = await bellText(sana, 'activity-bell', '4b-sana-bell-after-reading');
  check("opening the channel clears the mention from Sana's bell", !sanaReadText.includes(STAMP) && !sanaReadText.includes('in #general') && unread(sanaRead) < unread(sanaAfter),
    `"${sanaAfter}" → "${sanaRead}"; panel: ${sanaReadText.replace(/\s+/g, " ").slice(0, 160)}`);

  // Mira deletes the mention: no bell still shows its text.
  await sendFrame(mira, { service: 'chat', action: 'delete', channel: GENERAL, messageId: mentionId });
  await sleep(2_500);
  const theoFooterAfterDelete = await bellText(theo, 'shell-social-activity', '5-theo-footer-after-delete');
  check("after the delete, Theo's footer Social bell no longer shows the text", !theoFooterAfterDelete.includes(STAMP));
  await theo.reload({ waitUntil: 'domcontentloaded' });
  await sleep(4_000);
  const theoHeaderReload = await bellText(theo, 'activity-bell');
  const theoFooterReload = await bellText(theo, 'shell-social-activity', '6-theo-footer-after-reload');
  check('and after a reload neither of his bells shows it', !theoHeaderReload.includes(STAMP) && !theoFooterReload.includes(STAMP));
  await sana.goto(`${PORTAL}/social/dms`, { waitUntil: 'domcontentloaded' });
  await sleep(4_000);
  const sanaReload = await bellText(sana, 'activity-bell', '7-sana-bell-after-delete');
  check("nor does Sana's", !sanaReload.includes(STAMP));
} catch (err) {
  check('the walk ran to the end', false, err.message);
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 'social-bell.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`social-bell: ${results.length - failed}/${results.length} checks passed; results in ${OUT}`);
process.exit(failed ? 1 : 0);
