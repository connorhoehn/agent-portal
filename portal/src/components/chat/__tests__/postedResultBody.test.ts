import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postedResultKind } from '../postedResult.ts';

test('a posted command result is recognised by its metadata, an ordinary message is not', () => {
  assert.equal(postedResultKind({ summaryOf: { runId: 'osm-1' } }), 'summary');
  assert.equal(postedResultKind({ artifactOf: { command: 'diagram', nodes: [] } }), 'diagram');
  assert.equal(postedResultKind({ artifactOf: { command: 'doc' } }), 'doc');
  assert.equal(postedResultKind({ agentCreated: { runId: 'oag-1', links: [] } }), 'created');
  assert.equal(postedResultKind({ kind: 'agent-run' }), null);
  assert.equal(postedResultKind(undefined), null);
});
