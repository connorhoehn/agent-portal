// scheduled-meeting (ledger A-6): Vera invited Milo to the Observability weekly sync ahead of time. Nobody invites it in the call:
// when the meeting starts and Vera and Nora are in its call, Milo joins on its own, greets once, and keeps the running list as they
// talk. "Milo, note that …" adds to it, "Milo, what are the actions so far?" reads it out, and Mia, who joins late, asks what she
// missed and gets it privately. When everyone hangs up, Milo leaves with the call and writes the minutes under the meeting's title,
// with the running list folded in. Dry: the mock world's scripted Decide, no provider, no cost.
import { Call } from '../lib/world.mjs';

const LOBBY = 'orgiq:initiative:p-observability';

export default {
  order: 15, id: 'scheduled-meeting', limitSeconds: 150, title: 'Milo joins a scheduled meeting on its own, keeps the list, writes the minutes',
  async run(ctx) {
    const { r, world } = ctx;
    const p = {};
    for (const k of ['vera', 'nora', 'mia']) p[k] = await world.person({ vera: { userId: 'u-vera', role: 'org-leader', name: 'Vera' }, nora: { userId: 'u-nora', role: 'sme', name: 'Nora' }, mia: { userId: 'u-mia', role: 'program-owner', name: 'Mia' } }[k]);
    ctx.p = p; ctx.inviterKey = 'vera';
    // The meeting, starting now, with Milo invited ahead by Vera (the dev route stands in for her click on its row a day earlier).
    const dev = await fetch(`${world.base}/api/dev/meetings/schedule`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenant: 'orgiq', lobby: LOBBY, title: 'Collector rollout check-in', organizerId: 'u-vera', invitees: ['u-nora', 'u-mia'], startsInMinutes: 0, minutes: 30, miloBy: 'u-vera' }) });
    const sched = await dev.json();
    r.harness('the meeting was scheduled with Milo invited ahead', dev.status === 201 && sched.milo?.invitedBy === 'u-vera', `HTTP ${dev.status}`);
    const up = await p.nora.call('GET', '/api/meetings/upcoming');
    const row = up.json?.meetings?.find((m) => m.id === sched.id);
    r.expect('Nora sees it under her meetings with who pays for Milo', !!row?.milo?.paidBy, row ? row.milo?.paidBy : 'not listed');

    // The call opens in the meeting's place; nobody invites Milo.
    const call = await Call.open(world, p.vera, [p.nora]);
    ctx.call = call;
    let state = null;
    for (let i = 0; i < 30 && state?.state !== 'listening'; i += 1) { await new Promise((res) => setTimeout(res, 1000)); state = (await p.vera.call('GET', `${call.A}/state`)).json; }
    r.expect('Milo joined on its own when the meeting started', state?.state === 'listening', `state ${state?.state}`);
    for (const x of [p.vera, p.nora]) await call.bind(x);
    await call.ack(p.nora);
    const notices = (await call.chatMessages(p.vera)).filter((m) => m.metadata?.kind === 'assistant-notice' && /Collector rollout check-in/.test(String(m.message)));
    r.expect('it greeted the call once, naming the meeting and who invited it', notices.length === 1, `${notices.length} greeting(s)`);

    for (const k of ['vera', 'nora']) ctx.lane(k);
    ctx.at(300);
    ctx.next('vera', 'We decided to ship the collector to payments first.', { gap: 300 });
    ctx.next('nora', 'I will update the alert routing runbook by Friday.', { gap: 400 });
    ctx.next('vera', 'Milo, note that Mia owns the holiday on-call rota.', { gap: 600 });
    const ask = ctx.next('nora', 'Milo, what are the actions so far?', { gap: 2500 });
    ctx.begin();
    await ctx.until(ask.endMs + 6000);
    const notes = (await p.vera.call('GET', `${call.A}/notes`)).json?.notes ?? [];
    r.expect('the running list holds the decision, Nora\'s action and the noted item', notes.some((n) => n.kind === 'decision' && /payments/.test(n.text)) && notes.some((n) => n.kind === 'action' && n.ownerUserId === 'u-nora' && n.due === 'Friday') && notes.some((n) => /holiday on-call/.test(n.text)),
      notes.map((n) => `${n.kind}:${n.text}`).join(' | '));
    const replies = (await call.chatMessages(p.vera)).filter((m) => m.metadata?.kind === 'assistant-reply');
    r.expect('"note that" was acknowledged', replies.some((m) => /^Noted/.test(String(m.message))), replies.map((m) => m.message).join(' / ').slice(0, 200));
    r.expect('"actions so far" was read out', replies.some((m) => /action/i.test(String(m.message)) && /runbook/i.test(String(m.message))), replies.map((m) => m.message).join(' / ').slice(0, 300));

    // Nora strikes nothing but corrects the decision's words in the side pane.
    const dec = notes.find((n) => n.kind === 'decision');
    const fix = await p.nora.call('PATCH', `${call.A}/notes/${dec?.id}`, { text: 'Ship the collector to payments and search first.' });
    r.expect('a person corrects an item in place', fix.status === 200 && /search/.test(fix.json?.note?.text ?? ''), `HTTP ${fix.status}`);

    // Mia joins late and asks what she missed.
    await call.seat(p.mia); await call.chatJoin(p.mia); await call.bind(p.mia); await call.ack(p.mia);
    ctx.lane('mia');
    const late = ctx.say('mia', world.clock.now() + 800, 'Milo, what did I miss?');
    ctx.lanes.mia.start();
    await ctx.until(late.endMs + 6000);
    const privately = (await call.chatMessages(p.vera)).filter((m) => /Answered privately for Mia/.test(String(m.message)));
    r.expect('the catch-up went to Mia privately; the call reads only that it was answered', privately.length >= 1, `${privately.length} line(s)`);
    r.expect('Mia got the catch-up in her notifications', p.mia.privateAnswers(call.callId).join(' ').length > 0, `${p.mia.privateAnswers(call.callId).length} private answer(s)`);

    // Everyone hangs up: the call ends, Milo leaves with it and writes the minutes.
    await world.stopLanes();
    for (const x of [p.mia, p.nora, p.vera]) x.send({ service: 'call', action: 'ended', callId: call.callId, lobbyName: LOBBY, callerId: x.userId, userId: x.userId });
    let minutes = null;
    for (let i = 0; i < 40 && !minutes?.summary; i += 1) { await new Promise((res) => setTimeout(res, 1000)); const g = await p.vera.call('GET', `${call.A}/minutes`); minutes = g.status === 200 ? g.json : null; }
    r.expect('Milo left when the room emptied and wrote the minutes under the meeting\'s title', minutes?.callName === 'Collector rollout check-in', minutes ? minutes.callName : 'no minutes');
    r.expect('the minutes carry the corrected decision and the noted action', !!minutes && minutes.decisions.some((d) => /search/.test(d)) && minutes.actionItems.some((a) => /holiday on-call/.test(a.text)) && minutes.actionItems.some((a) => a.due === 'Friday'),
      minutes ? `${minutes.decisions.join(' | ')} || ${minutes.actionItems.map((a) => `${a.text}${a.due ? ` (${a.due})` : ''}`).join(' | ')}` : '');
  },
};
