#!/usr/bin/env node
// Managing a Social channel with two people (ledger S-2: audit CM-7, CM-24, CM-36).
//
//   JOURNEY_MIDDLEWARE_PORT=4452 JOURNEY_PORTAL_PORT=5452 node scripts/journeys/run-demo-moments.mjs --journey social-channel-manage
//
// Lena owns #design-reviews; Theo is a member who does not manage it. Lena
// renames it in place under the header: Theo, with the channel open, sees the
// new name without a reload. Lena archives it with a written reason, confirmed
// in place: the composer is gone for both, the channel sits in the Archived
// group, and Theo reads who archived it and why. Lena restores it and Theo's
// composer comes back. Exit 0 when every check holds, 1 otherwise.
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
const OUT = flag('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'social-channel-manage-'));
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });

const SLUG = 'design-reviews';
const NEW_NAME = 'Design crit';
const NEW_HANDLE = '#design-crit';
const REASON = 'Moved to the weekly crit in #general';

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
  const t = await ctx.request.post(`${PORTAL}/api/session/tenant`, { data: { tenant } });
  if (t.status() !== 200) throw new Error(`tenant ${tenant} for ${userId}: ${t.status()}`);
  const r =await ctx.request.post(`${PORTAL}/api/session/role`, { data: { tenant, role } });
  if (r.status() !== 200) throw new Error(`role ${tenant}/${role} for ${userId}: ${r.status()}`);
  return ctx;
}
/** Polls until `fn` answers truthy (or the time runs out); answers its last value. */
async function until(fn, ms = 15_000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await fn().catch(() => undefined); if (v) return v; await sleep(300); }
  return v;
}
const composer = (page) => page.locator('[data-testid="social-chat-composer"] [contenteditable="true"]');
const header = (page) => page.locator('[data-testid="social-chat-panel"]').first();
async function openMenuItem(page, testId) {
  await page.getByTestId('social-conversation-menu').first().click();
  await page.getByTestId(testId).first().click();
}
const railHas = (page, text) => page.locator('nav, aside, [role="navigation"]').getByText(text, { exact: false }).count();

const reset = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' });
if (reset.status !== 200) { console.error(`mock reset answered ${reset.status}`); process.exit(1); }

const browser = await chromium.launch();
try {
  const lenaCtx = await signIn(browser, 'u-lena', 'social', 'moderator');
  const lena = await lenaCtx.newPage();
  await lena.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  const theoCtx = await signIn(browser, 'u-theo', 'social', 'participant');
  const theo = await theoCtx.newPage();
  await theo.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  await composer(lena).first().waitFor({ timeout: 30_000 });
  await composer(theo).first().waitFor({ timeout: 30_000 });
  await sleep(2_000);

  // Theo does not manage it: his menu has no "Edit channel".
  await theo.getByTestId('social-conversation-menu').first().click();
  const theoEdit = await theo.getByTestId('social-edit-channel').count();
  await theo.keyboard.press('Escape');
  check('Theo, a member who does not own it, is not offered "Edit channel"', theoEdit === 0, `${theoEdit} items`);

  // Lena renames it in place.
  await openMenuItem(lena, 'social-edit-channel');
  const strip = lena.getByTestId('social-channel-manage');
  await strip.waitFor({ timeout: 10_000 });
  const dialogs = await lena.locator('[role="dialog"], [aria-modal="true"]').count();
  check('the edit fields open under the header, not in a dialog', dialogs === 0);
  await strip.getByRole('button', { name: /Rename channel/ }).first().click();
  const input = strip.getByRole('textbox').first();
  await input.fill(NEW_NAME);
  await input.press('Enter');
  const lenaSees = await until(async () => (await header(lena).getByText(NEW_HANDLE).count()) > 0);
  check(`Lena's header reads ${NEW_HANDLE}`, !!lenaSees);
  await shot(lena, '1-lena-renamed-in-place');
  const theoSees = await until(async () => (await header(theo).getByText(NEW_HANDLE).count()) > 0 && (await railHas(theo, NEW_HANDLE.slice(1))) > 0, 20_000);
  check(`Theo sees ${NEW_HANDLE} in the header and the rail without a reload`, !!theoSees);
  const notice = await until(async () => (await theo.getByText(`renamed the channel to ${NEW_HANDLE}`).count()) > 0);
  check('the channel says who renamed it', !!notice);
  await shot(theo, '2-theo-sees-new-name');

  // Lena archives it with a reason, confirmed in place.
  await strip.getByTestId('social-channel-archive-reason').fill(REASON);
  await strip.getByRole('button', { name: /Archive channel/ }).click();
  const asking = strip.getByRole('group', { name: /Archive/ });
  await asking.waitFor({ timeout: 5_000 });
  check('Archive asks its question in place', (await lena.locator('[role="dialog"], [aria-modal="true"]').count()) === 0);
  await asking.getByRole('button', { name: /^Archive$/ }).click();
  const lenaClosed = await until(async () => (await composer(lena).count()) === 0 && (await lena.getByTestId('social-channel-archived').count()) > 0);
  check('archived: Lena\'s composer is gone and the archived notice shows', !!lenaClosed);
  const theoClosed = await until(async () => (await composer(theo).count()) === 0, 20_000);
  check('archived: Theo\'s composer is gone without a reload', !!theoClosed);
  const theoNotice = (await until(async () => {
    const t = (await theo.getByTestId('social-channel-archived').innerText().catch(() => '')).trim();
    return t || null;
  }, 20_000)) ?? '';
  check('Theo reads who archived it and why', /Lena/.test(theoNotice) && theoNotice.includes(REASON), theoNotice);
  const restoreForTheo = await theo.getByTestId('social-channel-restore').count();
  check('Theo is not offered Restore', restoreForTheo === 0);
  // The Archived group is folded: unfold it and find the channel's row there, gone from Channels.
  const group = theo.getByRole('button', { name: /^Archived/ }).first();
  await group.waitFor({ timeout: 10_000 });
  await group.click();
  const archivedRow = await until(async () => (await theo.getByTestId('social-archived-channels').getByText('design-crit').count()) > 0
    || (await theo.getByText('design-crit', { exact: true }).count()) > 0);
  check('the channel is in Theo\'s Archived group', !!archivedRow);
  const banner = await theo.locator('[role="alert"]').filter({ hasText: /Not allowed/ }).count();
  check('Theo\'s page shows no refusal from the gateway (no read receipt is sent on a read-only channel)', banner === 0, `${banner} refusals shown`);
  await shot(theo, '3-theo-reads-archived');
  // Nobody joins an archived channel (Sana is not a member).
  const sanaCtx = await signIn(browser, 'u-sana', 'social', 'participant');
  const joined = (await sanaCtx.request.post(`${PORTAL}/api/social/channels/${SLUG}/join`)).status();
  check('Sana cannot join it while archived (409)', joined === 409, String(joined));
  await sanaCtx.close();

  // Lena restores it.
  await lena.getByRole('button', { name: /Restore channel/ }).click();
  await lena.getByRole('button', { name: /^Restore$/ }).click();
  const theoOpen = await until(async () => (await composer(theo).count()) > 0, 20_000);
  check('restored: Theo\'s composer is back without a reload', !!theoOpen);
  const lenaOpen = await until(async () => (await composer(lena).count()) > 0);
  check('restored: Lena\'s composer is back', !!lenaOpen);
  await shot(lena, '4-lena-restored');
} catch (err) {
  check('the walk ran to the end', false, err.message);
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 'social-channel-manage.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`social-channel-manage: ${results.length - failed}/${results.length} checks passed; results in ${OUT}`);
process.exit(failed ? 1 : 0);
