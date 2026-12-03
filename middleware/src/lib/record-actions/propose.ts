// Ledger CO-2 (audit AG-1, AG-3): answer a request in the initiative's Agent
// pane with a proposal, or say it is a question.
//
// - Not an instruction: `{ kind: 'question' }`, free; the pane runs its usual answer.
// - An instruction: the drafter agent is sent the request, the initiative's
//   records (ids, titles, types) and the registry's catalogue, and answers with a
//   tool call's worth of JSON `{ reply, operations: [{ action, args }] }`. Under
//   the local mock (no model) or when the model is unavailable, the
//   deterministic mapper (mapper.ts) answers instead. Either list then goes
//   through checkOperations (anything invented is dropped) and mayApply (what
//   this person cannot do is said plainly), and nothing is written.
// - An instruction nothing maps to: `{ kind: 'advise' }` with one line saying the
//   composer can only advise on that here; the pane still answers it.
//
// Money: a proposal drafted with a model call is held and booked like an agent
// answer (lib/agent-invoke-spend.ts); its ledger row is keyed by `chargeRunId`,
// which the card reads through GET /api/agents/runs/:runId/charge. The mapper
// and Apply cost nothing.

import { randomUUID } from 'node:crypto';
import type { Session } from '../session.js';
import { actionCatalogue, MAX_RECORD_OPERATIONS } from './registry.js';
import { checkOperations, mayApply, type CheckedOperation, type DroppedOperation } from './check.js';
import { looksLikeInstruction, mapRequest, type MapperRecords, type ProposedOperation } from './mapper.js';

export const MAX_REQUEST_CHARS = 2000;
export const PROPOSE_AGENT_ID = 'orgiq-assessment-drafter';
export const PROPOSE_MODE = 'operate-initiative-records';

export type ProposalAnswer =
  | { kind: 'question' }
  | { kind: 'advise'; note: string }
  | {
    kind: 'proposal';
    reply: string;
    operations: CheckedOperation[];
    dropped: DroppedOperation[];
    /** `typed`: the caller sent the operations itself (the voice), so no model or mapper drafted them. */
    engine: 'agent' | 'offline' | 'fallback' | 'typed';
    chargeRunId: string | null;
    reason?: string;
  };

export const ADVISE_NOTE = 'I can only advise on that here. From this pane I can change a work item\'s status, priority, title, description, labels or assignee, add a story under an epic, raise, decide or reopen a decision, and rename, close or reopen the initiative.';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readAnswer(text: string): { reply: string; operations: ProposedOperation[] } | null {
  try {
    const raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as unknown;
    if (!isObj(raw)) return null;
    const reply = typeof raw['reply'] === 'string' ? raw['reply'].trim().slice(0, 600) : '';
    const operations = Array.isArray(raw['operations'])
      ? raw['operations'].filter(isObj).map((o) => ({ action: String(o['action'] ?? ''), args: isObj(o['args']) ? o['args'] : {} })) : [];
    return { reply, operations };
  } catch { return null; }
}

