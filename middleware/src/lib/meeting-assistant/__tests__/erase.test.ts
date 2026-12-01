// The inviter's delete removes every place that holds words (audit M2): the transcript, the minutes, the record's pending requests,
// each turn's tool arguments, each action's result text, and Milo's own chat messages. People's messages are not touched.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => null) }));
import type { ChatMessage } from '@connorhoehn/realtime-modules/chat';
import { InMemoryChatStore } from '@connorhoehn/realtime-modules/chat';

const chat = new InMemoryChatStore();
const updates: string[] = [];
jest.mock('../../call-chat.js', () => ({ callChatChannel: (id: string) => `orgiq:huddle:${id}`, callChatRuntime: () => ({ messages: chat }) }));
jest.mock('../../social-chat.js', () => ({
  postThreadMessage: async (row: ChatMessage) => { await chat.putMessage(row); },
  updateThreadMessage: async (channel: string, id: string, patch: { message?: string; metadata?: Record<string, unknown> }) => {
    updates.push(id);
    const existing = await chat.getMessage(channel, id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...(existing.metadata ?? {}) };
    for (const [k, v] of Object.entries(patch.metadata ?? {})) { if (v === undefined) delete merged[k]; else merged[k] = v; }
    return chat.updateMessage(channel, id, { metadata: merged, ...(patch.message ? { message: patch.message } : {}) });
  },
}));
jest.mock('../../social-notify.js', () => ({ notify: async () => [], retractAssistantPrivateReplies: async () => 0 }));

import { MemoryAssistantStore, REMOVED_BY_INVITER } from '../store.js';
import { SqlAssistantStore } from '../store-sql.js';
import { setAssistantStore } from '../store-select.js';
import { eraseCall } from '../erase.js';
import { eraseAssistantMessages, postAction, postAsAssistant } from '../chat.js';
import { DELETED_RECORD_LINE, ASSISTANT_USER_ID, LEGACY_ASSISTANT_USER_IDS, LEGACY_DELETED_RECORD_LINES } from '../chat-types.js';
import type { AssistantRecord } from '../types.js';

const CALL = 'call-1';
const WORDS = ['zebracrossing', 'marmalade', 'quokka', 'turbinefarm', 'saffronpilot'];
const base: AssistantRecord = {
  callId: CALL, tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth', initiativeId: 'p-auth', state: 'left', invitedBy: 'u-vera', invitedAt: 1000, pausedBy: null, leftAt: 9000, leftBy: 'u-vera',
  acked: ['u-vera'], attendees: ['u-vera'], presentAtInvite: ['u-vera'], requests: 1, linesStored: 0, nextSeq: 1, pendingRequests: [],
};

async function seed(store: MemoryAssistantStore) {
  await store.create({ ...base, state: 'listening' });
  await store.transition(CALL, { from: ['listening'], to: 'left', by: 'u-vera', at: 9000 });
  await store.addRequest(CALL, { id: 'r1', askedBy: 'u-vera', text: `please book the ${WORDS[0]} room`, lines: [1], startedAt: 1, endedAt: 2 });
  await store.patchSession(CALL, { listeningSeconds: 120 });
  await store.putMinutes({ callId: CALL, tenant: 'orgiq', lobby: base.lobby, initiativeId: 'p-auth', callName: `The ${WORDS[1]} call`, startedAt: 1, endedAt: 2, invitedBy: 'u-vera', attendees: ['u-vera'], summary: `We discussed ${WORDS[1]}`, decisions: [`Adopt ${WORDS[2]}`], actionItems: [{ text: `Ship ${WORDS[2]}` }], topics: [WORDS[1]], lineCount: 1, truncated: false, writer: 'scripted', createdAt: 5000 });
  await store.createTurn({ turnId: 't1', callId: CALL, askedBy: 'u-vera', tool: { name: 'create_work_item', args: { title: `Fix the ${WORDS[3]}`, body: WORDS[4] } }, kind: 'write', status: 'done', actionId: 'a1', createdAt: 100, expiresAt: 900 });
  await store.createTurn({ turnId: 't2', callId: CALL, askedBy: 'u-vera', tool: { name: 'search', args: { q: WORDS[3] } }, kind: 'read', status: 'expired', createdAt: 100, expiresAt: 900 });
  // Lines are stored only while listening; seed one through a second record is not needed: the contract is the same.
  await postAsAssistant(CALL, { text: `Milo joined; the ${WORDS[1]} topic`, metadata: { assistant: true, displayName: 'Milo', kind: 'assistant-notice', meetingCallId: CALL, minutes: { decisions: 1, actionItems: 2, proposals: 0 } } }, { minutes: true });
  // The call is over, so the reply goes in as the minutes message does (the one exception postAsAssistant allows after leaving).
  await postAsAssistant(CALL, { text: `The ${WORDS[2]} is ready`, metadata: { assistant: true, displayName: 'Milo', kind: 'assistant-reply', askedBy: 'u-vera', askedByName: 'Vera', private: false } }, { minutes: true });
  await postAction(CALL, { actionId: 'a1', askedBy: 'u-vera', askedByName: 'Vera', summary: `Create work item: ${WORDS[3]}`, detail: [`Title: ${WORDS[3]}`, `Body: ${WORDS[4]}`], tool: { name: 'create_work_item', argsDigest: 'abc123' } }, { minutes: true });
  await store.decideAction(CALL, 'a1', { from: ['waiting'], to: 'done', by: 'u-vera', at: 500, resultText: `Created ${WORDS[3]}` });
  await chat.putMessage({ id: 'h1', clientId: 'c', userId: 'u-nora', channel: `orgiq:huddle:${CALL}`, message: `I like the ${WORDS[2]} idea`, timestamp: new Date(2000).toISOString() });
}

