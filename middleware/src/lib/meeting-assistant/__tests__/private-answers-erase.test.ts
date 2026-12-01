// Ledger A-5: a private answer from Milo lives in the asker's notification inbox (chat.ts postPrivately). Deleting the
// call's record — the inviter's delete or the retention sweep, both through eraseCall's chat step — resolves those
// items too, the way a deleted chat message leaves the bell (social-notify retractChatMessageItems). Other items stay.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async (id: string) => ({ id, displayName: id, grants: { orgiq: ['member'] } })), listUsers: jest.fn(async () => []) }));
import type { ChatMessage } from '@connorhoehn/realtime-modules/chat';
import { InMemoryChatStore } from '@connorhoehn/realtime-modules/chat';

const chat = new InMemoryChatStore();
jest.mock('../../call-chat.js', () => ({ callChatChannel: (id: string) => `orgiq:huddle:${id}`, callChatRuntime: () => ({ messages: chat }) }));
jest.mock('../../social-chat.js', () => ({
  postThreadMessage: async (row: ChatMessage) => { await chat.putMessage(row); },
  updateThreadMessage: async () => null,
}));

import { setNotificationSink, type NotificationRecordLike } from '../../social-notify.js';
import { MemoryAssistantStore } from '../store.js';
import { setAssistantStore } from '../store-select.js';
import { eraseCall } from '../erase.js';
import { postPrivately } from '../chat.js';
import type { AssistantRecord } from '../types.js';

const CALL = 'call-a5';
const base: AssistantRecord = {
  callId: CALL, tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth', initiativeId: 'p-auth', state: 'listening', invitedBy: 'u-vera', invitedAt: 1000, pausedBy: null, leftAt: null, leftBy: null,
  acked: ['u-vera', 'u-sam'], attendees: ['u-vera', 'u-sam'], presentAtInvite: ['u-vera', 'u-sam'], requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [],
};

const inbox = new Map<string, NotificationRecordLike[]>();
let n = 0;
beforeEach(() => {
  inbox.clear(); n = 0;
  setNotificationSink({
    notifyUser: async (userId, input) => { const row = { ...input, id: input.id ?? `auto-${++n}` }; inbox.set(userId, [...(inbox.get(userId) ?? []), row]); return row; },
    listForUser: async (userId) => inbox.get(userId) ?? [],
    resolveMany: async (userId, keys) => { inbox.set(userId, (inbox.get(userId) ?? []).filter((r) => !keys.includes(r.id))); },
  });
});
afterAll(() => setNotificationSink(null));

it("deleting the record takes Milo's private answers out of the asker's inbox, and leaves their other items", async () => {
  const store = new MemoryAssistantStore();
  setAssistantStore(store);
  await store.create(base);
  expect(await postPrivately(CALL, 'u-sam', { text: 'Your sprint envelope has $420 left.' })).toBe(true);
  expect(await postPrivately(CALL, 'u-vera', { text: 'Your access request is waiting on Omar.' })).toBe(true);
  inbox.set('u-sam', [...(inbox.get('u-sam') ?? []), { id: 'other-1', type: 'system', title: 'Something else', payload: { tenant: 'orgiq' } }]);
  expect(inbox.get('u-sam')!.map((r) => r.type)).toEqual(['assistant-private-reply', 'system']);

  await store.transition(CALL, { from: ['listening'], to: 'left', by: 'u-vera', at: 9000 });
  expect(await eraseCall(store, CALL, 'u-vera', 9500)).not.toBeNull();

  expect(inbox.get('u-sam')!.map((r) => r.id)).toEqual(['other-1']);
  expect(inbox.get('u-vera')).toEqual([]);
});

it('gives a private answer an id that names its call, so a later delete can find it', async () => {
  const store = new MemoryAssistantStore();
  setAssistantStore(store);
  await store.create({ ...base, callId: `${CALL}-b` });
  await postPrivately(`${CALL}-b`, 'u-sam', { text: 'Only you can see this.' });
  const id = inbox.get('u-sam')![0]!.id;
  expect(id.startsWith(`assistant-private:${CALL}-b:`)).toBe(true);
});
