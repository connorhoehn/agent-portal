import test from 'node:test';
import assert from 'node:assert/strict';
import { agentDisplayName } from '../agentDisplayName.ts';

test('agent ids read as names (W-13, WB-17)', () => {
  assert.equal(agentDisplayName('orgiq-search'), 'Search');
  assert.equal(agentDisplayName('orgiq_graph_builder'), 'Graph builder');
  assert.equal(agentDisplayName('orgiq-ingestion'), 'Ingestion');
  assert.equal(agentDisplayName('Supervisor'), 'Supervisor');
  assert.equal(agentDisplayName(null), 'Unknown agent');
});