describe('the inviter delete (memory store)', () => {
  let store: MemoryAssistantStore;
  beforeEach(async () => { updates.length = 0; (chat as unknown as { _reset(): void })._reset(); store = new MemoryAssistantStore(); setAssistantStore(store); await seed(store); });

  const everything = async () => JSON.stringify([
    await store.get(CALL), await store.lines(CALL, 0, 100), await store.getMinutes(CALL), await store.listTurns(CALL), await store.getAction(CALL, 'a1'),
    (await chat.listMessages(`orgiq:huddle:${CALL}`, 100)).filter((m) => m.userId === ASSISTANT_USER_ID),
  ]);

  it('leaves none of the words in any stored field for the call', async () => {
    // A transcript line, written while listening, so the words really are in the lines table too.
    const live = new MemoryAssistantStore(); await live.create({ ...base, state: 'listening' });
    await live.appendLine({ callId: CALL, userId: 'u-vera', participantId: 'p', speakerName: 'Vera', text: `Let us talk about the ${WORDS[0]}`, at: 100, captionId: 'c1' });
    expect(JSON.stringify(await live.lines(CALL, 0, 10))).toContain(WORDS[0]);
    expect(await everything()).toEqual(expect.stringContaining(WORDS[3]));
    await live.transition(CALL, { from: ['listening'], to: 'left', by: 'u-vera', at: 9000 });   // the delete comes after Milo left
    await eraseCall(live, CALL, 'u-vera', 9500);
    expect(await live.lines(CALL, 0, 10)).toEqual([]);

    await eraseCall(store, CALL, 'u-vera', 9500);
    const after = await everything();
    for (const w of WORDS) expect(after).not.toContain(w);
  });

  it('keeps ids, statuses and times, so the cards and counters stay consistent', async () => {
    await eraseCall(store, CALL, 'u-vera', 9500);
    expect((await store.get(CALL))).toMatchObject({ pendingRequests: [], requests: 2, state: 'left', leftAt: 9000, invitedBy: 'u-vera' });
    expect(await store.listTurns(CALL)).toEqual([
      expect.objectContaining({ turnId: 't1', status: 'done', actionId: 'a1', createdAt: 100, expiresAt: 900, tool: { name: 'create_work_item', args: REMOVED_BY_INVITER } }),
      expect.objectContaining({ turnId: 't2', status: 'expired', tool: { name: 'search', args: REMOVED_BY_INVITER } }),
    ]);
    expect(await store.getAction(CALL, 'a1')).toMatchObject({ status: 'done', decidedBy: 'u-vera', decidedAt: 500, resultText: REMOVED_BY_INVITER, argsDigest: '' });
    expect(await store.getMinutes(CALL)).toMatchObject({ deleted: { at: 9500, by: 'u-vera' } });
  });

  // What a reader sees: the call chat's history drops soft-deleted messages (call-chat.ts `visible`).
  const shown = async (channel = `orgiq:huddle:${CALL}`) => (await chat.listMessages(channel, 5000)).filter((m) => !m.deletedAt && m.metadata?.['deleted'] !== true);

  it("leaves the fixed line ONCE as a plain notice, hides Milo's other messages and cards, and leaves people's messages alone; a second erase changes nothing", async () => {
    // More of Milo's notices and a second card, with people's messages in between.
    await chat.putMessage({ id: 'h2', clientId: 'c', userId: 'u-vera', channel: `orgiq:huddle:${CALL}`, message: 'Sounds good', timestamp: new Date(3000).toISOString() });
    await postAsAssistant(CALL, { text: 'Vera paused Milo.', metadata: { assistant: true, displayName: 'Milo', kind: 'assistant-notice' } }, { minutes: true });
    await postAction(CALL, { actionId: 'a9', askedBy: 'u-vera', askedByName: 'Vera', summary: `Create work item: ${WORDS[4]}`, detail: [`Title: ${WORDS[4]}`], tool: { name: 'create_work_item', argsDigest: 'def' } }, { minutes: true });
    for (let round = 0; round < 2; round += 1) {
      await eraseCall(store, CALL, 'u-vera', 9500 + round);
      const rows = await shown();
      const mine = rows.filter((m) => m.userId === ASSISTANT_USER_ID);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.message).toBe(DELETED_RECORD_LINE);
      expect(mine[0]!.metadata).toEqual({ assistant: true, displayName: 'Milo', kind: 'assistant-notice' });
      expect(rows.filter((m) => m.metadata?.['kind'] === 'assistant-action' || m.metadata?.['kind'] === 'assistant-proposal')).toEqual([]);
      expect(rows.filter((m) => m.userId !== ASSISTANT_USER_ID).map((m) => [m.id, m.message])).toEqual([['h1', `I like the ${WORDS[2]} idea`], ['h2', 'Sounds good']]);
      // The hidden ones keep nothing of the meeting or the card's shape either.
      const hidden = (await chat.listMessages(`orgiq:huddle:${CALL}`, 100)).filter((m) => m.userId === ASSISTANT_USER_ID && m.metadata?.['deleted'] === true);
      expect(hidden).toHaveLength(4);
      for (const m of hidden) { expect(m.message).toBe(DELETED_RECORD_LINE); expect(m.metadata).toEqual({ deleted: true }); }
      if (round === 0) updates.length = 0;
    }
    expect(updates).toEqual([]);
  });

  it('erases the messages stored under the earlier author id too, and keeps a line erased before the rename as the one that stays', async () => {
    const channel = `orgiq:huddle:${CALL}`;
    const [legacyId] = LEGACY_ASSISTANT_USER_IDS; const [legacyLine] = LEGACY_DELETED_RECORD_LINES;
    await chat.putMessage({ id: 'old-reply', clientId: 'server:assistant', userId: legacyId!, channel, message: `The ${WORDS[0]} is booked`,
      timestamp: new Date(1500).toISOString(), metadata: { assistant: true, displayName: 'Nova', kind: 'assistant-reply', askedBy: 'u-vera', askedByName: 'Vera' } });
    await eraseCall(store, CALL, 'u-vera', 9500);
    const all = await chat.listMessages(channel, 100);
    expect(all.find((m) => m.id === 'old-reply')).toMatchObject({ message: DELETED_RECORD_LINE });
    expect(JSON.stringify(all)).not.toContain(WORDS[0]);
    // A chat erased before the rename: its kept line reads the old sentence under the old name, and an erase leaves it as it is.
    (chat as unknown as { _reset(): void })._reset(); updates.length = 0;
    await chat.putMessage({ id: 'kept-before', clientId: 'server:assistant', userId: legacyId!, channel, message: legacyLine!, timestamp: new Date(1500).toISOString(),
      metadata: { assistant: true, displayName: 'Nova', kind: 'assistant-notice' } });
    expect(await eraseAssistantMessages(CALL)).toBe(0);
    expect(updates).toEqual([]);
    expect((await shown(channel)).map((m) => [m.id, m.message])).toEqual([['kept-before', legacyLine]]);
  });

  it("reaches Milo's messages that are the oldest of a 1,500-message chat", async () => {
    const channel = `orgiq:huddle:${CALL}`;
    for (let i = 0; i < 1500; i++) await chat.putMessage({ id: `bulk-${i}`, clientId: 'c', userId: 'u-nora', channel, message: `chatter ${i}`, timestamp: new Date(10_000 + i).toISOString() });
    const rows = await chat.listMessages(channel, 5000);
    const mine = rows.filter((m) => m.userId === ASSISTANT_USER_ID);
    expect(mine).toHaveLength(3);
    expect(rows.indexOf(mine[mine.length - 1]!)).toBeLessThan(10);
    await eraseCall(store, CALL, 'u-vera', 9500);
    for (const m of (await chat.listMessages(channel, 5000)).filter((x) => x.userId === ASSISTANT_USER_ID)) expect(m.message).toBe(DELETED_RECORD_LINE);
    expect((await shown(channel)).filter((x) => x.userId === ASSISTANT_USER_ID)).toHaveLength(1);
    expect(updates).toHaveLength(3);
  });

  it('expires the call\'s open turns and cards, and leaves finished ones as they were', async () => {
    await store.createTurn({ turnId: 't3', callId: CALL, askedBy: 'u-vera', tool: { name: 'create_work_item', args: { title: 'x' } }, kind: 'write', status: 'pending', createdAt: 100, expiresAt: 900 });
    await store.createTurn({ turnId: 't4', callId: CALL, askedBy: 'u-vera', tool: { name: 'search', args: {} }, kind: 'read', status: 'running', createdAt: 100, expiresAt: 900 });
    await store.createAction({ callId: CALL, actionId: 'a2', messageId: 'm2', askedBy: 'u-vera', toolName: 'x', argsDigest: 'd', status: 'waiting', createdAt: 1, decidedBy: null, decidedAt: null, resultText: null });
    await eraseCall(store, CALL, 'u-vera', 9500);
    const turns = Object.fromEntries((await store.listTurns(CALL)).map((t) => [t.turnId, t.status]));
    expect(turns).toEqual({ t1: 'done', t2: 'expired', t3: 'expired', t4: 'expired' });
    expect((await store.getAction(CALL, 'a2'))!.status).toBe('expired');
    expect((await store.getAction(CALL, 'a1'))!.status).toBe('done');
    expect(await store.moveTurn(CALL, 't3', { from: ['pending'], to: 'running' })).toBeNull();
  });

  it('erases nothing while Milo is back in the call (invited back after the delete looked): not the record, the minutes or the chat', async () => {
    const before = await everything();
    await store.rejoin(CALL, { leftAt: 9000, by: 'u-nora', at: 9400, present: ['u-nora'], session: { periods: [{ invitedBy: 'u-vera', from: 1000, leftAt: 9000, leftBy: 'u-vera' }] } });
    const back = await everything();
    expect(await eraseCall(store, CALL, 'u-vera', 9500)).toBeNull();
    expect(await everything()).toEqual(back);
    expect(updates).toEqual([]);
    for (const w of WORDS.slice(1, 4)) expect(before).toContain(w);
    expect((await store.getMinutes(CALL))!.deleted).toBeUndefined();
  });

  it('is safe to repeat: a second erase changes no chat message and keeps the tombstone', async () => {
    await eraseCall(store, CALL, 'u-vera', 9500);
    updates.length = 0;
    await eraseCall(store, CALL, 'u-vera', 9600);
    expect(updates).toEqual([]);
    expect(await store.getMinutes(CALL)).toMatchObject({ deleted: { by: 'u-vera' } });
  });
});

