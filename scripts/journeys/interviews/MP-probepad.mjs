// Piece MP: what was left of the room-tool walks (ledger C-23): the pad confirmation, the board outline and ask_probe, each on the
// turn owner with the mock world's scripted Decide (ledger M-7) and the scripted pad writer and probe stand-in (no model, no spend).
// Both sides are in the call (h8-room.mjs).
//   MPa  the pad confirmation, asked: with the lead's "the candidate may ask" switch on, the candidate says "Milo, could you add a
//        trie helper to the pad?"; Milo answers that the lead must confirm, the pad is unchanged, and the lead's footer asks
//        "The candidate asked Milo to change the pad" with Confirm and Decline (lib/interviews/milo-tools/pad-request.ts)
//   MPb  the pad confirmation, answered: the lead presses Confirm; both pads hold the helper (`class Trie`) and the said log
//        holds Milo's helper line
//   MPc  the board outline: on a design round the candidate writes two labels on the board; the lead's checkpoint stores them,
//        the scene Milo's probe reads (milo-tools/board-outline.ts, probe.ts boardRegion)
//   MPd  ask_probe: the lead says "Milo, can you ask a probe about the caching here?"; the said log holds one probe, asked of
//        the candidate, about the labels the candidate drew
import { staffRoom, joinCall, guestRoom, synced, until, why, inviteMilo, padText, chooseLanguage, languageOf } from './h8-room.mjs';
import { designRoom } from './WB-board.mjs';

const LABELS = ['Rate limiter', 'Redis cache'];

