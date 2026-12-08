// An opening's kit on the portal side (docs/interviews-tenant-plan.md, rows I1.3 and I1.8): the shapes
// GET /api/interviews/openings[/:id] answers, the editor's pure helpers, and the two writes. The server
// checks every kit (middleware lib/interviews/kit.ts) and answers each problem as one sentence on a path
// (`questions.2.prompt`); the editor shows it on that field. Ids are made here so a new question can
// probe a new competency before either is saved, and are never shown.

import { INTERVIEWS_API, dateLabel, type OpeningRow, type RoundType } from './interviews.ts';
import { writeJson } from './writeJson.ts';
import type { KitDesignQuestion, KitRedFlag } from './interviewsAnswerKey.ts';

export type PadLanguage = 'python' | 'swift' | 'javascript' | 'typescript' | 'java' | 'go' | 'cpp';
export const PAD_LANGUAGES: readonly PadLanguage[] = ['python', 'swift', 'javascript', 'typescript', 'java', 'go', 'cpp'];
export const PAD_LANGUAGE_LABELS: Readonly<Record<PadLanguage, string>> = {
  python: 'Python', swift: 'Swift', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java', go: 'Go', cpp: 'C++',
};
export type OpeningState = 'open' | 'paused' | 'closed';
export const OPENING_STATE_LABELS: Readonly<Record<OpeningState, string>> = { open: 'Open', paused: 'Paused', closed: 'Closed' };
export const OPENING_STATE_TONES: Readonly<Record<OpeningState, 'success' | 'warning' | 'neutral'>> = { open: 'success', paused: 'warning', closed: 'neutral' };

/** Only an open opening takes a new candidate or a new round (the server refuses the rest with 409; C-33, CA-24). */
export const openingTakesWork = (state: OpeningState): boolean => state === 'open';

