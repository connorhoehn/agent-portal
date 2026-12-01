// Ledger AC-5 (audit PA-10, PA-31): the access bell names people and things and
// gives a readable time — never a raw request id or an ISO timestamp — and the
// mock cast holds a second access admin, so "someone else must approve" can be walked.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, auth: { policyStoreId: undefined, sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));

import { listUsers } from '../../providers/identity.js';
import { notifyAccessRequest, notifyAccessDelegation, readableWhen, setNotificationSink, type AccessNotifyKind, type NotificationInputLike } from '../social-notify.js';

const sent: NotificationInputLike[] = [];
beforeEach(() => {
  sent.length = 0;
  setNotificationSink({ notifyUser: async (_u: string, input: NotificationInputLike) => { sent.push(input); return input; } });
});
afterAll(() => setNotificationSink(null));

const KINDS: AccessNotifyKind[] = ['submitted', 'awaiting', 'approved-step', 'rejected', 'info-requested', 'withdrawn',
  'provisioned', 'sod-blocked', 'provision-failed', 'expiring', 'expired', 'revoked', 'escalated'];
const RAW_ID = /req-\d/;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

describe('access notifications read as sentences', () => {
  it.each(KINDS)('%s names the item and the person, never the id or an ISO time', async (kind) => {
    await notifyAccessRequest({
      kind, requestId: 'req-0008', itemTitle: 'SME in Work', requesterId: 'u-rhea', beneficiaryId: 'u-rhea', beneficiaryName: 'Rhea Castellanos',
      actorId: 'u-omar', actorName: 'Omar Haddad', approverIds: ['u-priya'], step: 1, expiresAt: '2026-12-01T05:15:29.867Z', escalationLevel: 1,
    });
    expect(sent.length).toBeGreaterThan(0);
    for (const n of sent) {
      expect(`${n.title} ${n.body ?? ''}`).not.toMatch(RAW_ID);
      expect(`${n.title} ${n.body ?? ''}`).not.toMatch(ISO);
      expect(n.action?.href).toBe('/access/requests/req-0008');
    }
  });

  it('gives the expiry as a readable date and time', async () => {
    await notifyAccessRequest({ kind: 'provisioned', requestId: 'req-0008', itemTitle: 'SME in Work', requesterId: 'u-rhea', beneficiaryId: 'u-rhea', actorId: null, expiresAt: '2026-12-01T05:15:29.867Z' });
    expect(sent[0]?.body).toContain('1 Dec 2026, 05:15 UTC');
    expect(readableWhen('2026-12-01T05:15:29.867Z')).toBe('1 Dec 2026, 05:15 UTC');
    expect(readableWhen('not a date')).toBe('not a date');
  });

  it('a delegation gives its end as a readable date', async () => {
    await notifyAccessDelegation({ kind: 'delegated', delegationId: 'dlg-1', delegatorId: 'u-omar', delegatorName: 'Omar Haddad', delegateId: 'u-priya', endsAt: '2026-12-08T17:00:00.000Z', actorId: 'u-omar' });
    expect(sent[0]?.title).toContain('8 Dec 2026');
    expect(sent[0]?.title).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe('the mock cast', () => {
  it('holds two access admins, so a request one of them files can be decided by the other', async () => {
    const admins = (await listUsers()).filter((u) => (u.grants['access'] ?? []).includes('access-admin'));
    expect(admins.map((u) => u.id)).toEqual(expect.arrayContaining(['u-priya']));
    expect(admins.length).toBeGreaterThanOrEqual(2);
  });
});
