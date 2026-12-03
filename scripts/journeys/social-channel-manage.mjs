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
// composer comes back. Theo, now on #general, sees #design-reviews' unread count
// after Lena posts, and it clears when he opens the channel (CM-6). Theo sends a
// line with a file; Mira, a Social admin, removes it from the message's menu with
// a required reason (CM-8, CM-25): Mira, Lena, Theo and Farah all see "Removed by
// Mira" in its place, Theo (the author) and Lena (the owner) see the reason and
// Farah (a member) does not, Theo reads the reason at /removals and has a bell item, the file answers not-found, and the
// Configuration table lists the removal without the message's text. On
// #moderators the last owner still cannot leave. Then (S-2, CM-9, CM-31): the
// composer and the moderation log name #design-crit by its new name; Lena
// removes Theo from a team with a reason, confirmed in the row, and his bell,
// the team's channel and the log all say so; Mira sets channel creation to
// community admins only and Lena is refused a new channel. Exit 0 when every check holds,
// 1 otherwise.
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
const MOD_TEXT = `Pricing sheet for the crit, numbers inside ${Date.now().toString(36)}`;
const MOD_FILE = 'crit-pricing.txt';
const MOD_REASON = 'Pricing is confidential: it goes in the finance channel';
/** Picks files through the composer's own attach control (the file chooser it opens). */
async function pick(page, files) {
  const dock = page.locator('[data-testid="social-chat-composer-dock"]');
  await composer(page).first().click();
  await sleep(300);
  const attach = dock.getByRole('button', { name: /attach/i }).first();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), attach.click()]);
  await chooser.setFiles(files);
}
const unreadOf = async (ctx, slug) => ((await (await ctx.request.get(`${PORTAL}/api/social/channels`)).json()).channels.find((c) => c.slug === slug) ?? {}).unreadCount;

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

  // ── Unread (CM-6): Theo moves to #general; Lena posts in the channel; his row counts it. ──
  await theo.goto(`${PORTAL}/social/channels/general`, { waitUntil: 'domcontentloaded' });
  await composer(theo).first().waitFor({ timeout: 30_000 });
  await sleep(1_500);
  await composer(lena).first().click();
  await lena.keyboard.type('Crit moves to Thursday this week');
  await lena.keyboard.press('Enter');
  const counted = await until(async () => ((await unreadOf(theoCtx, SLUG)) ?? 0) >= 1, 20_000);
  check('Theo, on #general, has an unread count on #design-crit after Lena posts', !!counted, `unreadCount ${await unreadOf(theoCtx, SLUG)}`);
  await theo.reload({ waitUntil: 'domcontentloaded' });
  await composer(theo).first().waitFor({ timeout: 30_000 });
  const badge = await until(async () => {
    const row = theo.locator('nav, aside, [role="navigation"]').locator('a, button, [role="option"], li').filter({ hasText: 'design-crit' }).first();
    return /\b[1-9]\d*\b/.test(await row.innerText().catch(() => ''));
  }, 15_000);
  check('and the rail row shows the count as its badge', !!badge);
  await shot(theo, '4b-theo-unread-badge');
  await theo.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  await composer(theo).first().waitFor({ timeout: 30_000 });
  const cleared = await until(async () => (await unreadOf(theoCtx, SLUG)) === 0, 20_000);
  check('opening the channel clears Theo\'s count', !!cleared, `unreadCount ${await unreadOf(theoCtx, SLUG)}`);

  // ── A Social admin removes Theo's message with a reason (CM-8, CM-25). ──
  await pick(theo, [{ name: MOD_FILE, mimeType: 'text/plain', buffer: Buffer.from('Q3 list prices\n') }]);
  await sleep(500);
  await composer(theo).first().click();
  await theo.keyboard.type(MOD_TEXT);
  await theo.keyboard.press('Enter');
  const posted = await until(async () => (await lena.getByText(MOD_TEXT).count()) > 0, 20_000);
  check('Theo sends a line with a file; Lena sees it', !!posted);
  const listing = await until(async () => {
    const files = (await (await theoCtx.request.get(`${PORTAL}/api/uploads?channel=${encodeURIComponent(`social:ch:${SLUG}`)}`)).json()).files ?? [];
    return files.find((f) => f.name === MOD_FILE) ?? null;
  }, 15_000);
  const fileUrl = listing?.url ?? null;
  const messageId = listing?.messageId ?? await until(async () => {
    const res = await (await theoCtx.request.get(`${PORTAL}/api/social/channels/${SLUG}`)).json();
    return (res.messages ?? res.recent ?? []).find((m) => m.message === MOD_TEXT)?.id ?? null;
  }, 10_000);
  check('the message and its file are found', !!messageId && !!fileUrl, `id ${messageId ?? 'none'}; file ${fileUrl ? 'listed' : 'not listed'}`);
  const miraCtxMod = await signIn(browser, 'u-mira', 'social', 'community-admin');
  const farahCtx = await signIn(browser, 'u-farah', 'social', 'participant');
  const farah = await farahCtx.newPage();
  await farah.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  const miraPage = await miraCtxMod.newPage();
  await miraPage.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  await composer(miraPage).first().waitFor({ timeout: 30_000 });
  // Mira removes it from the message's menu (ui-components 2.554.0): the reason field opens in the row.
  const panel = (page) => page.getByTestId('social-chat-panel').first();
  const offered = await until(async () => (await panel(miraPage).getByText(MOD_TEXT).count()) > 0, 20_000);
  check('Mira, a Social admin, sees Theo\'s line', !!offered);
  const modRow = panel(miraPage).getByTestId('message-row').filter({ hasText: MOD_TEXT }).first();
  await modRow.hover();
  await modRow.getByTestId('message-row-actions-toggle').click().catch(() => undefined);
  const removeButton = miraPage.locator('[data-testid="message-actions-remove"]:visible').first();
  const hasControl = await until(async () => (await removeButton.count()) > 0, 10_000);
  check('her message menu offers "Remove message"', !!hasControl);
  await removeButton.click().catch(() => undefined);
  const reasonField = miraPage.getByTestId('message-remove-reason').first();
  await reasonField.waitFor({ timeout: 10_000 }).catch(() => undefined);
  await shot(miraPage, '4c-mira-remove-reason');
  // ui-components 2.554.1: while the reason field is open the row's hover toolbar is hidden and the confirmation
  // takes the row's full width, so the field ends inside the panel with no toolbar column at its edge.
  const fit = await (async () => {
    const toolbar = await modRow.locator('[data-testid="message-row-actions-toggle"]:visible, [data-testid="message-actions"]:visible').count();
    const f = await reasonField.boundingBox(); const r = await modRow.boundingBox(); const pn = await panel(miraPage).boundingBox();
    const inside = !!(f && r && pn && f.x + f.width <= pn.x + pn.width + 1 && f.x + f.width <= r.x + r.width + 1);
    const share = f && r ? Math.round((f.width / r.width) * 100) : 0;
    return { toolbar, inside, share };
  })();
  check('the reason field fits its row, with no toolbar column beside it', fit.toolbar === 0 && fit.inside,
    `toolbar ${fit.toolbar}, inside ${fit.inside}, field ${fit.share}% of the row`);
  const confirmBefore = await miraPage.getByTestId('message-remove-confirm').first().isDisabled().catch(() => null);
  check('the reason is required: Remove is off until she writes one', confirmBefore === true, `disabled ${confirmBefore}`);
  await reasonField.fill(MOD_REASON).catch(() => undefined);
  await miraPage.getByTestId('message-remove-confirm').first().click().catch(() => undefined);
  await panel(miraPage).locator('[data-testid="message-removed-label"]').first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  // In the conversation's rows (the rail's preview line is the list's, refetched on its own schedule).
  const shownText = (page) => panel(page).getByText(MOD_TEXT).filter({ hasNot: page.locator('[aria-live]') }).evaluateAll((els) => els.filter((e) => !e.closest('[aria-live]')).length);
  const removedLine = async (page) => (await panel(page).locator('[data-testid="message-removed-label"]').filter({ hasText: /Removed by Mira/ }).count()) > 0 && (await shownText(page)) === 0;
  const reasonShown = async (page) => (await panel(page).locator('[data-testid="message-removed-reason"]').filter({ hasText: MOD_REASON }).count()) > 0;
  for (const [who, page] of [['Mira', miraPage], ['Lena', lena], ['Theo', theo], ['Farah', farah]]) {
    check(`${who} sees "Removed by Mira…" in place of the line, without its text`, !!(await until(() => removedLine(page), 20_000)));
  }
  check('Theo, its author, sees the reason under it', !!(await until(() => reasonShown(theo), 15_000)));
  check('Lena, the channel\'s owner, sees the reason', !!(await until(() => reasonShown(lena), 15_000)));
  await sleep(1_500);
  check('Farah, a member who does not moderate, does not see the reason', !(await reasonShown(farah)));
  const farahControl = await (async () => {
    const row = panel(farah).getByTestId('message-row').filter({ hasText: /Crit moves to Thursday/ }).first();
    await row.hover().catch(() => undefined);
    await row.getByTestId('message-row-actions-toggle').click().catch(() => undefined);
    const menu = await farah.locator('[data-testid="message-actions"]:visible').count();
    const n = await farah.locator('[data-testid="message-actions-remove"]:visible').count();
    await farah.keyboard.press('Escape');
    return { menu, n };
  })();
  check('and Farah is offered no "Remove message" on Lena\'s line (her menu opens)', farahControl.menu > 0 && farahControl.n === 0, `menu ${farahControl.menu}, remove ${farahControl.n}`);
  // The removed row's date is the short form (ui-components 2.554.1 removedByLabel), not the long weekday one.
  const removedLabel = ((await panel(theo).locator('[data-testid="message-removed-label"]').filter({ hasText: /Removed by Mira/ }).first().innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
  check('the removed row\'s date is short', !!removedLabel && !/(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)/.test(removedLabel) && removedLabel.length <= 60, `"${removedLabel}"`);
  // The chat panel's screen-reader announcer no longer keeps the removed text (ui-components 2.554.1).
  for (const [who, page] of [['Lena', lena], ['Theo', theo]]) {
    const announcer = page.locator('#chat-panel-announcer, [data-testid="chat-panel-announcer"]');
    const held = await announcer.getByText(MOD_TEXT).count();
    const said = ((await announcer.allInnerTexts().catch(() => [])).join(' ').replace(/\s+/g, ' ').trim()).slice(0, 80);
    check(`${who}'s chat announcer does not hold the removed text`, held === 0, `announcer "${said}"`);
  }
  await shot(farah, '4c-farah-message-removed');
  await shot(lena, '4c-lena-message-removed');
  await shot(theo, '4c-theo-message-removed');
  const reasons = (await (await theoCtx.request.get(`${PORTAL}/api/social/channels/${SLUG}/removals`)).json()).removals ?? [];
  check('Theo reads the reason at /removals', reasons.some((r) => r.reason === MOD_REASON), `${reasons.length} removals`);
  const bell = await until(async () => {
    const items = (await (await theoCtx.request.get(`${PORTAL}/api/notifications/unread`)).json()).notifications ?? [];
    return items.find((n) => n.payload?.kind === 'message-removed') ?? null;
  }, 15_000);
  check('Theo has a bell item naming who removed it, where and why', !!bell && /Mira/.test(bell.title) && bell.title.includes('#design-crit') && (bell.body ?? '').includes(MOD_REASON)
    && bell.action?.href === `/social/channels/${SLUG}`, bell ? `${bell.title} / ${bell.body}` : 'no item');
  const miraItems = (await (await miraCtxMod.request.get(`${PORTAL}/api/notifications/unread`)).json()).notifications ?? [];
  check('Mira, who removed it, has no such item', !miraItems.some((n) => n.payload?.kind === 'message-removed'));
  const fileStatus = fileUrl ? (await theoCtx.request.get(fileUrl.startsWith('http') ? fileUrl : `${PORTAL}${fileUrl}`)).status() : 0;
  check('the message\'s file answers not-found', fileStatus === 404, `GET → ${fileStatus}`);
  await miraPage.goto(`${PORTAL}/social/configuration`, { waitUntil: 'domcontentloaded' });
  const table = miraPage.getByTestId('social-moderation-log');
  const listedRemoval = await until(async () => (await table.getByText(MOD_REASON).count()) > 0, 20_000);
  const tableText = await table.innerText().catch(() => '');
  check('the Configuration table lists the removal with its reason, not the message\'s text', !!listedRemoval && !tableText.includes(MOD_TEXT) && !tableText.includes('numbers inside'), `${tableText.length} chars`);
  await table.scrollIntoViewIfNeeded().catch(() => undefined);
  await shot(miraPage, '4d-mira-configuration-moderation');
  await miraCtxMod.close();
  await farahCtx.close();

  // ── Members (CM-24, CM-36) on #moderators: private, Lena's, with Mira. ──
  const PRIV = 'moderators';
  const theoReads = async () => (await theoCtx.request.get(`${PORTAL}/api/social/channels/${PRIV}`)).status();
  check('Theo cannot read the private #moderators before he is added (404)', (await theoReads()) === 404);
  await lena.goto(`${PORTAL}/social/channels/${PRIV}`, { waitUntil: 'domcontentloaded' });
  await composer(lena).first().waitFor({ timeout: 30_000 });
  await openMenuItem(lena, 'social-channel-open-members');
  const pane = lena.getByTestId('social-channel-members');
  await pane.waitFor({ timeout: 10_000 });
  const rowsBefore = await pane.locator('tbody tr').count();
  check('the Members pane lists the channel\'s two members, with no dialog', rowsBefore === 2 && (await lena.locator('[role="dialog"], [aria-modal="true"]').count()) === 0, `${rowsBefore} rows`);
  // The only owner cannot leave while Mira remains.
  const leaveDisabled = await pane.getByRole('button', { name: /^Leave/ }).isDisabled();
  const leaveHint = await pane.getByText(/hand ownership/i).count();
  check('Lena, its only owner, cannot leave yet and is told to hand ownership first', leaveDisabled && leaveHint > 0);
  const leaveRefused = (await lenaCtx.request.post(`${PORTAL}/api/social/channels/${PRIV}/leave`)).status();
  check('and the route refuses her leaving while she is the last owner (409)', leaveRefused === 409, String(leaveRefused));
  // Lena adds Theo.
  const picker = pane.getByLabel('Add a person');
  await picker.click();
  await picker.fill('Theo');
  await lena.getByRole('option', { name: /Theo Chang/ }).first().click();
  const added = await until(async () => (await pane.locator('tbody tr', { hasText: 'Theo Chang' }).count()) > 0);
  check('Lena adds Theo: he is listed', !!added);
  check('and Theo can now read #moderators', (await until(async () => (await theoReads()) === 200)) === true);
  await theo.goto(`${PORTAL}/social/channels/${PRIV}`, { waitUntil: 'domcontentloaded' });
  const theoIn = await until(async () => (await composer(theo).count()) > 0, 30_000);
  check('Theo opens #moderators and can post in it', !!theoIn);
  const addedNotice = await until(async () => (await theo.getByText(/added Theo Chang/).count()) > 0);
  check('the channel says who added him', !!addedNotice);
  await shot(lena, '5-lena-members-pane');
  // Lena removes Theo, confirmed in place.
  const row = pane.locator('tbody tr', { hasText: 'Theo Chang' });
  await row.getByRole('button', { name: 'Remove' }).click();
  await row.getByRole('group').getByRole('button', { name: /^Remove$/ }).click();
  const gone = await until(async () => (await pane.locator('tbody tr', { hasText: 'Theo Chang' }).count()) === 0);
  check('Lena removes Theo after an in-place question', !!gone);
  check('Theo can no longer read #moderators (404)', (await until(async () => (await theoReads()) === 404)) === true);
  await theo.reload({ waitUntil: 'domcontentloaded' });
  const unavailable = await until(async () => (await theo.getByTestId('social-channel-missing').count()) > 0, 20_000);
  check('Theo\'s page now says #moderators is not available', !!unavailable);
  await shot(theo, '6-theo-removed');
  // Lena hands ownership to Mira, confirmed and recorded; then she may leave.
  const miraRow = pane.locator('tbody tr', { hasText: 'Mira' });
  await miraRow.getByRole('button', { name: 'Make owner' }).click();
  await miraRow.getByRole('group').getByRole('button', { name: /Hand over/ }).click();
  const handed = await until(async () => (await lena.getByText(/handed ownership (of the channel )?to Mira/).count()) > 0);
  check('Lena hands ownership to Mira; the channel records it', !!handed);
  const leave = pane.getByRole('button', { name: /^Leave/ });
  await until(async () => !(await leave.isDisabled()));
  await leave.click();
  await pane.getByRole('group').getByRole('button', { name: /^Leave$/ }).click();
  const left = await until(async () => (await lena.evaluate(async (s) => (await fetch(`/api/social/channels/${s}`, { credentials: 'include' })).status, PRIV)) === 404);
  check('Lena leaves after an in-place question, and the private channel closes to her', !!left);
  await shot(lena, '7-lena-left');
  // Mira, its last member, leaves: it is archived, not left listed with nobody in it.
  const miraCtx = await signIn(browser, 'u-mira', 'social', 'community-admin');
  const miraLeft = (await miraCtx.request.post(`${PORTAL}/api/social/channels/${PRIV}/leave`)).status();
  const after = await (await miraCtx.request.get(`${PORTAL}/api/social/channels`)).json();
  const listed = after.channels.find((c) => c.slug === PRIV);
  check('the last member leaving archives it with the reason "last member left"', miraLeft === 200 && (!listed || listed.archiveReason === 'last member left'),
    listed ? `listed: archived ${!!listed.archivedAt}, ${listed.archiveReason}` : 'no longer listed to her (private, no members)');

  // ── A renamed channel is named by its current name everywhere (S-2). ──
  await lena.goto(`${PORTAL}/social/channels/${SLUG}`, { waitUntil: 'domcontentloaded' });
  await composer(lena).first().waitFor({ timeout: 30_000 });
  const dockHtml = await lena.locator('[data-testid="social-chat-composer-dock"]').first().innerHTML().catch(() => '');
  check('the composer invites a message to #design-crit, not the old slug', dockHtml.includes(`Message ${NEW_HANDLE}`) && !dockHtml.includes(`Message #${SLUG}`),
    (dockHtml.match(/Message #[a-z-]+/) ?? ['no placeholder'])[0]);
  const miraPage2 = await miraCtx.newPage();
  await miraPage2.goto(`${PORTAL}/social/configuration`, { waitUntil: 'domcontentloaded' });
  const logTable = miraPage2.getByTestId('social-moderation-log');
  const named = await until(async () => (await logTable.getByText(NEW_HANDLE).count()) > 0, 20_000);
  const logText = await logTable.innerText().catch(() => '');
  check('the moderation log names the channel #design-crit, not its slug', !!named && !logText.includes(`#${SLUG}`));

  // ── Removing someone from a team is confirmed and announced (CM-31). ──
  const team = (await (await lenaCtx.request.post(`${PORTAL}/api/social/teams`, { data: { name: 'Crit crew', visibility: 'org' } })).json()).team;
  for (const userId of ['u-theo', 'u-sana']) await lenaCtx.request.post(`${PORTAL}/api/social/teams/${team.teamId}/members`, { data: { userId } });
  const theoRefused = (await theoCtx.request.delete(`${PORTAL}/api/social/teams/${team.teamId}/members/u-sana`)).status();
  check('Theo, a member who does not own the team, is refused removing Sana (403)', theoRefused === 403, String(theoRefused));
  const lastOwner = (await lenaCtx.request.delete(`${PORTAL}/api/social/teams/${team.teamId}/members/u-lena`)).status();
  check('Lena, the team\'s only owner, cannot remove herself (409)', lastOwner === 409, String(lastOwner));
  await lena.goto(`${PORTAL}/social/teams?team=${encodeURIComponent(team.teamId)}`, { waitUntil: 'domcontentloaded' });
  const teamPane = lena.getByTestId('social-team-members');
  await teamPane.waitFor({ timeout: 20_000 });
  check('the team\'s only owner has no Remove on her own row', (await teamPane.getByTestId('social-team-member-remove-u-lena').count()) === 0);
  await teamPane.getByTestId('social-team-member-remove-u-theo').click();
  const ask = teamPane.getByTestId('social-team-member-confirm-u-theo');
  await ask.waitFor({ timeout: 10_000 });
  check('Remove asks in the row, with no dialog', (await lena.locator('[role="dialog"], [aria-modal="true"]').count()) === 0 && (await ask.getByText(/Remove Theo Chang from Crit crew\?/).count()) > 0);
  await teamPane.getByTestId('social-team-member-reason-u-theo').fill('Moving to the platform team');
  await shot(lena, '8-lena-team-remove-confirm');
  await teamPane.getByTestId('social-team-member-confirm-remove-u-theo').click();
  const teamGone = await until(async () => (await teamPane.locator('li', { hasText: 'Theo Chang' }).count()) === 0);
  check('Theo leaves the list after Lena confirms', !!teamGone);
  const teamBell = await until(async () => {
    const items = (await (await theoCtx.request.get(`${PORTAL}/api/notifications/unread`)).json()).notifications ?? [];
    return items.find((n) => n.payload?.kind === 'team-member-removed') ?? null;
  }, 15_000);
  check('Theo\'s bell names the team and who removed him, with the reason', !!teamBell && /Lena/.test(teamBell.title) && teamBell.title.includes('Crit crew') && (teamBell.body ?? '').includes('Moving to the platform team'),
    teamBell ? `${teamBell.title} / ${teamBell.body}` : 'no item');
  await lena.goto(`${PORTAL}/social/teams?channel=${encodeURIComponent(`social:team:${team.slug}:general`)}`, { waitUntil: 'domcontentloaded' });
  const teamNotice = await until(async () => (await lena.getByText(/removed Theo Chang from the team/).count()) > 0, 20_000);
  check('the team\'s channel says Lena removed Theo from the team', !!teamNotice);
  await shot(lena, '9-lena-team-channel-notice');
  await miraPage2.reload({ waitUntil: 'domcontentloaded' });
  const teamLogged = await until(async () => (await miraPage2.getByTestId('social-moderation-log').getByText('Removed from the team').count()) > 0, 20_000);
  check('the moderation log lists the team removal', !!teamLogged);

  // ── S-7 (SW-10): Create a channel and Create a team open in the page, not in a popover or dialog. ──
  const dialogsOn = (page) => page.locator('[role="dialog"], [aria-modal="true"]').count();
  const clickAction = async (page, testId) => {
    const direct = page.getByTestId(testId).first();
    if (await direct.isVisible().catch(() => false)) { await direct.click(); return; }
    // A rail heading's actions may sit behind its ⋯ menu.
    await direct.evaluate((el) => el.click());
  };
  await miraPage2.goto(`${PORTAL}/social/channels`, { waitUntil: 'domcontentloaded' });
  await miraPage2.getByTestId('social-create-channel').first().waitFor({ state: 'attached', timeout: 20_000 });
  await clickAction(miraPage2, 'social-create-channel');
  const channelForm = miraPage2.getByTestId('social-create-channel-dialog-section');
  const channelFormShown = await until(async () => channelForm.isVisible(), 10_000);
  check('Create a channel opens as a section in the page, with no dialog', !!channelFormShown && (await dialogsOn(miraPage2)) === 0
    && (await miraPage2.getByTestId('social-chat-pane').getByTestId('social-create-channel-dialog-section').count()) === 1);
  await shot(miraPage2, '09a-create-channel-in-page');
  await miraPage2.getByTestId('social-create-channel-dialog-cancel').click();
  check('Cancel closes the channel form', !!(await until(async () => (await channelForm.count()) === 0, 5_000)));
  await miraPage2.goto(`${PORTAL}/social/teams`, { waitUntil: 'domcontentloaded' });
  await miraPage2.getByTestId('social-team-tree-create-team').first().waitFor({ state: 'attached', timeout: 20_000 });
  await clickAction(miraPage2, 'social-team-tree-create-team');
  const teamForm = miraPage2.getByTestId('social-create-team-dialog-section');
  const teamFormShown = await until(async () => teamForm.isVisible(), 10_000);
  check('Create a team opens as a section in the page, with no dialog', !!teamFormShown && (await dialogsOn(miraPage2)) === 0);
  await shot(miraPage2, '09b-create-team-in-page');
  await teamForm.press('Escape');
  check('Escape closes the team form', !!(await until(async () => (await teamForm.count()) === 0, 5_000)));
  await miraPage2.goto(`${PORTAL}/social/configuration`, { waitUntil: 'domcontentloaded' });

  // ── Configuration's first setting: who creates channels (CM-9). ──
  const lenaSets = (await lenaCtx.request.patch(`${PORTAL}/api/social/settings`, { data: { channelCreation: 'admins' } })).status();
  check('a moderator cannot change the setting (403)', lenaSets === 403, String(lenaSets));
  const setting = miraPage2.getByTestId('social-setting-channel-creation');
  await setting.waitFor({ timeout: 20_000 });
  await setting.getByText('Community admins only').click();
  const flipped = await until(async () => (await setting.getAttribute('data-value')) === 'admins', 10_000);
  check('Mira switches channel creation to community admins only, in place', !!flipped);
  const loggedSetting = await until(async () => (await miraPage2.getByTestId('social-moderation-log').getByText('Changed a setting').count()) > 0, 10_000);
  check('the change is in the moderation log below the setting', !!loggedSetting);
  await miraPage2.getByTestId('social-configuration-settings').scrollIntoViewIfNeeded().catch(() => undefined);
  await shot(miraPage2, '10-mira-configuration-setting');
  const lenaCreates = (await lenaCtx.request.post(`${PORTAL}/api/social/channels`, { data: { name: 'Night crit' } })).status();
  check('Lena, a moderator, is refused a new channel while it is admins only (403)', lenaCreates === 403, String(lenaCreates));
  await lena.goto(`${PORTAL}/social/channels`, { waitUntil: 'domcontentloaded' });
  await sleep(3_000);
  check('and her channel list offers no Create', (await lena.getByTestId('social-create-channel').count()) === 0);
  await miraCtx.request.patch(`${PORTAL}/api/social/settings`, { data: { channelCreation: 'moderators' } });
  await miraCtx.close();
} catch (err) {
  check('the walk ran to the end', false, err.message);
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 'social-channel-manage.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`social-channel-manage: ${results.length - failed}/${results.length} checks passed; results in ${OUT}`);
process.exit(failed ? 1 : 0);
