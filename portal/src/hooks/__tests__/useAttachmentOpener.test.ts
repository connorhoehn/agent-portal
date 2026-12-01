import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isImageAttachment, refusalOf } from '../useAttachmentOpener.ts';

test('an image opens in the page; any other file downloads', () => {
  for (const t of ['image/png', 'image/jpeg', 'image/webp']) assert.equal(isImageAttachment({ contentType: t }), true);
  for (const t of ['text/plain', 'application/pdf', 'image/svg+xml', undefined]) assert.equal(isImageAttachment({ contentType: t }), false);
});

test('a refused download is said in words', () => {
  assert.equal(refusalOf(404, 'notes.txt'), 'notes.txt was removed with its message.');
  assert.equal(refusalOf(403, 'notes.txt'), 'You can no longer open notes.txt.');
  assert.doesNotMatch(refusalOf(500, 'notes.txt'), /500|HTTP/);
});
