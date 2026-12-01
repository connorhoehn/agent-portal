import assert from 'node:assert/strict';
import { it } from 'node:test';
import { overEnvelopeBody } from '../dispatchGates.ts';

it("the envelope caveat counts what the server counts: the person's spend on the initiative, box tasks and chats included (P-15)", () => {
  const body = overEnvelopeBody({ reason: 'envelope', allocatedUsd: 30, attributedSpentUsd: 2, remainingUsd: 28, attributionAvailable: true, sprintName: 'Sprint 42' });
  assert.match(body, /spend recorded as yours on this initiative, box tasks and chats included/);
  assert.doesNotMatch(body, /dispatched by you/);
});
