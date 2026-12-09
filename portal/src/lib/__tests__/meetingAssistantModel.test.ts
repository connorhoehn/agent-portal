import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assistantInCallWords, ASSISTANT_POLL_MS, assistantControls, assistantPresent, assistantStateWords, noticeText, noticeVisible, NO_ASSISTANT, parseAssistantState, rosterEntry, markWords, timeLeftWords,
  DISMISS_LABEL, dismissQuestion, ERROR_CLEAR_MS, errorStale, expiresWords, leftWords, LOADING_ASSISTANT, myWaitingActions, standingFacts, voiceWords, workingWords,
  INVITE_AGAIN_LABEL, INVITE_HINT, rejoinRefusedWords, budgetAskWords, extendWords, inviteAgainLabel, LEAVING_LABEL,
} from '../meetingAssistantModel.ts';

const view = (state: string, extra: Record<string, unknown> = {}) => parseAssistantState('c1', { state, invitedBy: 'u-a', invitedByName: 'Vera Lindqvist', youMustAck: false, ...extra });

test('a bad or missing body reads as no assistant', () => {
  for (const body of [null, undefined, 'x', [], {}, { state: 'weird' }]) assert.equal(parseAssistantState('c1', body).phase, 'none');
  assert.equal(parseAssistantState('c1', { state: 'none', youMustAck: true }).youMustAck, false);
});

test('the state is said in words and the poll is no faster than five seconds', () => {
  assert.equal(assistantStateWords(view('listening')), 'Milo is listening');
  assert.equal(assistantStateWords(view('invited')), 'Milo is joining');
  assert.equal(assistantStateWords(view('paused')), 'Milo is paused');
  assert.equal(assistantStateWords(view('left')), 'Milo has left this call');
  assert.equal(assistantStateWords(NO_ASSISTANT('c1')), null);
  assert.ok(ASSISTANT_POLL_MS >= 5000);
});

test('Invite needs the capability and an empty call; pause, resume and dismiss are for everyone', () => {
  const base = { enabled: true, inCall: true, canInvite: true };
  assert.equal(assistantControls({ ...base, view: NO_ASSISTANT('c1') }).invite, true);
  assert.equal(assistantControls({ ...base, canInvite: false, view: NO_ASSISTANT('c1') }).invite, false);
  const listening = assistantControls({ ...base, canInvite: false, view: view('listening') });
  assert.deepEqual([listening.invite, listening.pause, listening.resume, listening.dismiss], [false, true, false, true]);
  const paused = assistantControls({ ...base, canInvite: false, view: view('paused') });
  assert.deepEqual([paused.pause, paused.resume, paused.dismiss], [false, true, true]);
});

test('after dismissal the bar says Milo left, and a person who may invite gets "Invite Milo again" only when the server allows it', () => {
  const left = assistantControls({ enabled: true, inCall: true, canInvite: true, view: view('left', { rejoin: 'allowed' }) });
  assert.deepEqual([left.invite, left.pause, left.resume, left.dismiss, left.left, left.inviteAgain], [false, false, false, false, true, true]);
  assert.equal(INVITE_AGAIN_LABEL, 'Invite Milo again');
  assert.equal(INVITE_HINT, 'Milo listens to this call and answers when asked by name');
  // Someone without the right to invite sees the chip and no button.
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: false, view: view('left', { rejoin: 'allowed' }) }).inviteAgain, false);
  // A standing refusal: no button, and the chip's tooltip says why.
  for (const rejoin of ['deleted', 'limit', 'almost']) assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: view('left', { rejoin }) }).inviteAgain, false);
  // An older server that does not say: no button (the invite would have been refused).
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: view('left') }).inviteAgain, false);
  assert.equal(rejoinRefusedWords(view('left', { rejoin: 'deleted' })), "This call's record was deleted, so Milo cannot join it again.");
  assert.equal(rejoinRefusedWords(view('left', { rejoin: 'limit' })), 'Milo has already listened to this call for as long as it can.');
  assert.equal(rejoinRefusedWords(view('left', { rejoin: 'allowed' })), null);
  assert.equal(rejoinRefusedWords(view('left', { rejoin: 'bogus' })), null);
  // The standing only means something once Milo has left.
  assert.equal(view('listening', { rejoin: 'allowed' }).rejoin, null);
});

test('the period: 1 unless the server says Milo was invited back, and the notice says "back" then', () => {
  assert.equal(view('listening').period, 1);
  assert.equal(view('listening', { period: 2 }).period, 2);
  assert.equal(view('listening', { period: 0 }).period, 1);
  assert.equal(noticeText(view('listening', { period: 2, invitedByName: 'Bo Berg', youAckedBefore: true })).title, 'Bo Berg invited Milo back into this call');
  assert.equal(noticeText(view('listening')).title, 'Vera Lindqvist invited Milo to listen to this call');
});

