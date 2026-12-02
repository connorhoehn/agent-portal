// GET /api/notifications/unread (ledger V-2): the bell's unread entries as a read of their own, for readers that are
// not the bell's socket (the voice navigator's review summary). The caller's own inbox only (the session's subject;
// nothing in the request names a user), the active tenant's items only, newest first. The inbox is the gateway's
// notification store (lib/social-notify.ts notificationInbox); without it the read is unavailable, never empty.

import { Router } from 'express';
import { AppError, asyncHandler } from '../lib/async-handler.js';
import { requireSession, resolveSession } from '../lib/authz.js';
import { notificationInbox, type NotificationRecordLike } from '../lib/social-notify.js';

export const notificationsRouter = Router();

/** At most this many entries; the bell shows fewer. */
const MAX_UNREAD = 50;

notificationsRouter.get('/unread', requireSession('NotificationsUnread'), asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) throw new AppError(401, 'Sign in again.');
  const inbox = notificationInbox();
  if (!inbox) throw new AppError(503, 'The notification inbox is unavailable');
  let records: NotificationRecordLike[];
  try { records = await inbox.listForUser(session.sub); } catch { throw new AppError(503, 'The notification inbox is unavailable'); }
  const notifications = records
    .filter((r) => typeof r.id === 'string' && r.read !== true && r.payload?.['tenant'] === session.tenant)
    .sort((a, b) => String(b.timestamp ?? '').localeCompare(String(a.timestamp ?? '')))
    .slice(0, MAX_UNREAD)
    .map((r) => ({
      id: r.id, type: r.type ?? 'notification', title: r.title ?? '', ...(r.body ? { body: r.body } : {}),
      ...(r.timestamp ? { timestamp: r.timestamp } : {}), ...(r.channel ? { channel: r.channel } : {}),
      read: false, payload: r.payload ?? {}, ...(r.action ? { action: r.action } : {}),
    }));
  res.set('Cache-Control', 'no-store');
  res.json({ tenant: session.tenant, notifications });
}));
