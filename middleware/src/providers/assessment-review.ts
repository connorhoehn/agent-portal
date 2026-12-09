// The reviewer's desk, trends, the living rubric and flag rules (Assessment).
//
// Every live figure here is read through providers/assessment.ts (getTeamDetail,
// listTeams, getConfiguration), the same reads the scorecard and Reports make,
// so a level never disagrees between two pages. An overrule writes through
// applyScores, so it lands in the scorecard's history, the rollup and Reports.
// The past cycles, second runs, decisions, rules, rubric versions and sent
// feedback are mock fixtures (mock/assessment-cycles.ts) in every environment:
// a real store for them is what is left.
import * as P from './assessment.js';
import * as C from '../mock/assessment-cycles.js';
import { clock } from '../mock/core/index.js';

type Dim = P.DimensionOut;
type Detail = P.TeamDetailResponse;

const ATTESTED = new Set(['survey', 'transcript']);
const OBSERVED = new Set(['artifact', 'touchpoint']);
const clamp = (n: number) => Math.max(0, Math.min(5, n));
const standing = (d: Dim) => d.evidence.filter((e) => !e.withdrawn_at);

export interface World {
  target: number;
  teams: Array<{ id: string; name: string; cohort: P.TeamSummary['cohort']; cohort_label: string; detail: Detail }>;
}

export async function loadWorld(): Promise<World> {
  const [summaries, config] = await Promise.all([P.listTeams(), P.getConfiguration()]);
  const details = await Promise.all(summaries.map((t) => P.getTeamDetail(t.id)));
  const teams: World['teams'] = [];
  summaries.forEach((t, i) => {
    const detail = details[i];
    if (detail) teams.push({ id: t.id, name: t.name, cohort: t.cohort, cohort_label: t.cohort_label, detail });
  });
  return { target: config.target_level, teams };
}

const cycleLabel = (id: string) => C.CYCLES.find((c) => c.id === id)?.label ?? id;
const dimTitle = (w: World, id: string) => w.teams[0]?.detail.dimensions.find((d) => d.id === id)?.title ?? `Dimension ${id}`;

// ─── Levels by cycle ─────────────────────────────────────────────────────────

/** A team's level on every dimension in every cycle it was assessed in; the live cycle is the scorecard. */
export function levelsByCycle(teamId: string, dims: Dim[]): Record<string, Record<string, number | null>> {
  const out: Record<string, Record<string, number | null>> = {};
  const hist = C.TEAM_HISTORY.find((h) => h.teamId === teamId);
  const decisions = C.reviewDecisionsFixture.rows();
  for (const cycle of C.CYCLES) {
    if (cycle.id === C.LIVE_CYCLE.id) {
      out[cycle.id] = Object.fromEntries(dims.map((d) => [d.id, d.is_na ? null : d.current_level]));
      continue;
    }
    const shape = hist?.cycles[cycle.id];
    if (!shape) continue;
    out[cycle.id] = Object.fromEntries(dims.map((d) => {
      if (d.is_na) return [d.id, null];
      const overrule = decisions.find((x) => x.teamId === teamId && x.dimension_id === d.id && x.cycle === cycle.id && x.kind === 'overrule');
      if (overrule) return [d.id, overrule.level];
      if (d.current_level === null) return [d.id, shape.base ?? null];
      return [d.id, clamp(d.current_level + (shape.offsets?.[d.id] ?? shape.drift))];
    }));
  }
  return out;
}

function previousLevel(byCycle: Record<string, Record<string, number | null>>, dimId: string): { cycle: string; level: number } | null {
  for (let i = C.CYCLES.length - 2; i >= 0; i -= 1) {
    const c = C.CYCLES[i]!;
    const v = byCycle[c.id]?.[dimId];
    if (v !== undefined && v !== null) return { cycle: c.id, level: v };
  }
  return null;
}

// ─── Flag rules ──────────────────────────────────────────────────────────────

const KEYWORD_DIMENSIONS: Array<[RegExp, string]> = [
  [/unit|integration|automated test|tests?\b|testing/, '5'], [/security|sast|dast|vulnerab|scan/, '6'], [/performance|load|resilien/, '7'],
  [/review|code review|approval/, '8'], [/pipeline|build|\bci\b/, '1'], [/deploy|delivery|\bcd\b/, '2'], [/monitor|observab|alert|on.call/, '10'],
  [/release/, '12'], [/metric|dora|lead time/, '17'], [/governance|policy|decision/, '9'], [/backlog|planning/, '15'], [/ticket|traceab|branch/, '4'],
];
export const dimensionForKeyword = (word: string): string => KEYWORD_DIMENSIONS.find(([re]) => re.test(word.toLowerCase()))?.[1] ?? '5';

function ruleFires(rule: C.FlagRule, d: Dim, prev: { level: number } | null): boolean {
  const level = d.is_na ? null : d.current_level;
  const ev = standing(d);
  switch (rule.kind) {
    case 'attested-only':
      return level !== null && level >= (rule.level ?? 3) && ev.length > 0 && ev.every((e) => ATTESTED.has(e.source_type));
    case 'missing-evidence': {
      if (d.id !== (rule.dimension_id ?? dimensionForKeyword(rule.keywords?.[0] ?? 'test'))) return false;
      const words = (rule.keywords ?? []).map((k) => k.toLowerCase());
      return level !== null && !ev.some((e) => words.some((k) => e.excerpt.toLowerCase().includes(k)));
    }
    case 'claim-gap':
      return d.certification.claimed_level !== null && d.certification.verified_level !== null
        && d.certification.claimed_level - d.certification.verified_level >= (rule.gap ?? 2);
    case 'low-confidence':
      return level !== null && d.confidence === 'low';
    case 'slipped':
      return level !== null && !!prev && level < prev.level;
  }
}

