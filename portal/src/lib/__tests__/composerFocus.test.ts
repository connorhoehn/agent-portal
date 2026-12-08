import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusWasLost, returningFocus } from '../composerFocus.ts';

test('focus counts as lost only when it sits on the body or nowhere', () => {
  const body = {} as Element;
  assert.equal(focusWasLost({ activeElement: body, body: body as HTMLElement }), true);
  assert.equal(focusWasLost({ activeElement: null, body: body as HTMLElement }), true);
  assert.equal(focusWasLost({ activeElement: {} as Element, body: body as HTMLElement }), false);
  assert.equal(focusWasLost(undefined), false);
});

test('a send hands focus back once it settles, whether it resolves, rejects or returns at once', async () => {
  let calls = 0;
  const refocus = () => { calls += 1; };
  assert.equal(returningFocus((x: number) => x + 1, refocus)(1), 2);
  assert.equal(calls, 1);
  assert.equal(await returningFocus(async () => 'sent', refocus)(), 'sent');
  await Promise.resolve();
  assert.equal(calls, 2);
  await assert.rejects(returningFocus(async () => { throw new Error('refused'); }, refocus)());
  await Promise.resolve();
  assert.equal(calls, 3);
  assert.throws(() => returningFocus(() => { throw new Error('bad'); }, refocus)());
  assert.equal(calls, 4);
});
