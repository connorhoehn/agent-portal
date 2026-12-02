// Ledger C-40: "Edit details" on the candidate profile edits the fields in the
// page, under the profile's head, with one Save — not in a dialog — and keeps
// the version check (a stale save is refused and said in the section).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (f: string) => { try { return fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'); } catch { return ''; } };
const page = read('CandidateProfilePage.tsx');
const section = read('CandidateDetailsSection.tsx');

test('the profile opens no dialog to edit details', () => {
  assert.doesNotMatch(page, /CandidateDetailsDialog/);
  assert.match(page, /<CandidateDetailsSection\b/);
  assert.doesNotMatch(section, /ConfirmDialog|<Modal\b/);
});

test('the section edits the fields in place with one Save, against the version it opened from', () => {
  assert.match(section, /data-testid="interviews-profile-details-section"/);
  assert.match(section, /data-testid="interviews-profile-edit-save"/);
  assert.match(section, /editCandidate\(candidate\.id, /);
  assert.match(section, /out\.stale/);
  for (const key of ['name', 'email', 'headline', 'location']) assert.match(section, new RegExp(`field\\('${key}'`));
});
