// Piece WB: the whiteboard round end to end (ledger C-23; pages/interviews/board/InterviewBoard.tsx, room/ProvidedDesignTab.tsx,
// board/BoardSnapshots.tsx; routes/interviews/board.ts). Both in the call (h8-room.mjs), on a design round (the board).
//   WBa  draw: the lead draws a rectangle on the shared board; both boards are in sync
//   WBb  checkpoint: within the lead's checkpoint period (60 s) the board's elements are stored (GET /board/snapshots), the
//        rectangle among them
//   WBc  reveal: the lead's Provided design tab, "Reveal the provided design", confirmed; the reveal is recorded once
//        (GET /board/reveals) and the button reads as shown
//   WBd  playback: the round ended, the record page's Whiteboard holds the final board and the earlier one (the board at a
//        few times), choosing the earlier one shows it, and the reveal is among the Moments
//   WBe  the record opens on the drawing: the earliest board's rectangle is painted whole and centred on the canvas
import path from 'node:path';
import { staffRoom, joinCall, guestRoom, until, why } from './h8-room.mjs';

const STEPS = ['WBa', 'WBb', 'WBc', 'WBd', 'WBe'];
const boardSynced = (page, ms = 30_000) => page.locator('[data-testid="interview-board"][data-connection="synced"]').first().waitFor({ timeout: ms }).then(() => true, () => false);

/**
 * A fresh design round led by Hugo, accepted, timed, its question chosen and started (the board is its surface), with the lead
 * and the candidate both in the call; each context opened is pushed on `open`. Shared with MR-roomtools.mjs.
 */
export async function designRoom(ctx, open) {
  const { SEED, portal } = ctx;
  const recruiter = await ctx.signIn(SEED.cast.recruiter); open.push(recruiter);
  const api = (p) => `${portal}/api/interviews/interviews${p}`;
  const made = await recruiter.request.post(api(''), { data: { applicationId: 'app-7b69njmx', roundId: 'rd-design', leadId: SEED.cast.interviewer, panelIds: [] } });
  const iv = (await made.json().catch(() => ({}))).interview?.id ?? null;
  if (!iv) throw new Error(`the round was not assigned (${made.status()})`);
  const L = await staffRoom(ctx, 'interviewer', iv); open.push(L.context);
  const row = async () => (await (await L.context.request.get(api(`/${iv}`))).json()).interview;
  const notice = await (await L.context.request.get(api('/panel-notice'))).json().catch(() => ({}));
  if (notice.acknowledged === false && notice.notice?.version) await L.context.request.post(api(`/${iv}/panel-notice`), { data: { version: notice.notice.version } });
  await L.context.request.post(api(`/${iv}/answer`), { data: { revision: (await row()).revision, answer: 'accept' } });
  const when = new Date(Math.ceil((Date.now() + 5 * 60_000) / 60_000) * 60_000).toISOString();
  await recruiter.request.put(api(`/${iv}/time`), { data: { revision: (await row()).revision, scheduledAt: when } });
  await L.context.request.put(api(`/${iv}/questions`), { data: { revision: (await row()).revision, questionIds: ['q-be-twitter'] } });
  const s = await L.context.request.post(api(`/${iv}/start`), { data: { revision: (await row()).revision } });
  if (!s.ok()) throw new Error(`start answered ${s.status()}`);
  await L.page.reload({ waitUntil: 'domcontentloaded' });
  await L.page.getByTestId('interview-room').first().waitFor({ timeout: 30_000 });
  await joinCall(L.page);
  const G = await guestRoom(ctx, iv, L.context); open.push(G.context);
  await L.page.locator('[data-testid="interview-room"][data-room-live="true"]').first().waitFor({ timeout: 20_000 });
  return { L, G, iv, api };
}

