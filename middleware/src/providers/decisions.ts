// Decisions provider — reads decisions + participants from Aurora PostgreSQL.
// Tables: decisions(id, topic, summary, status, project_id, decided_at, ...)
//         decision_participants(person_id, decision_id, role, weight)
//         people(id, name, title, team)
//
// `decisions` is ONE concept with a lifecycle — see the comment on the table in
// schema/orgiq_schema.sql. This provider serves the whole table, settled ADRs
// and open calls alike; `providers/work-items.ts` serves the same rows filtered
// to one initiative. Both report `status` and `projectId` so the two surfaces
// can be recognised as views of one list rather than two unrelated ones.

import { type SqlParameter } from '@aws-sdk/client-rds-data';
import { config } from '../config.js';
import { exec, fetchAvatarsById, withTransaction } from './aurora.js';
import { mockAvatarUrl } from '../mock/avatars.js';
import { clock, countBy } from '../mock/core/index.js';
import { decisionRows, decisionParticipantRows, decisionEventRows, type DecisionEventKind, type DecisionOption, type DecisionSource } from '../mock/decisions.js';

export type { DecisionEventKind, DecisionOption, DecisionSource } from '../mock/decisions.js';
import { mockPeople } from '../mock/people.js';
import { initiativeOwners, isDeciderRole, waitingOn, type DeciderRole, type NamedBy } from '../lib/decision-authority.js';
import { getWorkHeldBy, mockSettleWorkBlockedOn, txSettleWorkBlockedOn, type HeldWork, type SettledWork } from './work-items.js';

export type { HeldWork, SettledWork } from './work-items.js';

// ─── Local RDS Data API parameter helpers (mirroring aurora.ts internals) ────

function strParam(name: string, value: string): SqlParameter {
  return { name, value: { stringValue: value } };
}

