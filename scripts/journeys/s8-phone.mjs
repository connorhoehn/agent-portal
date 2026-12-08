#!/usr/bin/env node
// Ledger S-8: at phone width (390x844) no section rail squeezes the content.
//   S8.a  the shell: its tenant rail is not drawn; the Navigation menu in the header carries the links, and the page has the full width
//   S8.b  Ask: /iq/invoke lands on Search (InvokePage draws through Search's workspace; its own sessions SubNavLayout, now `narrow`, is not routed); no rail squeezes the answer
//   S8.c  list-rail pages (Initiatives, Decisions, Runbooks, Work): no rail beside the content, which spans the width
//   S8.d  at 1440 the shell rail sits beside the content again
//
//   node scripts/journeys/s8-phone.mjs --out <dir>      (PORTAL_URL, MIDDLEWARE_URL: a mock stack of your own)
//   or: cd portal && JOURNEY_MIDDLEWARE_PORT=4445 JOURNEY_PORTAL_PORT=5445 node ../scripts/journeys/run-demo-moments.mjs --journey s8-phone
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'portal/package.json'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href);
const chromium = playwright.chromium ?? playwright.default.chromium;

const portal = process.env.PORTAL_URL ?? 'http://localhost:5445';
const middleware = process.env.MIDDLEWARE_URL ?? 'http://127.0.0.1:4445';
const outAt = process.argv.indexOf('--out');
const out = outAt >= 0 ? process.argv[outAt + 1] : fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 's8-'));
fs.mkdirSync(out, { recursive: true });

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`); };
const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };

const reset = await fetch(`${middleware}/api/__mock/reset`, { method: 'POST' });
assert.equal(reset.status, 200, `POST /api/__mock/reset answered ${reset.status}`);
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const login = await context.request.post(`${portal}/api/session/login`, { data: { userId: 'u-vera' } });
assert.equal(login.status(), 200, `sign in: ${login.status()}`);
const role = await context.request.post(`${portal}/api/session/role`, { data: { role: 'org-leader' } });
assert.equal(role.status(), 200, `role: ${role.status()}`);
const page = await context.newPage();
const shot = async (name) => { await page.screenshot({ path: path.join(out, `${name}.png`) }); return `${name}.png`; };

/** Every visible rail (<aside>) and the widest content pane, in CSS pixels. */
const layout = () => page.evaluate(() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'; };
  const rails = [...document.querySelectorAll('aside')].filter(shown).map((a) => ({ label: a.getAttribute('aria-label') ?? '', width: Math.round(a.getBoundingClientRect().width) }));
  const panes = [...document.querySelectorAll('[data-subnav-content], main')].filter(shown).map((m) => Math.round(m.getBoundingClientRect().width));
  const strips = [...document.querySelectorAll('[data-subnav-strip]')].filter(shown).map((s) => ({ label: s.getAttribute('aria-label') ?? '', links: s.querySelectorAll('a,button').length, actions: s.querySelector('[data-subnav-strip-actions]')?.textContent ?? '' }));
  return { rails, content: Math.min(...panes), strips, scrollX: document.documentElement.scrollWidth - window.innerWidth };
});
const go = async (url) => { await page.goto(`${portal}${url}`, { waitUntil: 'domcontentloaded' }); await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined); await page.waitForTimeout(600); };
// A rail under 60px is a folded strip, not a column that squeezes the content.
const railsWide = (l) => l.rails.filter((r) => r.width > 60);

await step('S8.a', async () => {
  await go('/iq/projects');
  const l = await layout();
  const menu = await page.getByRole('button', { name: 'Navigation' }).count();
  return { ok: railsWide(l).length === 0 && l.content >= 340 && menu > 0 && l.scrollX <= 1, detail: `rails ${JSON.stringify(l.rails)}, content ${l.content}px, menu ${menu}, sideways ${l.scrollX}px, ${await shot('s8a-shell')}` };
});

await step('S8.b', async () => {
  await go('/iq/invoke');
  const l = await layout();
  const at = new URL(page.url()).pathname;
  return { ok: railsWide(l).length === 0 && l.content >= 340 && l.scrollX <= 1, detail: `at ${at}, rails ${JSON.stringify(l.rails)}, strips ${JSON.stringify(l.strips)}, content ${l.content}px, sideways ${l.scrollX}px, ${await shot('s8b-ask')}` };
});

await step('S8.c', async () => {
  const seen = [];
  let ok = true;
  for (const url of ['/iq/projects', '/iq/decisions', '/iq/runbooks', '/iq/work']) {
    await go(url);
    const l = await layout();
    const good = railsWide(l).length === 0 && l.content >= 340 && l.scrollX <= 1;
    ok &&= good;
    seen.push(`${url}: ${good ? 'full width' : `rails ${JSON.stringify(railsWide(l))} content ${l.content}px sideways ${l.scrollX}px`}`);
  }
  await shot('s8c-work');
  return { ok, detail: seen.join('; ') };
});

await step('S8.d', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await go('/iq/decisions');
  const l = await layout();
  const labels = railsWide(l).map((r) => r.label);
  return { ok: labels.some((x) => x.endsWith('navigation')) && l.strips.length === 0, detail: `rails ${JSON.stringify(l.rails)}, strips ${l.strips.length}, ${await shot('s8d-1440')}` };
});

await browser.close();
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed; shots in ${out}`);
process.exit(failed ? 1 : 0);
