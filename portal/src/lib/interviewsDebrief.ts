// The debrief on the portal side (docs/interviews-tenant-plan.md decisions 6, 14, 15; rows I5.4, I5.5; contract E4): what
// the page reads (GET /api/interviews/candidates/:id/debrief), the hiring manager's one write (POST
// /api/interviews/applications/:id/stage), and the pure model of the side-by-side table. The server decides who reads
// and who decides (middleware lib/interviews/debrief/); this only lays out what people wrote, next to each other, and
// never adds anything of its own: no average, no total, no order of who scored higher (decision 6).
//
// The recap (contract E3) is read in place from the round's `recapPath`; its shape is RECAP's and is mirrored here.

import { INTERVIEWS_API, type ApplicationStage, type InterviewState, type PersonRef, type Recommendation, type RoundType } from './interviews.ts';
import { plural } from './plural.ts';
import { writeJson } from './writeJson.ts';
import { adviceShownLine, type StoredMiloAdvice } from './interviewsMiloAdvice.ts';

export type Decision = 'advance' | 'hold' | 'reject';
export type Rating = 1 | 2 | 3 | 4;
export type Anchors = Record<Rating, string>;

export interface DebriefScorecard {
  id: string;
  interviewer: PersonRef;
  version: number;
  submittedAt: string;
  recommendation: Recommendation;
  summary: string;
  ratings: Array<{ competencyId: string; competency: string; rating: Rating; note: string }>;
  changedAfterRecap: boolean;
  correctionReason: string | null;
  earlierVersions: number;
  /** A board round: the red flags this version ticked; absent when none. */
  redFlagsSeen?: string[];
  /** Milo's recommendation as the author was shown it when submitting this version; only while the setting is on (ledger C-9). */
  miloAdvice?: StoredMiloAdvice;
}

export interface DebriefRound {
  interviewId: string;
  name: string;
  type: RoundType;
  minutes: number;
  state: InterviewState;
  lead: PersonRef;
  panel: PersonRef[];
  scheduledAt: string | null;
  endedAt: string | null;
  scorecards: DebriefScorecard[];
  /** The red flags ticked on the round's submitted scorecards, each once with who ticked it; empty when none. */
  redFlags: Array<{ text: string; by: PersonRef[] }>;
  due: PersonRef[];
  /** Scorecards waived on this round (ledger C-29): whose, by whom, when and why; `closed` when the application's closing waived it. */
  waived: Array<{ interviewer: PersonRef; by: PersonRef; at: string; reason: string; closed: boolean }>;
  /** The round's revision, and whether the viewer may waive what is still due on it (the recruiter, an admin). */
  revision: number;
  mayWaive: boolean;
  recapPath: string | null;
  recordPath: string | null;
}

export interface DebriefMove {
  stage: ApplicationStage;
  at: string;
  by: string | null;
  byName: string | null;
  reason: string | null;
  decision: Decision | null;
  scorecardsMissing: number | null;
}

export interface DebriefDecide {
  options: Array<{ decision: Decision; to: ApplicationStage; allowed: boolean; refusal: string | null }>;
  scorecardsMissing: number;
  limits: { reasonMin: number; reasonMax: number };
}

export interface DebriefApplication {
  applicationId: string;
  opening: { id: string; title: string; team: string };
  stage: ApplicationStage;
  history: DebriefMove[];
  basedOn: number;
  competencies: Array<{ id: string; name: string; anchors: Anchors }>;
  rounds: DebriefRound[];
  decide: DebriefDecide | null;
  /** Why there is no decision control, and who can change that (middleware debrief/view.ts); null exactly when `decide` is set. */
  noDecision?: { reason: 'no-hiring-manager' | 'not-the-hiring-manager'; message: string } | null;
  /** Where the panel agrees and differs, with the recap's quotes, and what is open for the next round (middleware debrief/panel-read.ts). */
  panelRead?: PanelRead;
}

export interface CompetencyRead {
  competencyId: string;
  competency: string;
  ratings: Array<{ by: string; round: string; rating: 1 | 2 | 3 | 4 }>;
  verdict: 'agree-strong' | 'agree-weak' | 'split' | 'one-voice' | 'unrated';
  line: string;
  evidence: Array<{ text: string; quote: string; where: string }>;
}