function intParam(name: string, value: number): SqlParameter {
  return { name, value: { longValue: value } };
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DecisionSummary {
  id: string;
  topic: string;
  summary: string | null;
  /** open | escalated | resolved | rejected. */
  status: string;
  /** The initiative it was raised against, or null for an org-wide call. */
  projectId: string | null;
  /** When it was decided: an ISO instant, or a 'YYYY-MM-DD' day where only the DATE is known; null while it waits. */
  decidedAt: string | null;
  /** What was decided, one sentence or a short paragraph (the `resolution` column); null while it waits. */
  outcome: string | null;
  participantCount: number;
  /**
   * Who made the call, once settled: `decided_by` named as the record names it
   * (getDecision); null while it waits, or for a settled row that records none.
   */
  decidedBy: { id: string; name: string } | null;
  /**
   * Who a waiting decision waits on (lib/decision-authority.ts `waitingOn`, the
   * rule the decide route applies): its decider, else its initiative's owner,
   * else the org-leader override (`decider` null). Both null once settled.
   */
  deciderRole: DeciderRole | null;
  decider: { id: string; name: string } | null;
}

/**
 * One entry of a decision's recorded history (`decision_events`, G54): the
 * call someone made on the page or by voice, who made it, when and why; or
 * its creation in the product (`recorded` decided, `raised` waiting), with
 * where it was agreed and who agreed, by name only.
 */
export interface DecisionEvent {
  id: string;
  kind: DecisionEventKind;
  /** ISO timestamp. */
  at: string;
  by: { id: string; name: string };
  rationale: string;
  /** Creation events only: 'call' (with `callId`) or 'manual', and the people who agreed. */
  source?: DecisionSource;
  callId?: string | null;
  people?: Array<{ id: string; name: string }>;
}

/** The creation fields of an event, present only on a creation event. */
function creationFields(source: unknown, callId: unknown, people: unknown): Pick<DecisionEvent, 'source' | 'callId' | 'people'> {
  if (source !== 'call' && source !== 'manual') return {};
  let list: unknown = people;
  if (typeof people === 'string') { try { list = JSON.parse(people); } catch { list = []; } }
  const named = Array.isArray(list)
    ? list.flatMap((p) => (p && typeof p === 'object' && typeof (p as Record<string, unknown>)['id'] === 'string'
      ? [{ id: String((p as Record<string, unknown>)['id']), name: String((p as Record<string, unknown>)['name'] ?? (p as Record<string, unknown>)['id']) }] : []))
    : [];
  return { source, callId: typeof callId === 'string' && callId ? callId : null, people: named };
}

/** A stored event kind as the history reads it; anything unknown reads as the decide it most likely was. */
function eventKind(raw: unknown): DecisionEventKind {
  const k = String(raw);
  return k === 'rejected' || k === 'recorded' || k === 'raised' || k === 'reopened' ? k : 'resolved';
}

export interface DecisionDetail {
  id: string;
  topic: string;
  summary: string | null;
  status: string;
  projectId: string | null;
  decidedAt: string | null;
  /** Who made the call (G54, `decided_by`, a person id or an account subject), or null while it waits. */
  decidedBy: { id: string; name: string } | null;
  /** What was decided (the `resolution` column, written by the decide route as the decider's rationale), or null. */
  outcome: string | null;
  /** The recorded history, newest first. Empty until someone decides it here. */
  history: DecisionEvent[];
  /**
   * G57: the pre-canned answers it offers (the `options` jsonb column), in
   * order; the record page numbers them and `POST /:id/decide { optionId }`
   * records the chosen label. Empty for a settled seed row.
   */
  options: DecisionOption[];
  /**
   * The work it holds (or held) up (providers/work-items.ts getWorkHeldBy):
   * `blocked` true while it still waits, false once deciding unblocked it. The
   * record reads "Unblocked: <story>" from the second.
   */
  heldWork: HeldWork[];
  participants: Array<{
    personId: string;
    avatarUrl: string | null;
    name: string;
    title: string | null;
    role: string | null;
    weight: number;
  }>;
}

// ─── Queries ─────────────────────────────────────────────────────────────────

// ─── Mock path (config.mock.aurora) ──────────────────────────────────────────
//
// Mirrors the two SQL statements below rather than hand-writing their answers:
// the same ordering, the same `since` filter, and participantCount COUNTED
// from the participant rows instead of stored beside the decision.

/**
 * `COALESCE(d.decided_at, d.created_at)` — the expression the SQL orders and
 * filters on. Both seeds leave `created_at` to its `NOW()` default, so a
 * decision that has not been decided yet sorts and filters as today: an open
 * call is the most recent thing that happened to it. Reading `decidedAt ?? ''`
 * instead put every open decision at the BOTTOM of a list Aurora puts them at
 * the top of, which is the same fixture disagreeing with the query it mirrors.
 */
const SEEDED_AT = new Date().toISOString().slice(0, 10);
const activityDate = (d: { decidedAt: string | null }): string => d.decidedAt ?? SEEDED_AT;

/** LEFT JOIN people on decided_by, falling back to the name the event recorded (an unlinked account). */
function mockDecidedBy(head: { id: string; decidedBy?: string | null }, byId: Map<string, { name: string }>): NamedBy | null {
  const by = head.decidedBy ?? null;
  if (!by) return null;
  const recorded = decisionEventRows.rows().filter((e) => e.decisionId === head.id && e.actorId === by)
    .sort((a, b) => b.at.localeCompare(a.at))[0]?.actorName;
  return { id: by, name: byId.get(by)?.name ?? recorded ?? by };
}

/** The decider participants of each decision, joined to people, heaviest first then by name (the record's order). */
function mockDeciders(byId: Map<string, { name: string }>): Map<string, NamedBy[]> {
  const out = new Map<string, Array<NamedBy & { weight: number }>>();
  for (const p of decisionParticipantRows.rows()) {
    const person = byId.get(p.personId);
    if (!person || !isDeciderRole(p.role)) continue;
    out.set(p.decisionId, [...(out.get(p.decisionId) ?? []), { id: p.personId, name: person.name, weight: p.weight }]);
  }
  for (const list of out.values()) list.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  return new Map([...out].map(([k, v]) => [k, v.map(({ id, name }) => ({ id, name }))]));
}

/**
 * The decider fields of a list row, shared by both branches: who decided a
 * settled row, who a waiting row waits on (the owner lookup is the one
 * `mayDecideDecision` makes, so it runs only for waiting rows with no decider).
 */
async function withDeciders(
  rows: Array<Omit<DecisionSummary, 'decidedBy' | 'deciderRole' | 'decider'> & { decidedByRaw: NamedBy | null; deciders: NamedBy[] }>,
): Promise<DecisionSummary[]> {
  const waiting = (status: string) => WAITING_STATUSES.includes(status);
  const owners = await initiativeOwners(rows.filter((r) => waiting(r.status) && r.deciders.length === 0 && r.projectId).map((r) => r.projectId!));
  return rows.map(({ decidedByRaw, deciders, ...r }) => {
    if (!waiting(r.status)) return { ...r, decidedBy: decidedByRaw, deciderRole: null, decider: null };
    const on = waitingOn(deciders, r.projectId ? owners.get(r.projectId) ?? null : null);
    return { ...r, decidedBy: null, ...on };
  });
}

function mockListDecisions(limit: number, since?: string): Promise<DecisionSummary[]> {
  const counts = countBy(decisionParticipantRows.rows(), 'decisionId');
  const byId = new Map(mockPeople.map((p) => [p.id, p]));
  const deciders = mockDeciders(byId);
  return withDeciders(decisionRows
    .rows()
    // WHERE d.decided_at >= :since OR (d.decided_at IS NULL AND d.created_at >= :since)
    .filter((d) => !since || activityDate(d) >= since)
    .slice()
    // ORDER BY COALESCE(decided_at, created_at) DESC NULLS LAST
    .sort((a, b) => activityDate(b).localeCompare(activityDate(a)))
    .slice(0, limit)
    .map((d) => ({
      id: d.id,
      topic: d.topic,
      summary: d.summary,
      status: d.status,
      projectId: d.projectId,
      decidedAt: d.decidedAt,
      outcome: d.resolution ?? null,
      participantCount: counts.get(d.id) ?? 0,
      decidedByRaw: mockDecidedBy(d, byId),
      deciders: deciders.get(d.id) ?? [],
    })));
}

function mockGetDecision(id: string): Omit<DecisionDetail, 'heldWork'> | null {
  const head = decisionRows.rows().find((d) => d.id === id);
  if (!head) return null;
  const byId = new Map(mockPeople.map((p) => [p.id, p]));
  const history = decisionEventRows.rows()
    .filter((e) => e.decisionId === id)
    .map((e): DecisionEvent => ({
      id: e.id, kind: e.kind, at: e.at, by: { id: e.actorId, name: e.actorName }, rationale: e.rationale,
      ...creationFields(e.source, e.callId, e.people),
    }))
    // ORDER BY at DESC
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    id: head.id,
    topic: head.topic,
    summary: head.summary,
    status: head.status,
    projectId: head.projectId,
    decidedAt: head.decidedAt,
    decidedBy: mockDecidedBy(head, byId),
    outcome: head.resolution ?? null,
    history,
    options: (head.options ?? []).map((o) => ({ ...o })),
    participants: decisionParticipantRows
      .rows()
      .filter((p) => p.decisionId === id)
      // The SQL JOINs `people`, so a participant with no person row is dropped
      // rather than rendered as a nameless id.
      .flatMap((p) => {
        const person = byId.get(p.personId);
        return person
          ? [{ personId: p.personId, avatarUrl: mockAvatarUrl(p.personId), name: person.name, title: person.title, role: p.role, weight: p.weight }]
          : [];
      })
      // ORDER BY dp.weight DESC NULLS LAST, p.name
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name)),
  };
}

