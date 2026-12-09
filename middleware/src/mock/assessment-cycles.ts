// The Assessment program's past: three closed quarterly cycles before the one
// being reviewed now, a second scoring run on some dimensions, the overrules
// reviewers made in earlier cycles, the flag rules the program runs, the
// rubric's text versions and each reviewer's voice. The live cycle is never
// stored here: it is the scorecard itself (mock/assessment.ts scores), so the
// review desk, Trends, the scorecard and Reports read one set of figures.
//
// The story the seed tells (no filler):
//   - Northstar Payments climbs every quarter after joining the white-glove motion.
//   - Kubernetes Operator was the strongest team until two security engineers
//     moved to the fraud programme in October: security testing and SDLC
//     security controls slipped this quarter.
//   - Checkout Experience replatformed its storefront in Q3 and lost its
//     automated test suite and its security scans in the move.
//   - Data Platform is flat: same levels for a year, one gain in delivery.
//   - Notifications Service joined in Q3.
//   - Reviewers keep overruling the model downwards on Release Management and
//     Engineering Metrics when the only evidence is the team's own account, and
//     upwards on Engineering Governance when the evidence is a written policy.
import { defineFixture } from './core/index.js';

export interface CycleDef { id: string; label: string; closed_at: string | null; signed_off_by: string | null }

/** Oldest first; the last is the live cycle (its levels are the scorecard's). */
export const CYCLES: CycleDef[] = [
  { id: '2026-Q1', label: 'Q1 2026', closed_at: '2026-03-27T16:00:00.000Z', signed_off_by: 'Farah Osei' },
  { id: '2026-Q2', label: 'Q2 2026', closed_at: '2026-06-26T16:00:00.000Z', signed_off_by: 'Jonas Lindqvist' },
  { id: '2026-Q3', label: 'Q3 2026', closed_at: '2026-09-25T16:00:00.000Z', signed_off_by: 'Jonas Lindqvist' },
  { id: '2026-Q4', label: 'Q4 2026', closed_at: null, signed_off_by: null },
];
export const LIVE_CYCLE = CYCLES[CYCLES.length - 1]!;

/**
 * A team's levels in a closed cycle, as offsets from where it stands now
 * (positive = it was higher then, so it has slipped since). A dimension not
 * named is at its live level minus `drift` (how far the team has climbed since).
 * `base` stands in for a dimension the live cycle has not scored yet.
 */
export interface CycleShape { drift: number; offsets?: Record<string, number>; base?: number }
export interface TeamHistoryDef { teamId: string; joined: string; cycles: Record<string, CycleShape> }

export const TEAM_HISTORY: TeamHistoryDef[] = [
  { teamId: 'TEAM-001', joined: '2026-Q1', cycles: {
    '2026-Q1': { drift: -2, base: 1 },
    '2026-Q2': { drift: -1, offsets: { '4': -2, '8': -2 }, base: 1 },
    '2026-Q3': { drift: 0, offsets: { '1': -1, '2': -1, '10': -1, '17': -1 }, base: 2 },
  } },
  { teamId: 'TEAM-002', joined: '2026-Q1', cycles: {
    '2026-Q1': { drift: -1, offsets: { '6': 0, '8': 1 } },
    '2026-Q2': { drift: 0, offsets: { '6': 1, '8': 1 } },
    '2026-Q3': { drift: 0, offsets: { '6': 2, '8': 1 } },
  } },
  { teamId: 'TEAM-003', joined: '2026-Q1', cycles: {
    '2026-Q1': { drift: -1, offsets: { '5': 1, '6': 1 }, base: 1 },
    '2026-Q2': { drift: 0, offsets: { '5': 2, '6': 1 }, base: 2 },
    '2026-Q3': { drift: 0, offsets: { '5': 2, '6': 2 }, base: 2 },
  } },
  { teamId: 'TEAM-004', joined: '2026-Q1', cycles: {
    '2026-Q1': { drift: 0, offsets: { '2': -1 }, base: 2 },
    '2026-Q2': { drift: 0, offsets: { '2': -1 }, base: 2 },
    '2026-Q3': { drift: 0, base: 2 },
  } },
  { teamId: 'TEAM-005', joined: '2026-Q3', cycles: {
    '2026-Q3': { drift: -1, base: 1 },
  } },
];

