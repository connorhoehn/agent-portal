// Run with:  cd portal && node --test 'src/pages/pipelines/__tests__/*.test.ts'
//
// The labels the Definitions, Runbooks, Approvals and Sources pages share
// (lib/pipelineDefinitions.ts): the default approver is named as a default,
// the client's decide check mirrors the server's, rule 1 reads in words, and
// each Sources page lists exactly one definition kind.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  approvalDecision, approverSummary, canDecide, canDryRun, canPromote, canRerun, definitionHref, promotionVerdict, RESTARTED_WHERE, WRITTEN_WHERE, rungLabel, triggerSummary,
  SOURCE_KINDS, DEFINITION_KIND_OPTIONS, approvalSourceLabel, brakesNote, dryRunQueuedNote, matchesDefinition,
} from '../../../lib/pipelineDefinitions.ts';

test('an approver nobody named reads as the default', () => {
  assert.equal(approverSummary(['operator'], true), 'Operator (default)');
  assert.equal(approverSummary(['pipeline-admin'], false), 'Pipeline admin');
  assert.equal(approverSummary(['operator', 'pipeline-admin'], false), 'Operator or Pipeline admin');
});

test('the client decide check mirrors the server: admins decide anything, authors nothing', () => {
  assert.equal(canDecide('operator', ['operator']), true);
  assert.equal(canDecide('operator', ['pipeline-admin']), false);
  assert.equal(canDecide('pipeline-admin', ['operator']), true);
  assert.equal(canDecide('admin', ['operator']), true);
  assert.equal(canDecide('author', ['operator']), false);
  assert.equal(canDecide(null, ['operator']), false);
});

test('rule 1 in words: a completed run allows, anything else names why not', () => {
  assert.deepEqual(promotionVerdict({ proposedKind: 'skill', candidateStatus: 'candidate', promotionToSkill: { ok: true, runId: 'job:1' } }).tone, 'success');
  const refused = promotionVerdict({ proposedKind: 'skill', candidateStatus: 'candidate', promotionToSkill: { ok: false, reason: 'a skill needs a completed dry-run' } });
  assert.equal(refused.tone, 'warning');
  assert.match(refused.detail, /completed dry-run/);
  assert.equal(promotionVerdict({ proposedKind: 'skill', candidateStatus: 'promoted', promotionToSkill: { ok: false, reason: 'x' } }).label, 'Already a skill');
  assert.equal(rungLabel({ proposedKind: 'skill', candidateStatus: 'approved' }), 'Proposed workflow · approved');
  assert.equal(rungLabel({ proposedKind: 'runbook', candidateStatus: 'candidate' }), 'Workflow');
});

test('only an enabled runbook offers a dry-run', () => {
  assert.equal(canDryRun({ kind: 'runbook', enabled: true }), true);
  assert.equal(canDryRun({ kind: 'runbook', enabled: false }), false);
  assert.equal(canDryRun({ kind: 'bot', enabled: true }), false);
});

test('each Sources page lists one definition kind, all four kinds are filterable', () => {
  assert.deepEqual(Object.values(SOURCE_KINDS).sort(), ['agent', 'assessment-command', 'bot']);
  assert.deepEqual(DEFINITION_KIND_OPTIONS.map((o) => o.value), ['', 'runbook', 'bot', 'assessment-command', 'agent']);
});

test('triggers, links and sources read as words', () => {
  assert.equal(triggerSummary([{ type: 'schedule', detail: 'cron 0 3 * * *' }, { type: 'manual', detail: 'by hand' }]), 'Schedule · Manual');
  assert.equal(triggerSummary([]), 'none');
  assert.equal(definitionHref('runbook:promo-a'), '/pipelines/definitions/runbook%3Apromo-a');
  assert.equal(approvalSourceLabel('lab_consults'), 'Agent question');
  assert.equal(brakesNote([]), '');
  // Sentences, joined; no "Brakes:" label and no job id (PL-3, PA-11).
  assert.equal(brakesNote(['No per-run budget was asked for', 'No spending envelope is held']), 'No per-run budget was asked for. No spending envelope is held.');
  assert.equal(dryRunQueuedNote('Backfill a month of events', ['No per-run budget was asked for']), 'Backfill a month of events. No per-run budget was asked for.');
});

