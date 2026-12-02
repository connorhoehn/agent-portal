// A Social channel's members change through the portal's routes only (ledger
// S-2, audit CM-24): `POST /api/social/channels/:slug/members`, `DELETE
// .../members/:userId`, `POST .../owner` and `.../leave` (routes/social.ts).
// Those routes keep the channel's last owner from leaving or being removed while
// others remain, record each change in the channel, and archive a channel whose
// last member left. The chat library's own `addMembers` and `removeMember`
// frames do none of that (an owner may remove themselves; anyone may leave), so
// on `social:ch:` channels the gateway refuses them with a pointer to the route.
// Every other channel keeps the library's behaviour.

import { defineFeature, type RealtimeFeature } from '@connorhoehn/realtime-modules/server';

const SOCIAL_CHANNEL_PREFIX = 'social:ch:';
const MEMBERSHIP_ACTIONS = new Set(['addMembers', 'removeMember']);

export function withSocialChannelMembership(feature: RealtimeFeature): RealtimeFeature {
  return defineFeature({ ...feature, create(context) {
    const service = feature.create(context);
    const handle = service.handleAction.bind(service);
    service.handleAction = async (clientId, action, data) => {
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