// ─── The queue ───────────────────────────────────────────────────────────────

export interface QueueReason { kind: 'low-confidence' | 'claim-gap' | 'second-run' | 'rule' | 'rubric-change'; text: string }
export interface QueueItem {
  id: string; team_id: string; team_name: string; cohort_label: string;
  dimension_id: string; dimension: string;
  level: number | null; level_name: string | null; confidence: string; previous: { cycle: string; level: number } | null;
  reasons: QueueReason[]; evidence_count: number;
  decision: { kind: 'overrule' | 'confirm'; by: string; at: string; level: number | null; model_level: number | null; reason: string | null } | null;
}

export const itemId = (teamId: string, dimId: string) => `${teamId}.${dimId}`;
export function parseItemId(id: string): { teamId: string; dimId: string } | null {
  const m = /^(TEAM-[A-Za-z0-9-]+)\.(\d{1,2})$/.exec(id);
  return m ? { teamId: m[1]!, dimId: m[2]! } : null;
}

function liveDecision(teamId: string, dimId: string) {
  const all = C.reviewDecisionsFixture.rows().filter((x) => x.teamId === teamId && x.dimension_id === dimId && x.cycle === C.LIVE_CYCLE.id);
  return all[all.length - 1] ?? null;
}

function reasonsFor(team: World['teams'][number], d: Dim, prev: { cycle: string; level: number } | null): QueueReason[] {
  const out: QueueReason[] = [];
  const level = d.is_na ? null : d.current_level;
  if (level !== null && d.confidence === 'low') out.push({ kind: 'low-confidence', text: 'The model was not sure: low confidence' });
  const c = d.certification;
  if (c.claimed_level !== null && c.verified_level !== null && c.claimed_level - c.verified_level >= 2) {
    out.push({ kind: 'claim-gap', text: `The team claims Level ${c.claimed_level}; the evidence shows Level ${c.verified_level}` });
  }
  const second = C.SECOND_RUNS.find((s) => s.teamId === team.id && s.dimension_id === d.id);
  if (second && level !== null && second.level !== level) out.push({ kind: 'second-run', text: `A second scoring run said Level ${second.level}` });
  for (const rule of C.flagRulesFixture.rows()) {
    if (rule.active && ruleFires(rule, d, prev)) out.push({ kind: 'rule', text: `Rule: ${rule.text}` });
  }
  for (const v of C.rubricVersionsFixture.rows()) {
    const hit = (v as C.RubricVersion & { affected?: Affected[] }).affected?.find((a) => a.team_id === team.id && a.dimension_id === d.id);
    if (hit) out.push({ kind: 'rubric-change', text: `The rubric changed in ${v.version}: this score would read Level ${hit.to ?? '—'}` });
  }
  return out;
}

export async function reviewQueue(): Promise<{ cycle: string; items: QueueItem[]; reviewed: QueueItem[] }> {
  const w = await loadWorld();
  const items: QueueItem[] = [];
  const reviewed: QueueItem[] = [];
  for (const team of w.teams) {
    const byCycle = levelsByCycle(team.id, team.detail.dimensions);
    for (const d of team.detail.dimensions) {
      const prev = previousLevel(byCycle, d.id);
      const reasons = reasonsFor(team, d, prev);
      const decision = liveDecision(team.id, d.id);
      if (!reasons.length && !decision) continue;
      const item: QueueItem = {
        id: itemId(team.id, d.id), team_id: team.id, team_name: team.name, cohort_label: team.cohort_label,
        dimension_id: d.id, dimension: d.title, level: d.is_na ? null : d.current_level, level_name: d.level_name,
        confidence: d.confidence, previous: prev, reasons, evidence_count: standing(d).length,
        decision: decision ? { kind: decision.kind, by: decision.by, at: decision.at, level: decision.level, model_level: decision.model_level, reason: decision.reason } : null,
      };
      (decision ? reviewed : items).push(item);
    }
  }
  const weight = (i: QueueItem) => i.reasons.length * 10 + (i.reasons.some((r) => r.kind === 'rule') ? 5 : 0) + (i.confidence === 'low' ? 2 : 0);
  items.sort((a, b) => weight(b) - weight(a) || a.team_name.localeCompare(b.team_name) || Number(a.dimension_id) - Number(b.dimension_id));
  reviewed.sort((a, b) => (b.decision?.at ?? '').localeCompare(a.decision?.at ?? ''));
  return { cycle: C.LIVE_CYCLE.label, items, reviewed };
}

// ─── Why: one score, everything behind it ────────────────────────────────────

