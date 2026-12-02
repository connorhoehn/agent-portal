// Coverage (10 November), capability 7: knowledge. "Find the runbook for cutover" (search knowledge; a runbook hit is a
// runbook ref), "open the ADR about the dependency map" (the decision's record document, first in the rows), and a
// runbook's steps read count first, one at a time.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ResultMemory, runVoiceTool, type ToolContext } from '../tools.ts';
import { briefOutput } from '../contextWindow.ts';
import { fakeFetch, route, toolContext, type Route } from './voiceHarness.ts';

const RUNBOOK_HIT = { type: 'knowledge', id: 'rb-tenant-cutover', title: 'Cut one tenant over from SAML to Cognito', subtitle: 'Runbook · v1', href: '/iq/runbooks/rb-tenant-cutover', matchReason: 'Text match' };
const STEPS = [
  { do: 'Confirm sign-in works on the shim before you touch anything.', command: { lang: 'bash', text: 'curl -s "$ORIGIN/api/auth/config"' }, expect: '`false`.' },
  { do: 'Flip only this tenant\'s flag, never several tenants in one change.', expect: 'a new parameter Version.' },
  { do: 'Sign in as a test user of this tenant.' },
];

function ctxFor(over: Partial<ToolContext> & { extra?: Route[] } = {}) {
  const { extra, ...rest } = over;
  const { fetch, log } = fakeFetch([
    ...(extra ?? []),
    route('GET', '/api/search?q=dependency+map&type=decision', 200, { results: [{ type: 'decision', id: 'd-aurora', title: 'Service dependency map in Postgres, not a graph database' }], total: 1 }),
    route('GET', '/api/search', 200, { results: [RUNBOOK_HIT], total: 1 }),
    route('GET', '/api/graph/decisions/d-aurora', 200, { id: 'd-aurora', recordDocumentId: 'adr-d-aurora' }),
    route('GET', '/api/graph/documents/adr-d-aurora', 200, { id: 'adr-d-aurora', source: 'adr', title: 'ADR: Service dependency map in Postgres, not a graph database', href: '/iq/documents/adr-d-aurora' }),
    route('GET', '/api/runbooks/rb-tenant-cutover', 200, { runbook: { id: 'rb-tenant-cutover', title: 'Cut one tenant over from SAML to Cognito', health: { warning: 'Last run failed at step 2.' } }, current: { version: 1, doc: { title: 'Cut one tenant over from SAML to Cognito', steps: STEPS } } }),
  ]);
  const ctx = toolContext({ fetch, results: new ResultMemory(), ...rest });
  return { ctx, log };
}

test('search knowledge: a runbook hit is a runbook ref, so its steps are read by ref; open goes to its page', async () => {
  const { ctx } = ctxFor();
  const r = await runVoiceTool('search', { query: 'tenant cutover', type: 'knowledge' }, ctx);
  assert.equal(r.outcome, 'done');
  assert.equal((r.output['rows'] as Array<Record<string, unknown>>)[0]!['ref'], 'runbook:rb-tenant-cutover');
  const open = await runVoiceTool('open', { ref: 'runbook:rb-tenant-cutover' }, ctx);
  assert.equal(open.outcome, 'done');
  assert.deepEqual(ctx.navigations.at(-1), '/iq/runbooks/rb-tenant-cutover');
});

test('search knowledge "the ADR about the dependency map": the decision\'s record document first, opened by its ref', async () => {
  const { ctx, log } = ctxFor();
  const r = await runVoiceTool('search', { query: 'the ADR about the dependency map', type: 'knowledge' }, ctx);
  assert.ok(log.some((l) => l.url === '/api/graph/documents/adr-d-aurora'));
  const first = (r.output['rows'] as Array<Record<string, unknown>>)[0]!;
  assert.equal(first['ref'], 'document:adr-d-aurora');
  assert.equal(first['title'], 'ADR: Service dependency map in Postgres, not a graph database');
  const open = await runVoiceTool('open', { ref: 'document:adr-d-aurora' }, ctx);
  assert.equal(open.outcome, 'done');
  assert.equal(ctx.navigations.at(-1), '/iq/documents/adr-d-aurora');
  // Without "ADR" in the words nothing extra is read.
  const before = log.length;
  await runVoiceTool('search', { query: 'dependency map', type: 'knowledge' }, ctx);
  assert.ok(!log.slice(before).some((l) => l.url.startsWith('/api/graph/documents/')));
});

