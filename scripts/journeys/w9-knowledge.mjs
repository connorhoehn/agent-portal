#!/usr/bin/env node
// Ledger W-9 (audit WB-41, WB-42, WB-44): knowledge on the mock, walked by hr-admin.
//   W9.a  the Landing zone tab lists the files that landed (the existing browser), and an upload from it is listed
//   W9.b  Sync now finishes; the Documents tab lists the upload, with no cloud credentials error
//   W9.c  Work search finds the document by a phrase from its text
//   W9.d  the uploader deletes it, confirmed in place; it leaves the landing zone, the Documents tab and search
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4436 JOURNEY_PORTAL_PORT=5436 node ../scripts/journeys/run-demo-moments.mjs --journey w9-knowledge
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5436';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4436';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'w9-knowledge-'));
fs.mkdirSync(out, { recursive: true });

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const KB_ID = 'a0000001-0000-4000-8000-000000000001'; // the default knowledge base of the mock
const FILE = 'lighthouse-handover.md';
const PHRASE = 'quarterly lighthouse rotation';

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
const shot = async (page, name) => { const file = path.join(out, `${name}.png`); await page.screenshot({ path: file, fullPage: false }); return path.basename(file); };
const json = async (res) => { try { return await res.json(); } catch { return null; } };

try {
  const admin = await signIn('u-rachel', 'hr-admin');
  const page = await admin.newPage();
  const tab = async (name) => {
    await page.goto(`${portal}/admin/knowledge/registry/${KB_ID}?tab=${name}`, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  };
  const landingRow = () => page.getByRole('row').filter({ hasText: FILE }).first();
  const docs = async () => (await json(await admin.request.get(`${portal}/api/admin/kb-registry/${KB_ID}/docs`)))?.documents ?? [];
  const searchApi = async () => {
    const r = await json(await admin.request.get(`${portal}/api/search?q=${encodeURIComponent(PHRASE)}&limit=20`));
    return (r?.results ?? []).filter((x) => x.title === FILE);
  };

  await step('W9.a the Landing zone tab lists what landed, and an upload from it is listed', async () => {
    await tab('landing-zone');
    await page.getByRole('button', { name: 'Upload File' }).waitFor({ timeout: 40_000 });
    const before = await page.getByRole('row').count();
    const listedBefore = await page.getByRole('row').nth(1).isVisible().catch(() => false);
    const seededFile = await shot(page, 'W9a-landing-zone-lists-files');
    await page.locator('input[type=file]').setInputFiles({
      name: FILE, mimeType: 'text/markdown',
      buffer: Buffer.from(`# Lighthouse handover\n\nOn-call hands over on the ${PHRASE}, every Monday at 10:00.\n`),
    });
    await landingRow().waitFor({ timeout: 20_000 });
    const file = await shot(page, 'W9a-upload-listed');
    return { ok: listedBefore && (await landingRow().isVisible()), detail: `rows before upload ${before}; seeded files listed ${listedBefore}; ${seededFile}, ${file}` };
  });

  await step('W9.b Sync now finishes and the Documents tab lists the upload, with no credentials error', async () => {
    await page.getByRole('button', { name: /sync now/i }).first().click();
    let listed = false;
    for (let i = 0; i < 20 && !listed; i++) {
      await new Promise((r) => setTimeout(r, 1_000));
      listed = (await docs()).some((d) => d.title === FILE);
    }
    const jobs = (await json(await admin.request.get(`${portal}/api/admin/kb-registry/${KB_ID}/jobs`)))?.jobs ?? [];
    await tab('documents');
    const row = page.getByRole('row').filter({ hasText: FILE }).first();
    await row.waitFor({ timeout: 20_000 });
    const tokenError = await page.getByText(/security token/i).count();
    const file = await shot(page, 'W9b-documents-tab-lists-upload');
    return { ok: listed && jobs[0]?.status === 'COMPLETE' && tokenError === 0, detail: `listed by API ${listed}; newest job ${jobs[0]?.status} indexed ${jobs[0]?.documentsIndexed}; credentials error shown ${tokenError}; ${file}` };
  });

  await step('W9.c Work search finds the document by a phrase from its text', async () => {
    const found = await searchApi();
    await page.goto(`${portal}/iq/search?q=${encodeURIComponent(PHRASE)}`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('search-results').waitFor({ timeout: 40_000 });
    const hit = page.getByTestId('search-results').getByText(FILE, { exact: true }).first();
    await hit.waitFor({ timeout: 20_000 });
    const file = await shot(page, 'W9c-search-finds-document');
    return { ok: found.length > 0 && (await hit.isVisible()), detail: `API results ${found.length}; ${file}` };
  });

  await step('W9.d the uploader deletes it in place; it leaves the landing zone, the Documents tab and search', async () => {
    await tab('landing-zone');
    await landingRow().waitFor({ timeout: 40_000 });
    await landingRow().getByRole('button', { name: 'Delete', exact: true }).click();
    const asking = await shot(page, 'W9d-delete-asks-in-place');
    const dialogs = await page.getByRole('dialog').count();
    await landingRow().getByRole('button', { name: 'Delete file' }).click();
    await landingRow().waitFor({ state: 'detached', timeout: 20_000 });
    const gone = await shot(page, 'W9d-deleted');
    const inDocs = (await docs()).some((d) => d.title === FILE);
    const inSearch = (await searchApi()).length;
    return { ok: dialogs === 0 && !inDocs && inSearch === 0, detail: `dialogs ${dialogs}; still in documents ${inDocs}; search results ${inSearch}; ${asking}, ${gone}` };
  });
  await page.close();
} finally {
  await browser.close();
  await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' }).catch(() => {});
}
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(`W9: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
