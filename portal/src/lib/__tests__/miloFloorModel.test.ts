import test from 'node:test';
import assert from 'node:assert/strict';
import { floorHighlightFor, holdRefusalWords, miloChannel } from '../miloFloorModel.ts';

test('the tile ring marks only whoever has the floor, for every viewer', () => {
  assert.equal(floorHighlightFor(null), undefined);
  const ring = floorHighlightFor({ userId: 'u-hugo' })!;
  assert.deepEqual(ring('u-hugo'), { label: 'Talking to Milo' });
  assert.equal(ring('u-una'), undefined);
});

test('the ring finds the holder\'s tile by media participant id, as the call draws it (M-10)', () => {
  const people = [{ id: 'u-hugo-1733', userId: 'u-hugo' }, { id: 'guest:inv-1-1734', userId: 'guest:inv-1' }];
  const ring = floorHighlightFor({ userId: 'u-hugo' }, people)!;
  assert.deepEqual(ring('u-hugo-1733'), { label: 'Talking to Milo' });
  assert.equal(ring('guest:inv-1-1734'), undefined);
  assert.deepEqual(floorHighlightFor({ userId: 'guest:inv-1' }, people)!('guest:inv-1-1734'), { label: 'Talking to Milo' });
});

test('the floor rides the call chat channel', () => {
  assert.equal(miloChannel('c-1'), 'orgiq:huddle:c-1');
});

test('a refused press says the server\'s sentence, or a plain one', () => {
  assert.equal(holdRefusalWords(409, { error: 'Someone else is talking to Milo. Try again when they finish.' }), 'Someone else is talking to Milo. Try again when they finish.');
  assert.match(holdRefusalWords(409, null), /Someone else/);
  assert.match(holdRefusalWords(500, {}), /could not/);
});
