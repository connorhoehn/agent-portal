// address-forms: the ways people really address Milo, and the ways they do not.
//  addressed: the name at the end of the sentence; "Hey Milo"; "Milo?" then a two second pause then the question
//  not addressed: a question to a colleague named Nora ("Nora, what do you think?"); someone talking about Milo in the third person
// An addressed form is answered, labelled with who spoke it; a form that is not addressed raises no request and is not answered.
// Voice is on, and the last request asks for a long plain answer (no tool call): five sentences. The whole answer is spoken: every
// frame relayed reaches the people in the call, at the same frames per word as a short answer (nothing of it cut off).
// Restored 8 December (audit E-8) for today's turn owner (ledger M-7): a dry run's stand-in Decide answers what the scenario scripts
// and stays silent where the name is only mentioned (scripted-decide.ts); the paid run judges the real model on those lines.
const LONG = [
  'Lisbon sits on a row of hills above the river Tagus, close to the coast.',
  'Much of the old town was rebuilt after the great earthquake of 1755.',
  'The yellow trams still climb the steepest streets of the Alfama quarter.',
  'Most visitors start at the riverside square and walk up through the shops.',
  'In summer the evenings stay warm until late, so dinner often starts after nine.',
];

export default {
  order: 8, id: 'address-forms', limitSeconds: 150, title: 'the name at the end, Hey Milo, Milo? and pause; Nora and third-person talk are not requests',
  async run(ctx) {
    const { r } = ctx;
    const { p, call } = await ctx.setup({ people: ['vera', 'nora', 'mia'], voice: true });
    for (const k of ['vera', 'nora', 'mia']) ctx.lane(k);
    ctx.at(500);
    const f1 = ctx.next('vera', 'What is the capital of Portugal, Milo?', { gap: 1500, dry: { reply: { text: 'The capital of Portugal is Lisbon.' } } });
    const f2 = ctx.next('nora', 'Hey Milo, what is two plus two?', { gap: 7000, dry: { reply: { text: 'Two plus two is four.' } } });
    const f3a = ctx.next('mia', 'Milo?', { gap: 7000 });
    const f3b = ctx.next('mia', 'What is the capital of Spain?', { gap: 2000, dry: { reply: { text: 'The capital of Spain is Madrid.' } } });
    const f4 = ctx.next('vera', 'Nora, what do you think about the reminder wording?', { gap: 8000 });
    const f4b = ctx.next('nora', 'I think the wording is clear enough for the first release.', { gap: 1500 });
    const f5 = ctx.next('mia', 'Last week Milo helped Vera with the plan for the launch.', { gap: 6000 });
    const f6 = ctx.next('nora', 'Milo, can you tell us a little about Lisbon?', { gap: 8000, dry: { reply: { text: LONG.join(' ') } } });
    // Frames as they reach Mia's socket: the short answer to Nora's "Hey Milo" (between f2 and f3a), then the long answer (from f6).
    let collecting = null, shortAtMia = 0, framesAtMia = 0;
    p.mia.audioHook = () => { if (collecting === 'short') shortAtMia += 1; else if (collecting === 'long') framesAtMia += 1; };
    r.note('in --dry the stand-in Decide answers the addressed forms the scenario scripts and stays silent where the name is only mentioned; whether a real model does is what the paid run judges');
    ctx.begin();
    await ctx.until(f2.atMs); collecting = 'short';
    await ctx.until(f3a.atMs); collecting = null;
    await ctx.until(f4.atMs - 300); const s4a = await call.state();
    await ctx.until(f4b.endMs + 4000); const s4b = await call.state();
    await ctx.until(f5.endMs + 5000); const s5 = await call.state();
    // The address forms are judged on the chat as it stands before the long request (at least 7 s after the last line, as before it).
    await ctx.until(f6.atMs - 300); collecting = 'long';
    const chat = await call.chatMessages(p.vera);
    const relayedBefore = (await call.state())?.voiceFramesRelayed ?? 0;
    await ctx.until(f6.endMs + 24_000); const s6 = await call.state();
    await ctx.world.stopLanes();
    await ctx.debug();

    const replies = chat.filter((m) => m.metadata?.kind === 'assistant-reply');
    const find = (re) => replies.find((m) => re.test(String(m.message)));
    for (const [form, re, who] of [['the name at the end of the sentence', /lisbon/i, 'u-vera'], ['"Hey Milo"', /four/i, 'u-nora'], ['"Milo?" then a two second pause then the question', /madrid/i, 'u-mia']]) {
      const m = find(re);
      r.expect(`${form}: answered, labelled with who spoke`, !!m && m.metadata.askedBy === who, m ? `labelled ${m.metadata.askedBy}` : 'no reply');
    }
    r.measure('requests counted after the three addressed forms', s4a?.counters?.requests ?? -1);
    r.expect('"Nora, what do you think?" raised no request and was not answered', s4b?.counters?.requests === s4a?.counters?.requests && replies.length === 3, `requests ${s4a?.counters?.requests} -> ${s4b?.counters?.requests}, ${replies.length} replies`);
    r.expect('talk about Milo in the third person raised no request and was not answered', s5?.counters?.requests === s4b?.counters?.requests && replies.length === 3, `requests ${s4b?.counters?.requests} -> ${s5?.counters?.requests}, ${replies.length} replies`);
    r.measure('requests counted at the end', s5?.counters?.requests ?? -1);
    const seenBefore = new Set(chat.map((m) => m.id));
    const long = (await call.chatMessages(p.vera)).find((m) => m.metadata?.kind === 'assistant-reply' && !seenBefore.has(m.id));
    r.measure('frames of the long answer at Mia\'s socket', framesAtMia);
    r.measure('frames of the short answer ("four") at Mia\'s socket', shortAtMia);
    r.expect('the long plain answer is posted whole, labelled with who asked', !!long && String(long.message).includes(LONG.at(-1).slice(0, 40)) && long.metadata.askedBy === 'u-nora', long ? `labelled ${long.metadata.askedBy}` : 'no reply');
    const relayed = (s6?.voiceFramesRelayed ?? 0) - relayedBefore;
    // Per word: a voice takes about as long per word on a long answer as on a short one; one cut short has far fewer frames per word.
    const words = (text) => text.trim().split(/\s+/).length;
    const perWord = (n, text) => n / words(text);
    const SHORT = 'Two plus two is four.';
    r.expect('the long answer is spoken whole, past 10 s: every frame relayed reached Mia, at the short answer\'s frames per word',
      framesAtMia > 0 && framesAtMia === relayed && shortAtMia > 0 && perWord(framesAtMia, LONG.join(' ')) >= 0.9 * perWord(shortAtMia, SHORT) && (ctx.dry ? framesAtMia * 100 > 10_000 : true),
      `relayed ${relayed}, at Mia ${framesAtMia} (${perWord(framesAtMia, LONG.join(' ')).toFixed(2)}/word) against the short answer's ${shortAtMia} (${perWord(shortAtMia, SHORT).toFixed(2)}/word)`);
    void [f1, f2, f3a, f3b];
  },
};
