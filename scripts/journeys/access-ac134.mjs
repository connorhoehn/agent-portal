#!/usr/bin/env node
// Piece AC134 (ledger AC-1, AC-3, AC-4; audit PA-7, PA-13, PA-20, PA-21, PA-24, PA-25, PA-30), beside access-ac5.mjs.
//   AC1.a  Priya changes a catalog item's default duration on Configuration; the trail shows it and Export downloads it as CSV
//   AC1.b  Priya makes a sensitive item not sensitive: it asks for a reason and waits; Malik approves it in place
//   AC3.a  Rhea's 24-hour grant is moved into its warning window with the mock's Access clock; the sweep warns it
//   AC3.b  Rhea asks to renew it on the record; the renewal is approved and continues the grant (the old record reads renewed)
//   AC3.c  the renewal is revoked; its record says "Revoked", never "Expires in"
//   AC4.a  Omar asks Rhea a question; she answers on the record and the step returns to Omar with the answer shown
//   AC4.b  Priya closes a review campaign early with a reason
//   AC4.c  revoking Kofi's only role says so before it is confirmed (AC-6: in his row, not a dialog)
//   AC6.a  (ledger AC-6) New campaign opens as a section of the Reviews page, not a drawer, and says what it does not cover
//   AC6.b  keeping a grant confirms in its row; revoking Kofi's only role goes through in his row with its reason
//   AC7.a  (ledger AC-7) Revoke's reason and question open on their own line under the row: the table never scrolls sideways at 1440 or 1280
//   AC7.b  (AC-7) keeping a grant takes an optional comment, and the trail shows it
//   AC6.c  the trail filters by whose access an event is about, and Export downloads that same set
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4430 JOURNEY_PORTAL_PORT=5430 node ../scripts/journeys/run-demo-moments.mjs --journey access-ac134
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5430';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4430';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'ac134-'));
fs.mkdirSync(out, { recursive: true });

const HOUR = 3_600_000;
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
const ROLES = { 'u-priya': 'access-admin', 'u-malik': 'access-admin', 'u-rhea': 'requester' };
const contexts = new Map();
async function signIn(userId) {
  if (contexts.has(userId)) return contexts.get(userId);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { role: ROLES[userId] ?? 'approver' } });
  assert.equal(switched.status(), 200, `${userId} in access: ${switched.status()}`);
  contexts.set(userId, context);
  return context;
}
const open = async (context, url, ready) => {
  const page = await context.newPage();
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  if (ready) {
    try { await ready(page).waitFor({ timeout: 40_000 }); } catch (e) {
      await page.screenshot({ path: path.join(out, `fail-${url.replace(/[^a-z0-9]+/gi, '-')}.png`) }).catch(() => {});
      throw e;
    }
  }
  return page;
};
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const api = async (context, method, url, data) => {
  const res = await context.request.fetch(`${portal}${url}`, { method, ...(data ? { data } : {}) });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status(), body };
};
const confirmIn = async (page, testid) => { await page.getByTestId(testid).click(); await page.getByTestId(`${testid}-confirm`).click(); };

/** Approve every step of a request, each by the first person the server lists as eligible. */
async function approveAll(id) {
  const priya = await signIn('u-priya');
  for (let i = 0; i < 5; i++) {
    const r = (await api(priya, 'GET', `/api/access/requests/${id}`)).body;
    const cur = r.steps.find((s) => s.status === 'current');
    if (!cur) return r;
    const who = await signIn(cur.eligible[0].id);
    const res = await api(who, 'POST', `/api/access/requests/${id}/steps/${cur.step}/decide`, { decision: 'approve' });
    assert.equal(res.status, 200, `step ${cur.step} by ${cur.eligible[0].id}: ${JSON.stringify(res.body).slice(0, 200)}`);
  }
  throw new Error('the chain did not finish');
}

