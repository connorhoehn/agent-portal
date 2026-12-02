import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentTurnState } from '../agentTurnState.ts';

const base = { streaming: false, pending: false, stopped: false, error: null, asked: true, answered: false, restored: false, actionStatus: null };

// Agent answer (2026-12-02): while a question is first offered to the record actions, the run has
// not opened yet. The pane said "No result received" in that gap, and a reload then lost the answer.
test('a turn that has begun but not yet streamed is running, not "No result"', () => {
  const state = agentTurnState({ ...base, pending: true });
  assert.equal(state.status, 'Running');
  assert.equal(state.noAnswer, null);
});

test('a turn that ended without an answer or an error says so in plain words', () => {
  const state = agentTurnState(base);
  assert.equal(state.status, 'No result');
  assert.match(state.noAnswer ?? '', /No answer came back/);
});

test('an error, a stop, an answer or an action card is never reported as no answer', () => {
  assert.equal(agentTurnState({ ...base, error: 'The agent finished without writing an answer.' }).status, 'Failed');
  assert.equal(agentTurnState({ ...base, error: 'x' }).noAnswer, null);
  assert.equal(agentTurnState({ ...base, stopped: true }).noAnswer, null);
  assert.equal(agentTurnState({ ...base, answered: true }).status, 'Complete');
  assert.equal(agentTurnState({ ...base, actionStatus: 'Waiting for Apply' }).status, 'Waiting for Apply');
  assert.equal(agentTurnState({ ...base, actionStatus: 'Waiting for Apply' }).noAnswer, null);
  assert.equal(agentTurnState({ ...base, asked: false, restored: true }).status, 'Earlier conversation');
  assert.equal(agentTurnState({ ...base, asked: false }).status, 'Ready');
  assert.equal(agentTurnState({ ...base, streaming: true, stopped: true }).status, 'Stopping');
});
