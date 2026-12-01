// Piece C30-guest (ledger C-30 and C-33): the candidate's own pages and what a round says afterwards.
//   C30.a  at 390 wide the landing's "When" and "Role" read in full (scroll width no wider than client width), the step
//          strip shows every step, and the tab names the interview, not "Work Portal"
//   C30.b  a link opened a day before the round: the landing names the time, the waiting step says the interview has not
//          started, the knock answers 409 too-early and nobody is rung
//   C30.c  the link opened in a second browser: the first says "You opened this interview somewhere else"; Continue here
//          takes it back
//   C30.d  /join/ with a trailing slash is the candidate's page
//   C30.e  the record of a round whose runs were simulated says "simulated" in its markers and shows the runner line
//   C30.f  (C-33, CA-23) a scorecard that names the candidate: "Delete personal data"'s prompt says the name comes out of
//          scorecard text and that the recordings and transcripts are not removed; after it the scorecard reads "[candidate]"
//          and the deletion's log row lists the recordings and transcripts under Not removed
//   C30.g  (C-33, CA-24) iOS Engineer closed: the Openings table shows Closed, Aiko's profile shows the state where Assign a
//          round was and no Assign, Upcoming marks its rounds Closed, the rounds are not cancelled, and the hiring manager's
//          bell says it is closed
export default async function run(ctx) {
  const { SEED, record, bells, signIn, resetMock, mintInvite, openGuest, toWaiting, guestApi, clock, api, portal, out, path } = ctx;
  const why = (e) => (e instanceof Error ? e.message.split('\n')[0] : String(e));
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  const opened = [];
  await resetMock();
  const greta = await signIn(SEED.cast.recruiter);
  const iv = SEED.guestInterview; // tomorrow, Hugo leads

  try {
    await step('C30.a', async () => {
      const inv = await mintInvite(greta, iv);
      const g = await openGuest(inv.linkPath, { width: 390 });
      opened.push(g.context);
      await g.page.setViewportSize({ width: 390, height: 844 });
      await g.page.waitForTimeout(800);
      const facts = await g.page.evaluate(() => [...document.querySelectorAll('[data-testid="join-interview-facts"] dd')].map((dd) => ({ text: dd.textContent, scroll: dd.scrollWidth, client: dd.clientWidth })));
      const strip = await g.page.evaluate(() => { const s = document.querySelector('[data-testid="join-steps"]'); return s ? { scroll: s.scrollWidth, client: s.clientWidth } : null; });
      const title = await g.page.title();
      const file = path.join(out, 'C30a-landing-390.png');
      await g.page.screenshot({ path: file, fullPage: true });
      const cut = facts.filter((f) => f.scroll > f.client);
      const ok = facts.length === 4 && cut.length === 0 && !!strip && strip.scroll <= strip.client + 1 && /interview/i.test(title) && !/Work Portal/.test(title);
      return { ok, detail: `facts ${facts.map((f) => `"${f.text}" ${f.scroll}/${f.client}`).join(', ')}; strip ${strip?.scroll}/${strip?.client}; title "${title}"; ${path.basename(file)}` };
    });

    await step('C30.b', async () => {
      await clock.door('default');
      const inv = await mintInvite(greta, iv);
      const g = await openGuest(inv.linkPath, { width: 1280 });
      opened.push(g.context);
      const early = await g.page.getByTestId('join-early').innerText({ timeout: 15_000 }).catch(() => '');
      const end = await toWaiting(g.page);
      const tooEarly = await g.page.getByTestId('join-too-early').innerText({ timeout: 15_000 }).catch(() => '');
      const file = path.join(out, 'C30b-too-early.png');
      await g.page.screenshot({ path: file, fullPage: true });
      const knock = await guestApi(g.context, 'POST', '/knock');
      const admission = await api(await signIn(SEED.cast.interviewer), 'GET', `/api/interviews/interviews/${iv}/waiting`);
      await clock.door('open');
      const ok = /come back/i.test(early) && end === 'waiting' && /not started yet/i.test(tooEarly) && /Nobody has been told/i.test(tooEarly)
        && knock.status === 409 && knock.body?.reason === 'too-early' && admission.body?.admission?.state !== 'waiting';
      return { ok, detail: `landing "${early.slice(0, 140)}"; step ${end}; waiting "${tooEarly.replace(/\s+/g, ' ').slice(0, 160)}"; knock ${knock.status} ${knock.body?.reason}; lead reads ${admission.body?.admission?.state ?? admission.status}; ${path.basename(file)}` };
    });

    await step('C30.c', async () => {
      const inv = await mintInvite(greta, iv);
      const first = await openGuest(inv.linkPath, { width: 1280 });
      const second = await openGuest(inv.linkPath, { width: 390 });
      opened.push(first.context, second.context);
      await first.page.reload({ waitUntil: 'domcontentloaded' });
      const said = await first.page.getByTestId('join-elsewhere').innerText({ timeout: 20_000 }).catch(() => '');
      const file = path.join(out, 'C30c-elsewhere.png');
      await first.page.screenshot({ path: file, fullPage: true });
      await first.page.getByRole('button', { name: 'Continue here' }).click({ timeout: 5000 });
      // Back on whichever step this interview's answers lead to (earlier steps answered them): the elsewhere page is gone.
      const back = await first.page.getByTestId('join-elsewhere').waitFor({ state: 'detached', timeout: 20_000 }).then(() => true).catch(() => false)
        && await first.page.getByTestId('join-page').first().isVisible().catch(() => false);
      await second.page.reload({ waitUntil: 'domcontentloaded' });
      const secondSays = await second.page.getByTestId('join-elsewhere').waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      return { ok: /somewhere else/.test(said) && !/no longer works/.test(said) && back && secondSays, detail: `first "${said.replace(/\s+/g, ' ').slice(0, 120)}"; continued here ${back}; the second then told ${secondSays}; ${path.basename(file)}` };
    });

    await step('C30.d', async () => {
      const inv = await mintInvite(greta, iv);
      const g = await openGuest(inv.linkPath.replace('/join#', '/join/#'), { width: 1280 });
      opened.push(g.context);
      // The earlier steps answered this interview's questions, so the page may open on a later step: any guest page will do.
      const guestPage = await g.page.getByTestId('join-page').first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
      const title = await g.page.title();
      const staff = await g.page.getByText(/Nothing lives at/).count();
      return { ok: guestPage && staff === 0 && !/Work Portal/.test(title), detail: `guest page ${guestPage} (landed ${g.landed}); title "${title}"; address ${new URL(g.page.url()).pathname}` };
    });

    await step('C30.e', async () => {
      // The seed's live round has runs on the default runner (mock); its record after the end.
      const live = SEED.liveInterview ?? 'iv-s4e8u2zk';
      const hugo = await signIn(SEED.cast.interviewer);
      const before = await api(hugo, 'GET', `/api/interviews/interviews/${live}`);
      await api(hugo, 'POST', `/api/interviews/interviews/${live}/end`, { revision: before.body?.interview?.revision });
      const page = await greta.newPage();
      await page.goto(`${portal}/interviews/rounds/${live}/record`, { waitUntil: 'domcontentloaded' });
      const runs = await api(greta, 'GET', `/api/interviews/interviews/${live}/runs`);
      const mock = (runs.body?.runs ?? []).filter((r) => r.result?.backend === 'mock').length;
      const note = await page.getByTestId('interview-pad-runner-label').innerText({ timeout: 30_000 }).catch(() => '');
      const markers = await page.locator('[data-testid="interviews-record-code-playback"] [aria-label*="Run"], [data-testid="interviews-record-code-playback"] [title*="Run"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.getAttribute('title')));
      const file = path.join(out, 'C30e-record-simulated.png');
      await page.screenshot({ path: file, fullPage: false });
      await page.close();
      const lying = markers.filter((m) => /passed|failed/.test(m ?? ''));
      const ok = markers.length > 0 && /Simulated runner/.test(note) && lying.length === 0 && markers.every((m) => /simulated/.test(m ?? ''));
      return { ok, detail: `runs ${runs.body?.runs?.length ?? runs.status} (${mock} simulated); note "${note}"; run markers ${JSON.stringify(markers.slice(0, 4))}; ${path.basename(file)}` };
    });

    await step('C30.f', async () => {
      // C30.e ended Kwame's live round; Hugo, its lead, writes a scorecard that names Kwame and gives his address.
      const kw = SEED.interviews.kwameLive;
      const cand = SEED.candidates.kwame;
      const hugo = await signIn(SEED.cast.interviewer);
      const who = (await api(greta, 'GET', `/api/interviews/candidates/${cand}`)).body?.candidate?.candidate ?? {};
      const first = String(who.name ?? '').split(/\s+/)[0];
      const sheet = (await api(hugo, 'GET', `/api/interviews/interviews/${kw}/scorecard`)).body?.scorecard;
      const body = {
        ratings: (sheet?.competencies ?? []).map((c, n) => ({ competencyId: c.id, rating: (n % 3) + 2, note: n === 0 ? `${first} talked it through.` : '' })),
        recommendation: 'yes', summary: `${who.name} (${who.email}) was clear throughout.`, basedOn: sheet?.mine?.version ?? 0,
      };
      const sub = await api(hugo, 'POST', `/api/interviews/interviews/${kw}/scorecard`, body);
      const page = await greta.newPage();
      await page.goto(`${portal}/interviews/candidates/${cand}`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('interviews-candidate-profile').waitFor({ timeout: 30_000 });
      await page.getByTestId('interviews-profile-tab-activity').click();
      await page.getByTestId('interviews-deletion-ask-personal').click({ timeout: 30_000 });
      const q = page.getByText(/This removes the candidate's name, contact details and résumé/).first();
      await q.waitFor({ timeout: 15_000 });
      const prompt = (await q.innerText()).replace(/\s+/g, ' ');
      const promptShot = path.join(out, 'C30f-personal-prompt.png');
      await page.screenshot({ path: promptShot, fullPage: false });
      await page.getByRole('button', { name: /^\s*\d?\s*Delete personal data\s*$/ }).first().click();
      const deletions = page.getByTestId('interviews-profile-deletions');
      await deletions.getByText(/not part of this request/).first().waitFor({ timeout: 30_000 });
      const table = (await deletions.innerText()).replace(/\s+/g, ' ');
      const logShot = path.join(out, 'C30f-deletion-log.png');
      await deletions.screenshot({ path: logShot });
      await page.close();
      const after = (await api(hugo, 'GET', `/api/interviews/interviews/${kw}/scorecard`)).body?.scorecard?.mine;
      const text = JSON.stringify({ s: after?.summary, r: after?.ratings });
      const named = [who.name, who.email, first].filter(Boolean).some((t) => text.toLowerCase().includes(String(t).toLowerCase()));
      const ok = !!who.name && (sub.status === 200 || sub.status === 201) && /replaced with \[candidate\]/.test(prompt) && /Not removed: the recordings and transcripts/.test(prompt)
        && /recordings and transcripts: not part of this request/i.test(table) && /\[candidate\]/.test(text) && !named;
      return { ok, detail: `scorecard ${sub.status}; prompt "${prompt.slice(-160)}"; log "${table.slice(0, 220)}"; scorecard now ${text.slice(0, 160)}; ${path.basename(promptShot)}, ${path.basename(logShot)}` };
    });

    await step('C30.g', async () => {
      const op = SEED.openings.ios;
      const aiko = SEED.candidates.aiko;
      const o = (await api(greta, 'GET', `/api/interviews/openings/${op}`)).body?.opening;
      const put = await api(greta, 'PUT', `/api/interviews/openings/${op}/details`, {
        revision: o?.revision, title: o?.title, level: o?.level, team: o?.team, location: o?.location,
        hiringManagerId: o?.hiringManager?.id ?? null, state: 'closed', budgetCapUsd: o?.budgetCapUsd ?? null,
      });
      const page = await greta.newPage();
      await page.goto(`${portal}/interviews/openings`, { waitUntil: 'domcontentloaded' });
      const row = page.getByTestId('interviews-openings-table').getByRole('row').filter({ hasText: o?.title ?? 'iOS' }).first();
      const tableState = await row.getByTestId('interviews-opening-state').innerText({ timeout: 30_000 }).catch(() => '');
      const listShot = path.join(out, 'C30g-openings-closed.png');
      await page.screenshot({ path: listShot, fullPage: false });
      await page.goto(`${portal}/interviews/candidates/${aiko}`, { waitUntil: 'domcontentloaded' });
      const profileState = (await page.getByTestId('interviews-profile-opening-state').first().innerText({ timeout: 30_000 }).catch(() => '')).replace(/\s+/g, ' ');
      const assign = await page.getByTestId('interviews-profile-assign').count();
      // Drawn, not just present: a heading section's actions are see-through until hovered unless they are always shown.
      const opacity = await page.getByTestId('interviews-profile-opening-state').first().evaluate((el) => { let o = 1; for (let p = el; p; p = p.parentElement) o *= Number(getComputedStyle(p).opacity); return o; }).catch(() => 0);
      const profileShot = path.join(out, 'C30g-profile-closed.png');
      await page.screenshot({ path: profileShot, fullPage: false });
      await page.goto(`${portal}/interviews/upcoming`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('interviews-upcoming-opening-state').first().waitFor({ timeout: 30_000 }).catch(() => {});
      const upcomingStates = await page.getByTestId('interviews-upcoming-opening-state').allInnerTexts();
      const upShot = path.join(out, 'C30g-upcoming-closed.png');
      await page.screenshot({ path: upShot, fullPage: false });
      await page.close();
      const rounds = (await api(greta, 'GET', `/api/interviews/candidates/${aiko}`)).body?.candidate?.applications?.flatMap((a) => a.interviews ?? []) ?? [];
      // iOS Engineer names no hiring manager in the seed, so the bell is read by the lead of Aiko's scheduled round.
      const seat = rounds.find((r) => r.lead?.id && r.lead.id !== SEED.cast.recruiter)?.lead?.id ?? o?.hiringManager?.id ?? null;
      const hm = seat ? await signIn(seat) : null;
      const hmPage = hm ? await hm.newPage() : null;
      if (hmPage) await hmPage.goto(`${portal}/interviews/upcoming`, { waitUntil: "domcontentloaded" });
      let bellError = '';
      const rung = hmPage ? (await bells(hmPage, /is closed/).catch((e) => { bellError = why(e); return { lines: [] }; })).lines : [];
      await hmPage?.close();
      const ok = put.status === 200 && /Closed/.test(tableState) && /Closed/.test(profileState) && opacity > 0.9 && assign === 0
        && upcomingStates.length > 0 && upcomingStates.every((t) => /Closed/.test(t)) && !rounds.some((r) => r.state === 'cancelled') && rung.length > 0;
      return { ok, detail: `close ${put.status}; table "${tableState}"; profile "${profileState}" (opacity ${opacity}), Assign ${assign}; Upcoming ${JSON.stringify(upcomingStates)}; rounds ${rounds.map((r) => r.state).join(',')}; ${seat}'s bell ${JSON.stringify(rung.slice(0, 1))}${bellError ? ` (${bellError})` : ''}; ${[listShot, profileShot, upShot].map((f) => path.basename(f)).join(', ')}` };
    });
  } finally {
    for (const c of opened) await c.close().catch(() => {});
    await clock.door('open').catch(() => {});
  }
}