test('sweep 11 (L6): a workspace page that answers the ADR id is not taken for the decision\'s ADR', async () => {
  const page = { id: 'adr-d-aurora', source: 'workspace', title: 'ADR: Service dependency map in Postgres, not a graph database', href: '/iq/documents/adr-d-aurora' };
  const { ctx } = ctxFor({ extra: [route('GET', '/api/graph/documents/adr-d-aurora', 200, page)] });
  const r = await runVoiceTool('search', { query: 'the ADR about the dependency map', type: 'knowledge' }, ctx);
  const rows = (r.output['rows'] as Array<Record<string, unknown>> | undefined) ?? [];
  assert.ok(!rows.some((row) => row['ref'] === 'document:adr-d-aurora' && row['subtitle'] === 'ADR'), JSON.stringify(rows));
});

test('ledger V-2: the ADR is the document the decision names (recordDocumentId), not a guessed adr-<id>; none named, none read', async () => {
  const named = { id: 'rec-7', source: 'adr', title: 'ADR: Service dependency map in Postgres, not a graph database', href: '/iq/documents/rec-7' };
  const { ctx, log } = ctxFor({ extra: [
    route('GET', '/api/graph/decisions/d-aurora', 200, { id: 'd-aurora', recordDocumentId: 'rec-7' }),
    route('GET', '/api/graph/documents/rec-7', 200, named),
  ] });
  const r = await runVoiceTool('search', { query: 'the ADR about the dependency map', type: 'knowledge' }, ctx);
  assert.equal((r.output['rows'] as Array<Record<string, unknown>>)[0]!['ref'], 'document:rec-7');
  assert.ok(!log.some((l) => l.url === '/api/graph/documents/adr-d-aurora'), 'the naming convention was guessed');

  const none = ctxFor({ extra: [route('GET', '/api/graph/decisions/d-aurora', 200, { id: 'd-aurora', recordDocumentId: null })] });
  const r2 = await runVoiceTool('search', { query: 'the ADR about the dependency map', type: 'knowledge' }, none.ctx);
  assert.ok(!none.log.some((l) => l.url.startsWith('/api/graph/documents/')), 'a decision without a record had a document read');
  assert.ok(!((r2.output['rows'] as Array<Record<string, unknown>> | undefined) ?? []).some((row) => row['subtitle'] === 'ADR'));
});

test('ledger V-2: the spoken knowledge line names runbooks as runbooks, documents as documents, a mix as both', async () => {
  const { ctx } = ctxFor();
  const r = await runVoiceTool('search', { query: 'tenant cutover', type: 'knowledge' }, ctx);
  assert.match(String(briefOutput('search', {}, r.output)['say']), /^1 runbook: Cut one tenant over/);
  const doc = { ref: 'document:doc-1', title: 'Auth service overview' };
  const rb = { ref: 'runbook:rb-2', title: 'Rotate a signing key' };
  const say = (rows: unknown[]) => String(briefOutput('search', {}, { type: 'knowledge', total: rows.length, rows })['say']);
  assert.match(say([rb, { ...rb, ref: 'runbook:rb-3' }]), /^2 runbooks, top: Rotate a signing key/);
  assert.match(say([doc, { ...doc, ref: 'document:doc-2' }]), /^2 documents, top: Auth service overview/);
  assert.match(say([doc, rb]), /^2 documents and runbooks, top: Auth service overview/);
});

test('get runbook part steps: the count and step one in the line; every step numbered in the rows; the health warning kept', async () => {
  const { ctx } = ctxFor();
  const r = await runVoiceTool('get', { ref: 'runbook:rb-tenant-cutover', part: 'steps' }, ctx);
  assert.equal(r.outcome, 'done');
  assert.equal(r.output['say'], '3 steps in "Cut one tenant over from SAML to Cognito"; 1: Confirm sign-in works on the shim before you touch anything.');
  const rows = r.output['rows'] as Array<Record<string, unknown>>;
  assert.equal(rows[1]!['title'], '2. Flip only this tenant\'s flag, never several tenants in one change.');
  assert.equal(r.output['warning'], 'Last run failed at step 2.');
  assert.doesNotMatch(JSON.stringify(r.output), /curl/, 'commands stay on the page');
});
