import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionEmphases } from '../regionEmphases.ts';

test('a cover, divider, closing or big quote on a colour field offers every emphasis but gradient', () => {
  for (const layout of ['title', 'section', 'closing', 'big-quote']) {
    for (const style of ['bold', 'playful', 'corporate'] as const) {
      const list = regionEmphases(layout, style);
      assert.ok(list, `${layout} in ${style}`);
      assert.ok(!list.includes('gradient'));
      assert.ok(list.includes('highlight') && list.includes('bold'));
    }
  }
});

test('content slides, and styles without a colour field, keep the full list', () => {
  assert.equal(regionEmphases('bullets', 'bold'), undefined);
  assert.equal(regionEmphases(undefined, 'bold'), undefined);
  assert.equal(regionEmphases('title', 'editorial'), undefined);
  assert.equal(regionEmphases('title', 'minimal'), undefined);
});
