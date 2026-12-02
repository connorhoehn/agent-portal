// Ledger C-18: a new opening's kit copied from another opening (lib/interviewsKit.ts): the picker's choices, the
// chosen kit's size, what Create sends, and the kit page's "Copied from" line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpening, BLANK_DETAILS, kitCopiedLine, kitSourceHint, kitSourceOptions, START_EMPTY } from '../interviewsKit.ts';

const row = (id: string, title: string, technical: number, behavioural: number, rounds = 2) => ({
  id, title, rounds: Array.from({ length: rounds }, (_, n) => ({ id: `r${n}`, name: `R${n}`, type: 'technical' as const, minutes: 45, competencyIds: [] })),
  kitSize: { competencies: 3, questions: { technical, behavioural } },
});

test('the picker starts with "Start empty", then the openings by title, each with its question count', () => {
  const opts = kitSourceOptions([row('op-ios', 'iOS Engineer', 3, 1), row('op-backend', 'Senior Backend Engineer', 7, 2), row('op-new', 'Data Analyst', 0, 0, 0)]);
  assert.deepEqual(opts, [
    { value: START_EMPTY, label: 'Start empty' },
    { value: 'op-new', label: 'Data Analyst (no kit yet)' },
    { value: 'op-ios', label: 'iOS Engineer (4 questions)' },
    { value: 'op-backend', label: 'Senior Backend Engineer (9 questions)' },
  ]);
});

test('the hint says how many questions the chosen kit has, or that the kit starts empty', () => {
  const rows = [row('op-backend', 'Senior Backend Engineer', 7, 2, 3), row('op-one', 'One', 1, 0, 1)];
  assert.equal(kitSourceHint(rows, START_EMPTY), 'The kit starts empty: you add its rounds, competencies and questions next.');
  assert.equal(kitSourceHint(rows, 'op-backend'), 'Its kit has 9 questions across 3 rounds and 3 competencies. They are copied in; its candidates and people are not.');
  assert.equal(kitSourceHint(rows, 'op-one'), 'Its kit has 1 question across 1 round and 3 competencies. They are copied in; its candidates and people are not.');
});

test('Create sends the source only when one is chosen', async () => {
  const sent: string[] = [];
  globalThis.fetch = (async (_u: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(JSON.stringify({ opening: { id: 'op-x' } }), { status: 201, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  await createOpening(BLANK_DETAILS, 'op-backend');
  await createOpening(BLANK_DETAILS, START_EMPTY);
  await createOpening(BLANK_DETAILS);
  assert.equal(JSON.parse(sent[0]!).kitFromOpeningId, 'op-backend');
  assert.equal('kitFromOpeningId' in JSON.parse(sent[1]!), false);
  assert.equal('kitFromOpeningId' in JSON.parse(sent[2]!), false);
});

test('the kit page names where a copied kit came from, and says nothing for one started empty', () => {
  const now = Date.parse('2026-12-02T12:00:00.000Z');
  assert.match(kitCopiedLine({ openingId: 'op-backend', title: 'Senior Backend Engineer', at: '2026-11-28T09:30:00.000Z' }, now)!, /^Copied from Senior Backend Engineer, /);
  assert.equal(kitCopiedLine(undefined, now), null);
});