export async function reviewItem(id: string) {
  const ref = parseItemId(id);
  if (!ref) return null;
  const w = await loadWorld();
  const team = w.teams.find((t) => t.id === ref.teamId);
  const d = team?.detail.dimensions.find((x) => x.id === ref.dimId);
  if (!team || !d) return null;
  const byCycle = levelsByCycle(team.id, team.detail.dimensions);
  const prev = previousLevel(byCycle, d.id);
  const level = d.is_na ? null : d.current_level;
  const at = d.rubric_levels.find((l) => l.level === level) ?? null;
  const modelEntry = [...d.history].reverse().find((h) => !/review desk/.test(h.source_meeting)) ?? null;
  const personEntries = d.history.filter((h) => /review desk/.test(h.source_meeting));
  const second = C.SECOND_RUNS.find((s) => s.teamId === team.id && s.dimension_id === d.id) ?? null;
  const earlier = C.CYCLES.filter((c) => c.id !== C.LIVE_CYCLE.id && byCycle[c.id]).map((c) => {
    const decision = C.reviewDecisionsFixture.rows().find((x) => x.teamId === team.id && x.dimension_id === d.id && x.cycle === c.id);
    const note = C.CYCLE_NOTES.find((n) => n.teamId === team.id && n.dimension_id === d.id && n.cycle === c.id);
    return {
      cycle: c.label, level: byCycle[c.id]?.[d.id] ?? null,
      source: `${c.label} scorecard, signed off by ${c.signed_off_by ?? 'the program'}`,
      decision: decision ? { kind: decision.kind, by: decision.by, model_level: decision.model_level, level: decision.level, reason: decision.reason } : null,
      note: note?.text ?? null,
    };
  });
  const liveNote = C.CYCLE_NOTES.find((n) => n.teamId === team.id && n.dimension_id === d.id && n.cycle === C.LIVE_CYCLE.id) ?? null;
  const decision = liveDecision(team.id, d.id);
  return {
    id, cycle: C.LIVE_CYCLE.label, target: w.target,
    team: { id: team.id, name: team.name, cohort_label: team.cohort_label, lead: team.detail.team.assessment_lead },
    dimension: { id: d.id, title: d.title, definition: d.definition },
    level, level_name: d.level_name, confidence: d.confidence, certification: d.certification,
    reasons: reasonsFor(team, d, prev), previous: prev ? { cycle: cycleLabel(prev.cycle), level: prev.level } : null,
    evidence: standing(d).map((e) => ({
      excerpt: e.excerpt, source_type: e.source_type, class: ATTESTED.has(e.source_type) ? 'the team\'s own account' : OBSERVED.has(e.source_type) ? 'observed' : 'written down',
      supports_level: e.supports_level, captured_at: e.captured_at,
      captured_by: e.provenance?.captured_by ?? e.captured_by ?? null, source: e.provenance?.source_uri ?? null,
    })),
    standard: {
      at_level: at ? { level: at.level, name: at.name, description: at.description, key_characteristics: at.key_characteristics } : null,
      next_level: level !== null && level < 5 ? (d.rubric_levels.find((l) => l.level === level + 1)?.name ?? null) : null,
      criteria: d.criteria_progress.filter((c) => level === null || c.target_level === level + 1 || c.target_level === level)
        .map((c) => ({ text: c.text, level: c.target_level, met: c.met })),
    },
    model: modelEntry ? { rationale: modelEntry.rationale, by: modelEntry.changed_by, at: modelEntry.changed_at, level: modelEntry.to_level } : null,
    people: personEntries.map((h) => ({ rationale: h.rationale, by: h.changed_by, at: h.changed_at, from: h.from_level, to: h.to_level })),
    second_run: second ? { level: second.level, rationale: second.rationale, label: second.run_label } : null,
    earlier, live_note: liveNote ? { text: liveNote.text, by: liveNote.by, source: liveNote.source } : null,
    decision: decision ? { kind: decision.kind, by: decision.by, at: decision.at, level: decision.level, model_level: decision.model_level, reason: decision.reason } : null,
    follow_ups: d.follow_up_questions.filter((q) => q.status === 'OPEN').map((q) => q.text),
  };
}

export async function decide(id: string, input: { kind: 'overrule' | 'confirm'; level?: number | null; reason?: string | null }, actor: { name: string; sub: string | null }) {
  const ref = parseItemId(id);
  if (!ref) return null;
  const detail = await P.getTeamDetail(ref.teamId);
  const d = detail?.dimensions.find((x) => x.id === ref.dimId);
  if (!detail || !d) return null;
  const modelLevel = d.is_na ? null : d.current_level;
  const now = clock.nowIso();
  if (input.kind === 'overrule') {
    const level = input.level ?? null;
    const reason = (input.reason ?? '').trim();
    const result = await P.applyScores(ref.teamId, {
      relevant_dimension_ids: [ref.dimId],
      scores: [{
        dimension_id: ref.dimId, suggested_level: level, confidence: 'high',
        rationale: `${actor.name} overruled Level ${modelLevel ?? 'none'} to Level ${level ?? 'none'}: ${reason}`,
        changed_by: actor.name, source_meeting: `teams/${ref.teamId} (review desk)`,
      }],
    }, actor.sub ?? undefined);
    if (!result || result.rejected.length) return { error: result?.rejected[0]?.reason ?? 'The overrule was refused.' };
  }
  C.reviewDecisionsFixture.rows().push({
    teamId: ref.teamId, dimension_id: ref.dimId, cycle: C.LIVE_CYCLE.id, kind: input.kind,
    model_level: modelLevel, level: input.kind === 'overrule' ? (input.level ?? null) : modelLevel,
    reason: input.kind === 'overrule' ? (input.reason ?? '').trim() : null, by: actor.name, by_sub: actor.sub, at: now,
  });
  return { ok: true as const, team_id: ref.teamId, dimension_id: ref.dimId };
}

// ─── Where people and the model disagree ─────────────────────────────────────