/**
 * When a decision was made, as the list and the record read it: the instant
 * (`resolved_at`, set by every decide and by the seeds) as an ISO string,
 * else the DATE column's day. A day alone is ambiguous across zones; the
 * portal reads one as that day and never as a time still to come.
 */
const DECIDED_INSTANT = `COALESCE(to_char(d.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), d.decided_at::text)`;

export async function listDecisions(
  opts: { limit?: number; since?: string } = {},
): Promise<DecisionSummary[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  if (config.mock.aurora) return mockListDecisions(limit, opts.since);

  const params = [intParam('lim', limit)];
  let sinceClause = '';

  if (opts.since) {
    sinceClause = 'AND (d.decided_at >= :since OR (d.decided_at IS NULL AND d.created_at >= :since))';
    params.push(strParam('since', opts.since));
  }

  const sql = `
    SELECT
      d.id,
      d.topic,
      d.summary,
      d.status,
      d.project_id,
      ${DECIDED_INSTANT} AS decided_at,
      d.resolution,
      d.decided_by,
      COALESCE(pdb.name, d.decided_by) AS decided_by_name,
      dec.person_id AS decider_id,
      dec.name AS decider_name,
      COUNT(dp.person_id)::int AS participant_count
    FROM decisions d
    LEFT JOIN decision_participants dp ON dp.decision_id = d.id
    LEFT JOIN people pdb ON pdb.id = d.decided_by
    -- The decider a waiting row waits on: the record's first decider participant.
    LEFT JOIN LATERAL (
      SELECT dd.person_id, pp.name
        FROM decision_participants dd JOIN people pp ON pp.id = dd.person_id
       WHERE dd.decision_id = d.id AND lower(dd.role) = 'decider'
       ORDER BY dd.weight DESC NULLS LAST, pp.name
       LIMIT 1
    ) dec ON TRUE
    WHERE 1=1
    ${sinceClause}
    GROUP BY d.id, d.topic, d.summary, d.status, d.project_id, d.decided_at, d.resolved_at, d.resolution,
             d.decided_by, pdb.name, dec.person_id, dec.name
    ORDER BY COALESCE(d.decided_at, d.created_at) DESC NULLS LAST
    LIMIT :lim
  `;

  const rows = await exec(sql, params);
  return withDeciders(rows.map((r) => ({
    id: String(r['id']),
    topic: String(r['topic'] ?? ''),
    summary: r['summary'] != null ? String(r['summary']) : null,
    status: String(r['status'] ?? 'open'),
    projectId: r['project_id'] != null ? String(r['project_id']) : null,
    decidedAt: r['decided_at'] != null ? String(r['decided_at']) : null,
    outcome: r['resolution'] != null ? String(r['resolution']) : null,
    participantCount: typeof r['participant_count'] === 'number' ? r['participant_count'] : 0,
    decidedByRaw: r['decided_by'] != null
      ? { id: String(r['decided_by']), name: String(r['decided_by_name'] ?? r['decided_by']) }
      : null,
    deciders: r['decider_id'] != null ? [{ id: String(r['decider_id']), name: String(r['decider_name'] ?? r['decider_id']) }] : [],
  })));
}

