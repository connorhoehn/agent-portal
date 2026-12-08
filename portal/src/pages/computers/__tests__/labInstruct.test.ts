// Run with:  cd portal && node --test 'src/pages/computers/__tests__/labInstruct.test.ts'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLabInstructRoute, refusalFor, type LabTaskBody } from '../labInstruct.ts';

const vm = (id: string, label: string) => ({ id, label, sessionId: `s-${id}`, kind: 'microvm' }) as never;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('someone else\'s conversation says why and offers a new one, which the next send of the same text starts', async () => {
  const sent: LabTaskBody[] = [];
  const route = createLabInstructRoute(async (_s, body) => {
    sent.push(body);
    return body.resume ? json(409, { error: 'resume_refused', message: 'x' }) : new Response('data: {}\n\n', { status: 200 });
  }, 50);
  await assert.rejects(route({ text: 'Run the tests', computers: [vm('a', 'Build box')], scope: 'focused' }), /someone else's conversation.*start a new conversation/);
  const out = await route({ text: 'Run the tests', computers: [vm('a', 'Build box')], scope: 'focused' });
  assert.equal(out.delivered, 1);
  assert.deepEqual(sent.map((b) => b.resume), [true, false]);
});

test('a different text after the refusal resumes as usual', async () => {
  const sent: LabTaskBody[] = [];
  const route = createLabInstructRoute(async (_s, body) => { sent.push(body); return json(409, { error: 'resume_refused' }); }, 50);
  await assert.rejects(route({ text: 'one', computers: [vm('a', 'A')], scope: 'focused' }));
  await assert.rejects(route({ text: 'two', computers: [vm('a', 'A')], scope: 'focused' }));
  assert.deepEqual(sent.map((b) => b.resume), [true, true]);
});

test('a spend confirm is carried by the second send only', async () => {
  const sent: LabTaskBody[] = [];
  const route = createLabInstructRoute(async (_s, body) => {
    sent.push(body);
    return body.confirmOverAllocation ? new Response('', { status: 200 }) : json(409, { error: 'this run would pass the initiative allocation', gate: 'allocation', confirmFlag: 'confirmOverAllocation' });
  }, 50);
  await assert.rejects(route({ text: 't', computers: [vm('a', 'A')], scope: 'focused' }), /Send it again to go ahead over the initiative's allocation/);
  assert.equal((await route({ text: 't', computers: [vm('a', 'A')], scope: 'focused' })).delivered, 1);
  assert.equal(sent[1]!.confirmOverAllocation, true);
});

test('several computers name each refusal; laptops are explained', async () => {
  const route = createLabInstructRoute(async (s) => s === 's-a' ? new Response('', { status: 200 }) : json(403, { error: 'you are not on this initiative', code: 'NOT_ON_INITIATIVE' }), 50);
  const out = await route({ text: 't', computers: [vm('a', 'A'), vm('b', 'Review box'), { id: 'l', label: 'Laptop', sessionId: 'l', kind: 'local' } as never], scope: 'all' });
  assert.equal(out.delivered, 1);
  assert.match(out.detail ?? '', /Review box: This computer is charged to an initiative you are not on\. Ask its owner to add you/);
  assert.match(out.detail ?? '', /1 laptop skipped/);
});

test('every refusal names a next step', () => {
  const cases: Array<[number, Record<string, unknown>]> = [
    [403, { error: 'Forbidden' }], [404, {}], [429, { retryAfterS: 12 }], [423, { error: 'work is paused for this team' }],
    [502, { error: 'wipe_failed' }], [503, { error: 'devbox runtime not deployed — run build' }], [500, { error: 'boom' }],
    [403, { error: 'over the cap', gate: 'user-budget' }], [401, {}],
  ];
  for (const [status, body] of cases) {
    const s = refusalFor(status, body).sentence;
    assert.match(s, /\. [A-Z].*\.$/, `${status}: ${s}`);
    assert.doesNotMatch(s, /resume_refused|devbox|HTTP/);
  }
  assert.match(refusalFor(429, { retryAfterS: 12 }).sentence, /12 seconds/);
});