export async function disagreements() {
  const w = await loadWorld();
  const names = new Map(w.teams.map((t) => [t.id, t.name]));
  const overrules = C.reviewDecisionsFixture.rows().filter((x) => x.kind === 'overrule');
  const confirms = C.reviewDecisionsFixture.rows().filter((x) => x.kind === 'confirm').length;
  const byDim = new Map<string, typeof overrules>();
  for (const o of overrules) byDim.set(o.dimension_id, [...(byDim.get(o.dimension_id) ?? []), o]);
  const dimensions = [...byDim.entries()].map(([id, list]) => {
    const down = list.filter((o) => (o.level ?? 0) < (o.model_level ?? 0)).length;
    const up = list.length - down;
    const pattern = down > up ? 'The model scores higher than reviewers' : up > down ? 'The model scores lower than reviewers' : 'Reviewers move it both ways';
    return { dimension_id: id, dimension: dimTitle(w, id), overrules: list.length, down, up, pattern, latest_reason: list[list.length - 1]?.reason ?? null };
  }).sort((a, b) => b.overrules - a.overrules || Number(a.dimension_id) - Number(b.dimension_id));
  const rows = [...overrules].reverse().map((o) => ({
    id: itemId(o.teamId, o.dimension_id), team: names.get(o.teamId) ?? 'A team no longer assessed', dimension: dimTitle(w, o.dimension_id),
    cycle: cycleLabel(o.cycle), model_level: o.model_level, level: o.level, reason: o.reason, by: o.by, at: o.at,
  }));
  return { overrules: overrules.length, confirms, dimensions, rows };
}

// ─── Flag rules by instruction ───────────────────────────────────────────────

export function parseRuleInstruction(text: string, w: World): Omit<C.FlagRule, 'id' | 'created_by' | 'created_at' | 'active'> | null {
  const t = text.trim().replace(/^(add a rule|new rule|rule)\s*[:,-]?\s*/i, '');
  const lower = t.toLowerCase();
  const sentence = t.charAt(0).toUpperCase() + t.slice(1).replace(/[.\s]+$/, '');
  if (!/^flag\b/i.test(t)) return null;
  const levelMatch = /level\s+(\d)/.exec(lower);
  if (/own account|self.?report|attested|survey only|only the team/.test(lower)) {
    return { text: sentence, kind: 'attested-only', level: levelMatch ? Number(levelMatch[1]) : 3 };
  }
  const gap = /(\d)\s+levels?/.exec(lower);
  if (/claim/.test(lower)) return { text: sentence, kind: 'claim-gap', gap: gap ? Number(gap[1]) : 2 };
  if (/low confidence|not sure|unsure/.test(lower)) return { text: sentence, kind: 'low-confidence' };
  if (/slip|drop|fell|fall|regress/.test(lower)) return { text: sentence, kind: 'slipped' };
  const no = /\b(?:no|without|missing)\s+([a-z][a-z -]*?)(?:\s+evidence)?$/.exec(lower);
  if (no) {
    const phrase = no[1]!.trim();
    const stem = phrase.replace(/s\b/g, '').split(/\s+/).filter((x) => x.length > 2);
    const dimension_id = dimensionForKeyword(phrase);
    void w;
    return { text: sentence, kind: 'missing-evidence', keywords: stem.length ? stem : [phrase], dimension_id };
  }
  return null;
}

export async function proposeRule(text: string) {
  const w = await loadWorld();
  const parsed = parseRuleInstruction(text, w);
  if (!parsed) return null;
  const probe: C.FlagRule = { ...parsed, id: 'probe', created_by: '', created_at: '', active: true };
  const fires: Array<{ id: string; team: string; dimension: string; level: number | null }> = [];
  for (const team of w.teams) {
    const byCycle = levelsByCycle(team.id, team.detail.dimensions);
    for (const d of team.detail.dimensions) {
      if (ruleFires(probe, d, previousLevel(byCycle, d.id))) fires.push({ id: itemId(team.id, d.id), team: team.name, dimension: d.title, level: d.current_level });
    }
  }
  const where = parsed.kind === 'missing-evidence' ? ` It reads the evidence on ${dimTitle(w, parsed.dimension_id ?? '5')} for ${parsed.keywords?.join(' or ')}.` : '';
  return { rule: parsed, fires, summary: `${fires.length === 0 ? 'Fires on nothing today.' : `Fires on ${fires.length} ${fires.length === 1 ? 'score' : 'scores'} today.`}${where}` };
}

export function addRule(rule: Omit<C.FlagRule, 'id' | 'created_by' | 'created_at' | 'active'>, by: string) {
  const row: C.FlagRule = { ...rule, id: `rule-${Date.now().toString(36)}`, created_by: by, created_at: clock.nowIso(), active: true };
  C.flagRulesFixture.rows().push(row);
  return row;
}

export function setRuleActive(id: string, active: boolean) {
  const row = C.flagRulesFixture.rows().find((r) => r.id === id);
  if (row) row.active = active;
  return row ?? null;
}

export const listRules = () => C.flagRulesFixture.rows();

// ─── The living rubric ───────────────────────────────────────────────────────

export interface Affected { team_id: string; team: string; dimension_id: string; dimension: string; from: number | null; to: number | null; why: string }

function matchDimension(phrase: string, w: World): Dim | null {
  const dims = w.teams[0]?.detail.dimensions ?? [];
  const num = /(?:dimension\s*)?(\d{1,2})\b/.exec(phrase);
  if (num && dims.some((d) => d.id === num[1])) return dims.find((d) => d.id === num[1]) ?? null;
  const words = phrase.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter((x) => x.length > 2 && !['the', 'and', 'for', 'level', 'bar'].includes(x));
  let best: Dim | null = null; let score = 0;
  for (const d of dims) {
    const title = d.title.toLowerCase();
    const s = words.filter((x) => title.includes(x)).length;
    if (s > score) { best = d; score = s; }
  }
  return best;
}

export interface RubricProposal { instruction: string; summary: string; changes: C.RubricChange[]; affected: Affected[]; impact: string; next_version: string }

function nextVersion(): string {
  const last = C.rubricVersionsFixture.rows().at(-1)?.version ?? 'v1.0';
  const m = /^v(\d+)\.(\d+)$/.exec(last);
  return m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v1.1';
}