export default async function run(ctx) {
  const { SEED, record, resetMock, endInterview, out, portal } = ctx;
  const open = [];
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  await resetMock();
  let L = null; let G = null; let iv = null; let api = null;
  try {
    ({ L, G, iv, api } = await designRoom(ctx, open));
  } catch (e) {
    for (const s of STEPS) record(s, false, `the two could not meet in the call: ${why(e)}`);
    for (const c of open) await c.close().catch(() => undefined);
    await resetMock();
    return;
  }
  const page = L.page;
  await page.setViewportSize({ width: 1440, height: 900 });
  const snapshots = async () => (await (await L.context.request.get(api(`/${iv}/board/snapshots`))).json().catch(() => ({}))).snapshots ?? [];
  const elementsOf = (snap) => snap?.elements ?? snap?.scene?.elements ?? [];
  let drawnAt = 0;

  await step('WBa', async () => {
    const lead = await boardSynced(page);
    const guest = await boardSynced(G.page);
    const canvas = page.getByTestId('interview-board-canvas').first();
    const box = await canvas.boundingBox();
    if (!box) return { ok: false, detail: 'the lead\'s board has no canvas' };
    // Excalidraw's rectangle tool by its key, then a drag in the middle of the board.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('r');
    const x = box.x + box.width * 0.35; const y = box.y + box.height * 0.4;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 160, y + 90, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Escape');
    drawnAt = Date.now();
    await page.screenshot({ path: path.join(out, 'board-drawn.png') });
    return { ok: lead && guest, detail: `the lead's board in sync ${lead}, the candidate's ${guest}; a rectangle drawn at ${Math.round(x - box.x)},${Math.round(y - box.y)} on a ${Math.round(box.width)}x${Math.round(box.height)} board` };
  });

  await step('WBb', async () => {
    // The lead's checkpoint runs every 60 s while the board is in sync: wait out one period, bounded.
    const got = await until(async () => {
      const list = await snapshots();
      return list.some((sn) => elementsOf(sn).some((e) => e.type === 'rectangle' && !e.isDeleted)) ? list : null;
    }, 80_000, 3000);
    const list = got ?? await snapshots();
    const kinds = [...new Set(list.flatMap((sn) => elementsOf(sn).map((e) => e.type)))];
    return { ok: !!got, detail: `${list.length} checkpoint(s) after ${Math.round((Date.now() - drawnAt) / 1000)} s, element kinds ${JSON.stringify(kinds)}` };
  });

  await step('WBc', async () => {
    // Checkpoints closer than 30 s replace the one before (board/snapshots.ts BOARD_SNAPSHOT_GAP_MS), and leaving the Board
    // tab checkpoints it: reveal past that gap, so the record keeps the drawn board and the revealed one as two moments.
    const firstAt = Date.parse((await snapshots())[0]?.at ?? '') || Date.now();
    const wait = firstAt + 32_000 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    await page.getByTestId('interview-room-pane').getByRole('tab', { name: /provided design/i }).first().click({ timeout: 10_000 });
    const btn = page.getByTestId('interview-design-reveal').first();
    await btn.click({ timeout: 10_000 });
    await page.getByRole('dialog').getByRole('button', { name: /reveal to the candidate/i }).click({ timeout: 8000 });
    const revealed = await until(async () => {
      const r = await (await L.context.request.get(api(`/${iv}/board/reveals`))).json().catch(() => ({}));
      return (r.questionIds ?? []).includes('q-be-twitter') ? r.questionIds : null;
    }, 20_000, 1000);
    // The reveal opens the Board tab with the design on it; back on Provided design the button reads as shown.
    await page.waitForTimeout(2000);
    await page.getByTestId('interview-room-pane').getByRole('tab', { name: /provided design/i }).first().click({ timeout: 10_000 });
    const disabled = await until(async () => ((await btn.isDisabled().catch(() => false)) && /shown to the candidate/i.test(await btn.innerText().catch(() => ''))) || null, 10_000, 500);
    const failed = await page.getByTestId('interview-design-reveal-failed').count();
    await page.screenshot({ path: path.join(out, 'board-revealed.png') });
    return { ok: !!revealed && !!disabled && failed === 0, detail: `reveals ${JSON.stringify(revealed)}; the button reads as shown ${!!disabled}; failure notices ${failed}` };
  });

  await step('WBd', async () => {
    // The board's tab again so the reveal lands on the board the lead holds, then the end (the lead's closing checkpoint).
    await page.getByTestId('interview-room-pane').getByRole('tab', { name: /^board/i }).first().click({ timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
    const ended = await endInterview(L.context, iv);
    if (ended.status !== 200) return { ok: false, detail: `end answered ${ended.status}` };
    const both = await until(async () => { const l = await snapshots(); return l.length >= 2 ? l : null; }, 45_000, 1500) ?? await snapshots();
    await page.goto(`${portal}/interviews/rounds/${iv}/record`, { waitUntil: 'domcontentloaded' });
    const board = page.getByTestId('interviews-record-board').first();
    await board.waitFor({ timeout: 30_000 });
    const radios = board.getByRole('radio');
    await radios.first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    const options = await radios.count();
    let moved = false;
    if (options >= 2) {
      const before = await board.locator('[data-board-scene]').first().getAttribute('data-board-scene').catch(() => null);
      await radios.first().click({ timeout: 5000 });
      moved = !!(await until(async () => (await radios.first().getAttribute('aria-checked')) === 'true' || null, 5000, 300));
      const after = await board.locator('[data-board-scene]').first().getAttribute('data-board-scene').catch(() => null);
      if (before && after) moved = moved && before !== after;
    }
    const labels = options ? (await radios.allInnerTexts()).map((s) => s.trim()) : [];
    const reveal = await page.getByTestId('interviews-record-reveal').count();
    await page.screenshot({ path: path.join(out, 'board-record.png') });
    const n = (both ?? []).length;
    // The final board holds the provided design beside the rectangle: more elements than the first checkpoint.
    const counts = (both ?? []).map((sn) => elementsOf(sn).filter((e) => !e.isDeleted).length);
    const grew = counts.length >= 2 && counts.at(-1) > counts[0];
    return { ok: n >= 2 && grew && options >= 2 && moved && reveal > 0, detail: `${n} checkpoints stored (elements ${JSON.stringify(counts)}); the record's board offers ${options} times ${JSON.stringify(labels)}; choosing the earliest shows it ${moved}; reveal moments ${reveal}` };
  });

  await step('WBe', async () => {
    // The earliest board holds only the lead's rectangle: once the fit has run (its last pass is 4.5 s after the scene
    // opens), the record shows it whole and centred (boardFitTarget 'drawing'). Read from the painted canvas: the box
    // around its dark stroke pixels, as shares of the canvas.
    const board = page.getByTestId('interviews-record-board').first();
    await board.getByRole('radio').first().click({ timeout: 5000 });
    await page.waitForTimeout(5500);
    const box = await board.evaluate((el) => {
      const canvas = el.querySelector('canvas.excalidraw__canvas.static') ?? el.querySelector('canvas');
      if (!canvas) return null;
      const g = canvas.getContext('2d'); const { width: w, height: h } = canvas;
      const px = g.getImageData(0, 0, w, h).data;
      let x1 = w; let y1 = h; let x2 = -1; let y2 = -1;
      for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4;
        if (px[i + 3] > 200 && px[i] < 90 && px[i + 1] < 90 && px[i + 2] < 90) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
      }
      return x2 < 0 ? { w, h, found: false } : { w, h, found: true, cx: (x1 + x2) / 2 / w, cy: (y1 + y2) / 2 / h, x1: x1 / w, x2: x2 / w, y1: y1 / h, y2: y2 / h };
    });
    await page.screenshot({ path: path.join(out, 'board-record-earliest.png') });
    if (!box?.found) return { ok: false, detail: `no drawing painted on the record's earliest board (${JSON.stringify(box)})` };
    const centred = Math.abs(box.cx - 0.5) <= 0.12 && Math.abs(box.cy - 0.5) <= 0.12;
    const whole = box.x1 > 0.02 && box.x2 < 0.98 && box.y1 > 0.02 && box.y2 < 0.98;
    const r = (n) => n.toFixed(2);
    return { ok: centred && whole, detail: `the rectangle's centre at ${r(box.cx)},${r(box.cy)} of the canvas (want 0.5 ± 0.12), its box x ${r(box.x1)}–${r(box.x2)}, y ${r(box.y1)}–${r(box.y2)} (whole: ${whole})` };
  });

  for (const c of open) await c.close().catch(() => undefined);
  await resetMock();
}