/** Why a level moved, in the words of the person who recorded it: the sources an answer cites. */
export interface CycleNote { teamId: string; cycle: string; dimension_id: string; text: string; by: string; source: string }

export const CYCLE_NOTES: CycleNote[] = [
  { teamId: 'TEAM-002', cycle: '2026-Q4', dimension_id: '6', by: 'Jonas Lindqvist', source: 'Interview notes, 18 November',
    text: 'Two of the three security engineers moved to the fraud programme in October. The dependency scan still runs, but nobody triages its findings and the SAST gate was switched to warn-only to unblock a release.' },
  { teamId: 'TEAM-002', cycle: '2026-Q4', dimension_id: '8', by: 'Asha Nair', source: 'Merge request sample, 21 November',
    text: 'Eleven of the last forty merge requests to the operator were approved by their own author during the October freeze; the two-reviewer rule is back in the template but not enforced.' },
  { teamId: 'TEAM-003', cycle: '2026-Q4', dimension_id: '5', by: 'Asha Nair', source: 'Pipeline history, storefront-web',
    text: 'The storefront moved to the new rendering stack in August. The old Cypress suite was not ported; the pipeline now runs lint and a smoke test only.' },
  { teamId: 'TEAM-003', cycle: '2026-Q4', dimension_id: '6', by: 'Asha Nair', source: 'Pipeline history, storefront-web',
    text: 'Container scanning was part of the old deployment job and did not come across with the replatform. No security test has run on the new stack.' },
  { teamId: 'TEAM-001', cycle: '2026-Q3', dimension_id: '4', by: 'Jonas Lindqvist', source: 'Q3 sign-off note',
    text: 'Northstar adopted the payments branch-protection template across both repositories; every change now links a ticket.' },
  { teamId: 'TEAM-004', cycle: '2026-Q3', dimension_id: '2', by: 'Farah Osei', source: 'Q3 sign-off note',
    text: 'Data Platform moved its Airflow DAG deploys onto the shared delivery pipeline; the only gain this year.' },
];

/** A second scoring run's opinion where it differs from the scorecard (the "disagreement between runs"). */
export interface SecondRun { teamId: string; dimension_id: string; level: number; rationale: string; run_label: string }

export const SECOND_RUNS: SecondRun[] = [
  { teamId: 'TEAM-001', dimension_id: '12', level: 2, run_label: 'Re-score after the 2 December interview',
    rationale: 'The release checklist the team uploaded is a draft and the interview says it is not yet followed for hotfixes, so the release practice reads as Developing rather than Defined.' },
  { teamId: 'TEAM-002', dimension_id: '9', level: 3, run_label: 'Re-score after the 2 December interview',
    rationale: 'The architecture review board minutes stop in August, so the governance practice is documented but not visibly running this quarter.' },
  { teamId: 'TEAM-004', dimension_id: '10', level: 3, run_label: 'Re-score with the on-call dashboard',
    rationale: 'The on-call dashboard shows alert routing and runbook links for every DAG, which is Level 3 practice; the first run did not have the dashboard export.' },
  { teamId: 'TEAM-003', dimension_id: '2', level: 1, run_label: 'Re-score after the replatform review',
    rationale: 'Deploys to the new storefront stack are run by hand from a laptop according to the replatform review, so delivery reads as Initial for the new stack.' },
];

/** A person's decision on a model score: an overrule (different level, with a reason) or a confirm. */
export interface ReviewDecision {
  teamId: string; dimension_id: string; cycle: string;
  kind: 'overrule' | 'confirm';
  model_level: number | null; level: number | null;
  reason: string | null; by: string; by_sub: string | null; at: string;
}

