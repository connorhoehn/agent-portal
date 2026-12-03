// S-7 (the no-modals rule): the footer's Messages overview and a prompt version's body open in the page.
//
//   S7.1  Vera alt-clicks the footer's Social: the Messages overview opens in the shell's right pane beside the
//         page (shell-messages-pane), with no dialog on the page; its close button closes it.        (CM-26)
//   S7.2  On Invocations, a row's prompt-version chip opens the prompt under its row, with no dialog.
//   S7.3  On an invocation's detail, the chip opens the prompt in the page's aside, with no dialog.
//
// Run it on its own stack: cd portal && JOURNEY_MIDDLEWARE_PORT=<mw> JOURNEY_PORTAL_PORT=<portal>
//   node ../scripts/journeys/run-demo-moments.mjs --journey s7-in-page --out <dir>
// Exit 0 when every check holds, 1 otherwise.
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
const OUT = flag('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 's7-in-page-'));
fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });

const results = [];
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
  if (role) {
    const r = await ctx.request.post(`${PORTAL}/api/session/role`, { data: { tenant, role } });
    if (r.status() !== 200) throw new Error(`role ${tenant}/${role} for ${userId}: ${r.status()}`);
  }
  return ctx;
}
const dialogs = (page) => page.locator('[role="dialog"], [role="alertdialog"], [aria-modal="true"]').count();

const reset = await fetch(`${MIDDLEWARE}/api/__mock/reset`, { method: 'POST' });
if (reset.status !== 200) { console.error(`mock reset answered ${reset.status}`); process.exit(1); }

const browser = await chromium.launch();
try {
  const vera = await signIn(browser, 'u-vera', 'orgiq', 'org-leader');
  const page = await vera.newPage();

  // ── S7.1 ──
  await page.goto(`${PORTAL}/iq/work`, { waitUntil: 'domcontentloaded' });
  const open = page.getByTestId('shell-social-open');
  await open.waitFor({ timeout: 30_000 });
  await open.click({ modifiers: ['Alt'] });
  const pane = page.getByTestId('shell-messages-pane');
  const shown = await pane.getByTestId('embedded-social-panel').waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const box = shown ? await pane.boundingBox() : null;
  check('S7.1 the Messages overview opens in the right pane beside the page, with no dialog',
    shown && (await dialogs(page)) === 0 && !!box && box.x > 600, box ? `pane at x=${Math.round(box.x)}, ${Math.round(box.width)}px wide` : 'no pane');
  await shot(page, 's7-1-messages-pane');
  await page.getByRole('button', { name: 'Close conversation overview' }).click().catch(() => undefined);
  check('S7.1 its close button closes the pane', await pane.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false));

  // ── S7.2 ──
  // orgiq-supervisor has registered prompt versions on the mock (mock/prompt-versions.ts).
  await page.goto(`${PORTAL}/admin/observability/invocations/search?agentId=orgiq-supervisor`, { waitUntil: 'domcontentloaded' });
  const chip = page.getByTestId('prompt-version-chip').first();
  const hasChip = await chip.waitFor({ timeout: 20_000 }).then(() => true, () => false);
  if (!hasChip) {
    await shot(page, 's7-2-no-chip');
    check('S7.2 an invocation row carries a prompt-version chip', false, `no row with a prompt version on the mock (${await page.locator('tbody tr').count()} rows)`);
  } else {
    await chip.click();
    const row = page.getByTestId('invocation-prompt-version-row');
    const rowShown = await row.getByTestId('prompt-version-panel').waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check('S7.2 the chip opens the prompt version under its row, with no dialog', rowShown && (await dialogs(page)) === 0
      && (await chip.getAttribute('aria-expanded')) === 'true');
    await shot(page, 's7-2-prompt-row');
    await chip.click();
    check('S7.2 the chip closes it again', await row.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false));

    // ── S7.3 ──
    await page.locator('tbody tr').first().click();
    await page.waitForURL(/\/admin\/observability\/invocations\/(?!search)[^/?]+/, { timeout: 15_000 });
    const detailChip = page.getByTestId('prompt-version-chip').first();
    const detailHas = await detailChip.waitFor({ timeout: 20_000 }).then(() => true, () => false);
    if (detailHas) {
      await detailChip.click();
      const panel = page.getByTestId('prompt-version-panel');
      const asideShown = await panel.waitFor({ timeout: 10_000 }).then(() => true, () => false);
      check('S7.3 on the detail, the chip opens the prompt in the page, with no dialog', asideShown && (await dialogs(page)) === 0);
      await shot(page, 's7-3-prompt-aside');
    } else {
      check('S7.3 the detail carries a prompt-version chip', false, 'the first row\'s detail has no prompt version');
    }
  }
  await vera.close();
} catch (err) {
  check('the walk ran to the end', false, err.message);
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(OUT, 's7-in-page.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`s7-in-page: ${results.length - failed}/${results.length} checks passed; results in ${OUT}`);
process.exit(failed ? 1 : 0);
