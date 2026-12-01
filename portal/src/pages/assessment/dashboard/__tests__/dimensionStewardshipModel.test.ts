// AT-4: what a dimension's N/A request and its evidence let each person do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentException, decisionAccess, exceptionSentence, mayCorrect, mayRequest, mayWithdraw, railNaMark, withdrawnSentence,
} from '../dimensionStewardshipModel.ts';
import type { TeamEvidenceItem, TeamException } from '../../types.ts';

const asked: TeamException = {
  dimension_id: '7', status: 'requested', source: 'manual', reason: 'The team ships a library.', approved_by: '', approved_at: '',
  requested_by: 'u-farah', requested_by_name: 'Farah Osei', requested_at: '2026-12-01T10:00:00Z',
};
const lead = { sub: 'u-jonas', canScore: true, canDecide: true };
const self = { sub: 'u-farah', canScore: true, canDecide: true };
const assessor = { sub: 'u-asha', canScore: true, canDecide: false };

test('a pending request names who asked and why; a denial names who decided and why', () => {
  assert.match(exceptionSentence(asked)!, /N\/A requested by Farah Osei.*library.*Waiting for a lead/);
  const denied = { ...asked, status: 'denied' as const, approved_by: 'u-jonas', approved_by_name: 'Jonas Lindqvist', approved_at: '2026-12-01T11:00:00Z', decision_reason: 'They run a service.' };
  assert.match(exceptionSentence(denied)!, /N\/A denied by Jonas Lindqvist.*stays in scope.*Asked by Farah Osei.*Reason: They run a service\./);
  assert.equal(exceptionSentence(null), null);
});

test('the lead who asked cannot decide, another lead can, an assessor never', () => {
  assert.equal(decisionAccess(asked, lead).kind, 'decide');
  assert.equal(decisionAccess(asked, self).kind, 'own-request');
  assert.equal(decisionAccess(asked, assessor).kind, 'not-a-lead');
});

test('N/A may be asked when none is pending or approved', () => {
  assert.equal(mayRequest(null, assessor), true);
  assert.equal(mayRequest(asked, assessor), false);
  assert.equal(mayRequest({ ...asked, status: 'denied' }, assessor), true);
  assert.equal(mayRequest(null, { ...assessor, canScore: false }), false);
});

test('the pending request wins over an older decision', () => {
  const old = { ...asked, status: 'denied' as const };
  assert.equal(currentException([old, asked], '7')?.status, 'requested');
});

const note: TeamEvidenceItem = {
  evidence_id: 'EV-1', dimension_id: '7', source_type: 'document', excerpt: 'We deploy weekly', supports_level: null,
  captured_at: '2026-12-01T10:00:00Z', source_ref: 'PROV-1', scored: false, status: 'PENDING', captured_by: 'Asha Nair', captured_by_sub: 'u-asha',
};

test('only the author corrects, and only while undecided; the author or a lead withdraws', () => {
  assert.equal(mayCorrect(note, assessor, false), true);
  assert.equal(mayCorrect(note, assessor, true), false);
  assert.equal(mayCorrect(note, lead, false), false);
  assert.equal(mayWithdraw(note, assessor), true);
  assert.equal(mayWithdraw(note, lead), true);
  assert.equal(mayWithdraw(note, { sub: 'u-omar', canScore: true, canDecide: false }), false);
  const gone = { ...note, withdrawn_at: '2026-12-01T12:00:00Z', withdrawn_by: 'Jonas Lindqvist', withdrawn_reason: 'Wrong team.' };
  assert.equal(mayWithdraw(gone, lead), false);
  assert.match(withdrawnSentence(gone)!, /Withdrawn by Jonas Lindqvist.*Wrong team\..*no longer counts/);
});

test('AT-9: the dimension list marks a pending or denied N/A request, and nothing once approved', () => {
  assert.equal(railNaMark([asked], '7')?.label, 'N/A asked');
  assert.equal(railNaMark([{ ...asked, status: 'denied' }], '7')?.label, 'N/A denied');
  assert.equal(railNaMark([{ ...asked, status: 'denied' }], '7')?.tone, 'warning');
  assert.equal(railNaMark([{ ...asked, status: 'approved' }], '7'), null);
  assert.equal(railNaMark([asked], '8'), null);
});