export const reviewDecisionsFixture = defineFixture<ReviewDecision>({
  key: 'assessment-review-decisions',
  scenarios: { default: () => [
    { teamId: 'TEAM-001', dimension_id: '12', cycle: '2026-Q2', kind: 'overrule', model_level: 3, level: 2, by: 'Jonas Lindqvist', by_sub: 'u-jonas', at: '2026-06-19T10:12:00.000Z',
      reason: 'The only evidence is the team saying releases follow a checklist; nobody showed us one in use.' },
    { teamId: 'TEAM-002', dimension_id: '12', cycle: '2026-Q2', kind: 'overrule', model_level: 4, level: 3, by: 'Jonas Lindqvist', by_sub: 'u-jonas', at: '2026-06-20T09:40:00.000Z',
      reason: 'Release metrics were described in the interview but the dashboard was not shared; Level 4 needs it observed.' },
    { teamId: 'TEAM-003', dimension_id: '17', cycle: '2026-Q2', kind: 'overrule', model_level: 3, level: 2, by: 'Asha Nair', by_sub: 'u-asha', at: '2026-06-22T14:05:00.000Z',
      reason: 'DORA numbers quoted from memory in the survey; no report or query behind them.' },
    { teamId: 'TEAM-004', dimension_id: '9', cycle: '2026-Q2', kind: 'overrule', model_level: 2, level: 3, by: 'Farah Osei', by_sub: 'u-farah', at: '2026-06-24T11:30:00.000Z',
      reason: 'The data governance policy is written, signed and referenced from every DAG repository; the model read it as a plan.' },
    { teamId: 'TEAM-001', dimension_id: '17', cycle: '2026-Q3', kind: 'overrule', model_level: 3, level: 2, by: 'Jonas Lindqvist', by_sub: 'u-jonas', at: '2026-09-17T10:00:00.000Z',
      reason: 'Lead time was estimated in the interview; the team has no measurement yet.' },
    { teamId: 'TEAM-002', dimension_id: '17', cycle: '2026-Q3', kind: 'overrule', model_level: 4, level: 3, by: 'Asha Nair', by_sub: 'u-asha', at: '2026-09-18T15:20:00.000Z',
      reason: 'The metrics deck is from the spring; nothing shows the numbers are still collected.' },
    { teamId: 'TEAM-005', dimension_id: '12', cycle: '2026-Q3', kind: 'overrule', model_level: 2, level: 1, by: 'Asha Nair', by_sub: 'u-asha', at: '2026-09-19T09:10:00.000Z',
      reason: 'Releases are cut by whoever is on call, from their own branch; the "process" in the survey is aspirational.' },
    { teamId: 'TEAM-002', dimension_id: '9', cycle: '2026-Q3', kind: 'overrule', model_level: 3, level: 4, by: 'Farah Osei', by_sub: 'u-farah', at: '2026-09-22T13:45:00.000Z',
      reason: 'Architecture decisions are recorded and reviewed monthly; the decision log is linked from the repository README.' },
    { teamId: 'TEAM-003', dimension_id: '12', cycle: '2026-Q3', kind: 'overrule', model_level: 3, level: 2, by: 'Jonas Lindqvist', by_sub: 'u-jonas', at: '2026-09-23T16:15:00.000Z',
      reason: 'The release calendar exists but the replatform shipped outside it twice.' },
    { teamId: 'TEAM-004', dimension_id: '1', cycle: '2026-Q3', kind: 'confirm', model_level: 3, level: 3, by: 'Jonas Lindqvist', by_sub: 'u-jonas', at: '2026-09-23T16:40:00.000Z', reason: null },
  ] },
});

export type FlagRuleKind = 'missing-evidence' | 'attested-only' | 'claim-gap' | 'low-confidence' | 'slipped';
export interface FlagRule {
  id: string; text: string; kind: FlagRuleKind;
  keywords?: string[]; dimension_id?: string | null; level?: number; gap?: number;
  created_by: string; created_at: string; active: boolean;
}

export const flagRulesFixture = defineFixture<FlagRule>({
  key: 'assessment-flag-rules',
  scenarios: { default: () => [
    { id: 'rule-attested', text: 'Flag any dimension scored at Level 3 or above on the team\'s own account alone', kind: 'attested-only', level: 3,
      created_by: 'Farah Osei', created_at: '2026-04-02T09:00:00.000Z', active: true },
    { id: 'rule-slipped', text: 'Flag any dimension that slipped since last cycle', kind: 'slipped',
      created_by: 'Farah Osei', created_at: '2026-07-01T09:00:00.000Z', active: true },
  ] },
});

