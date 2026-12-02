#!/usr/bin/env node
// Ledger S-9 and AT-7 (audit SW-1, SW-25, SW-26, SW-27, AS-9 to AS-14): each tenant reads as its own product.
//   S9.a  one page per tenant: the tab title is "<page> · <tenant's display name>" (never "Work Portal" outside Work)
//         and the shell's brand is that tenant's name
//   S9.b  the workspace chooser's brand is the current tenant's name, not "WORK"
//   S9.c  each tenant's landing page shows a real item, never a "Pick a…" placeholder; Social's Channels and
//         Direct messages open their most recent conversation
//   AT7.a the Rubric page opens a dimension with its levels
//   AT7.b Assessment's Communication lists no Work initiative channel
//
//   cd portal && JOURNEY_MIDDLEWARE_PORT=4437 JOURNEY_PORTAL_PORT=5437 node ../scripts/journeys/run-demo-moments.mjs --journey tenant-identity-s9
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5437';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4437';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 's9-'));
fs.mkdirSync(out, { recursive: true });

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
async function signIn(userId, tenant, role) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
/** The shell's brand: the tenant switcher's label in the header. */
const brandOf = async (page) => (await page.locator('header').first().innerText().catch(() => '')).split('\n').map((s) => s.trim()).find(Boolean) ?? '';

const TENANTS = [
  { tenant: 'orgiq', name: 'Work', user: 'u-theo', role: 'member', home: '/iq/projects' },
  { tenant: 'assessment', name: 'Assessment', user: 'u-farah', role: 'program-lead', home: '/assessment/teams' },
  { tenant: 'social', name: 'Social', user: 'u-mira', role: 'community-admin', home: '/social/channels' },
  { tenant: 'pipelines', name: 'Pipelines', user: 'u-kofi', role: null, home: '/pipelines/runs' },
  { tenant: 'access', name: 'Access', user: 'u-rhea', role: 'requester', home: '/access/requests' },
  { tenant: 'interviews', name: 'Candidates', user: 'u-amara', role: null, home: null },
];

const contexts = {};
for (const t of TENANTS) {
  await step(`S9.a+c ${t.tenant}: title, brand and landing`, async () => {
    const ctx = contexts[t.tenant] = await signIn(t.user, t.tenant, t.role);
    const page = await ctx.newPage();
    await page.goto(`${portal}${t.home ?? '/'}`, { waitUntil: 'domcontentloaded' });
    await page.locator('main').first().waitFor({ timeout: 40_000 });
    await settle(page);
    if (t.tenant === 'social') await page.waitForURL(/\/social\/channels\/[^/?]+/, { timeout: 20_000 });
    await page.waitForFunction((n) => document.title.endsWith(` · ${n}`), t.name, { timeout: 20_000 });
    const title = await page.title();
    const brand = await brandOf(page);
    const placeholder = await page.getByText(/^(Pick a|Choose a) /).first().isVisible().catch(() => false);
    const file = await shot(page, `s9-${t.tenant}-landing`);
    const ok = title.endsWith(` · ${t.name}`) && (t.tenant === 'orgiq' || !/Work/.test(title)) && !placeholder && brand.toLowerCase().includes(t.name.toLowerCase());
    return { ok, detail: `url=${new URL(page.url()).pathname} title="${title}" brand="${brand}" placeholder=${placeholder} ${file}` };
  });
}

await step('S9.c social: Direct messages open the most recent conversation', async () => {
  const page = await contexts.social.newPage();
  await page.goto(`${portal}/social/dms`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL(/\/social\/dms\/[^/?]+/, { timeout: 30_000 });
  await settle(page);
  return { ok: true, detail: `url=${new URL(page.url()).pathname} title="${await page.title()}" ${await shot(page, 's9-social-dms')}` };
});

await step('S9.b the workspace chooser is branded with the current tenant', async () => {
  const page = await contexts.assessment.newPage();
  await page.goto(`${portal}/workspaces`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Assessment', { exact: true }).first().waitFor({ timeout: 30_000 });
  await settle(page);
  const title = await page.title();
  const work = await page.getByText('Work', { exact: true }).first().isVisible().catch(() => false);
  return { ok: title === 'Workspaces · Assessment' && !work, detail: `title="${title}" "Work" brand visible=${work} ${await shot(page, 's9-workspaces-assessment')}` };
});

await step('AT7.a the Rubric page opens a dimension with its levels', async () => {
  const page = await contexts.assessment.newPage();
  await page.goto(`${portal}/assessment/rubric`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('assessment-rubric-dimension').waitFor({ timeout: 40_000 });
  await settle(page);
  const levels = await page.getByTestId('assessment-rubric-level').count();
  const heading = (await page.getByTestId('assessment-rubric-dimension').locator('h1, h2, h3').first().innerText()).trim();
  const title = await page.title();
  return { ok: levels > 0 && title.endsWith(' · Assessment'), detail: `dimension="${heading}" levels=${levels} title="${title}" ${await shot(page, 'at7-rubric')}` };
});

await step('AT7.b Assessment\'s Communication lists no Work initiative channel', async () => {
  const api = await contexts.assessment.request.get(`${portal}/api/social/plane/channels`);
  const slugs = api.ok() ? (await api.json()).channels.map((c) => c.slug) : [];
  const page = await contexts.assessment.newPage();
  await page.goto(`${portal}/assessment/communication/channels`, { waitUntil: 'domcontentloaded' });
  await page.locator('main').first().waitFor({ timeout: 40_000 });
  await settle(page);
  const text = await page.locator('main').first().innerText();
  const work = ['auth-migration', 'observability', 'llm-platform'].filter((s) => slugs.includes(s) || text.includes(`#${s}`));
  return { ok: api.status() === 200 ? work.length === 0 : !/auth-migration/.test(text), detail: `plane=${api.status()} channels=[${slugs.join(', ')}] work channels shown=[${work.join(', ')}] title="${await page.title()}" ${await shot(page, 'at7-communication')}` };
});

await browser.close();
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`);
process.exit(failed.length ? 1 : 0);