export async function proposeRubricChange(instruction: string): Promise<RubricProposal | { error: string }> {
  const w = await loadWorld();
  const text = instruction.trim();
  const lower = text.toLowerCase();
  const affected: Affected[] = [];
  const each = (dimId: string, fn: (team: World['teams'][number], d: Dim) => { to: number | null; why: string } | null) => {
    for (const team of w.teams) {
      const d = team.detail.dimensions.find((x) => x.id === dimId);
      if (!d || d.is_na || d.current_level === null) continue;
      const r = fn(team, d);
      if (r && r.to !== d.current_level) affected.push({ team_id: team.id, team: team.name, dimension_id: d.id, dimension: d.title, from: d.current_level, to: r.to, why: r.why });
    }
  };

  const split = /^split\s+(.+?)\s+into\s+(.+?)\s+and\s+(.+?)\.?$/i.exec(text);
  if (split) {
    const d = matchDimension(split[1]!, w);
    if (!d) return { error: `No dimension matches "${split[1]}".` };
    const parts = [split[2]!, split[3]!].map((p) => p.trim().replace(/^./, (c) => c.toUpperCase()));
    const partTitles = parts.map((p) => (/test/i.test(p) && !/test/i.test(p.split(' ').slice(-1)[0]!) ? p : p));
    each(d.id, (_team, dd) => {
      const second = parts[1]!.toLowerCase().split(/\s+/)[0]!;
      const mentions = standing(dd).some((e) => e.excerpt.toLowerCase().includes(second));
      return mentions ? null : { to: Math.max(0, (dd.current_level ?? 0) - 1), why: `No evidence on file mentions ${parts[1]!.toLowerCase()}, so ${partTitles[1]} would start a level lower; ${partTitles[0]} keeps Level ${dd.current_level}.` };
    });
    return {
      instruction: text, next_version: nextVersion(),
      summary: `Split ${d.title} into ${partTitles[0]} and ${partTitles[1]}. Each keeps the current levels' wording; ${partTitles[1]} is scored on its own evidence.`,
      changes: [{ kind: 'split', dimension_id: d.id, before: d.title, after: `${partTitles[0]}; ${partTitles[1]}`, parts: partTitles }],
      affected, impact: impactSentence(affected, 'would score lower on the new second dimension'),
    };
  }

  const bar = /(raise|lower)\s+the\s+bar\s+(?:for|on)\s+level\s+(\d)\s+(?:on|for|in)\s+(.+?)(?:[:,-]\s*(.+))?$/i.exec(text)
    ?? /(raise|lower)\s+the\s+bar\s+(?:on|for|in)\s+(.+?)\s+(?:at|for)\s+level\s+(\d)(?:[:,-]\s*(.+))?$/i.exec(text);
  if (bar) {
    const raise = bar[1]!.toLowerCase() === 'raise';
    const [levelStr, dimPhrase] = /^\d$/.test(bar[2]!) ? [bar[2]!, bar[3]!] : [bar[3]!, bar[2]!];
    const level = Number(levelStr);
    const d = matchDimension(dimPhrase, w);
    if (!d) return { error: `No dimension matches "${dimPhrase}".` };
    const criterion = (bar[4]?.trim().replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, '.'))
      ?? (raise ? `Level ${level} must be shown by observed evidence (pipeline runs, dashboards, repository settings), not described.` : `Level ${level} may be shown by written evidence alone.`);
    each(d.id, (_team, dd) => {
      const ev = standing(dd);
      if (raise && (dd.current_level ?? 0) >= level && !ev.some((e) => OBSERVED.has(e.source_type))) {
        return { to: level - 1, why: `Nothing observed on file: ${ev.length ? `the evidence is ${ev.map((e) => e.source_type).join(', ')}` : 'no evidence'}.` };
      }
      if (!raise && dd.current_level === level - 1 && ev.some((e) => !ATTESTED.has(e.source_type))) {
        return { to: level, why: 'Written evidence on file would now be enough.' };
      }
      return null;
    });
    return {
      instruction: text, next_version: nextVersion(),
      summary: `${raise ? 'Raise' : 'Lower'} the bar for Level ${level} on ${d.title}: ${criterion}`,
      changes: [{ kind: raise ? 'raise-bar' : 'lower-bar', dimension_id: d.id, level, before: d.rubric_levels.find((l) => l.level === level)?.name ?? `Level ${level}`, after: criterion, criterion }],
      affected, impact: impactSentence(affected, raise ? 'would fall a level' : 'would rise a level'),
    };
  }

  const rename = /^rename\s+(.+?)\s+to\s+(.+?)\.?$/i.exec(text);
  if (rename) {
    const d = matchDimension(rename[1]!, w);
    if (!d) return { error: `No dimension matches "${rename[1]}".` };
    return {
      instruction: text, next_version: nextVersion(), summary: `Rename ${d.title} to ${rename[2]}.`,
      changes: [{ kind: 'rename', dimension_id: d.id, before: d.title, after: rename[2]! }], affected, impact: 'No score changes: only the name.',
    };
  }

  const add = /^add\s+(?:to\s+)?level\s+(\d)\s+(?:on|of|for)\s+(.+?):\s*(.+)$/i.exec(text);
  if (add) {
    const level = Number(add[1]);
    const d = matchDimension(add[2]!, w);
    if (!d) return { error: `No dimension matches "${add[2]}".` };
    const criterion = add[3]!.trim().replace(/\.?$/, '.');
    const keyword = criterion.toLowerCase().split(/\s+/).find((x) => x.length > 5) ?? '';
    each(d.id, (_team, dd) => ((dd.current_level ?? 0) >= level && !standing(dd).some((e) => e.excerpt.toLowerCase().includes(keyword))
      ? { to: level - 1, why: `No evidence on file mentions "${keyword}".` } : null));
    return {
      instruction: text, next_version: nextVersion(), summary: `Add to Level ${level} on ${d.title}: ${criterion}`,
      changes: [{ kind: 'add-criterion', dimension_id: d.id, level, before: '(no such criterion)', after: criterion, criterion }],
      affected, impact: impactSentence(affected, 'would fall a level'),
    };
  }
  void lower;
  return { error: 'Say it as one of: "split Testing into unit and integration", "raise the bar for level 3 on security: <what it now asks>", "lower the bar for level 2 on release management", "rename Automation to Build automation", "add to level 4 on monitoring: <criterion>".' };
}