test('the catalog search reads title, id, owner and description', () => {
  const d = { title: 'nightly-dependency-audit', id: 'bot:abc', owner: 'u-nora', description: 'Audit dependencies' };
  assert.equal(matchesDefinition(d, ''), true);
  assert.equal(matchesDefinition(d, 'NIGHTLY'), true);
  assert.equal(matchesDefinition(d, 'bot:abc'), true);
  assert.equal(matchesDefinition(d, 'u-nora'), true);
  assert.equal(matchesDefinition(d, 'audit dep'), true);
  assert.equal(matchesDefinition(d, 'zzzz'), false);
});

test('PL-1: a question that names its decider shows who it waits on to anyone else, and the controls to the decider', () => {
  const q = { requiredRoles: ['operator'], waitingOn: { personId: 'p-005', name: 'Sienna Garcia' } };
  assert.deepEqual(approvalDecision({ ...q, mayDecide: false }, 'operator', true), { mayDecide: false, waitingOn: 'Waiting on Sienna Garcia' });
  assert.deepEqual(approvalDecision({ ...q, mayDecide: true }, 'operator', true), { mayDecide: true, waitingOn: null });
  // A step that names nobody is decided by role, as before.
  assert.deepEqual(approvalDecision({ requiredRoles: ['operator'], waitingOn: null }, 'operator', true), { mayDecide: true, waitingOn: null });
  assert.deepEqual(approvalDecision({ requiredRoles: ['pipeline-admin'], waitingOn: null, mayDecide: false }, 'operator', true), { mayDecide: false, waitingOn: null });
  assert.equal(approvalDecision({ requiredRoles: ['operator'], waitingOn: null }, 'author', false).mayDecide, false);
});

test('PL-2: re-run is offered on a failed or cancelled dry-run only; every kind says where it is written and restarted', () => {
  assert.equal(canRerun({ status: 'failed', context: { kind: 'runbook' } }), true);
  assert.equal(canRerun({ status: 'cancelled', context: { kind: 'runbook' } }), true);
  assert.equal(canRerun({ status: 'completed', context: { kind: 'runbook' } }), false);
  assert.equal(canRerun({ status: 'failed', context: { kind: 'bot' } }), false);
  // PL-2: a bot's run, an agent job and an assessment command re-run through their own start paths.
  assert.equal(canRerun({ status: 'failed', context: { kind: 'bot', table: 'bot_runs', botId: 'b-1' } }), true);
  assert.equal(canRerun({ status: 'cancelled', context: { kind: 'agent', table: 'agent_jobs' } }), true);
  assert.equal(canRerun({ status: 'failed', context: { kind: 'agent', table: 'invocation_traces' } }), false);
  assert.equal(canRerun({ status: 'cancelled', context: { kind: 'assessment-command', table: 'assessment_runs' } }), true);
  assert.equal(canRerun({ status: 'completed', context: { kind: 'assessment-command', table: 'assessment_runs' } }), false);
  for (const kind of ['bot', 'agent', 'assessment-command', 'runbook'] as const) {
    assert.ok(WRITTEN_WHERE[kind].length > 0);
    assert.ok(RESTARTED_WHERE[kind].length > 0);
  }
});

test('PL-2: promote is offered on a passed dry-run that is not yet a skill, and names who promoted it', () => {
  assert.equal(canPromote({ candidateStatus: 'candidate', promotionToSkill: { ok: true, runId: 'job:1' } }), true);
  assert.equal(canPromote({ candidateStatus: 'promoted', promotionToSkill: { ok: true, runId: 'job:1' } }), false);
  assert.equal(canPromote({ candidateStatus: 'candidate', promotionToSkill: { ok: false, reason: 'x' } }), false);
  const v = promotionVerdict({ proposedKind: 'skill', candidateStatus: 'promoted', promotedByName: 'Kofi Mensah', promotionToSkill: { ok: true, runId: 'job:1' } });
  assert.equal(v.label, 'Promoted to a skill');
  assert.match(v.detail, /Kofi Mensah/);
});
