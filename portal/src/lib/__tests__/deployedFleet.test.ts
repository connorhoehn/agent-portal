import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deployedFleet, readsPromptLibrary, runtimeName } from '../deployedFleet.ts';
import { isDemoData, DEMO_DATA_LABEL } from '../demoData.ts';

// The mock's fleet: ids carry the runtime name, names are display names.
const FLEET = [
  { id: 'orgiq-supervisor', name: 'Supervisor', status: 'healthy' },
  { id: 'orgiq-search', name: 'Search', status: 'healthy' },
  { id: 'orgiq-assessment-scorer', name: 'Assessment Scorer', status: 'degraded' },
  { id: 'orgiq-devbox', name: 'Devbox', status: 'healthy' },
];

test('one count of what is deployed, whatever page asks (ledger W-11, WB-7)', () => {
  assert.deepEqual(deployedFleet(FLEET), { deployed: 4, healthy: 3, notHealthy: 1 });
  assert.deepEqual(deployedFleet([]), { deployed: 0, healthy: 0, notHealthy: 0 });
});

test('the runtime name comes from the id when the name is a display name', () => {
  assert.equal(runtimeName(FLEET[0]!), 'orgiq_supervisor');
  assert.equal(runtimeName({ id: 'arn-x', name: 'orgiq_graph_builder', status: 'healthy' }), 'orgiq_graph_builder');
});

test('the prompt library counts every prompt-driven agent on the mock, not zero', () => {
  const reading = FLEET.filter(readsPromptLibrary).map(runtimeName);
  assert.deepEqual(reading, ['orgiq_supervisor', 'orgiq_search', 'orgiq_assessment_scorer']);
});

test('a server on fixtures is demo data; a live one is not', () => {
  assert.equal(isDemoData({ mocks: { aurora: true, agentcore: false } }), true);
  assert.equal(isDemoData({ mocks: { agentcore: true } }), true);
  assert.equal(isDemoData({ mocks: { aurora: false, agentcore: false, cloudwatch: false } }), false);
  assert.equal(isDemoData(null), false);
  assert.equal(DEMO_DATA_LABEL, 'Demo data');
});
