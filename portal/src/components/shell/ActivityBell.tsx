// The header activity indicator (docs/social-tenant-design.md §3.1).
//
// The library's bell over realtime-modules' `useNotifications()` — the
// gateway's user-addressed inbox, with its unread set replayed on connect. It
// sits in the active tenant's own header, so it lists that tenant's items only
// (S-1, CM-5: Social's items are the footer Social bell's; another tenant's
// wait in that tenant), and only while this session holds a grant in it (a
// stale tab after a revocation; activityBellModel.ts). The
// category line is the tenant's label plus the kind, and a click marks the
// item read — locally and on the server, so another tab and the next reload
// agree — then goes where it points, inside that tenant.
//
// Under the offline gateway (no gatewayUrl) the hook listens to nothing and
// this renders an empty bell; it never sends and never throws.

import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import type { SharedNotificationsApi } from './SharedNotifications';
import { useSharedNotifications } from './SharedNotifications';
import { WrappedNotificationBell } from '@connorhoehn/ui-components/integrations/realtime';
import { useSession } from '../../lib/auth';
import { headerBellEntries } from './activityBellModel';

const KIND_LABEL: Record<string, string> = {
  reply: 'Reply',
  comment: 'Comment',
  mention: 'Mention',
  message: 'Message',
  'call-missed': 'Missed call',
  approval: 'Approval',
  'approval-requested': 'Approval',
  system: 'Notice',
  job: 'Background job',
};

type Entry = SharedNotificationsApi['notifications'][number];

function categoryOf(entry: Entry): string {
  const label = entry.payload?.['category'];
  const kind = entry.payload?.['kind'];
  const kindLabel = KIND_LABEL[typeof kind === 'string' ? kind : entry.type] ?? KIND_LABEL[entry.type] ?? entry.type;
  return typeof label === 'string' && label ? `${label} · ${kindLabel}` : kindLabel;
}

export function ActivityBell() {
  const inbox = useSharedNotifications();
  const { session } = useSession();
  const navigate = useNavigate();

  const granted = useMemo(() => new Set(Object.entries(session?.grants ?? {})
    .filter(([, roles]) => Array.isArray(roles) && roles.length > 0)
    .map(([tenant]) => tenant)), [session?.grants]);

  // Newest first, only the active tenant's items, the category line filled in.
  const activeTenant = session?.tenant ?? null;
  const view = useMemo(() => {
    const items = headerBellEntries(inbox.notifications, activeTenant, granted)
      // `type` feeds the adapter's `category`; NotificationCenter (2.407.37)
      // does not render a category line yet (queued in
      // docs/ui-components-queue.md), so the same label also leads the body.
      .map((n) => { const category = categoryOf(n); return { ...n, type: category, body: n.body ? `${category} — ${n.body}` : category }; })
      .reverse();
    // "Mark all read" here marks this tenant's items, not the Social or other tenants' items it does not list.
    return { ...inbox, notifications: items, unreadCount: items.filter((n) => !n.read).length,
      markAllRead: () => items.filter((n) => !n.read).forEach((n) => inbox.markAsRead(n.id)) };
  }, [inbox, granted, activeTenant]);

  const onItemClick = useCallback((item: { id: string }, entry: { action?: { href?: string } } | undefined) => {
    inbox.markAsRead(item.id);
    const href = entry?.action?.href;
    if (href && href.startsWith('/') && !href.startsWith('//')) navigate(href);
  }, [inbox, navigate]);

  return <WrappedNotificationBell notifications={view} onItemClick={onItemClick}
    size="sm" label="Activity" data-testid="activity-bell" />;
}
