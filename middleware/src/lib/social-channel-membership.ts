// A Social channel's members change through the portal's routes only (ledger
// S-2, audit CM-24): `POST /api/social/channels/:slug/members`, `DELETE
// .../members/:userId`, `POST .../owner` and `.../leave` (routes/social.ts).
// Those routes keep the channel's last owner from leaving or being removed while
// others remain, record each change in the channel, and archive a channel whose
// last member left. Since 0.158.0 the library's `protectLastOwner` (on in
// lib/realtime-gateway.ts) keeps the last owner too, but its `addMembers` and
// `removeMember` frames still skip the rest: no archive when the last member
// leaves, no check that the channel is archived or that the added people exist,
// and they bypass the routes' Social-admin rule. So on `social:ch:` channels the
// gateway still refuses them with a pointer to the route. A hand-over
// (`POST .../owner`) is the library's `transferOwnership`, called by the route.
// Every other channel keeps the library's behaviour.
//
// The library's `removeMessage` frame (a moderator's removal, 0.158.0) is
// answered here on `social:ch:` channels by the portal's own removal
// (lib/social-moderation.ts): the same rule as the host's
// `authorizeModeration`, but the reason goes to the moderation log rather than
// onto the message every reader receives.

import { defineFeature, type RealtimeFeature } from '@connorhoehn/realtime-modules/server';
import { getLivePrincipal } from './live-principal.js';
import { removeAsModerator } from './social-moderation.js';

const SOCIAL_CHANNEL_PREFIX = 'social:ch:';
const MEMBERSHIP_ACTIONS = new Set(['addMembers', 'removeMember']);

export function withSocialChannelMembership(feature: RealtimeFeature, ctxOf: (clientId: string) => Record<string, unknown> | null = () => null): RealtimeFeature {
  return defineFeature({ ...feature, create(context) {
    const service = feature.create(context);
    const handle = service.handleAction.bind(service);
    service.handleAction = async (clientId, action, data) => {
      if (action === 'removeMessage' && typeof data.channel === 'string' && data.channel.startsWith(SOCIAL_CHANNEL_PREFIX)) {
        const channel = data.channel;
        const refuse = (status: number, message: string) => context.router.sendToClient(clientId, { type: 'error', service: 'chat', action, channel,
          code: status === 403 ? 'forbidden' : status === 404 ? 'not-found' : 'bad-request', error: { code: status === 403 ? 'forbidden' : 'bad-request', message }, status });
        const ctx = ctxOf(clientId);
        if (!ctx || typeof data.messageId !== 'string') { refuse(403, 'not allowed to remove that message'); return; }
        try {
          const principal = await getLivePrincipal(ctx as never);
          const result = await removeAsModerator(principal.session, channel, data.messageId, data.reason);
          if (!result.ok) refuse(result.status, result.error);
        } catch { refuse(403, 'not allowed to remove that message'); }
        return;
      }
      if (!MEMBERSHIP_ACTIONS.has(action) || typeof data.channel !== 'string' || !data.channel.startsWith(SOCIAL_CHANNEL_PREFIX)) {
        return handle(clientId, action, data);
      }
      const message = 'A channel\'s members change through its Members pane (the portal\'s channel routes), not this frame';
      context.router.sendToClient(clientId, { type: 'error', service: 'chat', action, channel: data.channel,
        code: 'SOCIAL_CHANNEL_MEMBERS_BY_ROUTE', error: { code: 'SOCIAL_CHANNEL_MEMBERS_BY_ROUTE', message }, status: 409 });
    };
    return service;
  } });
}
