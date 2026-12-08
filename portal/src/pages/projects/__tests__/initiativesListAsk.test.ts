// CO-9: a question asked on the Initiatives list is answered in the shell's
// right pane beside the list, never by moving the person to Search.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INITIATIVES_LIST_SUBJECT, routeListQuestion } from '../initiativesListAsk.ts';
import { initiativeAgentRequest, initiativeAgentBody, type InitiativeAgentRequest } from '../initiativeAgentRequest.ts';

const request = initiativeAgentRequest('Which initiatives are over budget?', { kind: 'initiatives', rows: [] })!;

test('a list question is a request about the program: no record attached, no context chip', () => {
  assert.ok(request);
  assert.equal(request.question, 'Which initiatives are over budget?');
  assert.deepEqual(request.records, []);
  assert.equal(request.contextLabel, null);
});

test('the list files its conversation under a subject the server keeps', () => {
  // middleware/src/lib/transcript-subject.ts: `<word>:<id>`, anything else is dropped.
  assert.match(INITIATIVES_LIST_SUBJECT, /^[a-z][a-z-]{0,31}:[A-Za-z0-9._:-]{1,128}$/);
  assert.equal(initiativeAgentBody(request.prompt, request, 's-1', INITIATIVES_LIST_SUBJECT).subject, INITIATIVES_LIST_SUBJECT);
});

test('the first question waits for the pane it opens; later ones go to the pane, which answers for the composer', () => {
  assert.deepEqual(routeListQuestion(request, null), { kind: 'queue', request });
  const seen: InitiativeAgentRequest[] = [];
  assert.deepEqual(routeListQuestion(request, { submit: (r) => { seen.push(r); return true; } }), { kind: 'submitted', accepted: true });
  assert.deepEqual(seen, [request]);
  const busy = 'An Agent run is already in progress. Wait for it to finish or stop it in the Agent pane.';
  assert.deepEqual(routeListQuestion(request, { submit: () => busy }), { kind: 'submitted', accepted: busy });
});