export async function getDecision(id: string): Promise<DecisionDetail | null> {
  if (config.mock.aurora) {
    const head = decisionRows.rows().find((d) => d.id === id);
    const decision = mockGetDecision(id);
    return head && decision ? { ...decision, heldWork: await getWorkHeldBy({ id, topic: head.topic, workItemId: head.workItemId, projectId: head.projectId }) } : null;
  }

  const headRows = await exec(
    `SELECT d.id, d.topic, d.summary, d.status, d.project_id, d.work_item_id, ${DECIDED_INSTANT} AS decided_at, d.resolution, d.decided_by,
            d.options::text AS options,
            COALESCE(p.name, d.decided_by) AS decided_by_name
       FROM decisions d LEFT JOIN people p ON p.id = d.decided_by
      WHERE d.id = :id LIMIT 1`,
    [strParam('id', id)],
  );

  if (headRows.length === 0) return null;
  const head = headRows[0]!;

  const partRows = await exec(
    `SELECT
       dp.person_id,
       p.name,
       p.title,
       dp.role,
       COALESCE(dp.weight, 1.0)::double precision AS weight
     FROM decision_participants dp
     JOIN people p ON p.id = dp.person_id
     WHERE dp.decision_id = :id
     ORDER BY dp.weight DESC NULLS LAST, p.name`,
    [strParam('id', id)],
  );

  const eventRows = await exec(
    `SELECT id::text AS id, kind, at, actor_id, actor_name, rationale, source, call_id, people::text AS people
       FROM decision_events WHERE decision_id = :id ORDER BY at DESC`,
    [strParam('id', id)],
  );

  const avatars = await fetchAvatarsById(partRows.map(row => String(row['person_id'])));
  const heldWork = await getWorkHeldBy({
    id: String(head['id']), topic: String(head['topic'] ?? ''),
    workItemId: head['work_item_id'] != null ? String(head['work_item_id']) : null,
    projectId: head['project_id'] != null ? String(head['project_id']) : null,
  });
  return {
    id: String(head['id']),
    topic: String(head['topic'] ?? ''),
    summary: head['summary'] != null ? String(head['summary']) : null,
    status: String(head['status'] ?? 'open'),
    projectId: head['project_id'] != null ? String(head['project_id']) : null,
    decidedAt: head['decided_at'] != null ? String(head['decided_at']) : null,
    decidedBy: head['decided_by'] != null
      ? { id: String(head['decided_by']), name: String(head['decided_by_name'] ?? head['decided_by']) }
      : null,
    outcome: head['resolution'] != null ? String(head['resolution']) : null,
    history: eventRows.map((r): DecisionEvent => ({
      id: String(r['id']),
      kind: eventKind(r['kind']),
      at: String(r['at']),
      by: { id: String(r['actor_id'] ?? ''), name: String(r['actor_name'] ?? r['actor_id'] ?? '') },
      rationale: String(r['rationale'] ?? ''),
      ...creationFields(r['source'], r['call_id'], r['people']),
    })),
    options: parseDecisionOptions(head['options']),
    heldWork,
    participants: partRows.map((r) => ({
      personId: String(r['person_id']),
      avatarUrl: avatars.get(String(r['person_id'])) ?? null,
      name: String(r['name'] ?? ''),
      title: r['title'] != null ? String(r['title']) : null,
      role: r['role'] != null ? String(r['role']) : null,
      weight: typeof r['weight'] === 'number' ? r['weight'] : 1.0,
    })),
  };
}

