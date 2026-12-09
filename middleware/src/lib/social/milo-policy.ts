// Milo's policy for a Social call (docs/milo-rebuild/REBUILD-PLAN.md section 2 and phase 2B): a channel's call, a direct message's
// call, or a room. Registered for the lobby families `social:ch`, `social:dm` and `social:room`, so a second tenant runs on the turn
// contract by its own registration and not by the default.
//
// Everything is Work's (policy.ts DEFAULT_POLICY: invites, readers, payer, the in-call notice, retention) except the meeting page (Social's own) and the turn: the tools
// are the Social voice catalogue (`meetingTools('social', role)`, which has no decision recording), the roles are the person's grants
// in the call's tenant, and Decide is told it is a social call, where most talk is not for Milo.
import { DEFAULT_POLICY, registerMeetingAssistantPolicy, type MeetingAssistantPolicy, type PolicyCall } from '../meeting-assistant/policy.js';
import { catalogueTurnPolicy } from '../meeting-assistant/work-turn.js';

/** The lobby families a Social call can have. */
export const SOCIAL_FAMILIES = ['social:ch', 'social:dm', 'social:room'] as const;

/** Decide's words for anyone in a Social call (under the 600 characters the turn sends). */
export const SOCIAL_TURN_INSTRUCTIONS = 'This is a social call between colleagues: most of what is said is for each other, not for you, and is stay_silent. When someone asks you for something a listed tool does (finding a conversation, a person, a message, their activity), use it, as them. A tool that changes something is offered to them to confirm first, so never say it is done. Otherwise answer in at most two short, friendly sentences.';

/** Social's own meeting page (`/social/meetings/:callId`): a Social person may hold no Work grant, so the bell never sends them to `/iq`. */
export const socialMeetingPath = (call: PolicyCall): string => `/social/meetings/${encodeURIComponent(call.callId)}`;

export const SOCIAL_MILO_POLICY: MeetingAssistantPolicy = Object.freeze<MeetingAssistantPolicy>({
  ...DEFAULT_POLICY,
  id: 'social',
  ...catalogueTurnPolicy({ catalogueTenant: () => 'social', instructions: SOCIAL_TURN_INSTRUCTIONS }),
  meetingPath: socialMeetingPath,
});

let unregister: (() => void) | null = null;

/** Register the Social policy for its three families, once (idempotent). */
export function registerSocialMiloPolicy(): void {
  if (unregister) return;
  const offs = SOCIAL_FAMILIES.map((family) => registerMeetingAssistantPolicy(family, SOCIAL_MILO_POLICY));
  unregister = () => { for (const off of offs) off(); };
}

/** Tests: take the registration back. */
export function unregisterSocialMiloPolicy(): void { unregister?.(); unregister = null; }
