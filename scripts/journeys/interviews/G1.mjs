// Piece G1: the screens built for the gap audit that no walk had seen (the ledger's G1 walk). It writes, so it puts the
// mock world back to its seeds first and again at the end. Screenshots go to --out under short names
// (G1a-cancel-dialog-1440.png) with the mechanical facts beside them in G1-facts.json.
//   G1f  the pad's "Simulated runner" label on the lead's pad (1440, 1280, 900) and the candidate's (1280, 390)
//   G1a  Cancel a round, the row's reason, "Assign again"
//   G1b  "Did not take place" on a round whose start has passed
//   G1b2 ledger C-1: the round's lead records "Did not take place" from My interviews, in place under the row, with its reason
//   G1c  Mark withdrawn
//   G1d  Move stage: Start screening, Mark hired, Reopen
//   G1h  ledger C-29: Not moving forward from Screening; hold with no scorecard in; waive a scorecard on the debrief
//   G1e  an opening with no hiring manager: the warning on the opening, the assign form and the debrief
//   G1g  the waiting candidate while the lead is not on the page: the seats' bells and the candidate's line
//   G1i  ledger C-6: the candidate says "I can't make this time"; the recruiter sees it on Upcoming and clears it there
//   G1j  ledger C-2: a second candidate (Jonah) reaches Offer and the recruiter records "Offer declined"; the reason is on his profile
//   G1k  ledger C-37: the recruiter edits a candidate's notes in place; the profile says who changed them; an interviewer never sees them
//   G1l  ledger C-40: the recruiter edits a candidate's details in place on the profile (no dialog); a save against a
//        version someone else changed is refused in the section, and the next save goes through
//   G1m  ledger C-18: the recruiter creates an opening from another opening's kit; its kit page shows those questions
//        and says where the kit came from
// Every screenshot carries: sideways scroll of the page, and whether the element under test clips its text.
import fs from 'node:fs';
import path from 'node:path';