/**
 * The `options` jsonb column as the record's options (G57): an array of
 * `{ id, label, detail? }`, read through `::text` (the Data API hands jsonb
 * back as a string). Anything malformed is dropped, never invented: a row
 * with no usable options offers none.
 */
export function parseDecisionOptions(raw: unknown): DecisionOption[] {
  let value: unknown = raw;
  if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(value)) return [];
  return value.flatMap((o): DecisionOption[] => {
    if (!o || typeof o !== 'object') return [];
    const { id, label, detail } = o as Record<string, unknown>;
    if (typeof id !== 'string' || !id.trim() || typeof label !== 'string' || !label.trim()) return [];
    return [{ id: id.trim(), label: label.trim(), ...(typeof detail === 'string' && detail.trim() ? { detail: detail.trim() } : {}) }];
  });
}

// ─── Deciding (G54) ─────────────────────────────────────────────────────────
//
// The one write on this table from the product: a waiting decision (open or
// escalated) is resolved or rejected, with the decider's rationale as its
// outcome. It sets `status`, `decided_at` (the day), `resolved_at` (the
// instant, which the reads serve as `decidedAt`), `decided_by` and
// `resolution`, and appends a `decision_events`
// row, the history the record page reads. Who may call it is the route's
// question (routes/decisions.ts); this only refuses a row that is not waiting.

export const DECISION_OUTCOMES = ['resolved', 'rejected'] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];
export const WAITING_STATUSES: readonly string[] = ['open', 'escalated'];

export interface DecideInput {
  outcome: DecisionOutcome;
  rationale: string;
  /** The person id the decider acts under, else their account subject. */
  actorId: string;
  actorName: string;
}

export type DecideResult =
  /** `settled`: the work items this decide unblocked (resolved) or left blocked with a new reason (rejected). */
  | { kind: 'ok'; decision: DecisionDetail; settled: SettledWork[] }
  | { kind: 'not-found' }
  | { kind: 'settled'; status: string };

export async function decideDecision(id: string, input: DecideInput): Promise<DecideResult> {
  if (config.mock.aurora) {
    const row = decisionRows.rows().find((d) => d.id === id);
    if (!row) return { kind: 'not-found' };
    if (!WAITING_STATUSES.includes(row.status)) return { kind: 'settled', status: row.status };
    const at = clock.nowIso();
    row.status = input.outcome;
    // The instant, not the day: a date-only value read as noon UTC once
    // printed "Decided in 8h" (walk, 9 November). Aurora keeps the day in
    // `decided_at` and the instant in `resolved_at`; reads serve the instant.
    row.decidedAt = at;
    row.resolvedAt = at;
    row.decidedBy = input.actorId;
    row.resolution = input.rationale;
    const events = decisionEventRows.rows();
    events.push({
      id: `de-${events.length + 1}`, decisionId: id, kind: input.outcome, at,
      actorId: input.actorId, actorName: input.actorName, rationale: input.rationale,
    });
    // The work it held up settles in the same tick: no read sees the one without the other.
    const settled = mockSettleWorkBlockedOn({ id, topic: row.topic, workItemId: row.workItemId, projectId: row.projectId }, input.outcome, input.rationale);
    const decision = await getDecision(id);
    return decision ? { kind: 'ok', decision, settled } : { kind: 'not-found' };
  }

  // The guarded UPDATE is the race check: two deciders at once, one wins and
  // the other reads the settled status below.
  const settled = await withTransaction(async (tx): Promise<SettledWork[] | null> => {
    const rows = await tx(
      `UPDATE decisions
          SET status = :outcome, decided_at = CURRENT_DATE, resolved_at = NOW(),
              resolution = :rationale, decided_by = :actor
        WHERE id = :id AND status IN ('open', 'escalated')
        RETURNING id, topic, work_item_id, project_id`,
      [strParam('outcome', input.outcome), strParam('rationale', input.rationale), strParam('actor', input.actorId), strParam('id', id)],
    );
    if (rows.length === 0) return null;
    await tx(
      `INSERT INTO decision_events (decision_id, kind, actor_id, actor_name, rationale)
       VALUES (:id, :outcome, :actor, :name, :rationale)`,
      [strParam('id', id), strParam('outcome', input.outcome), strParam('actor', input.actorId), strParam('name', input.actorName), strParam('rationale', input.rationale)],
    );
    // The work it held up, in the same transaction (providers/work-items.ts).
    const head = rows[0]!;
    return txSettleWorkBlockedOn(tx, {
      id, topic: String(head['topic'] ?? ''), workItemId: head['work_item_id'] != null ? String(head['work_item_id']) : null,
      projectId: head['project_id'] != null ? String(head['project_id']) : null,
    }, input.outcome, input.rationale);
  });
  if (!settled) {
    const now = await exec(`SELECT status FROM decisions WHERE id = :id LIMIT 1`, [strParam('id', id)]);
    return now.length === 0 ? { kind: 'not-found' } : { kind: 'settled', status: String(now[0]!['status'] ?? '') };
  }
  const decision = await getDecision(id);
  return decision ? { kind: 'ok', decision, settled } : { kind: 'not-found' };
}

