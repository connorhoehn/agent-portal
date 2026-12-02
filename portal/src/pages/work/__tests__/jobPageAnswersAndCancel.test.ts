// Ledger W-14: an answered question shows on the computer session it belongs to
// (who, when, what), the run links to it when the run has a session, and the
// job page's own Cancel confirms in place under the shared rule (the row's
// `mayCancel`, lib/job-authority.ts), not a dialog limited to ManageDevbox.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (f: string) => { try { return fs.readFileSync(new URL(f, import.meta.url), 'utf8'); } catch { return ''; } };
const job = read('../JobDetailPage.tsx');
const computers = read('../../computers/ComputersPage.tsx');
const answers = read('../../computers/SessionAnswers.tsx');

test('the job page cancels in place, under the shared rule', () => {
  assert.doesNotMatch(job, /ConfirmDialog/);
  assert.match(job, /<ConfirmButton(?:(?!<ConfirmButton)[\s\S])*?data-testid="job-cancel"/);
  assert.match(job, /job\.mayCancel/);
});

test('a computer session lists its answered questions: who, when, what', () => {
  assert.match(answers, /status=answered&sessionId=/);
  assert.match(answers, /data-testid="computer-session-answers"/);
  for (const k of ['question', 'answer', 'answeredBy', 'answeredAt']) assert.match(answers, new RegExp(`key: '${k}'`));
  assert.match(computers, /<SessionAnswers\b/);
});

test('the run links to its session\'s answers', () => {
  assert.match(job, /data-testid="job-session-answers-link"/);
});
