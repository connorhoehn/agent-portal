#!/usr/bin/env node
// Files in a Social conversation with two people (ledger S-3: audit CM-22, CM-23, CM-28).
//
//   JOURNEY_MIDDLEWARE_PORT=4418 JOURNEY_PORTAL_PORT=5418 node scripts/journeys/run-demo-moments.mjs --journey social-files
//
// Mira sends a picture and a text file into #general from the composer. Sana,
// in #general too, opens the picture in the page (no dialog) and downloads the
// text file (a download with its name). Mira picks a .exe: the composer refuses
// it at once in a sentence naming it and the limit, and it never becomes a
// chip. Mira deletes the message: Sana's Documents view no longer lists either
// file, and the text file's link answers not-found to her. Exit 0 when every
// check holds, 1 otherwise.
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
const OUT = flag('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'social-files-'));
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });

const STAMP = Date.now().toString(36);
const GENERAL = 'social:ch:general';
const TEXT = `Floor plan and notes for Thursday (${STAMP})`;
const IMAGE = `floor-plan-${STAMP}.png`;
const NOTES = `notes-${STAMP}.txt`;
// A 24x24 blue PNG, enough for the browser to draw.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGPQqDhBFcQwatCoQaMGjRo0atCoQQNvEAD5JiouB2RiEwAAAABJRU5ErkJggg==', 'base64');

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

/** Mira's gateway socket (for the delete), opened inside her signed-in page (her own realtime token). */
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

/** Picks files through the composer's own attach control (the file chooser it opens). */
async function pick(page, files) {
  const dock = page.locator('[data-testid="social-chat-composer-dock"]');
  await composer(page).click();
  await sleep(300);
  const buttons = await dock.locator('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent?.trim() || '').filter(Boolean));
  const attach = dock.getByRole('button', { name: /attach/i }).first();
  if (!(await attach.count())) throw new Error(`no attach control in the composer; buttons: ${buttons.join(' | ')}`);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), attach.click()]);
  await chooser.setFiles(files);
}
const composer = (page) => page.locator('[data-testid="social-chat-composer"] [contenteditable="true"]').first();
const filesListed = (page) => page.locator('[data-testid="channel-file"]').allInnerTexts();