test('with the flag off, or outside a call, everything is hidden', () => {
  for (const input of [{ enabled: false, inCall: true }, { enabled: true, inCall: false }]) {
    const c = assistantControls({ ...input, canInvite: true, view: view('listening') });
    assert.equal(c.hidden, true);
    assert.equal(c.invite || c.pause || c.resume || c.dismiss || c.left, false);
  }
});

test('the notice shows only to someone who owes an acknowledgement while Milo is present', () => {
  assert.equal(noticeVisible(true, view('listening', { youMustAck: true })), true);
  assert.equal(noticeVisible(true, view('paused', { youMustAck: true })), true);
  assert.equal(noticeVisible(true, view('listening')), false);
  assert.equal(noticeVisible(true, view('left', { youMustAck: true })), false);
  assert.equal(noticeVisible(false, view('listening', { youMustAck: true })), false);
});

test('the notice names the inviter and says where speech goes, for how long, and what is kept before agreeing', () => {
  const n = noticeText(view('listening', { youMustAck: true }));
  assert.match(n.title, /Vera Lindqvist invited Milo/);
  assert.match(n.body, /speech provider/); assert.match(n.body, /retention period set by your organisation/); assert.doesNotMatch(n.body, /30 days/); assert.match(n.body, /Nothing you say is kept until you acknowledge/);
  assert.match(noticeText(view('listening', { invitedByName: null })).title, /^A participant invited Milo/);
});

test('the roster entry is a non-human line with its label and state', () => {
  assert.equal(rosterEntry(view('listening')), 'Milo (Assistant, listening)');
  assert.equal(rosterEntry(view('paused')), 'Milo (Assistant, paused)');
  assert.equal(rosterEntry(view('left')), null);
  assert.equal(assistantPresent(NO_ASSISTANT('c1')), false);
});

test('time left shows under ten minutes while listening, rounded up, never negative', () => {
  assert.equal(timeLeftWords(view('listening', { listeningSeconds: 100, ceilingSeconds: 3600 })), null);
  assert.equal(timeLeftWords(view('listening', { listeningSeconds: 3000, ceilingSeconds: 3600 })), null);
  assert.equal(timeLeftWords(view('listening', { listeningSeconds: 3061, ceilingSeconds: 3600 })), '9 min left');
  assert.equal(timeLeftWords(view('listening', { listeningSeconds: 3700, ceilingSeconds: 3600 })), '0 min left');
  assert.equal(timeLeftWords(view('paused', { listeningSeconds: 3500, ceilingSeconds: 3600 })), null);
  assert.equal(timeLeftWords(view('listening')), null);
});

test('the mark says Milo cannot hear you until you acknowledge, and the menu offers it', () => {
  const owing = view('listening', { youMustAck: true });
  assert.equal(markWords(owing, true), 'Milo cannot hear you yet');
  const controls = assistantControls({ enabled: true, inCall: true, canInvite: false, view: owing });
  assert.equal(controls.acknowledge, true);
  assert.equal(controls.extend, false);
  assert.equal(markWords(owing, false), 'Milo is listening');
  assert.equal(markWords(view('listening'), true), 'Milo is listening');
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: view('listening') }).extend, true);
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: view('left') }).extend, false);
});

test('the call state carries the call initiative', () => {
  assert.equal(parseAssistantState('c1', { state: 'listening', initiativeId: 'p-1' }).initiativeId, 'p-1');
  assert.equal(parseAssistantState('c1', { state: 'listening' }).initiativeId, null);
});

test('S13: Meetings shows only while the session advertises the feature', async () => {
  const { meetingsAdvertised } = await import('../meetingAssistantModel.ts');
  const { PALETTE } = await import('./../voice/__tests__/voiceHarness.ts');
  assert.equal(meetingsAdvertised({ meetingAssistant: true }), true);
  for (const s of [{ meetingAssistant: false }, {}, null, undefined]) assert.equal(meetingsAdvertised(s), false);
  const row = PALETTE.pages.find((p) => p.path === '/iq/meetings') as { feature?: string } | undefined;
  assert.equal(row?.feature, 'meetingAssistant', 'the palette row is tied to the flag');
});

