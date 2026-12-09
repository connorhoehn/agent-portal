// Work's calls on the turn contract (turn/types.ts `TurnPolicy`; docs/milo-rebuild/REBUILD-PLAN.md section 2, phase 2B). These members
// ride on the default policy (policy.ts `DEFAULT_POLICY`), so every call without a family policy of its own is heard and answered by
// the turn owner. A family that keeps Work's rules for a different catalogue (Social) builds its own with `catalogueTurnPolicy`.
//
//   roleOf         the person's first role in the call's tenant (their grants); null when they hold none there, so a guest from
//                  another tenant never reaches Decide.
//   toolsFor       the voice catalogue of the call's tenant for every role the person holds, less what a meeting never offers
//                  (MEETING_EXCLUDED_TOOLS). Each is a `catalogue` tool: the asker's own browser runs it (the meeting turn), and a
//                  tool that changes anything is a write, offered as a confirm card first.
//   answersFreely  yes: anyone may get a short answer of two sentences in the model's own words.
//   followUpMs     the usual window (10 s, HANDSFREE.followUpMs): after Milo answers someone, their next sentence reaches Decide without the name.
//   cannotHelp     NOT_PERMITTED_PUBLIC, the neutral line that puts nothing on the asker.
//   context        none: a Work call has no state Decide needs beyond the asker's own lines.
//   mayHold        every role.
//   logSpoken      the assistant store: the line is stored as one of the call's lines, spoken by Milo (no person), before it is posted
//                  or said, so the attendees read it with the transcript and the 30-day sweep removes it with the call.
//   holdTurn       the turn's money (spend.ts `turnSpend`): TURN_HOLD_USD held against the call's payer before Decide, released
//                  when the turn ends, its Decide tokens and speech characters booked by the meters; refused: nothing is decided and
//                  Milo pauses for budget.
//   holdSpeech     the same hold for a line said outside a turn; refused: chat only.
import { getUser } from '../../providers/identity.js';
import { ASSISTANT_NAME } from './chat-types.js';
import { MEETING_EXCLUDED_TOOLS, meetingTools, meetingWrites } from './instructions.js';
import type { PolicyCall } from './policy.js';
import { assistantStore } from './store-select.js';
import { HANDSFREE } from './turn/listening-types.js';
import type { MiloTool, SpokenLine, TurnPerson, TurnPolicy } from './turn/types.js';
import { MEETING_TOOLS } from './meeting-tools.js';

/** The neutral line for a request Milo cannot do from this call (the asker's role, or no tool for it). */
export const NOT_PERMITTED_PUBLIC = `${ASSISTANT_NAME} can't do that from this call.`;

/** Decide's words for anyone in a Work call (under the 600 characters the turn sends). */
export const WORK_TURN_INSTRUCTIONS = 'This is a work meeting. Noting a decision or action, the list so far, a late joiner\'s catch-up and past decisions are meeting_ tools. Use a listed tool when one does what the speaker asks: searches, records, summaries and changes all go through the tools, as the speaker. A tool that changes something is offered to the speaker to confirm first, so never say it is done. Otherwise answer in at most two short sentences. Talk between colleagues, thanks, and anything said about you is stay_silent.';

/** The person id Milo's own lines are stored under: none (no person spoke them), with Milo as the speaker's name. */
const MILO_PARTICIPANT = 'milo';

/** A person's roles in a tenant, from their grants; none when they cannot be read. */
export async function grantRolesOf(userId: string, tenant: string): Promise<string[]> {
  try { return (await getUser(userId))?.grants?.[tenant] ?? []; } catch { return []; }
}

export interface CatalogueTurnOptions {
  /** Whose catalogue the tools come from. Absent: the call's tenant. */
  catalogueTenant?: (call: PolicyCall) => string;
  /** Decide's words. Absent: WORK_TURN_INSTRUCTIONS. */
  instructions?: string;
  /** A person's roles. Absent: their grants in the call's tenant. */
  rolesOf?: (userId: string, tenant: string) => Promise<string[]>;
}

/** The voice catalogue, as the turn offers it, for a set of roles: one entry per tool, the union over roles. */
export function catalogueTools(tenant: string, roles: readonly string[]): MiloTool[] {
  const out = new Map<string, MiloTool>();
  for (const role of roles) {
    for (const t of meetingTools(tenant, role)) {
      if (MEETING_EXCLUDED_TOOLS.has(t.name) || out.has(t.name)) continue;
      out.set(t.name, { name: t.name, description: t.description, parameters: t.parameters, kind: 'catalogue', writes: meetingWrites(t) });
    }
  }
  return [...out.values()];
}

/** A turn contract whose tools are a voice catalogue run in the asker's browser: Work's, and (with its own catalogue) Social's. */
export function catalogueTurnPolicy(opts: CatalogueTurnOptions = {}): TurnPolicy {
  const rolesOf = opts.rolesOf ?? grantRolesOf;
  const catalogueOf = opts.catalogueTenant ?? ((call: PolicyCall) => call.tenant);
  const words = opts.instructions ?? WORK_TURN_INSTRUCTIONS;
  return {
    roleOf: async (call, userId) => (await rolesOf(userId, call.tenant).catch(() => []))[0] ?? null,
    // The roles are read again here: the role handed over is one of several, and the tools are the union of all of them.
    // The meeting's own tools (meeting-tools.ts) come first: anyone with a role in the call may use them.
    toolsFor: async (call, person: TurnPerson) => [...MEETING_TOOLS, ...catalogueTools(catalogueOf(call), await rolesOf(person.userId, call.tenant).catch(() => []))],
    answersFreely: () => true,
    followUpMs: HANDSFREE.followUpMs,
    instructions: () => words,
    cannotHelp: () => NOT_PERMITTED_PUBLIC,
    context: async () => '',
    mayHold: () => true,
    logSpoken: async (call, line: SpokenLine) => {
      const stored = await assistantStore().appendLine({
        callId: call.callId, userId: null, participantId: MILO_PARTICIPANT, speakerName: ASSISTANT_NAME, text: line.text, at: Date.now(),
        captionId: `said:${line.sentenceId}`,
      });
      if (!stored) throw new Error('the call is not listening: the line is not logged');
      return String(stored.seq);
    },
    // Imported when needed: spend.ts reads the payer from policy.ts, whose default policy spreads this one.
    holdSpeech: async (call, line: SpokenLine) => {
      const { turnSpend } = await import('./spend.js');
      const hold = await turnSpend().hold(call.callId, turnHoldKey(line.sentenceId));
      return 'release' in hold ? hold : null;
    },
    holdTurn: async (call, turn, opts) => {
      const { turnSpend } = await import('./spend.js');
      return turnSpend().hold(call.callId, turnHoldKey(turn.sentenceId), opts);
    },
  };
}

/** A turn hold's key: the sentence it answers, made safe for a source id, and a short random tail (a sentence can say two lines). */
export function turnHoldKey(sentenceId: string): string {
  return `${sentenceId.replace(/[^A-Za-z0-9._-]/g, '_')}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Work's turn contract: the call's own tenant catalogue. */
export const WORK_TURN_POLICY: TurnPolicy = catalogueTurnPolicy();
