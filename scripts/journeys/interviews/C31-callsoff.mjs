// Piece C31-callsoff (ledger C-31, audit CA-3): a round on a site with no video calls (the walk's plain mock has no media
// stack; nothing is stubbed here). Before, nobody could start or end the round, and both seats saw a disabled Join explained
// in setting names.
//   C31.a  the lead's room says in words that calls are not available, offers "Start without a call", and nothing on the
//          page (text or a title) names a setting
//   C31.b  the candidate, let in: a plain sentence on the page; the disabled Join's reason names no setting (390 and 1280)
//   C31.c  "Start without a call": the round is live, and the header offers End interview
//   C31.d  End interview asks the footer's End question; ending lands the lead on the scorecard and the round has ended
export default async function run(ctx) {
  const { SEED, record, signIn, resetMock, mintInvite, openGuest, toWaiting, admit, readInterview, portal, out, path } = ctx;
  const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  const SETTING = /platform-?api|gateway|VITE_|REALTIME_|middleware|environment variable/i;
  // Every visible word and every title in the room and its call bar (not the shell's staff status dots), so a reason hidden
  // in a tooltip is read too.
  const words = (page, roots) => page.evaluate((sel) => [...document.querySelectorAll(sel)].map((root) => `${root.innerText} ${[...root.querySelectorAll('[title],[aria-label],[data-disabled-reason]')]
    .map((e) => `${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('data-disabled-reason') ?? ''}`).join(' ')}`).join(' '), roots);
  // The sentence, visible on the page (not only in the header's info tooltip).
  const visible = async (page, testId) => ((await page.getByTestId(testId).first().isVisible().catch(() => false))
    ? (await page.getByTestId(testId).first().innerText().catch(() => '')).replace(/\s+/g, ' ') : '');
  const opened = [];
  await resetMock();
  const greta = await signIn(SEED.cast.recruiter);
  const hugo = await signIn(SEED.cast.interviewer);
  opened.push(greta, hugo);
  const iv = SEED.guestInterview; // Hugo leads
  const lead = await hugo.newPage();
  await lead.setViewportSize({ width: 1440, height: 900 });

  try {
    await step('C31.a', async () => {
      await lead.goto(`${portal}/interviews/rounds/${iv}/room`, { waitUntil: 'domcontentloaded' });
      await lead.getByTestId('interview-room').waitFor({ timeout: 40_000 });
      const start = lead.getByTestId('interview-room-start-without-call');
      await start.waitFor({ timeout: 20_000 });
      const all = await words(lead, '[data-testid="interview-room"], [data-testid="shell-footer"]');
      const file = path.join(out, 'C31a-lead-calls-off-1440.png');
      await lead.screenshot({ path: file });
      const said = /Video calls are not available here/.test(await visible(lead, 'interview-room-calls-off'));
      const named = all.match(SETTING)?.[0] ?? null;
      return { ok: said && !named && await start.isVisible(), detail: `sentence ${said}; setting named ${named ?? 'none'}; Start without a call shown; ${path.basename(file)}` };
    });

    await step('C31.b', async () => {
      const { linkPath } = await mintInvite(greta, iv);
      const g = await openGuest(linkPath);
      opened.push(g.context);
      const end = await toWaiting(g.page);
      await admit(hugo, iv, true);
      await g.page.getByTestId('join-room').waitFor({ timeout: 30_000 });
      await g.page.waitForTimeout(2500);
      const seen = [];
      for (const width of [1280, 390]) {
        await g.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await g.page.waitForTimeout(800);
        const all = await words(g.page, '[data-testid="join-room"]');
        const file = path.join(out, `C31b-candidate-calls-off-${width}.png`);
        await g.page.screenshot({ path: file });
        seen.push({ width, said: /The video call cannot open right now/.test(await visible(g.page, 'join-room-calls-off')), named: all.match(SETTING)?.[0] ?? null, file: path.basename(file) });
      }
      const ok = end === 'waiting' && seen.every((s) => s.said && !s.named);
      return { ok, detail: `step ${end}; ${seen.map((s) => `${s.width}: sentence ${s.said}, setting named ${s.named ?? 'none'}, ${s.file}`).join('; ')}` };
    });

    await step('C31.c', async () => {
      await lead.getByTestId('interview-room-start-without-call').click({ timeout: 8000 });
      const endButton = lead.getByTestId('interview-room-end-without-call');
      await endButton.waitFor({ timeout: 20_000 });
      const state = (await readInterview(hugo, iv))?.state;
      const file = path.join(out, 'C31c-lead-live-without-call-1440.png');
      await lead.screenshot({ path: file });
      return { ok: state === 'live', detail: `round ${state}; End interview shown; ${path.basename(file)}` };
    });

    await step('C31.d', async () => {
      // No reload (C-36): the lead let the candidate in by the API, and the room's door state follows on the admission hint.
      await lead.getByTestId('interview-room-end-without-call').click({ timeout: 30_000 });
      const ask = lead.getByTestId('interview-room-ask');
      const confirm = ask.getByRole('button', { name: /^end interview$/i });
      // The question opens by itself; if it has not (or closed), open it from the bar's button, a few times at most.
      let shown = false;
      for (let i = 0; i < 8 && !shown; i += 1) {
        shown = await confirm.waitFor({ timeout: 2000 }).then(() => true, () => false);
        if (!shown) await lead.getByTestId('interview-room-ask-open').click({ timeout: 2000 }).catch(() => undefined);
      }
      if (!shown) {
        await lead.screenshot({ path: path.join(out, 'C31d-no-end-question.png') });
        const bar = (await lead.getByTestId('shell-footer').innerText().catch(() => '')).replace(/\s+/g, ' ');
        const asks = await lead.getByTestId('interview-room-ask').count();
        return { ok: false, detail: `no End question: ask ${asks}; footer "${bar.slice(0, 160)}"; C31d-no-end-question.png` };
      }
      const file = path.join(out, 'C31d-lead-end-question-1440.png');
      await lead.screenshot({ path: file });
      // C-36: the candidate is in, so the lead's page neither says they are waiting nor keeps a knock behind the End question.
      const chip = (await lead.getByTestId('interview-room-candidate-status').innerText().catch(() => '')).trim();
      const asked = (await lead.getByTestId('interview-room-ask').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const doorFresh = !/Waiting to be let in/.test(chip) && !/is waiting|\b1 of 2\b/.test(asked);
      await confirm.click({ timeout: 4000 });
      await lead.waitForURL(/scorecard/, { timeout: 20_000 });
      const state = (await readInterview(hugo, iv))?.state;
      return { ok: state === 'ended' && doorFresh, detail: `round ${state}; candidate chip "${chip || 'none'}"; ask "${asked.slice(0, 80)}"; landed on ${new URL(lead.url()).pathname}; ${path.basename(file)}` };
    });
  } finally {
    for (const c of opened) await c.close().catch(() => undefined);
    await resetMock().catch(() => undefined);
  }
}