export interface PanelRead {
  competencies: CompetencyRead[];
  agree: string[];
  differ: string[];
  openForNext: string[];
  recommendations: { yes: number; no: number };
}

/** The chip a competency's read wears. */
export const VERDICT_CHIP: Readonly<Record<CompetencyRead['verdict'], { label: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }>> = {
  'agree-strong': { label: 'Agree: strong', tone: 'success' },
  'agree-weak': { label: 'Agree: below the bar', tone: 'danger' },
  split: { label: 'Split', tone: 'warning' },
  'one-voice': { label: 'One rating', tone: 'neutral' },
  unrated: { label: 'Not rated', tone: 'neutral' },
};

export interface DebriefView {
  candidate: { id: string; name: string; headline: string };
  applications: DebriefApplication[];
}

/** E3, as RECAP serves it. */
export interface RecapBody {
  state: 'ready' | 'none' | 'no-transcript' | 'paused';
  paused: null | 'budget';
  writtenAt: string | null;
  competencies: Array<{ id: string; name: string; evidence: Array<{ text: string; source: { kind: 'transcript'; seq: number; quote: string } | { kind: 'pad' | 'run' | 'board'; label: string; quote: string } }> }>;
  notCovered: Array<{ id: string; name: string }>;
}

export const debriefHref = (candidateId: string): string => `/interviews/candidates/${encodeURIComponent(candidateId)}/debrief`;
export const debriefApi = (candidateId: string): string => `${INTERVIEWS_API}/candidates/${encodeURIComponent(candidateId)}/debrief`;

/** Who opens a debrief: the recruiter, the hiring manager and the admin. An interviewer is never sent there. */
export const readsDebrief = (role: string | undefined): boolean => role === 'recruiter' || role === 'hiring-manager' || role === 'admin';

// ── words ────────────────────────────────────────────────────────────────────

/** The three choices as the hiring manager reads them. */
export const DECISION_CHOICES: Readonly<Record<Decision, string>> = {
  advance: 'Advance to an offer', hold: 'Put on hold', reject: 'Do not move forward',
};

/** A recorded decision in the history. */
export const DECISION_DONE: Readonly<Record<Decision, string>> = { advance: 'Advanced', hold: 'Put on hold', reject: 'Not moving forward' };

export const decisionTone = (d: Decision): 'success' | 'caution' | 'neutral' => (d === 'advance' ? 'success' : d === 'hold' ? 'caution' : 'neutral');

/** "2 scorecards were still due", or null when none were. */
export function missingLine(n: number | null, tense: 'now' | 'then' = 'then'): string | null {
  if (!n) return null;
  return `${plural(n, 'scorecard')} ${tense === 'now' ? (n === 1 ? 'is' : 'are') : (n === 1 ? 'was' : 'were')} still due`;
}

/** One line under a round with nothing to read side by side yet. */
export function roundEmptyLine(r: Pick<DebriefRound, 'state' | 'due' | 'scorecards'> & { waived?: DebriefRound['waived'] }): string | null {
  if (r.scorecards.length) return null;
  if (r.state === 'declined' || r.state === 'cancelled') return 'This round did not go ahead.';
  if (!r.due.length && r.waived?.length) return 'No scorecard is in: every one owed on this round was waived.';
  if (!r.due.length) return 'This round has not been held yet.';
  return `Nothing is in yet. Due from ${r.due.map((p) => p.name).join(' and ')}.`;
}

/** Who still owes a scorecard on a round where others are in. */
export function dueLine(r: Pick<DebriefRound, 'due' | 'scorecards'>): string | null {
  return r.scorecards.length && r.due.length ? `Still due from ${r.due.map((p) => p.name).join(' and ')}.` : null;
}

