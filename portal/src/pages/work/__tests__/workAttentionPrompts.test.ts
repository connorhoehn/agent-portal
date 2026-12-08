import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_NOT_WAITING, ANSWER_ROLE_REASON, attentionCount, attentionPrompts, attentionSplit, consultAnswerReason, proposalChange } from '../workAttentionPrompts.ts';
import type { Job, LabConsult, Proposal } from '../workShared';

const now = '2026-10-14T09:00:00Z';
const consult: LabConsult = { id: 'c1', question: 'Keep the legacy cookie?', context: 'Two clients read it.', repo: 'orgiq-auth-service', boxId: 'box-1', sessionId: null, status: 'pending', answer: null, answeredBy: null, createdAt: now };
const job = (status: string): Job => ({ id: `j-${status}`, kind: 'devbox:task', title: 'Rotate keys', status, priority: 1, boxId: null, attempts: 1, maxAttempts: 3, result: { summary: 'Done.', costUsd: 0.42 }, error: null, createdAt: now, finishedAt: now, botId: null, botName: null, botTrigger: null });
const proposal: Proposal = { id: 'p1', source: 'adr.md', kind: 'add_person_skill', targetId: 'p-014', payload: {}, rationale: 'Named in the ADR.', confidence: 0.86, evidence: { quote: 'Index design by Nora' }, status: 'pending', applyError: null, createdAt: now };
const calls: string[] = [];
const handlers = {
  answerConsult: async (id: string, a: string) => { calls.push(`consult ${id} ${a}`); },
  reviewJob: async (j: Job, d: string) => { calls.push(`review ${j.id} ${d}`); },
  decideProposal: async (p: Proposal, d: string) => { if (d === 'reject') throw new Error('graph locked'); calls.push(`proposal ${p.id} ${d}`); },
};
const build = (canReview: boolean, canAnswerConsults = canReview) => attentionPrompts({ consults: [consult], jobs: [job('awaiting_review'), job('completed')], proposals: [proposal], canAnswerConsults, canReview, money: (n) => `$${n}`, label: (k) => k }, handlers);

test('one prompt per item that waits on a person, questions first', () => {
  const prompts = build(true);
  assert.deepEqual(prompts.map((p) => p.id), ['consult:c1', 'review:j-awaiting_review', 'proposal:p1']);
  assert.equal(attentionCount([consult], [job('awaiting_review'), job('completed')], [proposal], { answerConsults: true, review: true }), 3);
  // Ledger W-6: what the reader can only read is listed apart, never in the badge.
  assert.deepEqual(attentionSplit([consult], [job('awaiting_review')], [proposal], { answerConsults: true, review: false }), { act: 1, watch: 2 });
  assert.equal(attentionCount([], [job('awaiting_review')], [proposal], { answerConsults: true, review: false }), 0);
  assert.equal(prompts[0]!.kind, 'text');
  assert.deepEqual(prompts[1]!.options?.map((o) => o.id), ['accept', 'reject']);
});

test('answers call the page handlers; a failed write stays on the card', async () => {
  const [q, r, p] = build(true);
  assert.equal(await q!.onAnswer({ kind: 'text', text: 'Yes, one release' }), undefined);
  assert.equal(await r!.onAnswer({ kind: 'choice', optionId: 'accept' }), undefined);
  assert.deepEqual(await p!.onAnswer({ kind: 'choice', optionId: 'reject' }), { error: 'graph locked' });
  assert.deepEqual(calls, ['consult c1 Yes, one release', 'review j-awaiting_review accept']);
});

test('a reader without the capability sees reviews read-only and the question drawn with why it cannot be answered', () => {
  const [question, ...rest] = build(false);
  assert.equal(question!.readOnlyReason, undefined);
  assert.equal(question!.disabledReason, ANSWER_ROLE_REASON);
  assert.ok(rest.every((p) => typeof p.readOnlyReason === 'string' && p.readOnlyReason.length > 0));
  assert.ok(build(true).every((p) => p.readOnlyReason === undefined && p.disabledReason === undefined));
});

test('consultAnswerReason: a waiting question this role may answer has no reason; empty text is never one', () => {
  assert.equal(consultAnswerReason({ status: 'pending' }, true), null);
  assert.equal(consultAnswerReason({ status: 'pending' }, false), ANSWER_ROLE_REASON);
  assert.equal(consultAnswerReason({ status: 'answered' }, true), ANSWER_NOT_WAITING.answered);
  assert.equal(consultAnswerReason({ status: 'expired' }, false), ANSWER_NOT_WAITING.expired);
  assert.equal(consultAnswerReason({ status: 'withdrawn' }, true), ANSWER_NOT_WAITING.withdrawn);
});

// These capabilities intentionally differ for program owners and org leaders.
test('dispatch-only people can answer questions without receiving queue review controls', () => {
  const [question, review, proposal] = build(false, true);
  assert.equal(question!.readOnlyReason, undefined);
  assert.equal(question!.disabledReason, undefined);
  assert.ok(review!.readOnlyReason);
  assert.ok(proposal!.readOnlyReason);
});
test('devbox-only capability cannot enable consult answers', () => {
  const [question, review, proposal] = build(true, false);
  assert.equal(question!.disabledReason, ANSWER_ROLE_REASON);
  assert.equal(review!.readOnlyReason, undefined);
  assert.equal(proposal!.readOnlyReason, undefined);
});

test('a proposed graph change reads by the names it carries, never by record id (AG-32)', () => {
  assert.equal(proposalChange({ kind: 'add_person_skill', payload: { personId: 'u-1', personName: 'Simone Diaz', skillId: 's-9', skillName: 'Terraform' } }), 'Simone Diaz → Terraform');
  assert.equal(proposalChange({ kind: 'link_document_mention', payload: { documentId: 'adr-d-vectordb', documentTitle: 'Vector store choice', entityName: 'Inference Platform' } }), 'Vector store choice → Inference Platform');
  assert.equal(proposalChange({ kind: 'add_collaboration', payload: { personAId: 'u-1', personBId: 'u-2' } }), null);
  assert.equal(proposalChange({ kind: 'something_new', payload: { id: 'p-004' } }), null);
});
