import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceRound, mayConfirmForRound, frozenLevel, isLocked, publishConfirmLine, roundChipLabel, roundLine } from '../roundsModel.ts';

const open = { number: 2, opened_at: '2026-12-02T10:00:00Z', opened_by: 'Jonas Lindqvist', reason: 'Quarterly re-assessment', signed_off_at: null, signed_off_by: null };
const locked = { ...open, number: 1, reason: null, signed_off_at: '2026-12-01T10:00:00Z', signed_off_by: 'Jonas Lindqvist' };

describe('roundsModel (AT-2)', () => {
  it('names the round and whether it is open or signed off', () => {
    assert.equal(roundChipLabel(open), 'Round 2 · Open');
    assert.equal(roundChipLabel(locked), 'Round 1 · Signed off');
    assert.equal(roundChipLabel(undefined), '');
  });

  it('says who opened it and why, or that it is locked', () => {
    assert.equal(roundLine(open), 'Round 2 opened 2 Dec 2026 by Jonas Lindqvist: Quarterly re-assessment');
    assert.match(roundLine(locked), /^Round 1 was signed off by Jonas Lindqvist on 1 Dec 2026 and is locked/);
    assert.equal(isLocked(locked), true);
    assert.equal(isLocked(open), false);
  });

  it('reads a frozen level and the confirmation in words', () => {
    assert.equal(frozenLevel(3, false), 'Level 3');
    assert.equal(frozenLevel(null, true), 'N/A');
    assert.equal(frozenLevel(null, false), 'Not assessed');
    assert.match(publishConfirmLine('Payments', open, true), /sign off round 2\? The round locks/);
    assert.match(publishConfirmLine('Payments', open, false), /later scoring does not change it/);
  });
});

describe('nextRoundConfirmLine (AT-2)', () => {
  it('says what carries forward, and keeps an unsigned round in the history', async () => {
    const { nextRoundConfirmLine } = await import('../roundsModel.ts');
    assert.match(nextRoundConfirmLine('Payments', locked), /^Start round 2 for Payments\? Round 1 stays as signed off\./);
    assert.match(nextRoundConfirmLine('Payments', open), /Round 2 was not signed off, so its result is kept in the history/);
  });
});

describe('evidenceRound (AT-2): which round a piece of evidence is from', () => {
  it('counts evidence captured since the round opened as this round\'s', () => {
    assert.deepEqual(evidenceRound('2026-12-02T11:00:00Z', open), { label: 'Round 2', counts: true, note: null });
  });
  it('says evidence from before the round opened does not count this round', () => {
    assert.deepEqual(evidenceRound('2026-11-20T09:00:00Z', open), {
      label: 'Before round 2', counts: false, note: 'Not counted in round 2 until someone confirms it still holds.',
    });
  });
  it('counts everything in round 1, and with no round known', () => {
    assert.equal(evidenceRound('2020-01-01T00:00:00Z', locked).label, 'Round 1');
    assert.equal(evidenceRound('2020-01-01T00:00:00Z', undefined).label, 'Round 1');
  });
});

describe('confirming earlier evidence (AT-8)', () => {
  const confirmed = { ...open, confirmed: [{ provenance_id: 'PROV-a', confirmed_by: 'Asha Nair', confirmed_at: '2026-12-03T10:00:00Z' }] };
  it('counts a confirmed earlier entry in this round and says who carried it', () => {
    const r = evidenceRound('2026-11-20T09:00:00Z', confirmed, 'PROV-a');
    assert.equal(r.counts, true);
    assert.equal(r.label, 'Round 2');
    assert.match(r.note ?? '', /confirmed by Asha Nair/);
  });
  it('offers Confirm only for an earlier, unconfirmed entry on an open round', () => {
    assert.equal(mayConfirmForRound('2026-11-20T09:00:00Z', confirmed, 'PROV-b'), true);
    assert.equal(mayConfirmForRound('2026-11-20T09:00:00Z', confirmed, 'PROV-a'), false);
    assert.equal(mayConfirmForRound('2026-12-02T11:00:00Z', confirmed, 'PROV-b'), false);
    assert.equal(mayConfirmForRound('2026-11-20T09:00:00Z', { ...confirmed, signed_off_at: '2026-12-04T00:00:00Z' }, 'PROV-b'), false);
  });
});