/** What a reader should know about one scorecard beyond its ratings: a recap change, a correction, earlier versions. */
export function scorecardNotes(s: DebriefScorecard): string[] {
  const out: string[] = [];
  if (s.changedAfterRecap) out.push(`${s.interviewer.name} changed a rating after reading Milo's recap.`);
  if (s.correctionReason) out.push(`${s.interviewer.name} corrected this in version ${s.version}: ${s.correctionReason}`);
  if (s.earlierVersions) out.push(`${plural(s.earlierVersions, 'earlier version')} of ${s.interviewer.name}'s scorecard ${s.earlierVersions === 1 ? 'is' : 'are'} kept on the scorecard page.`);
  return out;
}

/** What Milo recommended to each author as they submitted the version shown (ledger C-9); none while the setting is off. */
export function miloAdviceLines(r: Pick<DebriefRound, 'scorecards'>): string[] {
  return r.scorecards.flatMap((s) => (s.miloAdvice ? [adviceShownLine(s.interviewer.name, s.version, s.miloAdvice)] : []));
}

/** The round's ticked red flags, one sentence each: the flag and who ticked it. None when nobody ticked one. */
export function redFlagLines(r: Pick<DebriefRound, 'redFlags'>): string[] {
  return (r.redFlags ?? []).map((f) => `Red flag: ${f.text.replace(/[.\s]+$/, '')}, ticked by ${f.by.map((p) => p.name).join(' and ')}.`);
}

/** The recap's state in one sentence, or null when there is evidence to show. */
export function recapLine(r: RecapBody): string | null {
  switch (r.state) {
    case 'ready': return r.competencies.some((c) => c.evidence.length) ? null : 'Milo found nothing to quote for these competencies.';
    case 'none': return 'Milo\'s recap has not been written for this round yet.';
    case 'no-transcript': return 'This round ran without a transcript, so Milo wrote no recap.';
    case 'paused': return 'Milo\'s recap is paused because this opening\'s budget is spent.';
  }
}

// ── the side-by-side table ──────────────────────────────────────────────────

export interface SideColumn { id: string; interviewer: PersonRef; version: number }

export type SideCell =
  | { kind: 'rating'; rating: Rating; anchor: string; note: string }
  | { kind: 'recommendation'; recommendation: Recommendation }
  | { kind: 'summary'; text: string }
  | { kind: 'none' };

export interface SideRow { id: string; label: string; cells: Record<string, SideCell> }

/**
 * One row per competency in the kit's order, one column per scorecard in seat order, then the recommendation and the
 * summary. A competency a scorecard has no rating for is an empty cell, never a guess. Nothing is summed or ordered by
 * how high anyone scored.
 */
export function sideBySide(round: Pick<DebriefRound, 'scorecards'>, competencies: DebriefApplication['competencies']): { columns: SideColumn[]; rows: SideRow[] } {
  const columns = round.scorecards.map((s) => ({ id: s.id, interviewer: s.interviewer, version: s.version }));
  const rows: SideRow[] = competencies.map((c) => ({
    id: `competency:${c.id}`, label: c.name,
    cells: Object.fromEntries(round.scorecards.map((s) => {
      const r = s.ratings.find((x) => x.competencyId === c.id);
      return [s.id, r ? { kind: 'rating', rating: r.rating, anchor: c.anchors[r.rating] ?? '', note: r.note } : { kind: 'none' }] as const;
    })),
  }));
  rows.push({ id: 'recommendation', label: 'Recommendation', cells: Object.fromEntries(round.scorecards.map((s) => [s.id, { kind: 'recommendation', recommendation: s.recommendation }] as const)) });
  rows.push({ id: 'summary', label: 'Summary', cells: Object.fromEntries(round.scorecards.map((s) => [s.id, { kind: 'summary', text: s.summary }] as const)) });
  return { columns, rows };
}

export interface AppColumn extends SideColumn { roundId: string; roundName: string; firstInRound: boolean }

/**
 * One table for an application (decision 15): the competencies down the side, then across each round as a group with one
 * column per scorecard in seat order, then the recommendation and the summary. A round with no scorecard has no column
 * (the page says why under the table). Same cells as `sideBySide`; nothing is summed or ordered by how high anyone scored.
 */
