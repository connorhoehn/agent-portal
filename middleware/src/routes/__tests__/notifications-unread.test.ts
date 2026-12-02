// GET /api/notifications/unread (ledger V-2): the bell's unread entries as a read of their own, so a reader that is
// not the bell (the voice's review summary) asks the server. The caller's own inbox only, in the active tenant.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: false } } }));
jest.mock('../../providers/identity.js', () => ({ getUser: jest.fn(), listUsers: jest.fn() }));
import express from 'express';
import request from '../../test-support/http.js';
import { notificationsRouter } from '../notifications.js';
import { errorHandler } from '../../lib/async-handler.js';
import { getUser, type UserInfo } from '../../providers/identity.js';
import type { Session } from '../../lib/session.js';
import { setNotificationSink, type NotificationRecordLike } from '../../lib/social-notify.js';

const vera: Session = { sub: 'u-vera', name: 'Vera', tenant: 'orgiq', role: 'org-leader', epoch: 1, iat: 1, grants: { orgiq: ['org-leader'] } };
let session: Session | undefined;
const app = express();
app.use((req, _res, next) => { req.session = session; next(); });
app.use('/api/notifications', notificationsRouter); app.use(errorHandler);
const u = (id: string): UserInfo => ({ id, displayName: id, email: null, personId: null, epoch: 1, grants: { orgiq: ['org-leader'] } });

const inbox: Record<string, NotificationRecordLike[]> = {
  'u-vera': [
    { id: 'n1', type: 'runbook-review', title: 'A runbook is waiting for review', timestamp: '2026-12-01T10:00:00Z', read: false, payload: { tenant: 'orgiq' } },
    { id: 'n2', type: 'mention', title: 'Already read', timestamp: '2026-12-01T09:00:00Z', read: true, payload: { tenant: 'orgiq' } },
    { id: 'n3', type: 'candidate', title: 'Another tenant', timestamp: '2026-12-01T11:00:00Z', read: false, payload: { tenant: 'interviews' } },
    { id: 'n4', type: 'mention', title: 'Newer', timestamp: '2026-12-01T12:00:00Z', payload: { tenant: 'orgiq' } },
  ],
  'u-nora': [{ id: 'n9', type: 'mention', title: 'Nora only', read: false, payload: { tenant: 'orgiq' } }],
};
const asked: string[] = [];

beforeEach(() => {
  session = structuredClone(vera); asked.length = 0;
  jest.mocked(getUser).mockImplementation(async (id) => u(id));
  setNotificationSink({ notifyUser: async () => undefined, listForUser: async (userId) => { asked.push(userId); return structuredClone(inbox[userId] ?? []); } });
});
const prevDemo = process.env['AUTH_DEMO_MODE'];
beforeAll(() => { process.env['NODE_ENV'] = 'production'; process.env['AUTH_DEMO_MODE'] = 'false'; });
afterAll(() => {
  process.env['NODE_ENV'] = 'test'; if (prevDemo === undefined) delete process.env['AUTH_DEMO_MODE']; else process.env['AUTH_DEMO_MODE'] = prevDemo;
  setNotificationSink(null);
});

it('answers the caller\'s own unread entries in the active tenant, newest first', async () => {
  const res = await request(app).get('/api/notifications/unread');
  expect(res.status).toBe(200);
  expect(asked).toEqual(['u-vera']);
  expect(res.body.tenant).toBe('orgiq');
  expect(res.body.notifications.map((n: { id: string }) => n.id)).toEqual(['n4', 'n1']);
  expect(res.body.notifications[0]).toMatchObject({ id: 'n4', title: 'Newer', read: false });
});

it('asks for nobody else\'s inbox: a user id in the query is ignored', async () => {
  const res = await request(app).get('/api/notifications/unread?userId=u-nora');
  expect(res.status).toBe(200);
  expect(asked).toEqual(['u-vera']);
  expect(res.body.notifications.some((n: { id: string }) => n.id === 'n9')).toBe(false);
});

it('refuses without a session, and says unavailable when the inbox cannot be read', async () => {
  session = undefined;
  expect((await request(app).get('/api/notifications/unread')).status).toBe(401);
  session = structuredClone(vera);
  setNotificationSink({ notifyUser: async () => undefined });
  expect((await request(app).get('/api/notifications/unread')).status).toBe(503);
});
