// Ledger AT-10: Change lead on a team is edited in the page, under the team
// header, not in a dialog — the owner's rule is no modals, use the layout —
// and a stale save is still refused with the sentence naming who changed the team.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (f: string) => { try { return fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'); } catch { return ''; } };
const menu = read('TeamActionsMenu.tsx');
const section = read('ChangeLeadSection.tsx');
const scorecard = read('TeamScorecard.tsx');

test('the team actions menu opens no dialog for Change lead', () => {
  assert.doesNotMatch(menu, /<Modal\b/);
  assert.match(menu, /onChangeLead/);
});

test('Change lead is a section on the scorecard page', () => {
  assert.match(section, /data-testid="team-change-lead-section"/);
  assert.match(scorecard, /<ChangeLeadSection\b/);
});

test('the stale-save refusal is kept and shown in the section', () => {
  assert.match(section, /leadSaveBody\(/);
  assert.match(section, /status === 409/);
  assert.match(section, /data-testid="lead-save-conflict"/);
});

// S-7: Archive team is confirmed in the page too, with the consequence spelled out.
const archive = read('ArchiveTeamSection.tsx');

test('the team actions menu opens no dialog for Archive team', () => {
  assert.doesNotMatch(menu, /<ConfirmDialog\b|<Modal\b/);
  assert.match(menu, /onSelect: onArchive/);
});

test('Archive team is a section on the scorecard page that says what archiving does', () => {
  assert.match(archive, /data-testid="team-archive-section"/);
  assert.match(archive, /leaves the desk and the lists/);
  assert.match(archive, /restore it from the desk's Archived filter/);
  assert.match(scorecard, /<ArchiveTeamSection\b/);
});