describe('the inviter delete (SQL statements)', () => {
  it('is one statement that touches every table that holds words, and takes the placeholder as a parameter', async () => {
    const calls: Array<{ sql: string; params: Array<{ name: string; value?: { stringValue?: string } }> }> = [];
    const store = new SqlAssistantStore(async (sql, params) => { calls.push({ sql, params: (params ?? []) as never }); return [{ removed: 2 }]; });
    expect(await store.tombstoneMinutes(CALL, 'u-vera', 5)).toBe(2);
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0]!;
    for (const table of ['meeting_transcript_lines', 'meeting_assistants', 'meeting_assistant_turns', 'meeting_assistant_actions', 'meeting_minutes']) expect(sql).toContain(table);
    expect(sql).toMatch(/UPDATE meeting_assistants SET pending_requests = '\[\]'/);
    expect(sql).toMatch(/UPDATE meeting_assistant_turns SET tool_args = .*status = CASE WHEN status IN \('pending', 'running'\) THEN 'expired'/);
    expect(sql).toMatch(/status = CASE WHEN status IN \('waiting', 'confirmed'\) THEN 'expired'/);
    expect(sql).toMatch(/UPDATE meeting_assistant_actions SET args_digest = '', result_text = CASE WHEN result_text IS NULL/);
    expect(params.find((p) => p.name === 'removed')?.value?.stringValue).toBe(REMOVED_BY_INVITER);
  });
});