const count = (n: number, one: string, many: string): string => (n === 0 ? `no ${many}` : n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * The save prompt's question when the state moves to paused or closed (C-33, CA-24): what the opening still has, and that it
 * continues; closing cancels nothing. Null for any other change. `candidates` and `scheduled` are the opening's counts.
 */
export function openingStateQuestion(from: OpeningState, to: OpeningState, candidates: number, scheduled: number): string | null {
  if (from === to || to === 'open') return null;
  const verb = to === 'closed' ? 'Close' : 'Pause';
  const told = to === 'closed' && scheduled > 0 ? ' The people on those rounds and the hiring manager are told.' : '';
  return `${verb} this opening? It still has ${count(candidates, 'candidate', 'candidates')} and ${count(scheduled, 'scheduled round', 'scheduled rounds')}. `
    + `They continue: ${to === 'closed' ? 'closing' : 'pausing'} cancels nothing, and nobody new can be added or assigned a round until it is open again.${told}`;
}

/**
 * A round, with the competencies it assesses (ids, in the kit's order). The server names them for every round it
 * answers (a kit saved before rounds named theirs reads as all of them), so the editor always saves the list; a new
 * round starts with none and the server asks for at least one. A technical round names its surface (pad or board).
 */
export interface KitRound {
  id: string; name: string; type: RoundType; minutes: number; surface?: 'pad' | 'board'; competencyIds: string[];
  /** The line the interviewer reads to the candidate when the round starts. Absent: the one the round offers (`offeredIntro`). */
  intro?: string;
}

/** The lines a round offers when the kit gives it none of its own (the server's kit.ts `roundIntro` reads the same ones). */
export const TECHNICAL_ROUND_INTRO = "If you'd like help, just say 'Hey Milo'. Milo can add test cases for you to speed things up.";
export const BOARD_ROUND_INTRO = "If you'd like help, just say 'Hey Milo'.";
export const INTRO_MAX = 240;
/** What the interviewer reads out if the round's own line is left empty: a technical round's default; a behavioural round has none. */
export const offeredIntro = (round: Pick<KitRound, 'type' | 'surface'>): string | null =>
  (round.type === 'technical' ? (round.surface === 'board' ? BOARD_ROUND_INTRO : TECHNICAL_ROUND_INTRO) : null);
export interface KitCompetency { id: string; name: string; lookFor: string; anchors: { 1: string; 2: string; 3: string; 4: string } }
export interface KitQuestion {
  id: string;
  prompt: string;
  followUps: string[];
  competencyId: string;
  roundType: RoundType;
  starter?: Partial<Record<PadLanguage, string>>;
  /** A board round question's starting board (WHITEBOARD-PLAN step 2). */
  board?: { name: string; elements: Array<Record<string, unknown>> };
  /** A system design question's expected clarifying questions (the coach nudges the lead when none was asked). */
  clarifying?: string[];
  /** The answer key (lib/interviewsAnswerKey.ts): the interviewers' reference design, the design questions with answers, the red flags. Never the candidate's. */
  providedDesign?: { name: string; elements: Array<Record<string, unknown>> };
  designQuestions?: KitDesignQuestion[];
  redFlags?: KitRedFlag[];
  /** A coding question's reference solution and expected values (row C-8): the interviewers' only; Milo checks his test cases against the expected values. */
  referenceSolution?: string;
  expectedValues?: KitExpectedValue[];
}
/** One expected value: the arguments as a JSON list and the output as JSON. */
export interface KitExpectedValue { input: string; output: string }
export interface OpeningKit { rounds: KitRound[]; competencies: KitCompetency[]; questions: KitQuestion[] }

/** GET /openings: a row gains the kit at a glance. */
export interface OpeningListRow extends OpeningRow {
  kitSize: { competencies: number; questions: Record<RoundType, number> };
}
/** GET /openings/:id. */
export interface OpeningRecord extends OpeningListRow {
  competencies: KitCompetency[];
  questions: KitQuestion[];
  /** Sent only to the people who may read the opening's money (recruiter, its hiring manager, admin). */
  budgetCapUsd?: number | null;
  revision: number;
  /** Ledger C-18: the opening this kit was copied from (its title then) and when; absent when the kit started empty. */
  kitCopiedFrom?: KitCopiedFrom;
}
export interface KitCopiedFrom { openingId: string; title: string; at: string }

export interface OpeningDetails {
  title: string;
  level: string;
  team: string;
  location: string;
  hiringManagerId: string | null;
  state: OpeningState;
  /** The opening's spending cap across all its interviews; null = none set, and nothing that costs money starts (row I0.6). */
  budgetCapUsd: number | null;
  /** The cap per interview; null = the deployment's default. */
  interviewCapUsd: number | null;
}

/** GET /openings/:id/spend (row I0.6): the recruiter's, the hiring manager's and the admin's view of the opening's money. */
export interface OpeningMoney {
  capUsd: number | null;
  interviewCapUsd: number | null;
  defaultInterviewCapUsd: number;
  effectiveInterviewCapUsd: number;
  spentUsd: number;
  heldUsd: number;
  leftUsd: number | null;
  unknownCount: number;
}

/** Who reads an opening's money: never an interviewer (the server answers them not-found). */
export const readsOpeningMoney = (role: string | null | undefined): boolean => role === 'recruiter' || role === 'hiring-manager' || role === 'admin';

export const openingMoneyPath = (openingId: string): string => `${INTERVIEWS_API}/openings/${encodeURIComponent(openingId)}/spend`;

const usd = (n: number): string => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The no-cap warning (gap audit 2026-11-20 §10): the opening page's money row, and one alert on Assign and Prepare. */
export const NO_SPENDING_CAP_WARNING = 'No spending cap yet: nothing that costs money can start in these interviews';
/** How to set one: the recruiter, on the Details tab of the opening's editor; anyone else is told who does. */
export const noSpendingCapFix = (canEdit: boolean): string =>
  (canEdit ? 'Set one on the Details tab of the opening\'s editor.' : 'Ask the recruiter to set one in the opening\'s details before the interview.');

/** The money row's items: "Spending cap $150.00 · $0.00 spent · $0.00 set aside · $150.00 left · Up to $10.00 per interview". */
export function moneyLine(m: OpeningMoney): string[] {
  if (m.capUsd == null) return [NO_SPENDING_CAP_WARNING, `Up to ${usd(m.effectiveInterviewCapUsd)} per interview`];
  return [
    `Spending cap ${usd(m.capUsd)}`, `${usd(m.spentUsd)} spent`, `${usd(m.heldUsd)} set aside`, `${usd(m.leftUsd ?? 0)} left`,
    `Up to ${usd(m.effectiveInterviewCapUsd)} per interview${m.interviewCapUsd == null ? ' (the default)' : ''}`,
    ...(m.unknownCount ? [`${m.unknownCount} ${m.unknownCount === 1 ? 'cost' : 'costs'} not known yet`] : []),
  ];
}

export interface FieldProblem { path: string; message: string }

/** Only a technical round has the code pad; a behavioural round never does (row I1.8). */
export const roundHasPad = (type: RoundType): boolean => type === 'technical';
export const padLine = (type: RoundType): string => (roundHasPad(type) ? 'Code pad' : 'No code pad');

export const kitOf = (o: Pick<OpeningRecord, 'rounds' | 'competencies' | 'questions'>): OpeningKit =>
  structuredClone({ rounds: o.rounds, competencies: o.competencies, questions: o.questions });

/** The details form's values; the cap per interview comes from the opening's money (the record does not carry it). */
export const detailsOf = (o: OpeningRecord, interviewCapUsd: number | null = null): OpeningDetails => ({
  title: o.title, level: o.level, team: o.team, location: o.location, hiringManagerId: o.hiringManager?.id ?? null, state: o.state,
  budgetCapUsd: o.budgetCapUsd ?? null, interviewCapUsd,
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── a new opening's kit copied from another (ledger C-18) ───────────────────

/** The picker's value for "Start empty", its default. */
export const START_EMPTY = '';
type KitSource = Pick<OpeningListRow, 'id' | 'title' | 'rounds' | 'kitSize'>;
const questionsIn = (o: KitSource) => o.kitSize.questions.technical + o.kitSize.questions.behavioural;

/** "Start empty", then every opening the person may read (GET /openings is already their scope), by title, with its question count. */
export function kitSourceOptions(openings: readonly KitSource[]): Array<{ value: string; label: string }> {
  return [{ value: START_EMPTY, label: 'Start empty' }, ...[...openings].sort((a, b) => a.title.localeCompare(b.title)).map((o) => ({
    value: o.id, label: `${o.title} (${o.rounds.length || questionsIn(o) ? plural(questionsIn(o), 'question') : 'no kit yet'})`,
  }))];
}

/** The picker's hint: how big the chosen kit is and what is copied, or that the kit starts empty. */
export function kitSourceHint(openings: readonly KitSource[], chosen: string): string {
  const o = chosen ? openings.find((x) => x.id === chosen) : undefined;
  if (!o) return 'The kit starts empty: you add its rounds, competencies and questions next.';
  return `Its kit has ${plural(questionsIn(o), 'question')} across ${plural(o.rounds.length, 'round')} and ${plural(o.kitSize.competencies, 'competency', 'competencies')}. They are copied in; its candidates and people are not.`;
}

/** The kit page's line for a copied kit, "Copied from Senior Backend Engineer, 28 Nov"; null for a kit started empty. */
export function kitCopiedLine(from: KitCopiedFrom | undefined, nowMs: number = Date.now()): string | null {
  return from ? `Copied from ${from.title}, ${dateLabel(from.at, nowMs)}` : null;
}

/** "3 rounds · 6 questions" — the Openings table's kit cell; kitTitle says the rest. */
export function kitLine(row: Pick<OpeningListRow, 'rounds' | 'kitSize'>): string {
  if (row.rounds.length === 0) return 'No kit yet';
  const { technical, behavioural } = row.kitSize.questions;
  return `${plural(row.rounds.length, 'round')} · ${technical + behavioural ? plural(technical + behavioural, 'question') : 'no questions'}`;
}

/** "4 technical and 2 behavioural questions; 5 competencies. Coding 60 min · …" — the kit cell's title. */
export function kitTitle(row: Pick<OpeningListRow, 'rounds' | 'kitSize'>): string {
  const { technical, behavioural } = row.kitSize.questions;
  return `${technical} technical and ${behavioural} behavioural ${technical + behavioural === 1 ? 'question' : 'questions'}; ${plural(row.kitSize.competencies, 'competency', 'competencies')}. ${roundsLine(row.rounds)}`;
}

/** "Coding 60 min · System design 60 min" for a title attribute. */
export const roundsLine = (rounds: readonly KitRound[]): string => rounds.map((r) => `${r.name} ${r.minutes} min`).join(' · ');

/** "Python, Go" — the languages a question has starter code in. */
export const starterLine = (q: KitQuestion): string =>
  PAD_LANGUAGES.filter((l) => q.starter?.[l] !== undefined).map((l) => PAD_LANGUAGE_LABELS[l]).join(', ');

/** A fresh id for a new item: `<prefix>-` and six letters or digits, not one of `taken`. */
export function newId(prefix: 'rd' | 'c' | 'q', taken: ReadonlySet<string>, random: () => number = Math.random): string {
  for (;;) {
    const id = `${prefix}-${Array.from({ length: 6 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)]).join('')}`;
    if (!taken.has(id)) return id;
  }
}

/** The list with item `index` moved one place up (-1) or down (1); unchanged at either end. */
export function moved<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

export const blankRound = (id: string, type: RoundType = 'technical'): KitRound => ({ id, name: '', type, minutes: type === 'technical' ? 60 : 45, competencyIds: [] });

/** The round's list with `competencyId` ticked or unticked, kept in the kit's order. */
export function toggledCompetency(kit: Pick<OpeningKit, 'competencies'>, round: Pick<KitRound, 'competencyIds'>, competencyId: string): string[] {
  const on = new Set(round.competencyIds);
  if (on.has(competencyId)) on.delete(competencyId); else on.add(competencyId);
  return kit.competencies.map((c) => c.id).filter((id) => on.has(id));
}

/**
 * The kit without competency `id`, unticked from every round that assessed it. Whether it may go is the server's
 * "in use" rule (a competency rated on a scorecard stays); a round left with none is refused there too.
 */
export const withoutCompetency = (kit: OpeningKit, id: string): OpeningKit => ({
  ...kit,
  competencies: kit.competencies.filter((c) => c.id !== id),
  rounds: kit.rounds.map((r) => (r.competencyIds.includes(id) ? { ...r, competencyIds: r.competencyIds.filter((x) => x !== id) } : r)),
});
export const blankCompetency = (id: string): KitCompetency => ({ id, name: '', lookFor: '', anchors: { 1: '', 2: '', 3: '', 4: '' } });
export const blankQuestion = (id: string, roundType: RoundType, competencyId: string): KitQuestion => ({ id, prompt: '', followUps: [], competencyId, roundType });

/** What changed between the saved kit and the draft, for the save and discard prompts ("1 question added"). */
export function kitChanges(before: OpeningKit, after: OpeningKit): string[] {
  const out: string[] = [];
  const list = <T extends { id: string }>(a: readonly T[], b: readonly T[], one: string, many: string) => {
    const was = new Map(a.map((x) => [x.id, x]));
    const now = new Set(b.map((x) => x.id));
    const added = b.filter((x) => !was.has(x.id)).length;
    const removed = a.filter((x) => !now.has(x.id)).length;
    const edited = b.filter((x) => was.has(x.id) && JSON.stringify(was.get(x.id)) !== JSON.stringify(x)).length;
    if (added) out.push(`${plural(added, one, many)} added`);
    if (edited) out.push(`${plural(edited, one, many)} edited`);
    if (removed) out.push(`${plural(removed, one, many)} removed`);
    const kept = a.filter((x) => now.has(x.id)).map((x) => x.id);
    const order = b.filter((x) => was.has(x.id)).map((x) => x.id);
    if (!added && !removed && kept.join() !== order.join()) out.push(`${many} reordered`);
  };
  list(before.rounds, after.rounds, 'round', 'rounds');
  list(before.competencies, after.competencies, 'competency', 'competencies');
  list(before.questions, after.questions, 'question', 'questions');
  return out;
}

/**
 * Someone else saved the kit while this draft was open (CA-30): their kit with this draft's edits laid on top. A row
 * only this draft changed (added, edited or removed) takes the draft's change; a row both changed, or one they removed
 * that this draft edited, keeps theirs and counts as a clash, for the person to look at again. Their order stands; rows
 * this draft added go at the end of their list.
 */
export function rebaseKit(base: OpeningKit, mine: OpeningKit, theirs: OpeningKit): { kit: OpeningKit; clashes: number } {
  let clashes = 0;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const list = <T extends { id: string }>(b: readonly T[], m: readonly T[], t: readonly T[]): T[] => {
    const was = new Map(b.map((x) => [x.id, x]));
    const mineBy = new Map(m.map((x) => [x.id, x]));
    const theirsBy = new Map(t.map((x) => [x.id, x]));
    const out: T[] = [];
    for (const row of t) {
      const before = was.get(row.id);
      const my = mineBy.get(row.id);
      if (!before) { out.push(row); continue; } // theirs alone added it
      const theyChanged = !same(before, row);
      if (!my) { if (theyChanged) { clashes++; out.push(row); } continue; } // removed here
      if (same(before, my)) { out.push(row); continue; } // untouched here
      if (theyChanged && !same(row, my)) clashes++;
      out.push(theyChanged ? row : my);
    }
    for (const row of m) {
      if (was.has(row.id)) { if (!theirsBy.has(row.id) && !same(was.get(row.id), row)) clashes++; continue; }
      if (!theirsBy.has(row.id)) out.push(row); // added here
    }
    return out;
  };
  const kit = {
    rounds: list(base.rounds, mine.rounds, theirs.rounds),
    competencies: list(base.competencies, mine.competencies, theirs.competencies),
    questions: list(base.questions, mine.questions, theirs.questions),
  };
  return { kit, clashes };
}

/** The opening as it is saved now, for laying a stale draft on (CA-30). Null on any failure. */
export async function readOpening(openingId: string): Promise<OpeningRecord | null> {
  try {
    const r = await fetch(`${INTERVIEWS_API}/openings/${encodeURIComponent(openingId)}`, { credentials: 'include' });
    if (!r.ok) return null;
    return ((await r.json()) as { opening?: OpeningRecord }).opening ?? null;
  } catch { return null; }
}

export const detailsChanged = (a: OpeningDetails, b: OpeningDetails): boolean => JSON.stringify(a) !== JSON.stringify(b);

/** "1 question added · the details" — a change list for a prompt, or null when nothing changed. */
export function changesLine(kit: readonly string[], details: boolean): string | null {
  const parts = [...kit, ...(details ? ['details edited'] : [])];
  if (!parts.length) return null;
  const line = parts.join(' · ');
  return line[0]!.toUpperCase() + line.slice(1);
}

/** The server's problems by path, and the paths each list's rows have problems on (to mark the row). */
export function problemsByPath(problems: readonly FieldProblem[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of problems) if (!m.has(p.path)) m.set(p.path, p.message);
  return m;
}
/** Row positions in `list` with a problem on any of their fields. */
export function rowsWithProblems(problems: ReadonlyMap<string, string>, list: 'rounds' | 'competencies' | 'questions'): Set<number> {
  const rows = new Set<number>();
  for (const path of problems.keys()) {
    const m = new RegExp(`^${list}\\.(\\d+)\\.`).exec(path);
    if (m) rows.add(Number(m[1]));
  }
  return rows;
}

// ── the writes ──────────────────────────────────────────────────────────────

export type SaveOutcome =
  | { ok: true; opening: OpeningRecord }
  | { ok: false; error: string; fields: FieldProblem[]; stale: boolean };

async function put(path: string, body: unknown): Promise<SaveOutcome> {
  const r = await writeJson<{ opening?: OpeningRecord; fields?: FieldProblem[] }>(`${INTERVIEWS_API}${path}`, 'PUT', body);
  if (r.ok && r.data?.opening) return { ok: true, opening: r.data.opening };
  return { ok: false, error: r.error ?? 'The change could not be saved. Try again.', fields: r.data?.fields ?? [], stale: r.status === 409 };
}

export const saveKit = (openingId: string, revision: number, kit: OpeningKit): Promise<SaveOutcome> =>
  put(`/openings/${encodeURIComponent(openingId)}/kit`, { revision, kit });

export const saveDetails = (openingId: string, revision: number, details: OpeningDetails): Promise<SaveOutcome> =>
  put(`/openings/${encodeURIComponent(openingId)}/details`, { revision, ...details });

export async function createOpening(details: OpeningDetails, kitFromOpeningId: string = START_EMPTY): Promise<SaveOutcome> {
  const body = kitFromOpeningId ? { ...details, kitFromOpeningId } : details;
  const r = await writeJson<{ opening?: OpeningRecord; fields?: FieldProblem[] }>(`${INTERVIEWS_API}/openings`, 'POST', body);
  if (r.ok && r.data?.opening) return { ok: true, opening: r.data.opening };
  return { ok: false, error: r.error ?? 'The opening could not be created. Try again.', fields: r.data?.fields ?? [], stale: false };
}

export const BLANK_DETAILS: OpeningDetails = { title: '', level: '', team: '', location: '', hiringManagerId: null, state: 'open', budgetCapUsd: null, interviewCapUsd: null };