export function applicationSideBySide(rounds: Array<Pick<DebriefRound, 'interviewId' | 'name' | 'scorecards'>>, competencies: DebriefApplication['competencies']): { columns: AppColumn[]; rows: SideRow[] } {
  const columns: AppColumn[] = [];
  let rows: SideRow[] = [];
  for (const r of rounds) {
    const part = sideBySide(r, competencies);
    part.columns.forEach((c, i) => columns.push({ ...c, roundId: r.interviewId, roundName: r.name, firstInRound: i === 0 }));
    rows = part.rows.map((row, i) => ({ ...row, cells: { ...(rows[i]?.cells ?? {}), ...row.cells } }));
  }
  if (!rows.length) rows = sideBySide({ scorecards: [] }, competencies).rows;
  return { columns, rows };
}

// ── the decision ────────────────────────────────────────────────────────────

/** The confirmation: what is recorded, under whose name, and once more if a scorecard is still due. */
export function confirmQuestion(decide: Pick<DebriefDecide, 'scorecardsMissing'>, decision: Decision, who: string): string {
  const missing = missingLine(decide.scorecardsMissing, 'now');
  return [
    missing ? `${missing}. You can decide now; the debrief will show it was decided without them.` : null,
    `Record "${DECISION_CHOICES[decision]}" under your name, ${who}? It cannot be edited; a later decision is a new entry.`,
  ].filter(Boolean).join(' ');
}

/** What the reason prompt refuses before the server does. */
export function reasonProblem(text: string, limits: DebriefDecide['limits']): string | null {
  const t = text.trim();
  if (t.length < limits.reasonMin) return 'Say why in a sentence. Your reason is recorded with the decision.';
  if (t.length > limits.reasonMax) return `Keep the reason under ${limits.reasonMax} characters.`;
  return null;
}

export type DecideOutcome = { ok: true; view: DebriefView | null } | { ok: false; error: string; stale: boolean; view: DebriefView | null };

export async function decideStage(applicationId: string, body: { decision: Decision; reason: string; basedOn: number }): Promise<DecideOutcome> {
  const r = await writeJson<{ debrief?: DebriefView | null; fields?: Array<{ message: string }> }>(
    `${INTERVIEWS_API}/applications/${encodeURIComponent(applicationId)}/stage`, 'POST', body);
  if (r.ok) return { ok: true, view: r.data?.debrief ?? null };
  return { ok: false, error: r.data?.fields?.[0]?.message ?? r.error ?? 'The decision could not be recorded. Try again.', stale: r.status === 409, view: r.data?.debrief ?? null };
}

export const WAIVE_LIMITS = { reasonMin: 10, reasonMax: 1000 } as const;

/** The waiver's reason as typed, in words when it does not do; null when it does. */
export function waiveReasonProblem(reason: string): string | null {
  const r = reason.trim();
  if (r.length < WAIVE_LIMITS.reasonMin) return 'Say why in a sentence. Your reason is shown on the debrief.';
  if (r.length > WAIVE_LIMITS.reasonMax) return `Keep the reason under ${WAIVE_LIMITS.reasonMax} characters.`;
  return null;
}

/** One line per waived scorecard: "Wen Zhao's scorecard was waived by Greta Lindqvist: why." */
export const waivedLine = (w: DebriefRound['waived'][number]): string =>
  (w.closed ? `${w.interviewer.name}'s scorecard was closed when ${w.by.name} closed the application. ${w.reason}`
    : `${w.interviewer.name}'s scorecard was waived by ${w.by.name}: ${w.reason}`);

/** The recruiter waives a scorecard a seat owes (middleware routes/interviews/waive.ts). */
export async function waiveScorecard(interviewId: string, body: { interviewerId: string; reason: string; revision: number }): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await writeJson<{ fields?: Array<{ message: string }> }>(`${INTERVIEWS_API}/interviews/${encodeURIComponent(interviewId)}/waive`, 'POST', { ...body, reason: body.reason.trim() });
  if (r.ok) return { ok: true };
  return { ok: false, error: r.data?.fields?.[0]?.message ?? r.error ?? 'The scorecard could not be waived. Try again.' };
}
