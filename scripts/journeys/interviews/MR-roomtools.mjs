// Piece MR: Milo's four room tools on the turn owner (ledger C-8, C-23; lib/interviews/milo-tools/{pad-language,pad-run,
// next-question,board-write}.ts). The mock world reaches the turn owner with a scripted Decide (ledger M-7): each line the lead
// says is injected with its `decide`, so the tool runs exactly as a live Decide's choice would, with no model and no spend.
// Both sides are in the call (h8-room.mjs).
//   MRa  pad_set_language: "Milo, switch the pad to Swift." Both pads' Language menus read Swift
//   MRb  pad_run: "Milo, run the pad." One more run is stored and the lead's output pane shows it
//   MRc  next_question: "Milo, ask the next question." The said log (the recruiter's Milo export) holds the round's chosen
//        question, asked from the kit
//   MRd  board_write, on a design round: "Milo, write ... on the board." The lead's closing checkpoint holds Milo's violet note
//        with those words
import { staffRoom, joinCall, guestRoom, synced, outputText, until, why, inviteMilo, languageOf, typeInPad, padText } from './h8-room.mjs';
import { designRoom } from './WB-board.mjs';

// Not words of the answer key: the probe's check refuses those ("fan out on write" is one, and was refused).
const NOTE = 'Candidate sketched the API before the storage';
const VIOLET = '#e5dbff';

export default async function run(ctx) {
  const { SEED, record, resetMock, startInterview, endInterview, api } = ctx;
  const open = [];
  const step = async (name, fn) => { try { const r = await fn(); record(name, r.ok, r.detail); } catch (e) { record(name, false, why(e)); } };
  const lead = SEED.cast.interviewer;
  /** The lead says `text` in the call; the scripted Decide answers it with `decide`. */
  const say = (room, callId, text, decide) => api(room.context, 'POST', `/api/dev/calls/${encodeURIComponent(callId)}/transcript-lines`, { userId: lead, text, decide });

  // ── A pad round: the seeded coding round (Two Sum chosen) ──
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
    if (!((await synced(L.page)) && (await synced(G.page)))) throw new Error('the pads did not come into sync');
    callId = await inviteMilo(ctx, L);
    if (!callId) throw new Error('Milo did not come into the call (no listening state)');
  } catch (e) {
    for (const s of ['MRa', 'MRb', 'MRc']) record(s, false, `the pad round could not start with Milo: ${why(e)}`);
  }
  const language = (page) => languageOf(page);
  let recruiter = null;
  /** Every line Milo said or posted on `id` (the said log in the recruiter's Milo export), oldest first. */
  const said = async (id) => {
    recruiter ??= await ctx.signIn(SEED.cast.recruiter);
    const x = await api(recruiter, 'GET', `/api/interviews/interviews/${id}/milo-export`);
    const lines = [];
    const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (typeof v.text === 'string' && v.kind && v.source) lines.push(v); Object.values(v).forEach(walk); } };
    walk(x.body);
    return lines;
  };
  const saidText = async (id) => (await said(id)).map((l) => `${l.source}: ${String(l.text).slice(0, 80)}`).join(' | ') || 'nothing';

  if (callId) {
    await step('MRa', async () => {
      const before = await language(L.page);
      const r = await say(L, callId, 'Milo, switch the pad to Swift.', { tool: 'pad_set_language', args: { language: 'swift' } });
      const both = await until(async () => ((await language(L.page)) === 'Swift' && (await language(G.page)) === 'Swift') || null, 20_000, 500);
      return { ok: r.status < 300 && !!both, detail: `injected ${r.status}; the lead's pad was ${before}, now ${await language(L.page)}; the candidate's ${await language(G.page)}; Milo said ${await saidText(iv)}` };
    });

    await step('MRb', async () => {
      const runs = async () => (await api(L.context, 'GET', `/api/interviews/interviews/${iv}/runs`)).body?.runs ?? [];
      // Something on the pad to run (the starter is a hint, not the pad's text).
      await typeInPad(L.page, 'print("run by Milo")');
      await until(async () => /run by Milo/.test((await padText(G.page)) ?? '') || null, 10_000, 500);
      const before = (await runs()).length;
      const r = await say(L, callId, 'Milo, run the pad.', { tool: 'pad_run' });
      const after = await until(async () => { const l = await runs(); return l.length > before ? l : null; }, 25_000, 1000);
      const shown = await until(async () => { const t = await outputText(L.page); return t && !/^$/.test(t) ? t : null; }, 15_000, 500) ?? '';
      return { ok: r.status < 300 && !!after && !!shown, detail: `injected ${r.status}; runs ${before} then ${(after ?? []).length}; the lead's output reads "${shown.slice(0, 100)}"; Milo said ${await saidText(iv)}` };
    });

    await step('MRc', async () => {
      const r = await say(L, callId, 'Milo, ask the next question.', { tool: 'next_question' });
      const asked = await until(async () => {
        const lines = (await said(iv)).filter((l) => l.source === 'kit' && l.kind === 'question');
        return lines.length ? lines : null;
      }, 25_000, 1500);
      const first = asked?.[0];
      return { ok: r.status < 300 && first?.questionId === 'q-be-twosum', detail: `injected ${r.status}; said from the kit: ${asked ? `"${String(first.text).slice(0, 90)}" (${first.questionId})` : 'nothing'}` };
    });
    await endInterview(L.context, iv).catch(() => undefined);
  }
  for (const c of open.splice(0)) await c.close().catch(() => undefined);

  // ── A board round: a fresh design round ──
  await resetMock();
  let iv2 = null; let path = null; let callId2 = null; let D = null;
  try {
    D = await designRoom(ctx, open);
    iv2 = D.iv; path = D.api;
    callId2 = await inviteMilo(ctx, D.L);
    if (!callId2) throw new Error('Milo did not come into the call (no listening state)');
  } catch (e) {
    record('MRd', false, `the design round could not start with Milo: ${why(e)}`);
  }
  if (callId2) {
    await step('MRd', async () => {
      await D.L.page.locator('[data-testid="interview-board"][data-connection="synced"]').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      const r = await say(D.L, callId2, `Milo, write "${NOTE}" on the board.`, { tool: 'board_write', args: { text: NOTE } });
      await D.L.page.waitForTimeout(5000);
      const ended = await endInterview(D.L.context, iv2);
      const note = await until(async () => {
        const list = (await (await D.L.context.request.get(path(`/${iv2}/board/snapshots`))).json().catch(() => ({}))).snapshots ?? [];
        const els = list.at(-1)?.elements ?? [];
        const text = els.find((e) => e.type === 'text' && String(e.originalText ?? e.text ?? '').replace(/\s+/g, ' ').includes(NOTE));
        const sticky = els.find((e) => String(e.backgroundColor ?? '').toLowerCase() === VIOLET && !e.isDeleted);
        return text && sticky ? { text: text.originalText ?? text.text, fill: sticky.backgroundColor } : null;
      }, 30_000, 1500);
      return { ok: r.status < 300 && ended.status === 200 && !!note, detail: `injected ${r.status}; ended ${ended.status}; the closing checkpoint ${note ? `holds a ${note.fill} note reading "${note.text}"` : 'holds no violet note with the words'}; Milo said ${await saidText(iv2)}` };
    });
  }
  for (const c of open) await c.close().catch(() => undefined);
  await recruiter?.close().catch(() => undefined);
  await resetMock();
}