/** The model's list, held and booked like an agent answer; the mapper when there is no model. */
async function draft(instruction: string, records: MapperRecords, session: Session):
  Promise<{ reply: string; operations: ProposedOperation[]; engine: 'agent' | 'offline' | 'fallback'; chargeRunId: string | null; reason?: string }> {
  const offline = (engine: 'offline' | 'fallback', reason?: string) => ({ ...mapRequest(instruction, records), engine, chargeRunId: null, ...(reason ? { reason } : {}) });
  const { config } = await import('../../config.js');
  if (config.mock.agentcore || process.env['DEV_OFFLINE'] === 'true') return offline('offline');
  const { holdAgentInvoke, recordAgentInvoke, releaseAgentInvokeHold, usageFromEvent } = await import('../agent-invoke-spend.js');
  const sourceId = `record-actions-${randomUUID()}`;
  let held: Awaited<ReturnType<typeof holdAgentInvoke>>;
  try {
    held = await holdAgentInvoke({ actorId: session.sub, initiativeId: records.initiative.id, sourceId });
  } catch (e) {
    return offline('fallback', `spend refused: the spend check failed (${e instanceof Error ? e.message : 'unknown error'})`);
  }
  if (held.kind !== 'held') return offline('fallback', `spend refused: ${held.reason}`);
  try {
    const { agentcore } = await import('../../providers/index.js');
    let res: Awaited<ReturnType<typeof agentcore.invokeAgent>>;
    try {
      res = await agentcore.invokeAgent(PROPOSE_AGENT_ID, {
        message: `Execute command ${PROPOSE_MODE}`,
        structuredInput: {
          mode: PROPOSE_MODE, instruction, maxOperations: MAX_RECORD_OPERATIONS,
          initiative: records.initiative, workItems: records.items, decisions: records.decisions, people: records.people, actions: actionCatalogue(),
          answer: '{ "reply": string, "operations": [{ "action": one of actions[].name, "args": per that action\'s schema }] }',
          auth: { tenant: 'orgiq', sub: session.sub },
        },
        timeoutMs: 60_000,
      });
    } catch (e) {
      await releaseAgentInvokeHold(held.holdId).catch(() => undefined);
      throw e;
    }
    await recordAgentInvoke({ sourceId, actorId: session.sub, initiativeId: records.initiative.id, feature: 'actions:orgiq:propose', usage: usageFromEvent(res.raw) });
    const answer = !(res.raw && typeof res.raw === 'object' && 'error' in res.raw) ? readAnswer(res.text) : null;
    if (!answer) return { ...offline('fallback'), chargeRunId: sourceId };
    return { reply: answer.reply, operations: answer.operations, engine: 'agent', chargeRunId: sourceId };
  } catch {
    return offline('fallback');
  }
}

async function recordsOf(initiativeId: string): Promise<MapperRecords | null> {
  const project = await (await import('../../providers/projects.js')).getProject(initiativeId);
  if (!project) return null;
  const workItems = await import('../../providers/work-items.js');
  const items = await workItems.getProjectWorkItems(initiativeId);
  // W-16: the decisions a brief can take as context, and the people one of whom can be made lead.
  const decisions = await workItems.getProjectDecisions(initiativeId).catch(() => []);
  return {
    initiative: { id: initiativeId, name: project.name }, items: items.map((i) => ({ id: i.id, title: i.title, type: i.type, priority: i.priority })),
    decisions: decisions.map((d) => ({ id: d.id, topic: d.topic })), people: project.contributors.map((c) => ({ personId: c.personId, name: c.name })),
  };
}

/** Answer one request. Nothing is written. */
export async function proposeRecordActions(session: Session, initiativeId: string, instruction: string): Promise<ProposalAnswer | null> {
  if (!looksLikeInstruction(instruction)) return { kind: 'question' };
  const records = await recordsOf(initiativeId);
  if (!records) return null;
  const drafted = await draft(instruction, records, session);
  if (!drafted.operations.length) return { kind: 'advise', note: ADVISE_NOTE };
  const checked = await checkOperations(drafted.operations, initiativeId);
  for (const op of checked.operations) {
    const refusal = await mayApply(session, op, initiativeId);
    if (refusal) op.refusal = refusal;
  }
  if (!checked.operations.length) return { kind: 'advise', note: ADVISE_NOTE };
  return {
    kind: 'proposal', reply: drafted.reply || 'Here is the change.', operations: checked.operations, dropped: checked.dropped,
    engine: drafted.engine, chargeRunId: drafted.chargeRunId, ...(drafted.reason ? { reason: drafted.reason } : {}),
  };
}

/**
 * Check operations the caller already holds (the voice's typed request, AG-8): the same check, the same
 * per-person refusals and the same missing-reason ask as a drafted proposal. Nothing is written.
 */
export async function proposeTypedOperations(session: Session, initiativeId: string, operations: unknown[]): Promise<ProposalAnswer | null> {
  if (!(await recordsOf(initiativeId))) return null;
  const checked = await checkOperations(operations, initiativeId);
  for (const op of checked.operations) {
    const refusal = await mayApply(session, op, initiativeId);
    if (refusal) op.refusal = refusal;
  }
  if (!checked.operations.length) return { kind: 'advise', note: ADVISE_NOTE };
  return { kind: 'proposal', reply: 'Here is the change.', operations: checked.operations, dropped: checked.dropped, engine: 'typed', chargeRunId: null };
}
