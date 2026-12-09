// Ledger CO-2 (slice 2): a proposal card survives a reload.
//
// A proposal is kept with the conversation's transcript (providers/memory.ts,
// recordProposalEvent): one event when it is made, one more when it is applied
// or discarded. Reading folds them: a pending proposal comes back pending with
// its operations; an applied or discarded one comes back with what happened to
// each operation, by whom and when. Every read is the asker's own (the memory
// actor), so another person finds nothing, and a proposal already applied or
// discarded is refused a second Apply.

import { randomUUID } from 'node:crypto';
import type { AppliedOperation } from './check.js';
import type { ProposalAnswer } from './propose.js';

/** `refused`: Apply was tried and nothing could be written (a refusal, or a record changed since: stale). */
export type ProposalState = 'pending' | 'applied' | 'discarded' | 'refused';

export interface StoredProposal {
  proposalId: string;
  initiativeId: string;
  question: string;
  contextLabel: string | null;
  proposal: Extract<ProposalAnswer, { kind: 'proposal' }>;
  state: ProposalState;
  createdAt: string;
  results?: AppliedOperation[];
  by?: string;
  at?: string;
}

const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const validSessionId = (v: unknown): v is string => typeof v === 'string' && SESSION_ID.test(v);
const subjectOf = (initiativeId: string) => `initiative:${initiativeId}`;

export async function saveProposal(opts: {
  actorId: string; sessionId: string; initiativeId: string; question: string; contextLabel: string | null;
  proposal: Extract<ProposalAnswer, { kind: 'proposal' }>;
}): Promise<string> {
  const proposalId = `prop-${randomUUID()}`;
  const { recordProposalEvent } = await import('../../providers/memory.js');
  await recordProposalEvent({
    actorId: opts.actorId, sessionId: opts.sessionId, subject: subjectOf(opts.initiativeId), userText: opts.question, assistantText: opts.proposal.reply,
    data: { type: 'made', proposalId, initiativeId: opts.initiativeId, question: opts.question, contextLabel: opts.contextLabel, proposal: opts.proposal },
  });
  return proposalId;
}

export async function recordOutcome(opts: {
  actorId: string; sessionId: string; initiativeId: string; proposalId: string; state: 'applied' | 'discarded' | 'refused'; by: string; results?: AppliedOperation[];
}): Promise<void> {
  const { recordProposalEvent } = await import('../../providers/memory.js');
  await recordProposalEvent({
    actorId: opts.actorId, sessionId: opts.sessionId, subject: subjectOf(opts.initiativeId), userText: '', assistantText: '',
    data: { type: opts.state, proposalId: opts.proposalId, by: opts.by, at: new Date().toISOString(), ...(opts.results ? { results: opts.results } : {}) },
  });
}

/** The asker's proposals in one session about this initiative, oldest first, each in its latest state. */
export async function listProposals(actorId: string, sessionId: string, initiativeId: string): Promise<StoredProposal[]> {
  const { listProposalEvents } = await import('../../providers/memory.js');
  const byId = new Map<string, StoredProposal>();
  for (const { timestamp, data } of await listProposalEvents(sessionId, actorId)) {
    const id = String(data['proposalId'] ?? '');
    if (data['type'] === 'made') {
      if (data['initiativeId'] !== initiativeId) continue;
      byId.set(id, {
        proposalId: id, initiativeId, question: String(data['question'] ?? ''), contextLabel: typeof data['contextLabel'] === 'string' ? data['contextLabel'] : null,
        proposal: data['proposal'] as StoredProposal['proposal'], state: 'pending', createdAt: timestamp,
      });
      continue;
    }
    const made = byId.get(id);
    if (!made || made.state !== 'pending' || (data['type'] !== 'applied' && data['type'] !== 'discarded' && data['type'] !== 'refused')) continue;
    made.state = data['type'];
    made.by = String(data['by'] ?? '');
    made.at = String(data['at'] ?? timestamp);
    if (Array.isArray(data['results'])) made.results = data['results'] as AppliedOperation[];
  }
  return [...byId.values()];
}

export async function findProposal(actorId: string, sessionId: string, initiativeId: string, proposalId: string): Promise<StoredProposal | null> {
  return (await listProposals(actorId, sessionId, initiativeId)).find((p) => p.proposalId === proposalId) ?? null;
}

/** The person's name for "applied by". */
export async function personName(session: { sub: string; name?: string | null }): Promise<string> {
  const { getUser } = await import('../../providers/identity.js');
  const user = await getUser(session.sub).catch(() => null);
  return user?.displayName?.trim() || session.name?.trim() || 'Someone';
}
