import test from 'node:test';
import assert from 'node:assert/strict';
import { promptDisplayName } from '../promptDisplayName.ts';

test('a canary subject is named by its agent and version, not its ARN (W-13, WB-17)', () => {
  assert.equal(promptDisplayName('arn:aws:bedrock:us-east-1:000000000000:prompt/mock-supervisor-system-prompt:DRAFT'),
    'Supervisor · system prompt · draft');
  assert.equal(promptDisplayName('arn:aws:bedrock:us-east-1:000000000000:prompt/orgiq-graph-builder-system-prompt:3'),
    'Graph builder · system prompt · version 3');
});

test('an unreadable prompt id passes through and a missing one is named', () => {
  assert.equal(promptDisplayName('arn:aws:bedrock:us-east-1:000000000000:prompt/ABC123'), 'ABC123');
  assert.equal(promptDisplayName(''), 'Unknown prompt');
});