// ─── Creating (meeting consent, package 4) ───────────────────────────────────
//
// A decision made outside the seed: one statement, which is its topic and its
// one option, raised against an initiative. `resolved` is created already
// decided (its creator decides, the statement is the outcome); `waiting` is
// created open, its decider row naming who it waits on. Either way one history
// event says how it began (`recorded` or `raised`), where (`call` with the
// call id, or `manual`) and who agreed, by name. Who may call it is the
// route's question (routes/decisions.ts).

export const CREATE_STATES = ['resolved', 'waiting'] as const;
export type CreateState = (typeof CREATE_STATES)[number];
export const DECISION_SOURCES: readonly DecisionSource[] = ['call', 'manual'];
/** The id of a created decision's one option: the statement everyone agreed to. */
export const AGREED_OPTION_ID = 'agreed';

export interface CreateDecisionInput {
  id: string;
  projectId: string;
  statement: string;
  state: CreateState;
  /** Person rows: the decider first, then everyone else who agreed. */
  participants: Array<{ personId: string; role: 'decider' | 'contributor' }>;
  /** The person id the creator acts under, else their account subject. */
  actorId: string;
  actorName: string;
  source: DecisionSource;
  callId: string | null;
  /** Who agreed, by name (unlinked accounts too), for the history line. */
  people: NamedBy[];
  /** Ledger W-4 (WP-8): the context a raised decision carries (its summary). */
  summary?: string | null;
  /** The answers it offers, two or more (else the statement is its one option). */
  options?: string[];
  /** The work item it holds up, on the same initiative (decisions.work_item_id). */
  workItemId?: string | null;
}