export default async function run(ctx) {
  const { SEED, record, resetMock, startInterview, endInterview, api } = ctx;
  const open = [];
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  const lead = SEED.cast.interviewer;
  /** `userId` says `text` in the call; the scripted Decide answers it with `decide`. */
  const say = (room, callId, userId, text, decide) => api(room.context, 'POST', `/api/dev/calls/${encodeURIComponent(callId)}/transcript-lines`, { userId, text, decide });
  let recruiter = null;
  /** The said log of `id` (the recruiter's Milo export), oldest first. */
  const said = async (id) => {
    recruiter ??= await ctx.signIn(SEED.cast.recruiter);
    const x = await api(recruiter, 'GET', `/api/interviews/interviews/${id}/milo-export`);
    return x.body?.sections?.['said-aloud']?.lines ?? [];
  };
  const saidText = async (id) => (await said(id)).map((l) => `${l.source}: ${String(l.text).slice(0, 90)}`).join(' | ') || 'nothing';

  // ── A pad round: the seeded coding round ──
  const iv = SEED.guestInterview;
  await resetMock();
  let L = null; let G = null; let callId = null;
  try {
    L = await staffRoom(ctx, 'interviewer', iv); open.push(L.context);
    const s = await startInterview(L.context, iv);
    if (s.status !== 200) throw new Error(`start answered ${s.status}`);
    await L.page.reload({ waitUntil: 'domcontentloaded' });
    await L.page.getByTestId('interview-room').first().waitFor({ timeout: 30_000 });
    await joinCall(L.page);
    G = await guestRoom(ctx, iv, L.context); open.push(G.context);
    // The candidate's call identity (`guest:<inviteId>`), as their own room read names it.
    G.guestId = (await ctx.guestApi(G.context, 'GET', '/room')).body?.room?.self?.userId ?? null;
    if (!G.guestId) throw new Error('the candidate\'s call identity is unknown (their room read names no self)');
    if (!((await synced(L.page)) && (await synced(G.page)))) throw new Error('the pads did not come into sync');
    if ((await languageOf(L.page)) !== 'Python') await chooseLanguage(L.page, 'Python');
    callId = await inviteMilo(ctx, L);
    if (!callId) throw new Error('Milo did not come into the call (no listening state)');
  } catch (e) {
    for (const s of ['MPa', 'MPb']) record(s, false, `the pad round could not start with Milo: ${why(e)}`);
  }

  if (callId) {
    const deck = L.page.getByTestId('interview-room-ask');
    // A pad request opens the footer's question by itself; the button toggles it, so it is pressed only when nothing shows.
    const deckText = async () => (await deck.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const openDeck = async () => {
      if (await until(async () => (await deck.isVisible().catch(() => false)) || null, 6000, 500)) return;
      await L.page.getByTestId('interview-room-ask-open').click({ timeout: 1500 }).catch(() => undefined);
    };
    let asked = false;
    await step('MPa', async () => {
      const sw = await api(L.context, 'PUT', `/api/interviews/interviews/${iv}/milo-settings`, { candidateMayAsk: true });
      const before = (await padText(L.page)) ?? '';
      const r = await say(L, callId, G.guestId, 'Milo, could you add a trie helper to the pad?', { tool: 'pad_write', args: { text: 'a trie helper' } });
      const ack = await until(async () => (await said(iv)).find((l) => l.source === 'ack' && /confirm/i.test(String(l.text))) ?? null, 20_000, 1000);
      const prompt = await until(async () => { await openDeck(); const t = await deckText(); return /asked Milo to change the pad/i.test(t) && (await deck.getByRole('button', { name: /^confirm$/i }).isVisible().catch(() => false)) ? t : null; }, 30_000, 2000);
      const unchanged = !/class Trie/.test((await padText(L.page)) ?? '') && !/class Trie/.test(before);
      const waiting = prompt ? null : (await api(L.context, 'GET', `/api/interviews/interviews/${iv}/milo-pad-confirm`));
      const button = prompt ? null : await L.page.getByTestId('interview-room-ask-open').first().getAttribute('data-ask').catch(() => 'none');
      asked = !!prompt;
      return { ok: sw.status === 200 && r.status < 300 && !!ack && !!prompt && unchanged,
        detail: `the switch answered ${sw.status}; injected ${r.status}; Milo said "${ack ? String(ack.text) : 'nothing about the lead'}"; the pad ${unchanged ? 'is unchanged' : 'already holds the helper'}; the lead's footer reads "${(prompt ?? `no pad prompt (the server's waiting read ${waiting?.status} ${JSON.stringify(waiting?.body ?? null).slice(0, 120)}; the footer's ask button ${button}, its question reading "${(await deckText()).slice(0, 120)}")`).slice(0, 260)}"` };
    });

    await step('MPb', async () => {
      if (!asked) return { ok: false, detail: 'no pad prompt to answer (MPa)' };
      await openDeck();
      await deck.getByRole('button', { name: /^confirm$/i }).first().click({ timeout: 5000 });
      const both = await until(async () => (/class Trie/.test((await padText(L.page)) ?? '') && /class Trie/.test((await padText(G.page)) ?? '')) || null, 25_000, 1000);
      const line = await until(async () => (await said(iv)).find((l) => l.source === 'helper') ?? null, 15_000, 1000);
      return { ok: !!both && !!line, detail: `both pads hold the helper ${!!both}; Milo said "${line ? String(line.text).slice(0, 120) : 'no helper line'}"; said log ${await saidText(iv)}` };
    });
    await endInterview(L.context, iv).catch(() => undefined);
  }
  for (const c of open.splice(0)) await c.close().catch(() => undefined);

  // ── A board round: a fresh design round ──
  await resetMock();
  let D = null; let iv2 = null; let path = null; let callId2 = null;
  try {
    D = await designRoom(ctx, open);
    iv2 = D.iv; path = D.api;
    callId2 = await inviteMilo(ctx, D.L);
    if (!callId2) throw new Error('Milo did not come into the call (no listening state)');
  } catch (e) {
    for (const s of ['MPc', 'MPd']) record(s, false, `the design round could not start with Milo: ${why(e)}`);
  }
  if (callId2) {
    const latest = async () => ((await (await D.L.context.request.get(path(`/${iv2}/board/snapshots`))).json().catch(() => ({}))).snapshots ?? []).at(-1)?.elements ?? [];
    const textsOf = (els) => els.filter((e) => e.type === 'text' && !e.isDeleted).map((e) => String(e.originalText ?? e.text ?? '').replace(/\s+/g, ' ').trim());
    let stored = null;
    await step('MPc', async () => {
      const g = D.G.page;
      await g.getByTestId('join-room-pane').getByRole('tab', { name: /^board/i }).first().click({ timeout: 5000 }).catch(() => undefined);
      await g.locator('[data-testid="interview-board"][data-connection="synced"]').first().waitFor({ timeout: 30_000 });
      const box = await g.getByTestId('interview-board-canvas').first().boundingBox();
      if (!box) return { ok: false, detail: 'the candidate\'s board has no canvas' };
      // Excalidraw's text tool by its key, a click, the words, Escape; the second label just under the first.
      for (const [n, label] of LABELS.entries()) {
        await g.keyboard.press('Escape');
        await g.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + n * 60);
        await g.keyboard.press('t');
        await g.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + n * 60);
        await g.keyboard.type(label, { delay: 20 });
        await g.keyboard.press('Escape');
      }
      // Leaving the lead's Board tab checkpoints it (and the period is 60 s): toggle until the labels are stored, bounded.
      const tabs = D.L.page.getByTestId('interview-room-pane');
      stored = await until(async () => {
        const t = textsOf(await latest());
        if (LABELS.every((l) => t.includes(l))) return t;
        await tabs.getByRole('tab', { name: /provided design/i }).first().click({ timeout: 4000 }).catch(() => undefined);
        await tabs.getByRole('tab', { name: /^board/i }).first().click({ timeout: 4000 }).catch(() => undefined);
        return null;
      }, 90_000, 8000);
      return { ok: !!stored, detail: `the lead's latest checkpoint holds the texts ${JSON.stringify(stored ?? textsOf(await latest()))}` };
    });

    await step('MPd', async () => {
      if (!stored) return { ok: false, detail: 'the board holds no labels to probe (MPc)' };
      const r = await say(D.L, callId2, lead, 'Milo, can you ask a probe about the caching here?', { tool: 'ask_probe', args: { topic: 'caching' } });
      const probe = await until(async () => (await said(iv2)).find((l) => l.source === 'probe') ?? null, 25_000, 1500);
      const text = probe ? String(probe.text) : '';
      const names = LABELS.filter((l) => text.toLowerCase().includes(l.toLowerCase()));
      return { ok: r.status < 300 && !!probe && names.length > 0,
        detail: `injected ${r.status}; Milo asked (${probe?.kind ?? 'nothing'}) "${text.slice(0, 160)}", naming ${JSON.stringify(names)} from the board; said log ${await saidText(iv2)}` };
    });
    await endInterview(D.L.context, iv2).catch(() => undefined);
  }
  for (const c of open) await c.close().catch(() => undefined);
  await recruiter?.close().catch(() => undefined);
  await resetMock();
}