function impactSentence(affected: Affected[], verb: string): string {
  if (!affected.length) return 'Re-scored on the evidence on file: no current score would change.';
  const teams = new Set(affected.map((a) => a.team));
  return `Re-scored on the evidence on file: ${affected.length} ${affected.length === 1 ? 'score' : 'scores'} in ${teams.size} ${teams.size === 1 ? 'team' : 'teams'} ${verb} (${[...teams].join(', ')}). Nothing changes until the next scoring run; the desk flags them for review.`;
}

export function applyRubricChange(p: RubricProposal, by: string) {
  const row: C.RubricVersion & { affected?: Affected[] } = {
    version: nextVersion(), at: clock.nowIso(), by, instruction: p.instruction, summary: p.summary, changes: p.changes, impact: p.impact, affected: p.affected,
  };
  C.rubricVersionsFixture.rows().push(row);
  return row;
}

export const rubricVersions = () => [...C.rubricVersionsFixture.rows()].reverse();

// ─── Trends ──────────────────────────────────────────────────────────────────

const avg = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === 'number');
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};

export async function trends() {
  const w = await loadWorld();
  const cycles = C.CYCLES.map((c) => ({ id: c.id, label: c.label, live: c.id === C.LIVE_CYCLE.id }));
  const teams = w.teams.map((t) => {
    const byCycle = levelsByCycle(t.id, t.detail.dimensions);
    return {
      id: t.id, name: t.name, cohort: t.cohort, cohort_label: t.cohort_label,
      by_cycle: cycles.map((c) => {
        const lv = byCycle[c.id];
        if (!lv) return { cycle: c.id, average: null, at_target: null, assessed: 0 };
        const vals = Object.values(lv).filter((x): x is number => x !== null);
        return { cycle: c.id, average: avg(vals), at_target: vals.filter((x) => x >= w.target).length, assessed: vals.length };
      }),
      dims: Object.fromEntries(t.detail.dimensions.map((d) => [d.id, cycles.map((c) => byCycle[c.id]?.[d.id] ?? null)])),
    };
  });
  const dimIds = w.teams[0]?.detail.dimensions.map((d) => d.id) ?? [];
  const live = cycles.length - 1;
  const dimensions = dimIds.map((id) => {
    const levels = teams.map((t) => t.dims[id]?.[live] ?? null);
    const scored = levels.filter((x): x is number => x !== null);
    const shortfall = scored.reduce((a, l) => a + Math.max(0, w.target - l), 0);
    const slipped = teams.filter((t) => { const s = t.dims[id] ?? []; const now = s[live]; const before = s[live - 1]; return now != null && before != null && now < before; }).map((t) => t.name);
    return {
      id, title: dimTitle(w, id), shortfall, below_target: scored.filter((l) => l < w.target).length, scored: scored.length,
      average: avg(scored), by_cycle: cycles.map((_, i) => avg(teams.map((t) => t.dims[id]?.[i] ?? null))),
      cells: teams.map((t) => ({ team_id: t.id, level: t.dims[id]?.[live] ?? null, before: t.dims[id]?.[live - 1] ?? null })),
      slipped,
    };
  }).sort((a, b) => b.shortfall - a.shortfall || b.below_target - a.below_target || Number(a.id) - Number(b.id));
  const cohorts = [...new Set(w.teams.map((t) => t.cohort))].map((cohort) => {
    const members = teams.filter((t) => t.cohort === cohort);
    return {
      cohort, label: members[0]!.cohort_label, teams: members.map((m) => m.name),
      by_cycle: cycles.map((_, i) => avg(members.map((m) => m.by_cycle[i]!.average))),
      at_target: members.reduce((a, m) => a + (m.by_cycle[live]!.at_target ?? 0), 0),
      assessed: members.reduce((a, m) => a + m.by_cycle[live]!.assessed, 0),
    };
  });
  return { target: w.target, cycles, teams, dimensions, cohorts };
}

export async function teamPlan(teamId: string) {
  const w = await loadWorld();
  const team = w.teams.find((t) => t.id === teamId);
  if (!team) return null;
  const byCycle = levelsByCycle(team.id, team.detail.dimensions);
  const entries = team.detail.dimensions.filter((d) => !d.is_na && d.current_level !== null).map((d) => {
    const prev = previousLevel(byCycle, d.id);
    const gap = Math.max(0, w.target - (d.current_level ?? 0));
    const slipped = prev && d.current_level !== null && d.current_level < prev.level ? prev.level - d.current_level : 0;
    const unmet = d.criteria_progress.filter((c) => !c.met && c.target_level === (d.current_level ?? 0) + 1).map((c) => c.text);
    const note = C.CYCLE_NOTES.find((n) => n.teamId === team.id && n.dimension_id === d.id && n.cycle === C.LIVE_CYCLE.id);
    return { d, gap, slipped, prev, unmet, note, weight: gap * 3 + slipped * 2 + (d.confidence === 'low' ? 1 : 0) };
  }).filter((e) => e.gap > 0 || e.slipped > 0).sort((a, b) => b.weight - a.weight).slice(0, 3);
  return {
    team: { id: team.id, name: team.name }, target: w.target,
    steps: entries.map((e) => ({
      dimension_id: e.d.id, dimension: e.d.title, level: e.d.current_level, previous: e.prev ? { cycle: cycleLabel(e.prev.cycle), level: e.prev.level } : null,
      headline: e.slipped ? `Recover ${e.d.title}: it fell from Level ${e.prev!.level} to Level ${e.d.current_level}` : `Bring ${e.d.title} from Level ${e.d.current_level} to Level ${w.target}`,
      do_next: e.unmet.slice(0, 2),
      why: e.note?.text ?? standing(e.d)[0]?.excerpt ?? null,
      evidence_item: itemId(team.id, e.d.id),
    })),
  };
}