let grantId = null;
let renewalId = null;
try {
  const priya = await signIn('u-priya');
  const malik = await signIn('u-malik');
  let rhea = await signIn('u-rhea');

  await step('AC1.a', async () => {
    const page = await open(priya, '/access/configuration', (p) => p.getByTestId('access-config-duration-role:orgiq:sme'));
    await page.getByTestId('access-config-duration-role:orgiq:sme').click();
    await page.getByRole('option', { name: '7 days' }).first().click();
    await page.getByTestId('access-configuration-save').click();
    await page.getByText('Configuration saved').first().waitFor({ timeout: 15_000 });
    await page.goto(`${portal}/access/audit`, { waitUntil: 'domcontentloaded' });
    const row = page.getByTestId('access-audit-table').getByText(/Catalog changed/).first();
    await row.waitFor({ timeout: 30_000 });
    const file = await shot(page, 'AC1a-trail-shows-catalog-change');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), page.getByTestId('access-audit-export').click()]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    await page.close();
    const line = csv.split('\r\n').find((l) => l.includes('catalog-updated')) ?? '';
    return { ok: /Priya Venkataraman,catalog-updated,Catalog · SME in Work,"?30d, not sensitive"?,"?7d, not sensitive"?/.test(line), detail: `export ${download.suggestedFilename()}: "${line.slice(0, 120)}"; ${file}` };
  });

  await step('AC1.b', async () => {
    const id = 'role:assessment:lead-assessor';
    const page = await open(priya, '/access/configuration', (p) => p.getByTestId(`access-config-sensitive-${id}`));
    await page.getByTestId(`access-config-sensitive-${id}`).click();
    const save = page.getByTestId('access-configuration-save');
    const blockedWithoutReason = await save.isDisabled();
    await page.getByTestId('access-configuration-reason').fill('Lead assessors rotate weekly now; the extra step adds a day for nothing.');
    await save.click();
    await page.getByTestId('access-config-pending-table').waitFor({ timeout: 15_000 });
    const asked = await shot(page, 'AC1b-change-waits-for-second-admin');
    await page.close();
    const stillSensitive = (await api(priya, 'GET', '/api/access/configuration')).body.items.find((i) => i.id === id).sensitive;
    const mpage = await open(malik, '/access/configuration', (p) => p.getByTestId(`access-config-pending-approve-${id}`));
    await confirmIn(mpage, `access-config-pending-approve-${id}`);
    await mpage.getByText('Change approved').first().waitFor({ timeout: 15_000 });
    const approved = await shot(mpage, 'AC1b-malik-approved');
    await mpage.close();
    const after = (await api(priya, 'GET', '/api/access/configuration')).body.items.find((i) => i.id === id);
    const trail = (await api(priya, 'GET', '/api/access/audit?kind=catalog-change-proposed,catalog-change-approved')).body.items.map((e) => `${e.kind}:${e.actor?.displayName}`);
    return { ok: blockedWithoutReason && stillSensitive && after.sensitive === false && !after.pendingChange && trail.length === 2,
      detail: `save blocked without a reason: ${blockedWithoutReason}; still sensitive while waiting: ${stillSensitive}; trail ${trail.join(', ')}; ${asked}, ${approved}` };
  });

  await step('AC3.a', async () => {
    const filed = await api(rhea, 'POST', '/api/access/requests', { itemId: 'role:pipelines:operator', duration: '24h', justification: 'Covering the pipelines rota for a day while Kofi is out.' });
    assert.equal(filed.status, 201, JSON.stringify(filed.body).slice(0, 200));
    grantId = filed.body.id;
    const live = await approveAll(grantId);
    const early = await api(rhea, 'POST', `/api/access/requests/${grantId}/renew`, { justification: 'Kofi is out another day; the rota still needs cover.' });
    const clock = await api(rhea, 'POST', '/api/__mock/access/clock', { offsetMs: 19 * HOUR, sweep: true });
    const r = (await api(rhea, 'GET', `/api/access/requests/${grantId}`)).body;
    return { ok: live.status === 'active' && early.status === 409 && clock.body.sweep?.warned?.includes(grantId) && r.can.renew === true,
      detail: `active ${live.status}; renew before the window ${early.status} "${early.body.error}"; clock +19h warned ${JSON.stringify(clock.body.sweep?.warned)}; can.renew ${r.can.renew}, ${Math.round(r.expiresInMs / 60000)} min left` };
  });

  await step('AC3.b', async () => {
    const page = await open(rhea, `/access/requests/${grantId}`, (p) => p.getByTestId('access-request-renew-section'));
    const expiry = await page.getByTestId('access-request-expiry').innerText();
    await page.getByTestId('access-request-renew-reason').fill('Kofi is out another day; the rota still needs cover.');
    const asking = await shot(page, 'AC3b-renew-in-warning-window');
    await confirmIn(page, 'access-request-renew');
    await page.waitForURL(/\/access\/requests\/req-/, { timeout: 15_000 });
    renewalId = page.url().split('/').pop();
    await page.close();
    const oldEnd = (await api(rhea, 'GET', `/api/access/requests/${grantId}`)).body.expiresAt;
    const renewed = await approveAll(renewalId);
    const old = (await api(rhea, 'GET', `/api/access/requests/${grantId}`)).body;
    const p2 = await open(rhea, `/access/requests/${grantId}`, (p) => p.getByTestId('access-request-renewal-link'));
    const oldLine = await p2.getByTestId('access-request-expiry').innerText();
    const file = await shot(p2, 'AC3b-old-record-renewed');
    await p2.close();
    const continues = Date.parse(renewed.expiresAt) - Date.parse(oldEnd) === 24 * HOUR;
    return { ok: renewalId !== grantId && renewed.status === 'active' && old.status === 'renewed' && continues,
      detail: `before: "${expiry}"; renewal ${renewalId} ${renewed.status}, starts where the old ends: ${continues}; old ${old.status} "${oldLine}"; ${asking}, ${file}` };
  });

  await step('AC3.c', async () => {
    const res = await api(priya, 'POST', `/api/access/requests/${renewalId}/revoke`, { reason: 'Kofi is back; the cover ends today.' });
    // A revocation signs the beneficiary out (her session epoch moves): she signs in again.
    await contexts.get('u-rhea').close(); contexts.delete('u-rhea');
    const page = await open(await signIn('u-rhea'), `/access/requests/${renewalId}`, (p) => p.getByTestId('access-request-expiry'));
    const line = await page.getByTestId('access-request-expiry').innerText();
    const file = await shot(page, 'AC3c-revoked-no-expiry');
    const expiresShown = await page.getByText(/Expires in/).count();
    await page.close();
    // The Access clock back to the browser's, so later records read "just now", not "in 19h".
    await api(priya, 'POST', '/api/__mock/access/clock', { offsetMs: 0 });
    return { ok: res.status === 200 && /^Revoked/.test(line) && expiresShown === 0, detail: `revoke ${res.status}; record says "${line}"; ${file}` };
  });

  await step('AC4.a', async () => {
    rhea = await signIn('u-rhea');
    let filed = null;
    for (const itemId of ['role:assessment:assessor', 'role:social:participant', 'role:pipelines:author']) {
      filed = await api(rhea, 'POST', '/api/access/requests', { itemId, duration: '7d', justification: 'I am joining the spring cohort and need to enter scores.' });
      if (filed.status === 201) break;
    }
    assert.equal(filed.status, 201, JSON.stringify(filed.body).slice(0, 200));
    const id = filed.body.id;
    const cur = filed.body.steps.find((s) => s.status === 'current');
    const asker = await signIn(cur.eligible[0].id);
    const asked = await api(asker, 'POST', `/api/access/requests/${id}/steps/${cur.step}/decide`, { decision: 'info', comment: 'Which cohort, and who is your lead assessor?' });
    assert.equal(asked.status, 200, JSON.stringify(asked.body).slice(0, 200));
    const page = await open(rhea, `/access/requests/${id}`, (p) => p.getByTestId('access-request-answer-form'));
    await page.getByTestId('access-request-answer').fill('The spring cohort; Dana Okafor leads it.');
    await page.getByTestId('access-request-answer-submit').click();
    await page.getByText(/Answer sent/).waitFor({ timeout: 15_000 });
    const answered = await shot(page, 'AC4a-rhea-answers');
    await page.close();
    const apage = await open(asker, `/access/requests/${id}`, (p) => p.getByTestId(`access-request-answer-${cur.step}`));
    const qa = await apage.getByTestId(`access-request-answer-${cur.step}`).innerText();
    const back = await shot(apage, 'AC4a-step-back-with-approver');
    await apage.close();
    const r = (await api(asker, 'GET', `/api/access/requests/${id}`)).body;
    const s = r.steps.find((x) => x.step === cur.step);
    return { ok: s.status === 'current' && r.can.decide && /Dana Okafor/.test(qa), detail: `asked by ${cur.eligible[0].displayName}; step ${s.status}, approver may decide ${r.can.decide}; shown "${qa.replace(/\s+/g, ' ').slice(0, 140)}"; ${answered}, ${back}` };
  });

  await step('AC4.b', async () => {
    const made = await api(priya, 'POST', '/api/access/reviews', { tenant: 'pipelines', title: 'Pipelines winter review' });
    assert.equal(made.status, 201, JSON.stringify(made.body).slice(0, 200));
    const id = made.body.review.id;
    const page = await open(priya, `/access/reviews/${id}`, (p) => p.getByTestId('access-review-close'));
    await page.getByTestId('access-review-close-reason').fill('The pipelines audit moved to next quarter.');
    await confirmIn(page, 'access-review-close-submit');
    await page.getByText('Closed early').first().waitFor({ timeout: 15_000 });
    const file = await shot(page, 'AC4b-campaign-closed-early');
    await page.close();
    const ev = (await api(priya, 'GET', '/api/access/audit?kind=review-closed')).body.items[0];
    return { ok: !!made.body.review.closesAt && /closed early/.test(ev?.reason ?? ''), detail: `deadline ${made.body.review.closesAt}; trail "${ev?.reason}"; ${file}` };
  });

  let spot = null;
  await step('AC4.c', async () => {
    const made = await api(priya, 'POST', '/api/access/reviews', { tenant: 'pipelines', title: 'Pipelines spot check' });
    spot = made.body;
    const kofi = made.body.items.find((i) => i.user.id === 'u-kofi');
    const page = await open(priya, `/access/reviews/${made.body.review.id}`, (p) => p.getByTestId(`access-review-revoke-${kofi.id}`));
    await page.getByTestId(`access-review-revoke-${kofi.id}`).click();
    const row = page.getByTestId(`access-review-revoke-row-${kofi.id}`);
    await row.waitFor({ timeout: 10_000 });
    await row.getByTestId('access-review-comment').fill('Left the pipelines rota this quarter.');
    await page.getByTestId(`access-review-revoke-confirm-${kofi.id}`).click();
    const ask = page.getByTestId(`access-review-revoke-confirm-${kofi.id}`);
    await page.getByTestId(`access-review-revoke-confirm-${kofi.id}-confirm`).waitFor({ timeout: 10_000 });
    const said = await ask.innerText();
    const dialogs = await page.getByRole('dialog').count();
    const file = await shot(page, 'AC4c-last-role-warning');
    await page.close();
    return { ok: kofi.lastRole === true && /only role/.test(said) && dialogs === 0, detail: `"${said.replace(/\s+/g, ' ').slice(0, 170)}"; dialogs ${dialogs}; ${file}` };
  });

  await step('AC6.a', async () => {
    const page = await open(priya, '/access/reviews', (p) => p.getByTestId('access-new-review'));
    await page.getByTestId('access-new-review').click();
    const section = page.getByTestId('access-review-new-section');
    await section.waitFor({ timeout: 10_000 });
    const text = await section.innerText();
    const dialogs = await page.getByRole('dialog').count();
    const file = await shot(page, 'AC6a-new-campaign-in-page');
    await page.close();
    return { ok: dialogs === 0 && /initiative memberships and sprint envelopes are not covered/.test(text), detail: `dialogs ${dialogs}; "${text.replace(/\s+/g, ' ').slice(0, 160)}"; ${file}` };
  });

  await step('AC6.b', async () => {
    assert.ok(spot, 'AC4.c made no campaign');
    const kofi = spot.items.find((i) => i.user.id === 'u-kofi');
    const other = spot.items.find((i) => i.user.id !== 'u-kofi' && i.can?.decide !== false && i.user.id !== 'u-priya');
    assert.ok(other, 'no second item to keep');
    const page = await open(priya, `/access/reviews/${spot.review.id}`, (p) => p.getByTestId(`access-review-keep-${other.id}`));
    await page.getByTestId(`access-review-keep-${other.id}`).click();
    await confirmIn(page, `access-review-keep-confirm-${other.id}`);
    await page.getByTestId('access-review-notice').filter({ hasText: 'Kept' }).waitFor({ timeout: 15_000 });
    await page.getByTestId(`access-review-revoke-${kofi.id}`).click();
    await page.getByTestId(`access-review-revoke-row-${kofi.id}`).getByTestId('access-review-comment').fill('Left the pipelines rota this quarter.');
    await confirmIn(page, `access-review-revoke-confirm-${kofi.id}`);
    const done = page.getByTestId('access-review-notice').filter({ hasText: 'Revoked' });
    await done.waitFor({ timeout: 15_000 });
    const said = await done.innerText();
    const file = await shot(page, 'AC6b-decided-in-rows');
    await page.close();
    const items = (await api(priya, 'GET', `/api/access/reviews/${spot.review.id}`)).body.items;
    const k = items.find((i) => i.id === kofi.id); const o = items.find((i) => i.id === other.id);
    return { ok: k?.decision === 'revoke' && o?.decision === 'keep', detail: `kept ${o?.user?.displayName}, revoked ${k?.user?.displayName}: "${said}"; ${file}` };
  });

  await step('AC7.a', async () => {
    const made = await api(priya, 'POST', '/api/access/reviews', { tenant: 'pipelines', title: 'Pipelines width check' });
    const item = made.body.items.find((i) => i.user.id !== 'u-priya' && i.can?.decide !== false);
    const page = await open(priya, `/access/reviews/${made.body.review.id}`, (p) => p.getByTestId(`access-review-revoke-${item.id}`));
    const seen = [];
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByTestId(`access-review-revoke-${item.id}`).click();
      const line = page.getByTestId(`access-review-revoke-row-${item.id}`);
      await line.waitFor({ timeout: 10_000 });
      await line.getByTestId('access-review-comment').fill('Moved to the platform team.');
      await page.getByTestId(`access-review-revoke-confirm-${item.id}`).click();
      await page.getByTestId(`access-review-revoke-confirm-${item.id}-confirm`).waitFor({ timeout: 10_000 });
      const m = await page.getByTestId('access-review-items').evaluate((el, id) => {
        const table = el.tagName === 'TABLE' ? el : el.querySelector('table');
        let box = table.parentElement;
        while (box && box !== document.body && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
        const lineEl = document.querySelector(`[data-testid="access-review-revoke-row-${id}"]`);
        const row = lineEl.closest('tr');
        return { scrolls: box.scrollWidth > box.clientWidth + 1 ? `${box.scrollWidth}>${box.clientWidth}` : null, ownRow: !!row && !row.querySelector('[data-testid^="access-review-keep-"]') };
      }, item.id);
      seen.push({ width, ...m, file: await shot(page, `AC7a-revoke-question-${width}`) });
      await page.getByRole('button', { name: 'Not now' }).first().click().catch(() => {});
      await page.getByRole('button', { name: 'Cancel', exact: true }).first().click().catch(() => {});
    }
    await page.close();
    return { ok: seen.every((s) => !s.scrolls && s.ownRow), detail: seen.map((s) => `${s.width}: scrolls ${s.scrolls ?? 'no'}; own line ${s.ownRow} (${s.file})`).join('; ') };
  });

  await step('AC7.b', async () => {
    const made = await api(priya, 'POST', '/api/access/reviews', { tenant: 'pipelines', title: 'Pipelines keep with a comment' });
    const item = made.body.items.find((i) => i.user.id !== 'u-priya' && i.can?.decide !== false);
    const said = 'Still on the pipelines on-call rota.';
    const page = await open(priya, `/access/reviews/${made.body.review.id}`, (p) => p.getByTestId(`access-review-keep-${item.id}`));
    await page.getByTestId(`access-review-keep-${item.id}`).click();
    await page.getByTestId(`access-review-keep-row-${item.id}`).getByTestId('access-review-comment').fill(said);
    await confirmIn(page, `access-review-keep-confirm-${item.id}`);
    await page.getByTestId('access-review-notice').filter({ hasText: 'Kept' }).waitFor({ timeout: 15_000 });
    const file = await shot(page, 'AC7b-kept-with-comment');
    await page.close();
    const ev = (await api(priya, 'GET', '/api/access/audit?kind=review-kept')).body.items.find((e) => (e.reason ?? '').includes(said));
    const tpage = await open(priya, '/access/audit', (p) => p.getByTestId('access-audit-table').getByRole('row').nth(1));
    const shown = await tpage.getByTestId('access-audit-table').getByText(said, { exact: false }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const tfile = await shot(tpage, 'AC7b-trail-shows-comment');
    await tpage.close();
    return { ok: !!ev && shown, detail: `trail "${ev?.reason}"; shown on the Audit page ${shown}; ${file}, ${tfile}` };
  });

  await step('AC6.c', async () => {
    const page = await open(priya, '/access/audit', (p) => p.getByTestId('access-audit-table').getByRole('row').nth(1));
    // The toolbar's filters live in its Filters panel.
    await page.getByRole('button', { name: /^Filters/ }).first().click();
    const filter = page.getByLabel('Whose access').first();
    await filter.waitFor({ timeout: 10_000 });
    if ((await filter.evaluate((e) => e.tagName)) === 'SELECT') await filter.selectOption({ label: 'Kofi Mensah' });
    else { await filter.click(); await page.getByRole('option', { name: /Kofi/ }).first().click(); }
    await page.waitForResponse((r) => r.url().includes('/api/access/audit?') && r.url().includes('person='), { timeout: 15_000 }).catch(() => null);
    await page.getByTestId('access-audit-table').getByText(/Kofi/).first().waitFor({ timeout: 15_000 });
    const file = await shot(page, 'AC6c-trail-by-person');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), page.getByTestId('access-audit-export').click()]);
    const csv = fs.readFileSync(await download.path(), 'utf8').trim().split('\r\n');
    await page.close();
    const rows = csv.slice(1);
    return { ok: rows.length > 0 && rows.every((l) => /Kofi/.test(l)), detail: `${rows.length} exported rows, all about Kofi; first "${(rows[0] ?? '').slice(0, 110)}"; ${file}` };
  });
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`AC134: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
