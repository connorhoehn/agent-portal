import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainUploadError, refusalFor, screenFiles, type UploadRule } from '../uploadRule.ts';

// The shape GET /api/uploads/rules answers (middleware gateway-attachments uploadRule()).
const RULE: UploadRule = { maxBytes: 10 * 1024 * 1024, maxSize: '10 MB', kinds: 'images (PNG, JPEG, GIF, WebP, AVIF); PDFs; and text, CSV and Markdown',
  typePattern: 'image\\/(png|jpe?g|gif|webp|avif)|application\\/pdf|text\\/(plain|csv|markdown)' };

test('a refused kind is refused at pick, naming the file and the kinds allowed', () => {
  assert.equal(refusalFor({ name: 'tool.exe', size: 10, type: 'application/x-msdownload' }, RULE),
    'tool.exe can\'t be attached. You can share images (PNG, JPEG, GIF, WebP, AVIF); PDFs; and text, CSV and Markdown.');
  assert.match(refusalFor({ name: 'odd', size: 10, type: '' }, RULE) ?? '', /^odd can't be attached/);
  assert.match(refusalFor({ name: 'drawing.svg', size: 10, type: 'image/svg+xml' }, RULE) ?? '', /^drawing\.svg/);
});

test('an oversized file is refused with the limit in words', () => {
  assert.equal(refusalFor({ name: 'big.pdf', size: 11 * 1024 * 1024, type: 'application/pdf' }, RULE), 'big.pdf is larger than the 10 MB limit.');
});

test('allowed files pass, and nothing is refused before the rule loads', () => {
  assert.equal(refusalFor({ name: 'a.png', size: 5, type: 'image/png' }, RULE), null);
  assert.equal(refusalFor({ name: 'tool.exe', size: 5, type: 'application/x-msdownload' }, null), null);
  const { accepted, refusals } = screenFiles([{ name: 'a.txt', size: 1, type: 'text/plain' }, { name: 'b.exe', size: 1, type: '' }], RULE);
  assert.deepEqual(accepted.map(f => f.name), ['a.txt']);
  assert.equal(refusals.length, 1);
});

test('a server refusal reads as a sentence, never a status code', () => {
  for (const raw of ['HTTP 415', 'file exceeds 10485760 byte limit', 'HTTP 500', undefined]) {
    const text = plainUploadError('tool.exe', raw, RULE);
    assert.doesNotMatch(text, /HTTP|\d{3}\b|byte limit/);
    assert.match(text, /^tool\.exe|^You|^Your/);
  }
  assert.equal(plainUploadError('big.pdf', 'file exceeds 10485760 byte limit', RULE), 'big.pdf is larger than the 10 MB limit.');
});