export default async function run(ctx) {
  const { SEED, record, signIn, resetMock, api, bells, mintInvite, openGuest, toWaiting, admit, startInterview, setTime, out, portal } = ctx;
  const facts = [];
  const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  const seen = (page, id, ms = 30_000) => page.getByTestId(id).first().waitFor({ timeout: ms }).then(() => true, () => false);
  const until = async (fn, ms = 15_000) => { const end = Date.now() + ms; let v = await fn(); while (!v && Date.now() < end) { await new Promise((r) => setTimeout(r, 500)); v = await fn(); } return v; };

  /** One screenshot per width; `sel` is the element under test (a test id or role), judged for clipped text. */
  async function snap(page, name, widths, sel) {
    const rows = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(400);
      const f = await page.evaluate((s) => {
        const el = s ? (s.startsWith('role:') ? document.querySelector(`[role="${s.slice(5)}"]`) : document.querySelector(`[data-testid="${s}"]`)) : null;
        const clip = el ? (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) : null;
        return { horizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, elementFound: !!el, elementClipped: clip };
      }, sel ?? null);
      const file = `${name}-${width}.png`;
      await page.screenshot({ path: path.join(out, file) });
      rows.push({ file, width, ...f });
      facts.push({ file, width, ...f });
    }
    return rows;
  }
  const fmt = (rows) => rows.map((r) => `@${r.width}${r.horizontalScroll ? ' PAGE-SCROLLS-SIDEWAYS' : ' no-hscroll'}${r.elementClipped ? ' CLIPPED' : ''}`).join(' ');
  const save = () => fs.writeFileSync(path.join(out, 'G1-facts.json'), JSON.stringify(facts, null, 2));

  const dialogOf = (page) => page.locator('[role="dialog"], [role="alertdialog"]').last();
  // Round close is asked in the page (S-7, CA-12): its section, and no dialog on the page.
  const closeSection = (page) => page.getByTestId('interviews-round-close-dialog');
  const noDialog = async (page) => (await page.locator('[role="dialog"], [role="alertdialog"], [aria-modal="true"]').count()) === 0;
  const roundRow = (page, text) => page.getByTestId('interviews-profile-rounds').locator('tr', { hasText: text }).first();
  const profileOf = async (ctxt, cand) => {
    const page = await ctxt.newPage();
    await page.goto(`${portal}/interviews/candidates/${cand}`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-profile-rounds');
    return page;
  };
  const allRounds = async (greta) => (await api(greta, 'GET', '/api/interviews/interviews')).body?.items ?? [];
  const opened = [];
  const histOf = async (page) => {
    await page.getByRole('tab', { name: /^Activity/ }).click();
    await seen(page, 'interviews-profile-history', 10_000);
    return (await page.getByTestId('interviews-profile-history').innerText().catch(() => '')).replace(/\s+/g, ' ');
  };
  const histShot = async (page, name) => { await page.getByRole('tab', { name: /^Activity/ }).click().catch(() => undefined); await seen(page, 'interviews-profile-history', 10_000); return snap(page, name, [1440], 'interviews-profile-history'); };

  await resetMock();
  const greta = await signIn(SEED.cast.recruiter);
  const hugo = await signIn(SEED.cast.interviewer);
  const wen = await signIn(SEED.cast.interviewer2);
  const amara = await signIn(SEED.cast.hiringManager);
  const I = SEED.interviews;

  // ── G1f: the pad's runner label ─────────────────────────────────────────────────────────────────────────
  await step('G1f-lead', async () => {
    const iv = SEED.guestInterview;
    const page = await hugo.newPage();
    await page.goto(`${portal}/interviews/rounds/${iv}/room`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interview-room-idle');
    let pad = await seen(page, 'interview-pad-run', 8000);
    let how = 'before the call';
    const labelBefore = pad ? await seen(page, 'interview-pad-runner-label', 6000) : false;
    if (!pad || !labelBefore) {
      // The runner is read with the pad's runs: try again with the round live (the lead's own Start).
      const s = await startInterview(hugo, iv);
      await page.reload({ waitUntil: 'domcontentloaded' });
      pad = await seen(page, 'interview-pad-run', 20_000);
      await seen(page, 'interview-pad-runner-label', 10_000);
      how = `after Start (${s.status}); before Start the label was ${labelBefore ? 'there' : 'absent'}`;
    }
    if (!pad) {
      const tabs = (await page.getByRole('tab').allInnerTexts().catch(() => [])).map((t) => t.trim().split('\n')[0]);
      await snap(page, 'G1f-lead-nopad', [1440], null);
      return { ok: false, detail: `no pad toolbar (interview-pad-run) in the lead's room, tabs ${JSON.stringify(tabs)}` };
    }
    const label = page.getByTestId('interview-pad-runner-label').first();
    const labelText = (await label.innerText({ timeout: 3000 }).catch(() => '')).trim();
    const runner = await label.getAttribute('data-runner', { timeout: 3000 }).catch(() => null);
    const rows = [];
    const geo = [];
    for (const w of [1440, 1280, 900]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(500);
      const g = await page.evaluate(() => {
        const l = document.querySelector('[data-testid="interview-pad-runner-label"]');
        const b = document.querySelector('[data-testid="interview-pad-run"]');
        const c = b /* the Run button: the control is the button alone since the label moved over the output */;
        if (!l || !b) return { label: false };
        const lr = l.getBoundingClientRect(); const br = b.getBoundingClientRect(); const cr = c.getBoundingClientRect();
        // The toolbar: the nearest ancestor that holds the run control and is as tall as one row of controls.
        let bar = c.parentElement; while (bar && bar.getBoundingClientRect().height > 80 && bar.parentElement) bar = bar.parentElement;
        const bw = bar ? { scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth, right: Math.round(bar.getBoundingClientRect().right) } : null;
        return {
          label: true, labelLines: Math.round(lr.height / parseFloat(getComputedStyle(l).lineHeight || '16')), labelRect: [Math.round(lr.left), Math.round(lr.top), Math.round(lr.width), Math.round(lr.height)],
          runRect: [Math.round(br.left), Math.round(br.top), Math.round(br.width), Math.round(br.height)],
          overlapsRun: lr.right > br.left + 0.5 && lr.left < br.right && lr.bottom > br.top && lr.top < br.bottom,
          controlRight: Math.round(cr.right), viewport: innerWidth, controlBeyondViewport: cr.right > innerWidth + 1, bar: bw,
          labelTextClipped: l.scrollWidth > l.clientWidth + 1, barClipsContent: bw ? bw.scrollWidth > bw.clientWidth + 1 : null,
        };
      });
      geo.push({ width: w, ...g });
      rows.push(...await snap(page, `G1f-lead-pad-${w}`.replace(/-\d+$/, ''), [w], 'interview-pad-runner-label'));
    }
    fs.writeFileSync(path.join(out, 'G1f-lead-geometry.json'), JSON.stringify(geo, null, 2));
    await page.close();
    const bad = geo.filter((g) => g.label && (g.overlapsRun || g.controlBeyondViewport || g.barClipsContent || g.labelTextClipped));
    return { ok: bad.length === 0 && !!labelText, detail: `lead's pad (${how}) says "${labelText}" (runner ${runner}); ${fmt(rows)}; label lines ${geo.map((g) => `${g.width}:${g.labelLines}`).join(',')}; overlap/beyond/clipped at ${bad.length ? bad.map((g) => g.width).join(',') : 'no width'}` };
  });

  await step('G1f-candidate', async () => {
    const iv = SEED.guestInterview;
    const inv = await mintInvite(greta, iv);
    if (!inv.linkPath) throw new Error(`no invite: ${inv.status} ${inv.error}`);
    const g = await openGuest(inv.linkPath, { width: 1280 });
    opened.push(g.context);
    await toWaiting(g.page);
    await admit(hugo, iv, true);
    const inRoom = await seen(g.page, 'join-room', 30_000);
    if (!inRoom) return { ok: false, detail: `the candidate was admitted but the room did not show (landed ${g.landed})` };
    const padShown = await seen(g.page, 'interview-pad-run', 20_000);
    await seen(g.page, 'interview-pad-runner-label', 10_000);
    if (!padShown) {
      await snap(g.page, 'G1f-cand-nopad', [1280], null);
      const tabs = (await g.page.getByRole('tab').allInnerTexts().catch(() => [])).map((t) => t.trim().split('\n')[0]);
      return { ok: false, detail: `no pad toolbar for the candidate; tabs ${JSON.stringify(tabs)}` };
    }
    const rows = [];
    const geo = [];
    for (const w of [1280, 390]) {
      await g.page.setViewportSize({ width: w, height: 800 });
      await g.page.waitForTimeout(500);
      const gg = await g.page.evaluate(() => {
        const l = document.querySelector('[data-testid="interview-pad-runner-label"]');
        const b = document.querySelector('[data-testid="interview-pad-run"]');
        const c = b /* the Run button: the control is the button alone since the label moved over the output */;
        if (!l || !b) return { label: false };
        const lr = l.getBoundingClientRect(); const br = b.getBoundingClientRect(); const cr = c.getBoundingClientRect();
        return { label: true, text: l.textContent, labelLines: Math.round(lr.height / parseFloat(getComputedStyle(l).lineHeight || '16')), labelRect: [Math.round(lr.left), Math.round(lr.top), Math.round(lr.width), Math.round(lr.height)], runRect: [Math.round(br.left), Math.round(br.top), Math.round(br.width), Math.round(br.height)],
          overlapsRun: lr.right > br.left + 0.5 && lr.left < br.right && lr.bottom > br.top && lr.top < br.bottom, controlRight: Math.round(cr.right), controlBeyondViewport: cr.right > innerWidth + 1, labelTextClipped: l.scrollWidth > l.clientWidth + 1 };
      });
      geo.push({ width: w, ...gg });
      rows.push(...await snap(g.page, 'G1f-cand-pad', [w], 'interview-pad-runner-label').then((r) => r.map((x) => ({ ...x, file: x.file }))));
    }
    fs.writeFileSync(path.join(out, 'G1f-cand-geometry.json'), JSON.stringify(geo, null, 2));
    const bad = geo.filter((x) => x.label && (x.overlapsRun || x.controlBeyondViewport || x.labelTextClipped));
    return { ok: bad.length === 0 && !!geo[0].label && !rows.some((r) => r.horizontalScroll), detail: `candidate's pad label "${geo[0].text ?? ''}"; ${fmt(rows)}; label lines ${geo.map((x) => `${x.width}:${x.labelLines}`).join(',')}; overlap/beyond/clipped at ${bad.length ? bad.map((x) => x.width).join(',') : 'no width'}` };
  });
  for (const c of opened.splice(0)) await c.close().catch(() => undefined);
  save();
  await resetMock();

  // ── G1a: cancel a round ─────────────────────────────────────────────────────────────────────────────────
  const gretaA = await signIn(SEED.cast.recruiter);
  await step('G1a', async () => {
    // Nadia's design round: accepted, five days out.
    const page = await profileOf(gretaA, SEED.candidates.nadia);
    const row = roundRow(page, 'System design').or(roundRow(page, 'Design')).first();
    await row.waitFor({ timeout: 20_000 });
    await row.getByTestId('interviews-profile-round-actions').click();
    const menu = await snap(page, 'G1a-actions-menu', [1440], null);
    await page.getByTestId('interviews-round-cancel').click();
    await seen(page, 'interviews-round-close-dialog');
    const radios = await page.getByTestId('interviews-round-cancel-reason').getByRole('radio').count();
    const noteBox = await page.getByTestId('interviews-round-close-note').count();
    const dlg = await snap(page, 'G1a-cancel-dialog', [1440, 900], 'interviews-round-close-dialog');
    const inPageA = await noDialog(page) && (await closeSection(page).getAttribute('data-variant')) === 'section';
    await page.getByTestId('interviews-round-close-note').fill('The panel is not free that day.');
    await closeSection(page).getByRole('button', { name: 'Cancel round' }).click();
    await page.getByTestId('interviews-round-close-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const rowText = (await roundRow(page, 'Cancelled').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const why1 = (await page.getByTestId('interviews-profile-round-cancelled').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    const after = await snap(page, 'G1a-cancelled-row', [1440, 1280], 'interviews-profile-rounds');
    const again = await page.getByTestId('interviews-profile-assign-again').count();
    const aShot = await snap(page, 'G1a-assign-again', [1440], 'interviews-profile-rounds');
    const apiRound = (await allRounds(gretaA)).find((r) => r.id === I.nadiaDesign);
    await page.close();
    const ok = inPageA && radios >= 2 && noteBox === 1 && /Cancelled/.test(rowText) && again >= 1 && apiRound?.state === 'cancelled' && !!why1;
    return { ok, detail: `${inPageA ? 'asked in the page, no dialog' : 'NOT in the page'}; menu ${fmt(menu)}; ${radios} reason radios, ${noteBox} note box; dialog ${fmt(dlg)}; row after: "${rowText.slice(0, 140)}"; reason line "${why1.slice(0, 120)}"; ${again} Assign again button(s); api state ${apiRound?.state}; row ${fmt(after)} / ${fmt(aShot)}` };
  });

  // ── G1b: did not take place ─────────────────────────────────────────────────────────────────────────────
  await step('G1b', async () => {
    // Aiko's iOS coding round is ready, two days out: move its start into the past through the API, as a recruiter would on the time form.
    // The time form refuses a past time (400), so the clocks move instead: the interviews clock eight days on, and this page's own clock with it.
    const moved = await ctx.clock.advance(8 * 86_400_000);
    const page = await gretaA.newPage();
    await page.clock.install({ time: Date.now() + 8 * 86_400_000 });
    await page.goto(`${portal}/interviews/candidates/${SEED.candidates.aiko}`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-profile-rounds');
    const row = roundRow(page, 'Coding');
    await row.waitFor({ timeout: 20_000 });
    await row.getByTestId('interviews-profile-round-actions').click();
    const hasItem = await page.getByTestId('interviews-round-not-held').count();
    if (!hasItem) {
      await snap(page, 'G1b-actions-menu', [1440], null);
      return { ok: false, detail: `no "Did not take place…" in the menu after setting the start to the past (clock offset ${moved.offsetMs ?? moved.status}, ${hasItem} item)` };
    }
    await page.getByTestId('interviews-round-not-held').click();
    await seen(page, 'interviews-round-close-dialog');
    const radios = await page.getByTestId('interviews-round-not-held-reason').getByRole('radio').count();
    const dlg = await snap(page, 'G1b-not-held-dialog', [1440], 'interviews-round-close-dialog');
    await page.getByTestId('interviews-round-close-note').fill('Nobody joined.');
    const inPageB = await noDialog(page);
    await closeSection(page).getByRole('button', { name: 'Mark as not held' }).click();
    await page.getByTestId('interviews-round-close-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const after = await snap(page, 'G1b-not-held-result', [1440], 'interviews-profile-rounds');
    const apiRound = (await allRounds(gretaA)).find((r) => r.id === I.aikoCoding);
    const rowText = (await page.getByTestId('interviews-profile-rounds').innerText()).replace(/\s+/g, ' ');
    await page.close();
    return { ok: inPageB && !!apiRound && apiRound.state !== 'ready', detail: `${inPageB ? 'asked in the page, no dialog' : 'NOT in the page'}; clock offset ${moved.offsetMs ?? moved.status}; ${radios} reason radios; dialog ${fmt(dlg)}; api state ${apiRound?.state}; table "${rowText.slice(0, 200)}"; ${fmt(after)}` };
  });

  // ── G1b2: the lead records it from My interviews (ledger C-1) ─────────────────────────────────────────
  await step('G1b2', async () => {
    // The clocks are still eight days on from G1b, so Hugo's coding round with Mateo (tomorrow in the seed) has passed its start.
    const hugoB = await signIn(SEED.cast.interviewer);
    const page = await hugoB.newPage();
    await page.clock.install({ time: Date.now() + 8 * 86_400_000 });
    await page.goto(`${portal}/interviews/my-interviews`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-my-interviews-table');
    const before = (await allRounds(gretaA)).find((r) => r.id === I.mateoDesign);
    const mateoRow = page.getByRole('row').filter({ hasText: 'Mateo' }).filter({ hasText: 'Coding' });
    for (const tab of ['upcoming', 'to-prepare', 'all']) {
      if (await mateoRow.getByTestId('interviews-desk-not-held').count()) break;
      await page.getByTestId(`interviews-desk-tab-${tab}`).click().catch(() => {});
      await page.waitForTimeout(500);
    }
    const offered = await mateoRow.getByTestId('interviews-desk-not-held').count();
    if (!offered) return { ok: false, detail: `no "Did not take place…" on Mateo's row in My interviews (round state ${before?.state}) ${fmt(await snap(page, 'G1b2-no-action', [1440], null))}` };
    await mateoRow.getByTestId('interviews-desk-not-held').first().click();
    const line = page.getByTestId('interviews-round-not-held-line');
    await line.waitFor({ timeout: 10_000 });
    const radios = await line.getByRole('radio').count();
    await line.getByRole('radio', { name: 'The candidate did not show up' }).check().catch(() => {});
    await line.getByTestId('interviews-round-close-note').fill('Mateo never joined; we waited fifteen minutes.');
    await line.getByTestId('interviews-round-not-held-confirm').click();
    await page.getByTestId('interviews-round-not-held-confirm-confirm').waitFor({ timeout: 10_000 });
    const dialogs = await page.getByRole('dialog').count();
    const asked = await snap(page, 'G1b2-not-held-in-place', [1440, 1280], 'interviews-my-interviews-table');
    await page.getByTestId('interviews-round-not-held-confirm-confirm').click();
    const said = await page.getByTestId('interviews-desk-not-held-done').filter({ hasText: 'not having taken place' }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    const after = await snap(page, 'G1b2-not-held-recorded', [1440], 'interviews-my-interviews-table');
    const apiRound = (await allRounds(gretaA)).find((r) => r.id === I.mateoDesign);
    await page.close();
    return { ok: radios >= 2 && dialogs === 0 && said && !!apiRound && apiRound.state !== before?.state, detail: `${radios} reason radios; dialogs ${dialogs}; row says it ${said}; api state ${before?.state} -> ${apiRound?.state}; ${fmt(asked)}; ${fmt(after)}` };
  });

  await ctx.clock.reset();

  // ── G1c: mark withdrawn ─────────────────────────────────────────────────────────────────────────────────
  await step('G1c', async () => {
    const page = await profileOf(gretaA, SEED.candidates.ravi);
    await page.getByTestId('interviews-profile-withdraw').first().click();
    await page.waitForTimeout(400);
    const confirm = await snap(page, 'G1c-withdraw-confirm', [1440], null);
    const q = await page.getByText(/Mark withdrawn\? Rounds not yet held/).first().innerText().catch(() => '(question text not found)');
    await page.getByRole('button', { name: 'Mark withdrawn' }).last().click();
    await until(async () => (await api(gretaA, 'GET', `/api/interviews/candidates/${SEED.candidates.ravi}`)).body?.applications?.[0]?.stage === 'withdrawn' || (await page.getByTestId('interviews-profile-stage').innerText()).includes('Withdrew'), 15_000);
    await page.waitForTimeout(800);
    const after = await snap(page, 'G1c-withdrawn-profile', [1440], 'interviews-profile-stage');
    const stageText = (await page.getByTestId('interviews-profile-stage').innerText()).replace(/\s+/g, ' ');
    const rounds = (await allRounds(gretaA)).filter((r) => r.candidate?.id === SEED.candidates.ravi).map((r) => `${r.round?.name}:${r.state}`);
    await page.close();
    return { ok: /Withdr(ew|awn)/i.test(stageText) && rounds.every((s) => !/assigned|accepted|ready/.test(s.split(':')[1])), detail: `confirm text "${q.slice(0, 90)}" ${fmt(confirm)}; stage "${stageText.slice(0, 120)}"; Ravi's rounds ${JSON.stringify(rounds)}; ${fmt(after)}` };
  });

  // ── G1d: move stage ─────────────────────────────────────────────────────────────────────────────────────
  await step('G1d-screen', async () => {
    const page = await profileOf(gretaA, SEED.candidates.chloe);
    await page.getByTestId('interviews-profile-move-stage').click();
    const menu = await snap(page, 'G1d-menu-applied', [1440], null);
    const items = (await page.locator('[data-testid^="interviews-profile-move-"]').allInnerTexts()).map((t) => t.trim());
    await page.getByTestId('interviews-profile-move-screen').click();
    await seen(page, 'interviews-stage-move-dialog');
    const dlg = await snap(page, 'G1d-screen-dialog', [1440], 'interviews-stage-move-dialog');
    await dialogOf(page).getByRole('button', { name: 'Start screening' }).click();
    await page.getByTestId('interviews-stage-move-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const hist = await histOf(page);
    await page.close();
    return { ok: /creening/.test(hist), detail: `menu items ${JSON.stringify(items)} ${fmt(menu)}; dialog ${fmt(dlg)}; history "${hist.slice(0, 140)}"` };
  });

  await step('G1d-hire', async () => {
    // No seeded candidate is at the offer stage: Amara advances Ingrid (debrief) through the API to put her there.
    const view = (await api(amara, 'GET', `/api/interviews/candidates/${SEED.candidates.ingrid}/debrief`)).body?.debrief?.applications?.[0];
    const adv = await api(amara, 'POST', `/api/interviews/applications/${SEED.applications.ingrid}/stage`, { decision: 'advance', reason: 'All three rounds are strong; make the offer.', basedOn: view?.basedOn });
    const page = await profileOf(gretaA, SEED.candidates.ingrid);
    const stage = (await page.getByTestId('interviews-profile-stage').innerText()).replace(/\s+/g, ' ');
    await page.getByTestId('interviews-profile-move-stage').click();
    const menu = await snap(page, 'G1d-menu-offer', [1440], null);
    const items = (await page.locator('[data-testid^="interviews-profile-move-"]').allInnerTexts()).map((t) => t.trim());
    if (!(await page.getByTestId('interviews-profile-move-hire').count())) { await page.close(); return { ok: false, detail: `no "Mark hired" (advance answered ${adv.status}); stage "${stage.slice(0, 100)}"; items ${JSON.stringify(items)}` }; }
    await page.getByTestId('interviews-profile-move-hire').click();
    await seen(page, 'interviews-stage-move-dialog');
    const dlg = await snap(page, 'G1d-hire-dialog', [1440], 'interviews-stage-move-dialog');
    await page.getByTestId('interviews-stage-move-reason').fill('Offer accepted, starting in January.');
    await dialogOf(page).getByRole('button', { name: 'Mark hired' }).click();
    await page.getByTestId('interviews-stage-move-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const hist = await histOf(page);
    await histShot(page, 'G1d-hired-history');
    await page.close();
    return { ok: /ired/.test(hist), detail: `advance ${adv.status}, stage "${stage.slice(0, 80)}"; items ${JSON.stringify(items)} ${fmt(menu)}; dialog ${fmt(dlg)}; history "${hist.slice(0, 160)}"` };
  });

  await step('G1d-reopen', async () => {
    const page = await profileOf(gretaA, SEED.candidates.ravi);
    await page.getByTestId('interviews-profile-move-stage').click();
    await snap(page, 'G1d-menu-withdrawn', [1440], null);
    await page.getByTestId('interviews-profile-move-reopen').click();
    await seen(page, 'interviews-stage-move-dialog');
    const dlg = await snap(page, 'G1d-reopen-dialog', [1440, 900], 'interviews-stage-move-dialog');
    // A reason that is too short, then a real one.
    await page.getByTestId('interviews-stage-move-reason').fill('no');
    await dialogOf(page).getByRole('button', { name: 'Reopen' }).click();
    await page.waitForTimeout(500);
    const refused = (await dialogOf(page).innerText()).replace(/\s+/g, ' ');
    await snap(page, 'G1d-reopen-too-short', [1440], 'interviews-stage-move-dialog');
    await page.getByTestId('interviews-stage-move-reason').fill('He withdrew by mistake and wants back in.');
    await dialogOf(page).getByRole('button', { name: 'Reopen' }).click();
    await page.getByTestId('interviews-stage-move-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const hist = await histOf(page);
    await histShot(page, 'G1d-reopened-history');
    await page.close();
    return { ok: /by mistake/.test(hist), detail: `dialog ${fmt(dlg)}; short reason shows "${refused.slice(-110)}"; history "${hist.slice(0, 200)}"` };
  });

  // ── G1h: ledger C-29 (stuck states) ─────────────────────────────────────────────────────────────────────
  // Chloe is at Screening after G1d-screen: the recruiter turns her down with a reason.
  await step('G1h-pass', async () => {
    const page = await profileOf(gretaA, SEED.candidates.chloe);
    await page.getByTestId('interviews-profile-move-stage').click();
    const items = (await page.locator('[data-testid^="interviews-profile-move-"]').allInnerTexts()).map((t) => t.trim());
    const menu = await snap(page, 'G1h-menu-screening', [1440], null);
    await page.getByTestId('interviews-profile-move-pass').click();
    await seen(page, 'interviews-stage-move-dialog');
    const dlg = await snap(page, 'G1h-pass-dialog', [1440], 'interviews-stage-move-dialog');
    await page.getByTestId('interviews-stage-move-reason').fill('Needs visa sponsorship we cannot offer for this role.');
    await dialogOf(page).getByRole('button', { name: 'Not moving forward' }).click();
    await page.getByTestId('interviews-stage-move-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const hist = await histOf(page);
    const shot = await histShot(page, 'G1h-pass-history');
    const stage = (await api(gretaA, 'GET', `/api/interviews/candidates/${SEED.candidates.chloe}`)).body?.candidate?.applications?.[0]?.stage;
    await page.close();
    return { ok: stage === 'rejected' && /visa sponsorship/.test(hist), detail: `menu ${JSON.stringify(items)} ${fmt(menu)}; dialog ${fmt(dlg)}; stage ${stage}; history "${hist.slice(0, 160)}" ${fmt(shot)}` };
  });

  // Jonah's Leadership round ended with Wen's scorecard not in: the hiring manager may hold (not advance) with no scorecard.
  await step('G1h-hold', async () => {
    const view = (await api(amara, 'GET', `/api/interviews/candidates/${SEED.candidates.jonah}/debrief`)).body?.debrief?.applications?.[0];
    const opts = Object.fromEntries((view?.decide?.options ?? []).map((o) => [o.decision, o.allowed]));
    const held = await api(amara, 'POST', `/api/interviews/applications/${SEED.applications.jonah}/stage`, { decision: 'hold', reason: 'No scorecard yet; holding until Wen is back.', basedOn: view?.basedOn });
    const page = await amara.newPage();
    await page.goto(`${portal}/interviews/candidates/${SEED.candidates.jonah}/debrief`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-debrief-round');
    const shot = await snap(page, 'G1h-hold-debrief', [1440], null);
    const stage = (await api(gretaA, 'GET', `/api/interviews/candidates/${SEED.candidates.jonah}`)).body?.candidate?.applications?.[0]?.stage;
    await page.close();
    return { ok: opts.hold === true && opts.reject === true && opts.advance === false && held.status === 201 && stage === 'on-hold', detail: `options ${JSON.stringify(opts)}; hold answered ${held.status}; stage ${stage}; ${fmt(shot)}` };
  });

  // The recruiter waives Wen's scorecard on the debrief, with a reason, in place.
  await step('G1h-waive', async () => {
    const page = await gretaA.newPage();
    await page.goto(`${portal}/interviews/candidates/${SEED.candidates.jonah}/debrief`, { waitUntil: 'domcontentloaded' });
    if (!(await seen(page, 'interviews-debrief-waive'))) { await page.close(); return { ok: false, detail: 'no Waive control on the debrief' }; }
    await page.getByTestId('interviews-debrief-waive').first().click();
    await seen(page, 'interviews-debrief-waive-form');
    const form = await snap(page, 'G1h-waive-form', [1440], 'interviews-debrief-waive-form');
    await page.getByTestId('interviews-debrief-waive-reason').fill('Wen is on leave until next quarter; Jonah is on hold.');
    await page.getByTestId('interviews-debrief-waive-confirm').click();
    const shown = await seen(page, 'interviews-debrief-waived', 15_000);
    const line = shown ? (await page.getByTestId('interviews-debrief-waived').first().innerText()).replace(/\s+/g, ' ') : '';
    const after = await snap(page, 'G1h-waived-debrief', [1440], null);
    const round = (await allRounds(gretaA)).find((r) => r.candidate?.id === SEED.candidates.jonah && /Leadership/.test(r.round?.name ?? ''));
    await page.close();
    return { ok: /waived by/.test(line) && /on leave/.test(line) && round?.state === 'scored', detail: `form ${fmt(form)}; line "${line.slice(0, 160)}"; round ${round?.state}; ${fmt(after)}` };
  });
  save();

  // ── G1e: no hiring manager (the iOS opening has none in the seed) ───────────────────────────────────────
  await step('G1e', async () => {
    const opening = SEED.openings.ios;
    const page = await gretaA.newPage();
    await page.goto(`${portal}/interviews/openings/${opening}`, { waitUntil: 'domcontentloaded' });
    const onOpening = await seen(page, 'interviews-no-hiring-manager');
    const a = await snap(page, 'G1e-opening-warning', [1440, 1280], 'interviews-no-hiring-manager');
    const warnText = (await page.getByTestId('interviews-no-hiring-manager').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    // The assign form for an iOS candidate with a closed-door stage that still takes a round (Chloe, applied).
    await page.goto(`${portal}/interviews/candidates/${SEED.candidates.aiko}/assign`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-assign-form');
    const onAssign = await seen(page, 'interviews-no-hiring-manager', 5000);
    const b = await snap(page, 'G1e-assign-warning', [1440], 'interviews-assign-form');
    // The debrief of an iOS candidate with a finished round: Ravi (scored coding round), as Greta.
    await page.goto(`${portal}/interviews/candidates/${SEED.candidates.ravi}/debrief`, { waitUntil: 'domcontentloaded' });
    const onDebrief = await seen(page, 'interviews-debrief-no-decision', 15_000);
    const c = await snap(page, 'G1e-debrief-reason', [1440], 'interviews-debrief-no-decision');
    const reason = (await page.getByTestId('interviews-debrief-no-decision').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    await page.close();
    return { ok: onOpening && onAssign && onDebrief, detail: `opening warning ${onOpening} "${warnText.slice(0, 120)}" ${fmt(a)}; assign form warning ${onAssign} ${fmt(b)}; debrief reason ${onDebrief} "${reason.slice(0, 140)}" ${fmt(c)}` };
  });
  save();

  // ── G1g: the waiting candidate, the lead not on the room page ───────────────────────────────────────────
  await resetMock();
  const hugoG = await signIn(SEED.cast.interviewer);
  const wenG = await signIn(SEED.cast.interviewer2);
  const gretaG = await signIn(SEED.cast.recruiter);
  await step('G1g', async () => {
    const iv = SEED.panelInterview; // lead Wen, panel Hugo
    const deskOf = async (c) => { const p = await c.newPage(); await p.goto(`${portal}/interviews/my-interviews`, { waitUntil: 'domcontentloaded' }); await seen(p, 'interviews-my-interviews-table'); return p; };
    const hp = await deskOf(hugoG);
    const wp = await deskOf(wenG);
    const inv = await mintInvite(gretaG, iv);
    if (!inv.linkPath) throw new Error(`no invite for the panel interview: ${inv.status} ${inv.error}`);
    const g = await openGuest(inv.linkPath, { width: 1440 });
    opened.push(g.context);
    await toWaiting(g.page);
    await g.page.waitForTimeout(2500);
    const told = await g.page.getByTestId('join-waiting-told').count();
    const will = await g.page.getByTestId('join-waiting-will-tell').count();
    const telling = await g.page.getByTestId('join-waiting-telling').count();
    const line = told ? 'join-waiting-told' : will ? 'join-waiting-will-tell' : telling ? 'join-waiting-telling' : 'none';
    const cShots = await snap(g.page, 'G1g-candidate-waiting', [1440], 'join-waiting');
    const re = /waiting/i;
    const hb = await bells(hp, re, { ms: 20_000 });
    const hShot = hb.panel ? await snap(hp, 'G1g-hugo-bell', [1440], 'role:dialog') : [];
    await hp.keyboard.press('Escape');
    const wb = await bells(wp, re, { ms: 20_000 });
    const wShot = wb.panel ? await snap(wp, 'G1g-wen-bell', [1440], 'role:dialog') : [];
    const names = (ls) => ls.some((l) => /Hana|Candidate|cand-/i.test(l));
    const opening = (ls) => ls.some((l) => /Senior|Engineering Manager|Backend|iOS|Manager/.test(l));
    const candName = (await api(gretaG, 'GET', `/api/interviews/interviews/${iv}`)).body?.interview?.candidate?.name ?? '';
    const leak = (ls) => (candName ? ls.some((l) => l.includes(candName.split(' ')[0])) : false);
    await g.page.close().catch(() => undefined);
    save();
    const ok = hb.lines.length > 0 && wb.lines.length > 0 && !leak(hb.lines) && !leak(wb.lines);
    return { ok, detail: `candidate line ${line} ${fmt(cShots)}; Hugo's bell ${JSON.stringify(hb.lines.slice(0, 2))} (names the candidate: ${leak(hb.lines)}, names an opening: ${opening(hb.lines)}); Wen's bell ${JSON.stringify(wb.lines.slice(0, 2))} (names the candidate: ${leak(wb.lines)}); ${[...hShot, ...wShot].length ? 'bell shots ' + fmt([...hShot, ...wShot]) : 'no bell panel opened'}; NOT WALKED: the panel member's Admit (who is in the call comes from live sockets the mock world lacks)` };
  });

  // ── G1i: ledger C-6, the candidate's "I can't make this time", seen and cleared on Upcoming ────────────────
  await resetMock();
  await step('G1i', async () => {
    const iv = SEED.interviews.mateoDesign; // ready, tomorrow, no guest yet: the door's landing step
    const inv = await mintInvite(gretaG, iv);
    if (!inv.linkPath) throw new Error(`no invite: ${inv.status} ${inv.error}`);
    const g = await openGuest(inv.linkPath, { width: 390 });
    opened.push(g.context);
    if (!(await seen(g.page, 'join-cant-make', 20_000))) return { ok: false, detail: `the door (landed on ${g.landed}) shows no "I can't make this time"` };
    await g.page.getByTestId('join-cant-make').click();
    await g.page.getByTestId('join-cant-make-note').fill('A family matter that morning; any day next week works.');
    await g.page.getByTestId('join-cant-make-send').click();
    const told = await seen(g.page, 'join-cant-make-told', 15_000);
    const gShot = await snap(g.page, 'G1i-candidate-told', [390], 'join-cant-make-told');
    await g.page.close().catch(() => undefined);
    const page = await gretaG.newPage();
    await page.goto(`${portal}/interviews/upcoming`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-upcoming-table');
    const row = page.getByTestId('interviews-upcoming-table').locator('tr', { has: page.getByTestId('interviews-round-cant-make') }).first();
    const chipSeen = await row.count().then((n) => n > 0);
    const before = await snap(page, 'G1i-upcoming-notice', [1440], 'interviews-upcoming-table');
    if (!chipSeen) { await page.close(); return { ok: false, detail: `candidate told ${told}; no notice on Upcoming ${fmt(before)}` }; }
    await row.getByTestId('interviews-upcoming-actions').click();
    const menu = await snap(page, 'G1i-upcoming-menu', [1440], null);
    await page.getByTestId('interviews-upcoming-cant-make-clear').click();
    const gone = await until(async () => (await page.getByTestId('interviews-round-cant-make').count()) === 0);
    const after = await snap(page, 'G1i-upcoming-cleared', [1440], 'interviews-upcoming-table');
    await page.close();
    return { ok: told && gone, detail: `candidate told ${told} ${fmt(gShot)}; notice on Upcoming ${fmt(before)}; menu ${fmt(menu)}; cleared ${gone} ${fmt(after)}` };
  });

  // ── G1j: ledger C-2, "Offer declined" on a second candidate at Offer ────────────────────────────────────
  await resetMock();
  const gretaJ = await signIn(SEED.cast.recruiter);
  const wenJ = await signIn(SEED.cast.interviewer2);
  const amaraJ = await signIn(SEED.cast.hiringManager);
  await step('G1j', async () => {
    // Jonah's one round ended yesterday with Wen's scorecard due: Wen submits it and Amara advances him to an offer, through the API.
    const card = (await api(wenJ, 'GET', `/api/interviews/interviews/${I.jonahLeadership}/scorecard`)).body?.scorecard;
    if (!card) throw new Error("no scorecard page for Jonah's round");
    const sc = await api(wenJ, 'POST', `/api/interviews/interviews/${I.jonahLeadership}/scorecard`, {
      ratings: card.competencies.map((c, n) => ({ competencyId: c.id, rating: (n % 3) + 2, note: '' })),
      recommendation: 'yes', summary: 'Led the incident review clearly and owned the follow-ups.', basedOn: card.mine?.version ?? 0,
    });
    const view = (await api(amaraJ, 'GET', `/api/interviews/candidates/${SEED.candidates.jonah}/debrief`)).body?.debrief?.applications?.[0];
    const adv = await api(amaraJ, 'POST', `/api/interviews/applications/${SEED.applications.jonah}/stage`, { decision: 'advance', reason: 'Strong leadership round; make the offer.', basedOn: view?.basedOn });
    const page = await profileOf(gretaJ, SEED.candidates.jonah);
    const stage = (await page.getByTestId('interviews-profile-stage').innerText()).replace(/\s+/g, ' ');
    await page.getByTestId('interviews-profile-move-stage').click();
    const items = (await page.locator('[data-testid^="interviews-profile-move-"]').allInnerTexts()).map((t) => t.trim());
    if (!(await page.getByTestId('interviews-profile-move-decline').count())) { await page.close(); return { ok: false, detail: `no "Offer declined" (scorecard ${sc.status}, advance ${adv.status}); stage "${stage.slice(0, 100)}"; items ${JSON.stringify(items)}` }; }
    const menu = await snap(page, 'G1j-menu-offer', [1440], null);
    await page.getByTestId('interviews-profile-move-decline').click();
    await seen(page, 'interviews-stage-move-dialog');
    const dlg = await snap(page, 'G1j-decline-dialog', [1440], 'interviews-stage-move-dialog');
    const REASON = 'He accepted a counter-offer from his current employer.';
    await page.getByTestId('interviews-stage-move-reason').fill(REASON);
    await dialogOf(page).getByRole('button', { name: 'Offer declined' }).click();
    await page.getByTestId('interviews-stage-move-dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(800);
    const after = (await page.getByTestId('interviews-profile-stage').innerText()).replace(/\s+/g, ' ');
    const hist = await histOf(page);
    const shot = await histShot(page, 'G1j-declined-history');
    await page.close();
    return { ok: sc.status < 300 && adv.status < 300 && /Not moving forward/.test(after) && hist.includes(REASON),
      detail: `scorecard ${sc.status}, advance ${adv.status}; menu ${JSON.stringify(items)} ${fmt(menu)}; dialog ${fmt(dlg)}; stage now "${after.slice(0, 80)}"; history "${hist.slice(0, 200)}" ${fmt(shot)}` };
  });

  // ── G1k: ledger C-37, the candidate's notes edited in place ────────────────────────────────────────────
  await step('G1k', async () => {
    const page = await profileOf(gretaJ, SEED.candidates.mateo);
    await seen(page, 'interviews-profile-notes');
    const before = (await page.getByTestId('interviews-profile-notes').innerText()).replace(/\s+/g, ' ');
    await page.getByTestId('interviews-profile-notes-text').click();
    const input = page.getByTestId('interviews-profile-notes-text-input');
    await input.waitFor({ timeout: 10_000 });
    const NOTE = 'Ask about the ledger migration he led; he prefers a January start.';
    await input.fill(NOTE);
    const editing = await snap(page, 'G1k-notes-editing', [1440], 'interviews-profile-notes');
    // Notes edit over several lines: Enter is a new line, Cmd/Ctrl+Enter saves.
    await input.press('ControlOrMeta+Enter');
    const saved = await until(async () => /Changed by Greta Lindqvist/.test(await page.getByTestId('interviews-profile-notes').innerText()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-profile-notes');
    const text = (await page.getByTestId('interviews-profile-notes').innerText()).replace(/\s+/g, ' ');
    const shot = await snap(page, 'G1k-notes-saved', [1440, 1280], 'interviews-profile-notes');
    const fields = await page.getByTestId('interviews-profile-notes').locator('textarea, input').count();
    await page.close();
    // An interviewer on Mateo's rounds reads no notes at all.
    const hugoK = await signIn(SEED.cast.interviewer);
    const hp = await profileOf(hugoK, SEED.candidates.mateo);
    const hugoSees = await hp.getByTestId('interviews-profile-notes').count();
    await hp.close();
    return { ok: saved && text.includes(NOTE) && /Changed by Greta Lindqvist/.test(text) && fields === 0 && hugoSees === 0,
      detail: `before "${before.slice(0, 90)}"; editing ${fmt(editing)}; after reload "${text.slice(0, 160)}"; fields left open ${fields}; interviewer sees the notes ${hugoSees > 0} ${fmt(shot)}` };
  });

  // ── G1l: ledger C-40, the candidate's details edited in place ─────────────────────────────────────────
  await step('G1l', async () => {
    const page = await profileOf(gretaJ, SEED.candidates.mateo);
    const at = (what) => (e) => page.screenshot({ path: path.join(out, 'G1l-fail.png') }).catch(() => undefined).then(() => { throw new Error(`${what}: ${why(e)}`); });
    await seen(page, 'interviews-profile-edit');
    await page.getByTestId('interviews-profile-edit').click({ timeout: 10_000 }).catch(at('Edit details'));
    const opened = await seen(page, 'interviews-profile-details-section', 10_000);
    const dialogs = await page.getByRole('dialog').count();
    // Someone else changes the headline after the section opened.
    const cur = (await api(gretaJ, 'GET', `/api/interviews/candidates/${SEED.candidates.mateo}`)).body;
    const c = cur.candidate?.candidate ?? cur.candidate;
    const other = await api(gretaJ, 'PATCH', `/api/interviews/candidates/${SEED.candidates.mateo}`,
      { version: c.version, name: c.name, email: c.email, headline: 'Staff engineer, payments', location: c.location });
    if (other.status !== 200) throw new Error(`the other edit answered ${other.status}: ${JSON.stringify(other.body).slice(0, 200)}; version ${c.version}`);
    await page.getByTestId('interviews-profile-edit-location').fill('Lisbon, Portugal', { timeout: 10_000 }).catch(at('Based in'));
    await page.getByTestId('interviews-profile-edit-save').click({ timeout: 10_000 }).catch(at('first Save'));
    const refusedSeen = await seen(page, 'interviews-profile-edit-error', 15_000);
    const refused = refusedSeen ? await page.getByTestId('interviews-profile-edit-error').innerText() : '';
    const editing = await snap(page, 'G1l-details-in-place', [1440, 1280], 'interviews-profile-details-section');
    await page.getByTestId('interviews-profile-edit-save').click({ timeout: 10_000 }).catch(at('second Save'));
    const closed = await page.getByTestId('interviews-profile-details-section').waitFor({ state: 'hidden', timeout: 15_000 }).then(() => true, () => false);
    const where = closed ? await page.getByTestId('interviews-profile-location').innerText() : '';
    await page.close();
    // The other person's headline survives the second save: an untouched field follows the newer value.
    const after = (await api(gretaJ, 'GET', `/api/interviews/candidates/${SEED.candidates.mateo}`)).body.candidate?.candidate ?? {};
    return { ok: opened && dialogs === 0 && other.status === 200 && refusedSeen && closed && /Lisbon/.test(where) && after.headline === 'Staff engineer, payments',
      detail: `section ${opened}, dialogs ${dialogs}; other edit ${other.status}; refused "${refused.slice(0, 120)}"; then saved, Based in "${where}", headline kept "${after.headline}" ${fmt(editing)}` };
  });

  // ── G1m: ledger C-18, a new opening's kit copied from another opening ─────────────────────────────────────
  await step('G1m', async () => {
    const gretaM = await signIn(SEED.cast.recruiter);
    const page = await gretaM.newPage();
    await page.goto(`${portal}/interviews/openings/new`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-new-opening-kit-from');
    const source = (await api(gretaM, 'GET', '/api/interviews/openings/op-backend')).body.opening;
    await page.getByTestId('interviews-opening-title').fill('Platform Engineer');
    await page.getByTestId('interviews-opening-level').fill('Senior');
    await page.getByTestId('interviews-opening-team').fill('Platform');
    await page.getByTestId('interviews-opening-location').fill('Lisbon or remote in Europe');
    const picker = page.getByTestId('interviews-new-opening-kit-from');
    const startsEmpty = /Start empty/.test(await picker.innerText());
    await picker.click();
    const options = (await page.getByRole('option').allInnerTexts()).map((t) => t.trim());
    await page.getByRole('option', { name: new RegExp(`^${source.title}`) }).first().click();
    const hint = (await page.getByTestId('interviews-new-opening-kit-from-field').innerText()).replace(/\s+/g, ' ');
    const dialogs = await page.getByRole('dialog').count();
    const picked = await snap(page, 'G1m-new-opening-kit-from', [1440, 1280], 'interviews-new-opening-kit-from-field');
    await page.getByTestId('interviews-new-opening-create').click();
    const deck = page.getByTestId('collection-command-composer-prompts');
    await deck.getByRole('button', { name: 'Create opening' }).click({ timeout: 15_000 });
    await page.waitForURL(/\/interviews\/openings\/op-platform-engineer\/edit/, { timeout: 20_000 });
    await page.goto(`${portal}/interviews/openings/op-platform-engineer`, { waitUntil: 'domcontentloaded' });
    await seen(page, 'interviews-kit-view');
    const line = await page.getByTestId('interviews-kit-copied-from').innerText().catch(() => '');
    const prompts = (await page.getByTestId('interviews-question-prompt').allInnerTexts()).map((t) => t.trim());
    const kitShot = await snap(page, 'G1m-copied-kit', [1440, 1280], 'interviews-kit-view');
    await page.close();
    const want = source.questions.map((q) => q.prompt.trim());
    const copied = want.length > 0 && want.every((q) => prompts.includes(q));
    const n = source.questions.length;
    return { ok: startsEmpty && dialogs === 0 && hint.includes(`${n} questions`) && copied && line.startsWith(`Copied from ${source.title}, `),
      detail: `starts empty ${startsEmpty}; options ${JSON.stringify(options)}; dialogs ${dialogs}; hint "${hint.slice(0, 200)}" ${fmt(picked)}; kit line "${line}"; ${prompts.length} questions shown, all ${n} of the source's ${copied} ${fmt(kitShot)}` };
  });

  for (const c of opened.splice(0)) await c.close().catch(() => undefined);
  save();
  await resetMock();
}
