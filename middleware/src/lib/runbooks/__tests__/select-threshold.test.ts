// W-10 (audit WB-35): a runbook is not given to a run because the two share one common word.
// The audit saw "Journey validation" given to a tech-debt run for "shares stale, run" and
// "Gateway presence API" for "shares api". Matching on terms now needs at least two shared
// terms that are not common words; a label hit or a pin still gives a runbook on its own.
import { selectRunbooks, versionOf, type RunbookCandidate, type WorkItemContext } from '../index.js';
import type { RunbookDoc, RunbookHealth } from '../types.js';
import { runbookRow } from './fixtures/good.js';

const UNPROVEN: RunbookHealth = { status: 'unproven', reason: 'never followed yet.', warning: null };
const doc = (title: string, use_when: string[], keywords: string[]): RunbookDoc => ({
  title, summary: `${title}.`, use_when, not_for: [], preconditions: [],
  triggers: { work_item_labels: [], repos: [], keywords, tools: [] },
  steps: [{ do: 'Do the thing.' }], verify: [{ check: 'It is done.' }], failure_modes: [], rollback: [{ do: 'Undo it.' }],
});
const cand = (id: string, d: RunbookDoc): RunbookCandidate => ({
  runbook: runbookRow(id, { kind: 'org', ref: null }, { current_version: 1 }),
  version: versionOf({ runbook_id: id, version: 1, doc: d, author: { kind: 'migration', id: 'test' } }),
  health: UNPROVEN,
});
const work = (title: string, description: string, labels: string[] = []): WorkItemContext => ({
  id: 'wi-1', title, description, labels, repo: 'connorhoehn/orgiq-zero-trust', initiative_id: 'p-zero-trust', pinned_runbook_ids: [],
});

const JOURNEY = cand('rb-journey-validation', doc('Journey validation', ['a journey walk is stale and must be run again'], ['journey', 'walk', 'stale', 'run']));
const PRESENCE = cand('rb-gateway-presence-api', doc('Gateway presence API', ['changing the gateway presence API'], ['gateway', 'presence', 'api']));

describe('matching a runbook to a run by shared terms', () => {
  it('a single shared common word no longer gives a runbook (the audit\'s false matches)', () => {
    const w = work('Remove stale feature flags', 'Run the cleanup over the flags API and delete the stale ones.');
    const s = selectRunbooks(w, [JOURNEY, PRESENCE]);
    expect(s.selected.map((r) => r.runbook_id)).toEqual([]);
    expect(s.excluded.map((e) => e.reason)).toEqual(['no_match', 'no_match']);
  });

  it('a run about the runbook\'s subject still gets it', () => {
    const w = work('Journey walk for the login page is stale', 'Re-run the journey walk after the login change.');
    expect(selectRunbooks(w, [JOURNEY, PRESENCE]).selected.map((r) => r.runbook_id)).toEqual(['rb-journey-validation']);
    const p = work('Gateway presence API returns stale members', 'Presence on the gateway keeps members who left.');
    expect(selectRunbooks(p, [JOURNEY, PRESENCE]).selected.map((r) => r.runbook_id)).toEqual(['rb-gateway-presence-api']);
  });

  it('a runbook scoped to the run needs one uncommon shared term, never a common one alone', () => {
    const scoped = (id: string, d: RunbookDoc): RunbookCandidate => ({ ...cand(id, d), runbook: runbookRow(id, { kind: 'initiative', ref: 'p-zero-trust' }, { current_version: 1 }) });
    const mtls = scoped('rb-mtls-rotation', doc('Rotate mTLS certificates', ['certificates near expiry'], ['mtls', 'certificate']));
    const generic = scoped('rb-generic', doc('Run the API checks', ['before a release'], ['run', 'api']));
    const w = work('Renew the gateway mTLS cert', 'Run the API smoke checks after.');
    expect(selectRunbooks(w, [mtls, generic]).selected.map((r) => r.runbook_id)).toEqual(['rb-mtls-rotation']);
  });
});