const browser = await chromium.launch();
try {
  const miraCtx = await signIn(browser, 'u-mira', 'social', 'community-admin');
  const mira = await miraCtx.newPage();
  await mira.goto(`${PORTAL}/social/channels/general`, { waitUntil: 'domcontentloaded' });
  const sanaCtx = await signIn(browser, 'u-sana', 'social', 'participant');
  const sana = await sanaCtx.newPage();
  await sana.goto(`${PORTAL}/social/channels/general`, { waitUntil: 'domcontentloaded' });
  await composer(mira).waitFor({ timeout: 30_000 });
  await sleep(3_000);
  await openSocket(mira);

  // Mira attaches a picture and a text file, writes a line and sends.
  await pick(mira, [
    { name: IMAGE, mimeType: 'image/png', buffer: PNG },
    { name: NOTES, mimeType: 'text/plain', buffer: Buffer.from('Bring the badge list.\n') },
  ]);
  await sleep(500);
  await composer(mira).click();
  await mira.keyboard.type(TEXT);
  await mira.keyboard.press('Enter');
  const messageId = await messageIdOf(mira, TEXT);
  check('Mira sent a message carrying a picture and a text file', !!messageId);
  await sleep(2_500);

  // Sana opens the picture: it shows larger in the page, under the header, with no dialog.
  await sana.getByRole('button', { name: new RegExp(IMAGE.replace(/[.]/g, '\\.')) }).first().click({ timeout: 15_000 });
  const viewer = sana.locator('[data-testid="attachment-viewer-image"]');
  await viewer.waitFor({ timeout: 10_000 }).catch(() => undefined);
  const viewerOpen = await viewer.isVisible();
  const dialogs = await sana.locator('[role="dialog"], [aria-modal="true"]').count();
  const drawn = await sana.evaluate(() => { const img = document.querySelector('[data-testid="attachment-viewer-image"] img'); return img ? { w: img.getBoundingClientRect().width, natural: img.naturalWidth } : null; });
  check('Sana opens the picture in the page, not in a dialog', viewerOpen && dialogs === 0 && !!drawn && drawn.natural > 0, JSON.stringify({ viewerOpen, dialogs, drawn }));
  await shot(sana, '1-sana-picture-open-in-page');
  await sana.locator('[data-testid="attachment-viewer-close"]').click().catch(() => undefined);

  // Sana downloads the text file from its message.
  const [download] = await Promise.all([
    sana.waitForEvent('download', { timeout: 15_000 }).catch(() => null),
    sana.getByRole('button', { name: new RegExp(NOTES.replace(/[.]/g, '\\.')) }).first().click({ timeout: 15_000 }),
  ]);
  const saved = download ? await download.path().then((p) => fs.readFileSync(p, 'utf8')).catch(() => '') : '';
  check('Sana downloads the text file, with its name', download?.suggestedFilename() === NOTES && saved.includes('badge list'), download ? download.suggestedFilename() : 'no download');

  // Sana's Documents view lists both files.
  await sana.getByRole('tab', { name: /Documents/ }).first().click();
  await sleep(2_000);
  const listedBefore = await filesListed(sana);
  check('Sana\'s Documents view lists both files', listedBefore.some((t) => t.includes(IMAGE)) && listedBefore.some((t) => t.includes(NOTES)), `${listedBefore.length} rows`);
  const [rowDownload] = await Promise.all([
    sana.waitForEvent('download', { timeout: 15_000 }).catch(() => null),
    sana.locator('[data-testid="channel-file"]', { hasText: NOTES }).getByTestId('channel-file-download').click(),
  ]);
  await sleep(500);
  const stillDocuments = await sana.locator('[data-testid="channel-file"]').count();
  check('a Documents row downloads its file and stays on Documents', rowDownload?.suggestedFilename() === NOTES && stillDocuments >= 2, `${rowDownload ? rowDownload.suggestedFilename() : 'no download'}; ${stillDocuments} rows still shown`);
  await shot(sana, '2-sana-documents-before-delete');
  const notesUrl = await sana.evaluate(async ({ channel, name }) => {
    const res = await fetch(`/api/uploads?channel=${encodeURIComponent(channel)}`, { credentials: 'include' });
    return (await res.json()).files.find((f) => f.name === name)?.url ?? null;
  }, { channel: GENERAL, name: NOTES });

  // Mira picks a .exe: refused at once, in words, and no chip.
  await pick(mira, [{ name: `tool-${STAMP}.exe`, mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') }]);
  await sleep(800);
  const refusal = (await mira.locator('[data-testid="composer-file-refused"]').innerText().catch(() => '')).trim();
  const chip = await mira.locator('[data-testid="social-chat-composer-dock"]').getByText(`tool-${STAMP}.exe`).count();
  check('a .exe is refused at pick with a plain sentence naming it and the limit', /can't (be )?attach/i.test(refusal) && refusal.includes(`tool-${STAMP}.exe`) && refusal.includes('10 MB') && !/HTTP|\b415\b/.test(refusal), refusal);
  check('and it never becomes a chip in the draft (its only mention is the refusal)', chip === 1, `${chip} mention in the composer`);
  await shot(mira, '3-mira-exe-refused-at-pick');

  // Mira deletes the message: the files go with it.
  await sendFrame(mira, { service: 'chat', action: 'delete', channel: GENERAL, messageId });
  await sleep(2_500);
  await sana.reload({ waitUntil: 'domcontentloaded' });
  await sleep(4_000);
  await sana.getByRole('tab', { name: /Documents/ }).first().click().catch(() => undefined);
  await sleep(2_000);
  const listedAfter = await filesListed(sana);
  check('after the delete, Sana\'s Documents view lists neither file', !listedAfter.some((t) => t.includes(IMAGE) || t.includes(NOTES)), `${listedAfter.length} rows`);
  const status = notesUrl ? await sana.evaluate(async (url) => (await fetch(url, { credentials: 'include' })).status, notesUrl) : 0;
  check('and the text file\'s link answers not-found to her', status === 404, `${notesUrl ? 'GET' : 'no url'} → ${status}`);
  await shot(sana, '4-sana-documents-after-delete');
} catch (err) {
  check('the walk ran to the end', false, err.message);
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 'social-files.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`social-files: ${results.length - failed}/${results.length} checks passed; results in ${OUT}`);
process.exit(failed ? 1 : 0);
