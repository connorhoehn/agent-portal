#!/usr/bin/env node
// Ledger W-10 (audit WB-36, WB-37): runbooks on the mock, walked by an org leader (Vera) and an SME (Nora).
//   W10.a  a run shows the runbooks it was given and what it did with each, with links to them
//   W10.b  Vera retires a runbook, confirmed in place with a reason; the next run is not given it
//   W10.c  Nora files a runbook with an error: the lint says so beside the body and nothing is filed; fixed, it is filed
//   W10.d  Nora corrects her proposal, then withdraws it with a reason
//   W10.e  the Runbooks and Proposals pages open on an item, not a "Pick a…" placeholder
//   W10.f  the landing-zone table on the Knowledge page has a header on every column
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4439 JOURNEY_PORTAL_PORT=5439 node ../scripts/journeys/run-demo-moments.mjs --journey w10-runbooks
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5439';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4439';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w10-runbooks-'));
fs.mkdirSync(out, { recursive: true });

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 60_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(1000); }
  throw new Error(`timed out waiting for ${what}`);
};

const PROJECT = 'p-auth-migration';
const PINNED = 'rb-sso-new-origin';
const HAIKU = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const JSON_HEADERS = { 'content-type': 'application/json' };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await context.request.post(`${portal}/api/session/login`, { data: { userId } });
  assert.equal(res.status(), 200, `sign in as ${userId}: ${res.status()}`);
  const switched = await context.request.post(`${portal}/api/session/role`, { data: { tenant: 'orgiq', role } });
  assert.equal(switched.status(), 200, `${userId} as ${role}: ${switched.status()}`);
  return context;
}
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const go = async (page, url) => {
  await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
};

