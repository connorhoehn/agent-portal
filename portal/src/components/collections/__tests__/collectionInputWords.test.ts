// CO-3 (AG-5, AG-6, AG-11): a table input is named for what it does, never "Agent",
// and a phrase it does not know says why and where a question goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectionInputWords, collectionRejection } from '../collectionInputWords.ts';
import { collectionCommandAdapter } from '../collectionCommands.ts';
import { tenantAnswerExamples, tenantAnswers } from '../../../lib/tenantAnswer.ts';

const controls = { setQuery() {}, refresh() {}, scopeNote: 'Decisions are decided on their own page.' };

test('a filter-only table says Filter; one with its own phrases says Commands; neither says Agent', () => {
  const filter = collectionCommandAdapter({ noun: 'decisions', filters: { open: 'open' } }, controls);
  const commands = collectionCommandAdapter({ noun: 'runs', extra: ['retry failed runs'] }, { ...controls, extra: () => ({ message: 'ok' }) });
  assert.equal(filter.does, 'filter');
  assert.equal(commands.does, 'commands');
  for (const answering of [false, true]) for (const does of ['filter', 'commands'] as const) {
    const words = collectionInputWords(does, answering);
    assert.doesNotMatch(`${words.chip} ${words.submit} ${words.title} ${words.help}`, /\bAgent\b/);
  }
  assert.deepEqual([collectionInputWords('filter', false).chip, collectionInputWords('filter', false).submit], ['Filter', 'Filter']);
  assert.deepEqual([collectionInputWords('commands', true).chip, collectionInputWords('commands', true).submit], ['Commands or ask', 'Apply']);
});

test('an unknown phrase says the page scope and where to ask instead', () => {
  const rejected = 'Command not recognized. Open Available decisions commands for supported phrases. No changes were made.';
  assert.match(collectionRejection(rejected, controls.scopeNote, 'orgiq', false), /Decisions are decided on their own page\. To ask a question, use Search/);
  assert.match(collectionRejection(rejected, 'Runs are retried from the run.', 'pipelines', false), /Runs are retried from the run\. Questions are not answered here\./);
  assert.match(collectionRejection(rejected, 'x', 'access', true), /listed under the info button/);
  assert.equal(collectionRejection('This table has no filter to apply.', 'x', 'orgiq', false), 'This table has no filter to apply.');
});

test('only tenants with an answer route invite a question, and each lists what it answers', () => {
  for (const tenant of ['orgiq', 'social', 'pipelines', 'interviews']) {
    assert.equal(tenantAnswers(tenant), false);
    assert.deepEqual(tenantAnswerExamples(tenant), []);
  }
  for (const tenant of ['assessment', 'access']) {
    assert.equal(tenantAnswers(tenant), true);
    assert.ok(tenantAnswerExamples(tenant).length >= 3);
  }
});