export interface Answer { question: string; answer: string; rows: Array<{ team: string; dimension: string | null; from: number | null; to: number | null; why: string | null; item: string | null }>; sources: Array<{ label: string; item: string | null }> }

export async function ask(question: string): Promise<Answer> {
  const w = await loadWorld();
  const q = question.toLowerCase();
  const dimPhrase = /\bon\s+([a-z &-]+?)(?:\s+(?:this|last|since|in|over)\b|[?.]|$)/.exec(q)?.[1];
  const dim = dimPhrase ? matchDimension(dimPhrase, w) : null;
  const team = w.teams.find((t) => q.includes(t.name.toLowerCase()) || q.includes(t.name.toLowerCase().split(' ')[0]!));
  const live = C.LIVE_CYCLE;
  const prevCycle = C.CYCLES[C.CYCLES.length - 2]!;
  const out: Answer = { question, answer: '', rows: [], sources: [] };
  const addSource = (label: string, item: string | null) => { if (!out.sources.some((s) => s.label === label)) out.sources.push({ label, item }); };

  if (/slip|drop|fell|fall|declin|worse|regress|went down/.test(q) || /improv|climb|rose|gain|better|went up/.test(q)) {
    const down = /slip|drop|fell|fall|declin|worse|regress|went down/.test(q);
    for (const t of w.teams) {
      const byCycle = levelsByCycle(t.id, t.detail.dimensions);
      for (const d of t.detail.dimensions) {
        if (dim && d.id !== dim.id) continue;
        const now = byCycle[live.id]?.[d.id]; const before = byCycle[prevCycle.id]?.[d.id];
        if (now == null || before == null || (down ? now >= before : now <= before)) continue;
        const note = C.CYCLE_NOTES.find((n) => n.teamId === t.id && n.dimension_id === d.id && (n.cycle === live.id || n.cycle === prevCycle.id));
        const why = note?.text ?? standing(d)[0]?.excerpt ?? null;
        out.rows.push({ team: t.name, dimension: d.title, from: before, to: now, why, item: itemId(t.id, d.id) });
        if (note) addSource(`${note.source} (${t.name}), recorded by ${note.by}`, itemId(t.id, d.id));
      }
    }
    addSource(`${prevCycle.label} scorecards, signed off by ${prevCycle.signed_off_by}`, null);
    addSource(`${live.label} scorecards as they stand today`, null);
    const what = dim ? ` on ${dim.title}` : '';
    const teams = [...new Set(out.rows.map((r) => r.team))];
    out.answer = out.rows.length
      ? `${teams.length} ${teams.length === 1 ? 'team' : 'teams'} ${down ? 'slipped' : 'improved'}${what} between ${prevCycle.label} and ${live.label}: ${teams.join(', ')}. ${out.rows.filter((r) => r.why).slice(0, 2).map((r) => `${r.team}, ${r.dimension} (Level ${r.from} to ${r.to}): ${r.why}`).join(' ')}`
      : `No team ${down ? 'slipped' : 'improved'}${what} between ${prevCycle.label} and ${live.label}.`;
    return out;
  }
  if (/work on|next|focus|plan|priorit/.test(q) && team) {
    const plan = await teamPlan(team.id);
    out.rows = (plan?.steps ?? []).map((s) => ({ team: team.name, dimension: s.dimension, from: s.previous?.level ?? null, to: s.level, why: s.headline + (s.do_next[0] ? `. Next: ${s.do_next[0]}` : ''), item: s.evidence_item }));
    out.answer = out.rows.length ? `${team.name} should work on ${out.rows.map((r) => r.dimension).join(', ')} next.` : `${team.name} is at or above the target on every scored dimension.`;
    addSource(`${team.name} scorecard, ${live.label}`, null);
    return out;
  }
  if (/below|short of|under|miss|behind/.test(q)) {
    for (const t of w.teams) for (const d of t.detail.dimensions) {
      if (dim && d.id !== dim.id) continue;
      if (d.is_na || d.current_level === null || d.current_level >= w.target) continue;
      if (!dim && team && t.id !== team.id) continue;
      out.rows.push({ team: t.name, dimension: d.title, from: null, to: d.current_level, why: standing(d)[0]?.excerpt ?? null, item: itemId(t.id, d.id) });
    }
    out.answer = `${out.rows.length} ${out.rows.length === 1 ? 'score is' : 'scores are'} below the target of Level ${w.target}${dim ? ` on ${dim.title}` : ''}${team && !dim ? ` for ${team.name}` : ''}.`;
    addSource(`${live.label} scorecards as they stand today`, null);
    return out;
  }
  if (/cohort|motion|white glove|self.service|compare/.test(q)) {
    const tr = await trends();
    out.rows = tr.cohorts.map((c) => ({ team: c.label, dimension: null, from: c.by_cycle[c.by_cycle.length - 2] ?? null, to: c.by_cycle[c.by_cycle.length - 1] ?? null, why: `${c.at_target} of ${c.assessed} scored dimensions at target; teams: ${c.teams.join(', ')}`, item: null }));
    out.answer = `Average level by motion, ${prevCycle.label} to ${live.label}: ${out.rows.map((r) => `${r.team} ${r.from ?? '—'} to ${r.to ?? '—'}`).join('; ')}.`;
    addSource('Every team\'s scorecard per cycle', null);
    return out;
  }
  if (team) {
    const tr = await trends();
    const t = tr.teams.find((x) => x.id === team.id)!;
    out.rows = t.by_cycle.filter((c) => c.assessed).map((c) => ({ team: team.name, dimension: null, from: null, to: c.average, why: `${cycleLabel(c.cycle)}: ${c.at_target} of ${c.assessed} at target`, item: null }));
    out.answer = `${team.name} averaged ${out.rows.map((r) => r.to).join(', ')} across ${out.rows.length} cycles.`;
    addSource(`${team.name} scorecards per cycle`, null);
    return out;
  }
  out.answer = 'I can answer: which teams slipped (or improved) on a dimension this quarter and why, which scores are below target, how the motions compare, how a team is doing, and what a team should work on next.';
  return out;
}