export async function createDecision(input: CreateDecisionInput): Promise<DecisionDetail | null> {
  const resolved = input.state === 'resolved';
  const options: DecisionOption[] = input.options && input.options.length > 1
    ? input.options.map((label, i) => ({ id: `opt-${i + 1}`, label }))
    : [{ id: AGREED_OPTION_ID, label: input.statement }];
  const kind: DecisionEventKind = resolved ? 'recorded' : 'raised';
  const summary = input.summary ?? null;
  const workItemId = input.workItemId ?? null;
  if (config.mock.aurora) {
    const at = clock.nowIso();
    decisionRows.rows().push({
      id: input.id, topic: input.statement, summary, status: resolved ? 'resolved' : 'open',
      projectId: input.projectId, requiredRole: null, decidedAt: resolved ? at : null, escalatedAt: null, workItemId,
      decidedBy: resolved ? input.actorId : null, resolution: resolved ? input.statement : null, resolvedAt: resolved ? at : null,
      options,
    });
    for (const p of input.participants) decisionParticipantRows.rows().push({ decisionId: input.id, personId: p.personId, role: p.role, weight: 1.0 });
    const events = decisionEventRows.rows();
    events.push({
      id: `de-${events.length + 1}`, decisionId: input.id, kind, at, actorId: input.actorId, actorName: input.actorName,
      rationale: '', source: input.source, callId: input.callId, people: input.people.map((p) => ({ ...p })),
    });
    return getDecision(input.id);
  }

  await withTransaction(async (tx) => {
    await tx(
      `INSERT INTO decisions (id, topic, summary, status, project_id, work_item_id, options, decided_at, resolved_at, decided_by, resolution)
       VALUES (:id, :topic, ${summary ? ':summary' : 'NULL'}, :status, :project, ${workItemId ? ':workItem' : 'NULL'}, :options::jsonb,
               ${resolved ? 'CURRENT_DATE, NOW(), :actor, :topic' : 'NULL, NULL, NULL, NULL'})`,
      [strParam('id', input.id), strParam('topic', input.statement), strParam('status', resolved ? 'resolved' : 'open'),
        strParam('project', input.projectId), strParam('options', JSON.stringify(options)), ...(resolved ? [strParam('actor', input.actorId)] : []),
        ...(summary ? [strParam('summary', summary)] : []), ...(workItemId ? [strParam('workItem', workItemId)] : [])],
    );
    for (const p of input.participants) {
      await tx(
        `INSERT INTO decision_participants (person_id, decision_id, role) VALUES (:person, :id, :role) ON CONFLICT DO NOTHING`,
        [strParam('person', p.personId), strParam('id', input.id), strParam('role', p.role)],
      );
    }
    await tx(
      `INSERT INTO decision_events (decision_id, kind, actor_id, actor_name, rationale, source, call_id, people)
       VALUES (:id, :kind, :actor, :name, '', :source, ${input.callId ? ':call' : 'NULL'}, :people::jsonb)`,
      [strParam('id', input.id), strParam('kind', kind), strParam('actor', input.actorId), strParam('name', input.actorName),
        strParam('source', input.source), ...(input.callId ? [strParam('call', input.callId)] : []), strParam('people', JSON.stringify(input.people))],
    );
    return null;
  });
  return getDecision(input.id);
}

// ─── Reopen (ledger W-4, audit WP-13) ────────────────────────────────────────
// A decided (resolved or rejected) decision goes back to waiting, with the
// reason recorded as a 'reopened' event; the outcome it had stays in that
// history. The work it once settled is not re-blocked: the decider says so
// when they decide again.

export type ReopenResult = { kind: 'ok'; decision: DecisionDetail } | { kind: 'not-found' } | { kind: 'waiting' };

export async function reopenDecision(id: string, input: { reason: string; actorId: string; actorName: string }): Promise<ReopenResult> {
  if (config.mock.aurora) {
    const row = decisionRows.rows().find((d) => d.id === id);
    if (!row) return { kind: 'not-found' };
    if (WAITING_STATUSES.includes(row.status)) return { kind: 'waiting' };
    row.status = 'open';
    row.decidedAt = null;
    row.resolvedAt = null;
    row.decidedBy = null;
    row.resolution = null;
    const events = decisionEventRows.rows();
    events.push({ id: `de-${events.length + 1}`, decisionId: id, kind: 'reopened', at: clock.nowIso(), actorId: input.actorId, actorName: input.actorName, rationale: input.reason });
    const decision = await getDecision(id);
    return decision ? { kind: 'ok', decision } : { kind: 'not-found' };
  }
  const reopened = await withTransaction(async (tx) => {
    const rows = await tx(
      `UPDATE decisions SET status = 'open', decided_at = NULL, resolved_at = NULL, decided_by = NULL, resolution = NULL
        WHERE id = :id AND status IN ('resolved', 'rejected') RETURNING id`,
      [strParam('id', id)],
    );
    if (rows.length === 0) return false;
    await tx(
      `INSERT INTO decision_events (decision_id, kind, actor_id, actor_name, rationale) VALUES (:id, 'reopened', :actor, :name, :reason)`,
      [strParam('id', id), strParam('actor', input.actorId), strParam('name', input.actorName), strParam('reason', input.reason)],
    );
    return true;
  });
  if (!reopened) {
    const now = await exec(`SELECT status FROM decisions WHERE id = :id LIMIT 1`, [strParam('id', id)]);
    return now.length === 0 ? { kind: 'not-found' } : { kind: 'waiting' };
  }
  const decision = await getDecision(id);
  return decision ? { kind: 'ok', decision } : { kind: 'not-found' };
}