test('in-call 14: until the first read nothing is offered, not even Invite', () => {
  const c = assistantControls({ enabled: true, inCall: true, canInvite: true, view: LOADING_ASSISTANT('c1') });
  assert.equal(c.hidden, false);
  assert.equal(c.invite || c.pause || c.resume || c.dismiss || c.left || c.extend || c.acknowledge, false);
  assert.equal(assistantStateWords(LOADING_ASSISTANT('c1')), null);
  assert.equal(parseAssistantState('c1', { state: 'loading' }).phase, 'none'); // only the client sets it
});

test('in-call 1: the mark says who Milo is working for, never what was asked; hearing trouble outranks it', () => {
  const one = view('listening', { openRequests: [{ askerName: 'Una Okafor', kind: 'lookup', text: 'secret' }] });
  assert.deepEqual(one.openRequests, [{ askerName: 'Una Okafor', kind: 'lookup' }]);
  assert.equal(workingWords(one), 'Milo is looking that up for Una Okafor');
  assert.equal(markWords(one, false), 'Milo is looking that up for Una Okafor');
  const two = view('listening', { openRequests: [{ askerName: 'Una Okafor', kind: 'change' }, { askerName: 'Bo', kind: 'lookup' }, { kind: 'lookup' }] });
  assert.equal(workingWords(two), "Milo is working on Una Okafor's request (+1 more)");
  assert.equal(markWords(view('listening', { hearing: 'no-audio', openRequests: [{ askerName: 'Una', kind: 'lookup' }] }), false), 'Milo cannot hear the call');
  assert.equal(workingWords(view('paused', { openRequests: [{ askerName: 'Una', kind: 'lookup' }] })), null);
  assert.deepEqual(view('left', { openRequests: [{ askerName: 'Una', kind: 'lookup' }] }).openRequests, []);
});

test('in-call 6: invited reads as joining, and the bar says when Milo cannot hear', () => {
  assert.equal(markWords(view('invited'), false), 'Milo is joining');
  assert.equal(markWords(view('listening', { hearing: 'connecting' }), false), 'Milo is connecting');
  assert.equal(markWords(view('listening', { hearing: 'no-audio' }), false), 'Milo cannot hear the call');
  assert.equal(markWords(view('listening', { hearing: 'bogus' }), false), 'Milo is listening');
});

test('in-call 3 / around 1: dismissing names its effect, and the left chip says why (Milo can be invited back)', () => {
  assert.equal(DISMISS_LABEL, 'Dismiss Milo for everyone');
  assert.equal(dismissQuestion(view('listening', { rejoinLater: 'allowed' })), 'Milo leaves the call for everyone. Anyone who can invite Milo can invite it back later.');
  assert.equal(leftWords(view('left', { leftBy: 'u-b', leftByName: 'Bo Berg' })), 'Bo Berg dismissed Milo');
  assert.equal(leftWords(view('left', { leftBy: 'system', listeningSeconds: 3600, ceilingSeconds: 3600 })), 'Milo reached its time limit');
  assert.equal(leftWords(view('left', { leftBy: 'system', listeningSeconds: 60, ceilingSeconds: 3600 })), 'Milo lost its connection');
  // The record says Milo left with the call: the chip says so instead of guessing a lost connection.
  assert.equal(leftWords(view('left', { leftBy: 'system', leftReason: 'call-ended', listeningSeconds: 60, ceilingSeconds: 3600 })), 'Milo left when the call ended');
  assert.equal(view('left', { leftReason: 'call-ended' }).leftReason, 'call-ended');
  assert.equal(view('left', { leftReason: 'something-else' }).leftReason, null);
  assert.equal(view('listening', { leftReason: 'call-ended' }).leftReason, null);
});

test('in-call 4: the cards waiting on this viewer, soonest first, and how long until each expires', () => {
  const v = view('listening', { waitingActions: [{ actionId: 'a2', expiresAt: 900_000, mine: true }, { actionId: 'a1', expiresAt: 300_000, mine: true }, { actionId: 'a3', expiresAt: 100, mine: false }, { actionId: 'bad' }] });
  assert.deepEqual(myWaitingActions(v).map((a) => a.actionId), ['a1', 'a2']);
  assert.equal(expiresWords(v, 'a2', 0), 'expires in 15 min');
  assert.equal(expiresWords(v, 'a1', 299_000), 'expires in 1 min');
  assert.equal(expiresWords(v, 'a3', 10_000), 'expires in 1 min');
  assert.equal(expiresWords(v, 'nope', 0), null);
});