/** One change in a rubric text version. */
export interface RubricChange {
  kind: 'raise-bar' | 'lower-bar' | 'split' | 'rename' | 'add-criterion';
  dimension_id: string; level?: number;
  before: string; after: string;
  /** For a split: the two new dimension titles. */
  parts?: string[];
  /** For raise-bar/add-criterion: the criterion added at `level`. */
  criterion?: string;
}
export interface RubricVersion { version: string; at: string; by: string; instruction: string; summary: string; changes: RubricChange[]; impact: string }

export const rubricVersionsFixture = defineFixture<RubricVersion>({
  key: 'assessment-rubric-versions',
  scenarios: { default: () => [
    { version: 'v1.0', at: '2026-01-12T09:00:00.000Z', by: 'Farah Osei', instruction: 'Adopt the enterprise delivery maturity rubric',
      summary: 'Seventeen dimensions, Levels 0 to 5, from the enterprise standard.', changes: [], impact: 'First version: every team scored against it.' },
    { version: 'v1.1', at: '2026-07-03T09:00:00.000Z', by: 'Farah Osei', instruction: 'Raise the bar for Level 4 on Source Control & Traceability: every production change links a ticket',
      summary: 'Level 4 on Source Control & Traceability now asks that every production change links a ticket.',
      changes: [{ kind: 'raise-bar', dimension_id: '4', level: 4, before: '(no such criterion)', after: 'Every production change links a ticket.', criterion: 'Every production change links a ticket.' }],
      impact: 'Re-scored at the time: one team (Data Platform) would have fallen from Level 4 to Level 3; it was scored on the new text from Q3.' },
  ] },
});

/** How each reviewer writes to a team: the drafter writes feedback in this voice. */
export interface ReviewerVoice { name: string; opening: string; closing: string; style: 'direct' | 'warm' | 'formal' }
export const REVIEWER_VOICES: ReviewerVoice[] = [
  { name: 'Jonas Lindqvist', style: 'direct', opening: 'Thanks for the time this cycle. Short version first, then the detail.', closing: 'Send the artifacts when you have them and I will re-score the same week. — Jonas' },
  { name: 'Asha Nair', style: 'warm', opening: 'Thank you all for the conversations this cycle; it was clear how much has changed for you since the last review.', closing: 'Happy to walk through any of this on a call. Best, Asha' },
  { name: 'Farah Osei', style: 'formal', opening: 'Please find below the outcome of this cycle\'s assessment and the program\'s recommendations.', closing: 'Regards, Farah Osei, Delivery Maturity Program' },
];

/** Feedback a reviewer sent a team (the end of the loop before Reports). */
export interface SentFeedback {
  id: string; teamId: string; cycle: string; subject: string; body: string;
  remediation: Array<{ dimension_id: string; title: string; detail: string }>;
  by: string; at: string;
}
export const sentFeedbackFixture = defineFixture<SentFeedback>({
  key: 'assessment-sent-feedback',
  scenarios: { default: () => [
    { id: 'fb-q3-northstar', teamId: 'TEAM-001', cycle: '2026-Q3', by: 'Jonas Lindqvist', at: '2026-09-26T10:00:00.000Z',
      subject: 'Northstar Payments: Q3 assessment outcome',
      body: 'Thanks for the time this cycle. Short version first, then the detail.\n\nSource control moved to Level 4: both repositories now use the branch-protection template and every change links a ticket. Release management stays at Level 2 until we see the checklist in use.\n\nSend the artifacts when you have them and I will re-score the same week. — Jonas',
      remediation: [{ dimension_id: '12', title: 'Use the release checklist on the next three releases', detail: 'Attach the filled checklist to each release ticket.' }] },
    { id: 'fb-q3-checkout', teamId: 'TEAM-003', cycle: '2026-Q3', by: 'Asha Nair', at: '2026-09-27T09:00:00.000Z',
      subject: 'Checkout Experience: Q3 assessment outcome',
      body: 'Thank you all for the conversations this cycle.\n\nAutomated testing and security testing held at Level 3 and Level 2. The replatform plan mentions porting the Cypress suite; we will look for it next quarter.\n\nHappy to walk through any of this on a call. Best, Asha',
      remediation: [{ dimension_id: '5', title: 'Port the Cypress suite to the new storefront stack', detail: 'Run it in the merge pipeline before the Q4 review.' }] },
  ] },
});