try {
  const vera = await signIn('u-vera', 'org-leader');
  const api = vera.request;
  const page = await vera.newPage();

  // A work item with the SSO runbook pinned: a pinned runbook is one a plain run follows.
  const made = await api.post(`${portal}/api/graph/work-items`, { headers: JSON_HEADERS, data: {
    projectId: PROJECT, type: 'story', title: 'Add the partner portal origin to the sign-in allowlist',
    description: 'The partner portal moves to its own origin next sprint and must keep single sign-on.', labels: [], priority: 'medium',
  } });
  assert.ok([200, 201].includes(made.status()), `creating the work item answered ${made.status()}`);
  const itemId = (await made.json()).id;
  const pinned = await api.put(`${portal}/api/graph/work-items/${itemId}/runbook-pins`, { headers: JSON_HEADERS, data: { runbookIds: [PINNED] } });
  assert.equal(pinned.status(), 200, `pinning answered ${pinned.status()}: ${(await pinned.text()).slice(0, 160)}`);

  const reopen = async () => {
    for (const status of ['in_progress', 'open']) await api.patch(`${portal}/api/graph/work-items/${itemId}`, { data: { status }, headers: JSON_HEADERS }).catch(() => undefined);
  };
  const dispatch = async () => {
    let sent;
    for (let i = 0; i < 60; i++) {
      sent = await api.post(`${portal}/api/bots/dispatch-work`, { data: { workItemId: itemId, model: HAIKU, confirmOverAllocation: true, confirmOverEnvelope: true, confirmOverUserBudget: true } });
      if (sent.status() === 202) break;
      const text = await sent.text();
      if (sent.status() === 429 || /already being worked/.test(text)) { await sleep(1000); await reopen(); continue; }
      throw new Error(`dispatch answered ${sent.status()}: ${text.slice(0, 200)}`);
    }
    const run = (await sent.json()).run;
    const ref = run.runId ?? run.jobId;
    const report = await until(`the report of ${ref}`, async () => {
      const got = await api.get(`${portal}/api/runs/${encodeURIComponent(ref)}/report`);
      return got.status() === 200 ? (await got.json()).report : null;
    });
    await until(`the run ${ref} to settle`, async () => !(await (await api.get(`${portal}/api/bots/active-runs`)).json()).runs.some((x) => x.id === run.id));
    await reopen();
    return { ref, report };
  };

  await step('W10.a a run shows the runbooks it was given and what it did with each', async () => {
    const { ref, report } = await dispatch();
    const acct = (report.runbookAccounts ?? []).find((a) => a.id === PINNED);
    assert.equal(acct?.followed, 'yes', `the run did not say it followed ${PINNED}: ${JSON.stringify(report.runbookAccounts)}`);
    const unsaid = report.runbooksOffered.filter((o) => !(report.runbookAccounts ?? []).some((a) => a.id === o.id));
    assert.deepEqual(unsaid, [], 'a runbook the run was given is left unsaid');
    await go(page, `/iq/runs/${encodeURIComponent(ref)}?tab=runbooks`);
    const table = page.locator('[data-testid="run-runbooks"]');
    await table.waitFor({ state: 'visible', timeout: 20_000 });
    const text = (await table.innerText()).replace(/\s+/g, ' ');
    assert.match(text, /Followed it/);
    const link = table.locator(`a[href="/iq/runbooks/${PINNED}"]`);
    assert.ok(await link.count() > 0, 'no link to the runbook it followed');
    return { ok: true, detail: `${report.runbooksOffered.length} given; ${PINNED} followed; ${await shot(page, 'W10a-run-runbooks')}` };
  });

  await step('W10.b Vera retires the runbook in place with a reason; the next run is not given it', async () => {
    await go(page, `/iq/runbooks/${PINNED}`);
    await page.locator('[data-testid="runbook-retire-open"]').click();
    await page.locator('[data-testid="runbook-retire-reason"]').fill('The partner portal now signs in through the shared origin, so no run needs this.');
    await page.locator('[data-testid="runbook-retire-confirm"]').click();
    const asking = await shot(page, 'W10b-retire-asks-in-place');
    await page.getByRole('button', { name: 'Retire it' }).click();
    const banner = page.locator('[data-testid="runbook-retired"]');
    await banner.waitFor({ state: 'visible', timeout: 20_000 });
    const said = (await banner.innerText()).replace(/\s+/g, ' ');
    assert.match(said, /shared origin/);
    assert.match(said, /no longer given it/);
    const retiredShot = await shot(page, 'W10b-retired');
    const { report } = await dispatch();
    assert.ok(!report.runbooksOffered.some((o) => o.id === PINNED), `the next run was still given ${PINNED}`);
    return { ok: true, detail: `retired; next run given [${report.runbooksOffered.map((o) => o.id).join(', ')}]; ${asking}, ${retiredShot}` };
  });

  // Nora writes a runbook by hand. The body is the cutover runbook's own sections; the broken draft drops its Verify.
  const cut = (await (await api.get(`${portal}/api/runbooks/rb-tenant-cutover`)).json()).current.markdown;
  const good = cut.slice(cut.indexOf('## '));
  const broken = good.replace(/## Verify[\s\S]*?(?=\n## |$)/, '').trim();
  assert.notEqual(broken, good.trim(), 'could not drop the Verify section');
  const nora = await signIn('u-nora', 'sme');
  const npage = await nora.newPage();
  let proposalId = null;

  await step('W10.c a draft with an error shows the lint beside the body and is not filed; fixed, it is filed', async () => {
    const before = (await (await nora.request.get(`${portal}/api/runbooks/proposals?limit=200`)).json()).proposals.length;
    await go(npage, '/iq/runbooks?new=1');
    await npage.locator('[data-testid="new-runbook-name"]').fill('Move a pilot tenant with a rehearsed way back');
    await npage.locator('[data-testid="new-runbook-description"]').fill('Use when a pilot tenant moves off the shim and must be able to move back the same day.');
    await npage.locator('[data-testid="new-runbook-scope-ref"]').click();
    await npage.getByRole('option', { name: /Auth Migration/ }).first().click();
    await npage.locator('[data-testid="suggest-markdown"]').fill(broken);
    await npage.locator('[data-testid="suggest-rationale"]').fill('Pilot moves keep improvising the way back.');
    await npage.locator('[data-testid="new-runbook-submit"]').click();
    const lint = npage.locator('[data-testid="suggest-lint-check"]');
    await lint.waitFor({ state: 'visible', timeout: 20_000 });
    const lintText = (await lint.innerText()).replace(/\s+/g, ' ');
    assert.match(lintText, /Verify/);
    assert.doesNotMatch(lintText, /R-verify/);
    const lintShot = await shot(npage, 'W10c-lint-beside-body');
    const mid = (await (await nora.request.get(`${portal}/api/runbooks/proposals?limit=200`)).json()).proposals.length;
    assert.equal(mid, before, 'a draft with lint errors was filed');
    await npage.locator('[data-testid="suggest-markdown"]').fill(good);
    await npage.locator('[data-testid="new-runbook-submit"]').click();
    await npage.waitForURL(/\/iq\/runbooks\/proposals\/prop-/, { timeout: 20_000 });
    proposalId = decodeURIComponent(npage.url().split('/proposals/')[1].split(/[?#]/)[0]);
    return { ok: true, detail: `lint said "${lintText.slice(0, 90)}"; filed ${proposalId}; ${lintShot}` };
  });

  await step('W10.d Nora corrects her proposal, then withdraws it with a reason', async () => {
    assert.ok(proposalId, 'no proposal was filed');
    await go(npage, `/iq/runbooks/proposals/${proposalId}`);
    await npage.locator('[data-testid="proposal-correct-open"]').click();
    await npage.locator('[data-testid="suggest-rationale"]').fill('Pilot moves keep improvising the way back; the rehearsal is the step that saves the day.');
    await npage.locator('[data-testid="proposal-correct-save"]').click();
    const corrected = npage.locator('[data-testid="proposal-corrected"]');
    await corrected.waitFor({ state: 'visible', timeout: 20_000 });
    const correctedText = await corrected.innerText();
    assert.match(correctedText, /Corrected once/);
    await corrected.scrollIntoViewIfNeeded();
    const correctedShot = await shot(npage, 'W10d-corrected');
    await npage.locator('[data-testid="proposal-withdraw-open"]').click();
    await npage.locator('[data-testid="proposal-withdraw-reason"]').fill('Vera already has this in the cutover runbook.');
    await npage.locator('[data-testid="proposal-withdraw-confirm"]').click();
    await npage.getByRole('button', { name: 'Withdraw it' }).click();
    const decided = npage.locator('[data-testid="proposal-decided"]');
    await decided.waitFor({ state: 'visible', timeout: 20_000 });
    const decidedText = (await decided.innerText()).replace(/\s+/g, ' ');
    assert.match(decidedText, /Withdrawn/i);
    assert.match(decidedText, /cutover runbook/);
    await decided.scrollIntoViewIfNeeded();
    return { ok: true, detail: `"${correctedText}"; "${decidedText.slice(0, 120)}"; ${correctedShot}, ${await shot(npage, 'W10d-withdrawn')}` };
  });

  await step('W10.e the Runbooks and Proposals pages open on an item', async () => {
    await go(page, '/iq/runbooks');
    await page.waitForURL(/\/iq\/runbooks\/rb-/, { timeout: 20_000 });
    await page.locator('[data-testid="runbook-record"]').waitFor({ state: 'visible', timeout: 20_000 });
    const lib = await shot(page, 'W10e-library-opens-on-item');
    const libUrl = page.url();
    await go(page, '/iq/runbooks/proposals');
    await page.waitForURL(/\/iq\/runbooks\/proposals\/prop-/, { timeout: 20_000 });
    await page.locator('[data-testid="proposal-review"]').waitFor({ state: 'visible', timeout: 20_000 });
    return { ok: true, detail: `${new URL(libUrl).pathname}, ${new URL(page.url()).pathname}; ${lib}, ${await shot(page, 'W10e-proposals-open-on-item')}` };
  });

  await step('W10.f the landing-zone table has a header on every column', async () => {
    const hr = await signIn('u-rachel', 'hr-admin');
    const hpage = await hr.newPage();
    await go(hpage, '/admin/knowledge/registry/a0000001-0000-4000-8000-000000000001?tab=landing-zone');
    const headers = hpage.locator('table thead th');
    await headers.first().waitFor({ state: 'visible', timeout: 20_000 });
    const texts = (await headers.allInnerTexts()).map((t) => t.trim());
    assert.ok(texts.length > 0 && texts.every((t) => t.length > 0), `a column has no header: ${JSON.stringify(texts)}`);
    return { ok: true, detail: `${JSON.stringify(texts)}; ${await shot(hpage, 'W10f-landing-zone-headers')}` };
  });
} finally {
  await browser.close();
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