test('in-call 8 and 9: the voice shows on the mark; the menu states who invited, the voice and who may pause or dismiss', () => {
  assert.equal(voiceWords(view('listening', { voice: true }), false), "Milo's voice on");
  assert.equal(voiceWords(view('listening', { voice: true }), true), 'Milo muted for you');
  assert.equal(voiceWords(view('listening'), true), null);
  assert.deepEqual(standingFacts(view('listening', { voice: true })), ['Invited by Vera Lindqvist', "Milo's voice is on in this call", 'Anyone here can pause or dismiss Milo']);
  assert.match(standingFacts(view('paused'))[1]!, /voice is off/);
  assert.deepEqual(standingFacts(view('left')), []);
});

test('in-call 7 / around 13: a bar error goes once the phase moves on, or after about twenty seconds', () => {
  const raised = { at: 1000, phase: 'paused' as const };
  assert.equal(errorStale(raised, 2000, 'paused'), false);
  assert.equal(errorStale(raised, 2000, 'listening'), true);
  assert.equal(errorStale(raised, 1000 + ERROR_CLEAR_MS, 'paused'), true);
  assert.ok(ERROR_CLEAR_MS >= 15_000 && ERROR_CLEAR_MS <= 30_000);
});

test('the notice reads as the agreed banner copy', () => {
  assert.equal(noticeText(view('listening', { youMustAck: true })).body,
    'Milo is listening to this call. Nothing you say is kept until you acknowledge. After that your words are sent to the speech provider and kept as text for the retention period set by your organisation. Milo writes minutes for the people in the call.');
});

test('consent 6: the dismissal question promises an invitation back only when one would be allowed; "almost" used time has its sentence', () => {
  assert.equal(dismissQuestion(view('listening', { rejoinLater: 'almost' })), 'Milo leaves the call for everyone.');
  assert.equal(dismissQuestion(view('listening', { rejoinLater: 'limit' })), 'Milo leaves the call for everyone.');
  assert.equal(dismissQuestion(view('listening')), 'Milo leaves the call for everyone.');
  assert.equal(view('listening', { rejoinLater: 'almost' }).rejoinLater, 'almost');
  assert.equal(view('left', { rejoinLater: 'allowed' }).rejoinLater, null);
  assert.equal(view('left', { rejoin: 'almost' }).rejoin, 'almost');
  assert.equal(rejoinRefusedWords(view('left', { rejoin: 'almost' })), "Milo has almost used this call's listening time and cannot be invited back.");
});

test('consent 8: while an invitation back waits for Milo to finish leaving, the button says so', () => {
  assert.equal(LEAVING_LABEL, 'Milo is leaving…');
  assert.equal(inviteAgainLabel(view('left', { rejoin: 'allowed', leaving: true }), true), 'Milo is leaving…');
  assert.equal(inviteAgainLabel(view('left', { rejoin: 'allowed', leaving: true }), false), 'Invite Milo again');
  assert.equal(inviteAgainLabel(view('left', { rejoin: 'allowed', leaving: false }), true), 'Invite Milo again');
  assert.equal(view('listening', { leaving: true }).leaving, false);
});

test('consent 9 / in-call 14: after an invitation back, "once more" only for people who acknowledged before; the voice is off; "adds to the minutes"', () => {
  const before = noticeText(view('listening', { period: 2, invitedByName: 'Bo Berg', youMustAck: true, youAckedBefore: true }));
  assert.equal(before.title, 'Bo Berg invited Milo back into this call');
  assert.equal(before.body, "Milo is listening to this call again. Everyone acknowledges once more: nothing you say is kept until you do. After that your words are sent to the speech provider and kept as text for the retention period set by your organisation. Milo adds what it hears to the minutes for the people in the call. Milo's voice is off until someone turns it on.");
  const fresh = noticeText(view('listening', { period: 2, invitedByName: 'Bo Berg', youMustAck: true }));
  assert.equal(fresh.title, 'Bo Berg invited Milo to listen to this call');
  assert.equal(fresh.body, "Milo is listening to this call. Nothing you say is kept until you acknowledge. After that your words are sent to the speech provider and kept as text for the retention period set by your organisation. Milo adds what it hears to the minutes for the people in the call. Milo's voice is off until someone turns it on.");
  assert.doesNotMatch(fresh.body, /again|once more/);
});

test('in-call 10: Extend says what it adds and whose budget holds it, and is not offered at the hard maximum', () => {
  const base = { enabled: true, inCall: true, canInvite: true };
  assert.equal(assistantControls({ ...base, view: view('listening', { extendSeconds: 3600 }) }).extend, true);
  assert.equal(assistantControls({ ...base, view: view('listening', { extendSeconds: 0 }) }).extend, false);
  assert.equal(assistantControls({ ...base, view: view('listening') }).extend, true); // an older server that does not say
  assert.equal(extendWords(view('listening', { extendSeconds: 3600 }), false), "Adds 60 minutes, held against Vera Lindqvist's budget");
  assert.equal(extendWords(view('listening', { extendSeconds: 300 }), true), 'Adds 5 minutes, held against your budget');
  assert.equal(extendWords(view('listening', { extendSeconds: 0 }), true), null);
  assert.equal(view('left', { extendSeconds: 60 }).extendSeconds, null);
});