// ─── Work-graph read (lib/work-graph/sources.ts) ─────────────────────────────
//
// The activity graph draws a decision only on an honest instant of its own:
// `decided_at` (a DATE — the whole calendar day) or `escalated_at` (a
// timestamp). An open decision with neither has no moment to draw, and
// `created_at` is not it (the seeds leave it to its NOW() default), so such a
// row is not returned here. Same table, same rows as listDecisions /
// getDecision / getProjectDecisions — one concept, one more projection.

export interface DecisionActivityRow {
  id: string;
  topic: string;
  summary: string | null;
  status: string;
  projectId: string | null;
  workItemId: string | null;
  requiredRole: string | null;
  /** 'YYYY-MM-DD' (a DATE), or null. */
  decidedAt: string | null;
  /** ISO timestamp, or null. */
  escalatedAt: string | null;
  participants: Array<{ personId: string; name: string; role: string | null; avatarUrl?: string | null }>;
}

export const DECISION_ACTIVITY_LIMIT = 200;

export async function listDecisionActivity(opts: { projectId?: string } = {}): Promise<DecisionActivityRow[]> {
  if (config.mock.aurora) {
    const byId = new Map(mockPeople.map((p) => [p.id, p]));
    return decisionRows.rows()
      .filter((d) => (d.decidedAt || d.escalatedAt) && (!opts.projectId || d.projectId === opts.projectId))
      .map((d) => ({
        id: d.id, topic: d.topic, summary: d.summary, status: d.status, projectId: d.projectId, workItemId: d.workItemId,
        requiredRole: d.requiredRole, decidedAt: d.decidedAt ? d.decidedAt.slice(0, 10) : null, escalatedAt: d.escalatedAt,
        participants: decisionParticipantRows.rows().filter((p) => p.decisionId === d.id)
          .flatMap((p) => { const person = byId.get(p.personId); return person ? [{ personId: p.personId, avatarUrl: mockAvatarUrl(p.personId), name: person.name, role: p.role }] : []; }),
      }))
      .sort((a, b) => (b.escalatedAt ?? b.decidedAt ?? '').localeCompare(a.escalatedAt ?? a.decidedAt ?? ''))
      .slice(0, DECISION_ACTIVITY_LIMIT);
  }
  const params = [intParam('lim', DECISION_ACTIVITY_LIMIT)];
  let projectClause = '';
  if (opts.projectId) { projectClause = 'AND d.project_id = :pid'; params.push(strParam('pid', opts.projectId)); }
  const heads = await exec(
    `SELECT d.id, d.topic, d.summary, d.status, d.project_id, d.work_item_id, d.required_role,
            d.decided_at::text AS decided_at, d.escalated_at
       FROM decisions d
      WHERE (d.decided_at IS NOT NULL OR d.escalated_at IS NOT NULL) ${projectClause}
      ORDER BY COALESCE(d.escalated_at, d.decided_at) DESC
      LIMIT :lim`,
    params,
  );
  if (heads.length === 0) return [];
  const names = heads.map((_, i) => `:d${i}`).join(', ');
  const people = await exec(
    `SELECT dp.decision_id, dp.person_id, p.name, dp.role
       FROM decision_participants dp JOIN people p ON p.id = dp.person_id
      WHERE dp.decision_id IN (${names})
      ORDER BY dp.weight DESC NULLS LAST, p.name`,
    heads.map((h, i) => strParam(`d${i}`, String(h['id']))),
  );
  const mine = new Map<string, DecisionActivityRow['participants']>();
  const portraits = await fetchAvatarsById([...new Set(people.map(person => String(person['person_id'])))]);
  for (const r of people) {
    const list = mine.get(String(r['decision_id'])) ?? [];
    list.push({ personId: String(r['person_id']), name: String(r['name'] ?? ''), role: r['role'] != null ? String(r['role']) : null, avatarUrl: portraits.get(String(r['person_id'])) ?? null });
    mine.set(String(r['decision_id']), list);
  }
  return heads.map((r) => ({
    id: String(r['id']), topic: String(r['topic'] ?? ''), summary: r['summary'] != null ? String(r['summary']) : null,
    status: String(r['status'] ?? 'open'), projectId: r['project_id'] != null ? String(r['project_id']) : null,
    workItemId: r['work_item_id'] != null ? String(r['work_item_id']) : null,
    requiredRole: r['required_role'] != null ? String(r['required_role']) : null,
    decidedAt: r['decided_at'] != null ? String(r['decided_at']).slice(0, 10) : null,
    escalatedAt: r['escalated_at'] != null ? String(r['escalated_at']) : null,
    participants: mine.get(String(r['id'])) ?? [],
  }));
}