// ─── Feedback worth sending ──────────────────────────────────────────────────

export async function draftFeedback(teamId: string, reviewer: string) {
  const w = await loadWorld();
  const team = w.teams.find((t) => t.id === teamId);
  if (!team) return null;
  const voice = C.REVIEWER_VOICES.find((v) => v.name === reviewer) ?? C.REVIEWER_VOICES[0]!;
  const byCycle = levelsByCycle(team.id, team.detail.dimensions);
  const scored = team.detail.dimensions.filter((d) => !d.is_na && d.current_level !== null);
  const atTarget = scored.filter((d) => (d.current_level ?? 0) >= w.target);
  const moved = scored.map((d) => ({ d, prev: previousLevel(byCycle, d.id) })).filter((x) => x.prev && x.prev.level !== x.d.current_level);
  const up = moved.filter((x) => (x.d.current_level ?? 0) > x.prev!.level);
  const down = moved.filter((x) => (x.d.current_level ?? 0) < x.prev!.level);
  const overrules = C.reviewDecisionsFixture.rows().filter((x) => x.teamId === teamId && x.cycle === C.LIVE_CYCLE.id && x.kind === 'overrule');
  const plan = await teamPlan(teamId);
  const paras: string[] = [voice.opening];
  paras.push(`${voice.style === 'direct' ? 'Where you are' : 'Where you stand'}: ${atTarget.length} of ${scored.length} scored dimensions are verified at Level ${w.target} or above this cycle.${up.length ? ` Up since ${cycleLabel(up[0]!.prev!.cycle)}: ${up.map((x) => `${x.d.title} (Level ${x.prev!.level} to ${x.d.current_level})`).join(', ')}.` : ''}${down.length ? ` Down: ${down.map((x) => `${x.d.title} (Level ${x.prev!.level} to ${x.d.current_level})`).join(', ')}.` : ''}`);
  for (const step of plan?.steps ?? []) {
    const d = team.detail.dimensions.find((x) => x.id === step.dimension_id)!;
    const quote = standing(d)[0]?.excerpt;
    paras.push(`${step.dimension}, Level ${step.level}. ${quote ? `What we saw: "${quote}"` : 'We had no evidence on file for this one.'}${step.do_next[0] ? ` To reach the next level the rubric asks: ${step.do_next[0].replace(/\.$/, '')}.` : ''}`);
  }
  for (const o of overrules) {
    paras.push(`We adjusted ${dimTitle(w, o.dimension_id)} to Level ${o.level} after review: ${o.reason}`);
  }
  paras.push(voice.closing);
  return {
    team: { id: team.id, name: team.name }, voice: voice.name, cycle: C.LIVE_CYCLE.label,
    subject: `${team.name}: ${C.LIVE_CYCLE.label} assessment outcome`,
    body: paras.join('\n\n'),
    remediation: (plan?.steps ?? []).map((s) => ({ dimension_id: s.dimension_id, title: s.do_next[0] ?? s.headline, detail: s.headline })),
  };
}

export function sendFeedback(teamId: string, input: { subject: string; body: string; remediation: C.SentFeedback['remediation'] }, by: string) {
  const row: C.SentFeedback = { id: `fb-${Date.now().toString(36)}`, teamId, cycle: C.LIVE_CYCLE.id, subject: input.subject, body: input.body, remediation: input.remediation, by, at: clock.nowIso() };
  C.sentFeedbackFixture.rows().push(row);
  return row;
}

export const sentFeedbackFor = (teamId: string) => C.sentFeedbackFixture.rows().filter((f) => f.teamId === teamId).map((f) => ({ ...f, cycle: cycleLabel(f.cycle) })).reverse();

/** This cycle's review in four numbers, for Reports: read from the same decisions the desk writes. */
export async function cycleSummary() {
  const q = await reviewQueue();
  const decisions = C.reviewDecisionsFixture.rows().filter((x) => x.cycle === C.LIVE_CYCLE.id);
  return {
    cycle: C.LIVE_CYCLE.label, waiting: q.items.length,
    overruled: decisions.filter((x) => x.kind === 'overrule').length, confirmed: decisions.filter((x) => x.kind === 'confirm').length,
    feedback_sent: C.sentFeedbackFixture.rows().filter((f) => f.cycle === C.LIVE_CYCLE.id).length,
  };
}