test('consent 11: the over-budget ask says what is bought, for how long and by how much it goes past the budget', () => {
  assert.deepEqual(budgetAskWords('invite', { estimateUsd: 3, remainingUsd: 1.5, seconds: 3600 }),
    { title: 'Over your budget', detail: 'Inviting Milo holds up to $3 of your budget for 60 minutes of listening, which goes past it by $1.50. Go ahead anyway?' });
  assert.equal(budgetAskWords('invite', { estimateUsd: 0.4, remainingUsd: -2, seconds: 480 }).detail,
    'Inviting Milo holds up to $0.40 of your budget for 8 minutes of listening, which goes past it by $0.40. Go ahead anyway?');
  assert.equal(budgetAskWords('extend', { estimateUsd: 3, remainingUsd: 1, seconds: 3600 }).detail,
    "Extending Milo's time holds up to $3 of your budget for 60 minutes of listening, which goes past it by $2. Go ahead anyway?");
  assert.equal(budgetAskWords('invite', { estimateUsd: null, remainingUsd: null, seconds: null }).detail, 'Inviting Milo goes past your budget. Go ahead anyway?');
  assert.doesNotMatch(budgetAskWords('resume', { estimateUsd: 1, remainingUsd: 0, seconds: 60 }).detail, /session/);
});

test('an interview\'s notice says the notes are the panel\'s only; a meeting\'s keeps its words (E4 #33)', () => {
  const panel = { writes: 'writes notes for the interview panel only', adds: 'adds what it hears to the notes for the interview panel only' };
  assert.match(noticeText(view('listening', { youMustAck: true, minutesWording: panel })).body, /Milo writes notes for the interview panel only\.$/);
  assert.match(noticeText(view('listening', { period: 2, youMustAck: true, minutesWording: panel })).body, /Milo adds what it hears to the notes for the interview panel only\./);
  assert.match(noticeText(view('listening', { youMustAck: true })).body, /Milo writes minutes for the people in the call\.$/);
  assert.match(noticeText(view('listening', { youMustAck: true, minutesWording: { writes: '' } })).body, /minutes for the people in the call\.$/);
});

test('a refusal or a failed start is asked in full above the footer row, once per sentence, with OK', async () => {
  const { assistantErrorAsk } = await import('../meetingAssistantModel.ts');
  const cause = 'Milo could not start: the live session refused the connection (HTTP 401). Check the provider key and try again.';
  const ask = assistantErrorAsk('c1', cause);
  // The whole sentence is the question: nothing is clipped to the footer's one line.
  assert.equal(ask.question, cause);
  assert.equal(ask.title, 'Milo could not do that');
  assert.equal(ask.okLabel, 'OK');
  assert.equal(assistantErrorAsk('c1', cause).id, ask.id);
  assert.notEqual(assistantErrorAsk('c1', 'Another refusal.').id, ask.id);
  assert.notEqual(assistantErrorAsk('c2', cause).id, ask.id);
});

test('S-6: someone outside a live call is told Milo is in it, and nothing when it is not', () => {
  assert.equal(assistantInCallWords({ assistant: { state: 'listening' } }), 'Milo is listening and transcribing');
  assert.equal(assistantInCallWords({ assistant: { state: 'paused' } }), 'Milo is in the call, paused');
  assert.equal(assistantInCallWords({ assistant: null }), null);
  assert.equal(assistantInCallWords({}), null);
  assert.equal(assistantInCallWords(null), null);
});

test('C-3: paused for budget, the bar says so and only the payer is offered Resume', () => {
  const body = { state: 'listening', budgetPaused: true, youPay: false };
  const bystander = parseAssistantState('c1', body);
  assert.equal(assistantStateWords(bystander), 'Milo is paused for budget');
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: bystander }).budgetResume, false);
  const payer = parseAssistantState('c1', { ...body, youPay: true });
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: payer }).budgetResume, true);
  const listening = parseAssistantState('c1', { state: 'listening', youPay: true });
  assert.equal(assistantStateWords(listening), 'Milo is listening');
  assert.equal(assistantControls({ enabled: true, inCall: true, canInvite: true, view: listening }).budgetResume, false);
});
