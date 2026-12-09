// The SQL store (schema/meeting_assistant_schema.sql), over the RDS Data API's `exec` shape.
// The executor is injected so unit tests can assert the statements and map canned rows
// (__tests__/store-sql.test.ts); production passes providers/aurora.ts `exec`.
//
// Every write that must be atomic is ONE statement: a line's `seq` is claimed by the UPDATE that
// bumps `next_seq`, guarded by `state = 'listening'` and by the caption not being stored yet, and
// the INSERT reads the claimed seq from it. No transaction needed, no lost or doubled line numbers.
import type { SqlParameter } from '@aws-sdk/client-rds-data';
import type { AssistantAction, AssistantRecord, MinutesActionItem, MinutesRecord, MinutesWriterKind, AssistantSession, AssistantState, AssistantTurn, PendingRequest, Proposal, ProposalOutcome, ProposalResponse, ProposalRun, ProposalSource, ProposalState, TranscriptLine, TurnKind, TurnStatus } from './types.js';
import { WRITE_FINISH_MS } from './limits.js';
import { MAX_PENDING_REQUESTS, REMOVED_BY_INVITER, type ActionChange, type AssistantStore, type MinutesAddition, type MinutesFilter, type RejoinChange, type StateChange, type TurnChange, type TurnFilter } from './store.js';

export type SqlExec = (sql: string, params?: SqlParameter[]) => Promise<Record<string, unknown>[]>;

const s = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });
const sOrNull = (name: string, value: string | null): SqlParameter => (value === null ? { name, value: { isNull: true } } : s(name, value));
const n = (name: string, value: number): SqlParameter => ({ name, value: { longValue: Math.trunc(value) } });
const nOrNull = (name: string, value: number | null): SqlParameter => (value === null ? { name, value: { isNull: true } } : n(name, value));
const LINE_COLUMNS = 'call_id, seq, user_id, participant_id, speaker_name, text, at, caption_id, start_ms, end_ms, speakers';
const ACTION_COLUMNS = 'call_id, action_id, message_id, asked_by, tool_name, args_digest, status, created_at, decided_by, decided_at, result_text';
const TURN_COLUMNS = 'call_id, turn_id, asked_by, tool_name, tool_args, kind, status, action_id, created_at, expires_at, claim_id, claimed_at, proposal_id';
const iso = (ms: number): string => new Date(ms).toISOString();
/**
 * `(<lobby> in one of these families)`: the lobby is the family or sits under it (`<family>:…`), with its parameters; empty when
 * there are none. A family is `[a-z0-9-]` segments and a colon (policy.ts familyOfLobby), so it holds no LIKE wildcard.
 */
function keptLobbies(families: readonly string[]): { sql: string; params: SqlParameter[] } {
  if (!families.length) return { sql: '', params: [] };
  const params: SqlParameter[] = [];
  const terms = families.map((f, i) => { params.push(s(`keep${i}`, f), s(`keepUnder${i}`, `${f}:%`)); return `COALESCE(lobby, '') = :keep${i} OR COALESCE(lobby, '') LIKE :keepUnder${i}`; });
  return { sql: `(${terms.join(' OR ')})`, params };
}

/** The record's period (types.ts `periodOf`) in SQL: the earlier periods kept in the session, plus one. */
const PERIOD_SQL = `(CASE WHEN jsonb_typeof(session->'periods') = 'array' THEN jsonb_array_length(session->'periods') ELSE 0 END + 1)`;

const COLUMNS = `call_id, tenant, lobby, initiative_id, state, invited_by, invited_at, paused_by, left_at, left_by, left_reason,
  acked, attendees, present_at_invite, requests, lines_stored, next_seq, pending_requests, voice, session`;

const json = <T>(v: unknown, fallback: T): T => {
  if (Array.isArray(v)) return v as T;
  if (typeof v === 'string' && v) { try { return JSON.parse(v) as T; } catch { return fallback; } }
  return fallback;
};
const ms = (v: unknown): number => (typeof v === 'number' ? v : Date.parse(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d(:?\d\d)?$/.test(String(v)) ? '' : 'Z')));
const msOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : ms(v));
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export function recordFromRow(r: Record<string, unknown>): AssistantRecord {
  return {
    callId: str(r['call_id']), tenant: str(r['tenant']), lobby: str(r['lobby']), initiativeId: strOrNull(r['initiative_id']),
    state: str(r['state']) as AssistantState, invitedBy: str(r['invited_by']), invitedAt: ms(r['invited_at']),
    pausedBy: strOrNull(r['paused_by']), leftAt: msOrNull(r['left_at']), leftBy: strOrNull(r['left_by']),
    leftReason: r['left_reason'] === 'call-ended' ? 'call-ended' : null,
    acked: json<string[]>(r['acked'], []), attendees: json<string[]>(r['attendees'], []),
    presentAtInvite: json<string[]>(r['present_at_invite'], []),
    requests: Number(r['requests'] ?? 0), linesStored: Number(r['lines_stored'] ?? 0), nextSeq: Number(r['next_seq'] ?? 1),
    pendingRequests: json<PendingRequest[]>(r['pending_requests'], []), voice: r['voice'] === true || r['voice'] === 't' || r['voice'] === 'true',
    ...(r['session'] != null ? { session: jsonObject<Partial<AssistantSession>>(r['session']) as AssistantSession } : {}),
  };
}

const jsonObject = <T>(v: unknown): T => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as T;
  if (typeof v === 'string' && v) { try { const p: unknown = JSON.parse(v); if (p && typeof p === 'object') return p as T; } catch { /* below */ } }
  return {} as T;
};

const jsonValue = (v: unknown): unknown => {
  if (typeof v !== 'string') return v ?? null;
  try { return JSON.parse(v) as unknown; } catch { return null; }
};

export function turnFromRow(r: Record<string, unknown>): AssistantTurn {
  return { turnId: str(r['turn_id']), callId: str(r['call_id']), askedBy: str(r['asked_by']), tool: { name: str(r['tool_name']), args: jsonValue(r['tool_args']) },
    kind: str(r['kind']) as TurnKind, status: str(r['status']) as TurnStatus, ...(r['action_id'] != null ? { actionId: str(r['action_id']) } : {}),
    createdAt: ms(r['created_at']), expiresAt: ms(r['expires_at']),
    ...(r['claim_id'] != null ? { claimId: str(r['claim_id']), claimedAt: ms(r['claimed_at']) } : {}),
    ...(r['proposal_id'] != null ? { proposalId: str(r['proposal_id']) } : {}) };
}

export function lineFromRow(r: Record<string, unknown>): TranscriptLine {
  return { callId: str(r['call_id']), seq: Number(r['seq']), userId: strOrNull(r['user_id']), participantId: str(r['participant_id']),
    speakerName: str(r['speaker_name']), text: str(r['text']), at: ms(r['at']), captionId: str(r['caption_id']),
    ...(r['start_ms'] != null ? { startMs: Number(r['start_ms']) } : {}), ...(r['end_ms'] != null ? { endMs: Number(r['end_ms']) } : {}),
    ...(r['speakers'] != null ? { speakers: json<string[]>(r['speakers'], []) } : {}) };
}

export function actionFromRow(r: Record<string, unknown>): AssistantAction {
  return { callId: str(r['call_id']), actionId: str(r['action_id']), messageId: str(r['message_id']), askedBy: str(r['asked_by']),
    toolName: str(r['tool_name']), argsDigest: str(r['args_digest']), status: str(r['status']) as AssistantAction['status'],
    createdAt: ms(r['created_at']), decidedBy: strOrNull(r['decided_by']), decidedAt: msOrNull(r['decided_at']), resultText: strOrNull(r['result_text']) };
}

const PROPOSAL_COLUMNS = 'call_id, proposal_id, tenant, statement, outcome, args_digest, named, executor, source, evidence, state, responses, dismissed_by, created_at, updated_at, expires_at, version, run, asked_by';

export function proposalFromRow(r: Record<string, unknown>): Proposal {
  return {
    id: str(r['proposal_id']), callId: str(r['call_id']), tenant: str(r['tenant']), statement: str(r['statement']),
    outcome: jsonObject<ProposalOutcome>(r['outcome']), argsDigest: str(r['args_digest']), named: json<string[]>(r['named'], []), executor: str(r['executor']),
    source: str(r['source']) as ProposalSource, evidence: json<number[]>(r['evidence'], []), state: str(r['state']) as ProposalState,
    responses: json<ProposalResponse[]>(r['responses'], []), dismissedBy: strOrNull(r['dismissed_by']),
    createdAt: ms(r['created_at']), updatedAt: ms(r['updated_at']), expiresAt: msOrNull(r['expires_at']), version: Number(r['version'] ?? 1),
    run: r['run'] == null ? null : jsonObject<ProposalRun>(r['run']), askedBy: strOrNull(r['asked_by']),
  };
}

const MINUTES_COLUMNS = 'call_id, tenant, lobby, initiative_id, call_name, started_at, ended_at, invited_by, attendees, summary, decisions, action_items, topics, line_count, truncated, writer, created_at, deleted_at, deleted_by, attempts, retryable, notified_at, through_seq, additions, addition_owed, addition_attempts';

export function minutesFromRow(r: Record<string, unknown>): MinutesRecord {
  return {
    callId: str(r['call_id']), tenant: str(r['tenant']), lobby: str(r['lobby']), initiativeId: strOrNull(r['initiative_id']), callName: str(r['call_name']),
    startedAt: ms(r['started_at']), endedAt: ms(r['ended_at']), invitedBy: str(r['invited_by']), attendees: json<string[]>(r['attendees'], []),
    summary: str(r['summary']), decisions: json<string[]>(r['decisions'], []), actionItems: json<MinutesActionItem[]>(r['action_items'], []), topics: json<string[]>(r['topics'], []),
    lineCount: Number(r['line_count'] ?? 0), truncated: r['truncated'] === true || r['truncated'] === 't', writer: str(r['writer']) as MinutesWriterKind, createdAt: ms(r['created_at']),
    ...(r['deleted_at'] != null ? { deleted: { at: ms(r['deleted_at']), by: str(r['deleted_by']) } } : {}),
    attempts: Number(r['attempts'] ?? 1), retryable: r['retryable'] === true || r['retryable'] === 't', notifiedAt: msOrNull(r['notified_at']),
    ...(r['through_seq'] != null ? { throughSeq: Number(r['through_seq']) } : {}),
    additions: Number(r['additions'] ?? 0), additionOwed: r['addition_owed'] === true || r['addition_owed'] === 't', additionAttempts: Number(r['addition_attempts'] ?? 0),
  };
}

/** The states a column list may name: constants only, never request input. */
const list = (states: readonly string[]): string => states.map((x) => `'${x}'`).join(', ');

export class SqlAssistantStore implements AssistantStore {
  constructor(private readonly exec: SqlExec) {}

  async get(callId: string) {
    const rows = await this.exec(`SELECT ${COLUMNS} FROM meeting_assistants WHERE call_id = :call`, [s('call', callId)]);
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async create(record: AssistantRecord) {
    const rows = await this.exec(
      `INSERT INTO meeting_assistants (call_id, tenant, lobby, initiative_id, state, invited_by, invited_at, acked, attendees, present_at_invite, session)
       VALUES (:call, :tenant, :lobby, :initiative, :state, :by, :at::timestamptz, :acked::jsonb, :attendees::jsonb, :present::jsonb, :session::jsonb)
       ON CONFLICT (call_id) DO NOTHING
       RETURNING ${COLUMNS}`,
      [s('call', record.callId), s('tenant', record.tenant), s('lobby', record.lobby), sOrNull('initiative', record.initiativeId),
        s('state', record.state), s('by', record.invitedBy), s('at', iso(record.invitedAt)), s('acked', JSON.stringify(record.acked)),
        s('attendees', JSON.stringify(record.attendees)), s('present', JSON.stringify(record.presentAtInvite)),
        s('session', JSON.stringify(record.session ?? {}))],
    );
    if (rows[0]) return { record: recordFromRow(rows[0]), created: true };
    const existing = await this.get(record.callId);
    if (!existing) throw new Error('meeting assistant record vanished between insert and read');
    return { record: existing, created: false };
  }

  async transition(callId: string, change: StateChange) {
    const rows = await this.exec(
      `UPDATE meeting_assistants SET state = :to,
         paused_by = CASE WHEN :to = 'paused' THEN :by WHEN :to = 'listening' THEN NULL ELSE paused_by END,
         left_at = CASE WHEN :to = 'left' THEN :at::timestamptz ELSE left_at END,
         left_by = CASE WHEN :to = 'left' THEN :by ELSE left_by END,
         left_reason = CASE WHEN :to = 'left' THEN :reason ELSE left_reason END,
         updated_at = now()
       WHERE call_id = :call AND state IN (${list(change.from)})
       RETURNING ${COLUMNS}`,
      [s('call', callId), s('to', change.to), s('by', change.by), s('at', iso(change.at)), sOrNull('reason', change.reason ?? null)],
    );
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async rejoin(callId: string, change: RejoinChange) {
    // One conditional statement: only the record still `left` from the leave the caller read moves, so two rejoins make one period.
    // The session patch is merged over the stored JSON; the seated people join the attendees once each.
    const rows = await this.exec(
      `UPDATE meeting_assistants SET state = 'listening', invited_by = :by, left_at = NULL, left_by = NULL, left_reason = NULL, paused_by = NULL,
         acked = jsonb_build_array(:by::text), present_at_invite = :present::jsonb,
         attendees = attendees || COALESCE((SELECT jsonb_agg(to_jsonb(p.u)) FROM jsonb_array_elements_text(:present::jsonb) AS p(u)
                                            WHERE NOT (meeting_assistants.attendees @> to_jsonb(p.u))), '[]'::jsonb),
         voice = false, session = session || :session::jsonb, updated_at = now()
       WHERE call_id = :call AND state = 'left' AND left_at = :left::timestamptz AND (session->>'erasedAt') IS NULL
         AND NOT EXISTS (SELECT 1 FROM meeting_minutes m WHERE m.call_id = :call AND m.deleted_at IS NOT NULL)
       RETURNING ${COLUMNS}`,
      [s('call', callId), s('by', change.by), s('present', JSON.stringify([...new Set(change.present)])), s('session', JSON.stringify(change.session)), s('left', iso(change.leftAt))],
    );
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async ack(callId: string, userId: string) {
    const rows = await this.exec(
      `UPDATE meeting_assistants SET
         acked = CASE WHEN acked @> to_jsonb(:user::text) THEN acked ELSE acked || to_jsonb(:user::text) END,
         attendees = CASE WHEN attendees @> to_jsonb(:user::text) THEN attendees ELSE attendees || to_jsonb(:user::text) END,
         updated_at = now()
       WHERE call_id = :call
       RETURNING ${COLUMNS}`,
      [s('call', callId), s('user', userId)],
    );
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async attend(callId: string, userId: string) {
    await this.exec(
      `UPDATE meeting_assistants SET attendees = attendees || to_jsonb(:user::text), updated_at = now()
       WHERE call_id = :call AND state <> 'left' AND NOT (attendees @> to_jsonb(:user::text))`,
      [s('call', callId), s('user', userId)],
    );
  }

  async appendLine(line: Omit<TranscriptLine, 'seq'>) {
    // Two copies of one caption arriving at once both pass the NOT EXISTS check; the unique index refuses the second and the whole
    // statement (counters included) rolls back. That is the answer the memory store gives a repeat: nothing stored.
    let rows: Array<Record<string, unknown>>;
    try { rows = await this.appendLineRows(line); } catch (e) {
      if (/duplicate key|unique constraint/i.test((e as Error).message ?? '')) return null;
      throw e;
    }
    return rows[0] ? lineFromRow(rows[0]) : null;
  }

  private async appendLineRows(line: Omit<TranscriptLine, 'seq'>) {
    return this.exec(
      `WITH claimed AS (
         UPDATE meeting_assistants SET next_seq = next_seq + 1, lines_stored = lines_stored + 1, updated_at = now()
         WHERE call_id = :call AND state = 'listening'
           AND NOT EXISTS (SELECT 1 FROM meeting_transcript_lines WHERE call_id = :call AND caption_id = :caption)
         RETURNING call_id, tenant, next_seq - 1 AS seq)
       INSERT INTO meeting_transcript_lines (call_id, seq, tenant, user_id, participant_id, speaker_name, text, at, caption_id, start_ms, end_ms, speakers)
       SELECT call_id, seq, tenant, :user, :participant, :speaker, :text, :at::timestamptz, :caption, :start, :end, :speakers::jsonb FROM claimed
       RETURNING ${LINE_COLUMNS}`,
      [s('call', line.callId), s('caption', line.captionId), sOrNull('user', line.userId), s('participant', line.participantId),
        s('speaker', line.speakerName), s('text', line.text), s('at', iso(line.at)),
        nOrNull('start', line.startMs ?? null), nOrNull('end', line.endMs ?? null),
        sOrNull('speakers', line.speakers ? JSON.stringify(line.speakers) : null)],
    );
  }

  async addRequest(callId: string, request: PendingRequest) {
    // Append, then keep the newest MAX_PENDING_REQUESTS: jsonb arrays are sliced by index.
    await this.exec(
      `UPDATE meeting_assistants SET requests = requests + 1,
         pending_requests = (
           SELECT COALESCE(jsonb_agg(e ORDER BY i), '[]'::jsonb) FROM (
             SELECT e, i FROM jsonb_array_elements(pending_requests || :request::jsonb) WITH ORDINALITY AS t(e, i)
             ORDER BY i DESC LIMIT ${MAX_PENDING_REQUESTS}) kept),
         updated_at = now()
       WHERE call_id = :call`,
      [s('call', callId), s('request', JSON.stringify([request]))],
    );
  }

  async lines(callId: string, after: number, limit: number) {
    const rows = await this.exec(
      `SELECT ${LINE_COLUMNS} FROM meeting_transcript_lines
       WHERE call_id = :call AND seq > :after ORDER BY seq ASC LIMIT :limit`,
      [s('call', callId), n('after', after), n('limit', limit)],
    );
    return rows.map(lineFromRow);
  }

  async createAction(action: AssistantAction) {
    const rows = await this.exec(
      `INSERT INTO meeting_assistant_actions (call_id, action_id, tenant, message_id, asked_by, tool_name, args_digest, status, created_at)
       SELECT :call, :action, tenant, :message, :asked, :tool, :digest, :status, :at::timestamptz FROM meeting_assistants WHERE call_id = :call
       ON CONFLICT (call_id, action_id) DO NOTHING
       RETURNING ${ACTION_COLUMNS}`,
      [s('call', action.callId), s('action', action.actionId), s('message', action.messageId), s('asked', action.askedBy),
        s('tool', action.toolName), s('digest', action.argsDigest), s('status', action.status), s('at', iso(action.createdAt))],
    );
    if (rows[0]) return { action: actionFromRow(rows[0]), created: true };
    const existing = await this.getAction(action.callId, action.actionId);
    if (!existing) throw new Error('meeting assistant action vanished between insert and read (or the call has no assistant)');
    return { action: existing, created: false };
  }

  async getAction(callId: string, actionId: string) {
    const rows = await this.exec(`SELECT ${ACTION_COLUMNS} FROM meeting_assistant_actions WHERE call_id = :call AND action_id = :action`,
      [s('call', callId), s('action', actionId)]);
    return rows[0] ? actionFromRow(rows[0]) : null;
  }

  async decideAction(callId: string, actionId: string, change: ActionChange) {
    const rows = await this.exec(
      `UPDATE meeting_assistant_actions SET status = :to, decided_by = :by, decided_at = :at::timestamptz,
         result_text = COALESCE(:result, result_text)
       WHERE call_id = :call AND action_id = :action AND status IN (${list(change.from)})
       RETURNING ${ACTION_COLUMNS}`,
      [s('call', callId), s('action', actionId), s('to', change.to), s('by', change.by), s('at', iso(change.at)),
        sOrNull('result', change.resultText ?? null)],
    );
    return rows[0] ? actionFromRow(rows[0]) : null;
  }

  async setVoice(callId: string, on: boolean) {
    const rows = await this.exec(
      `UPDATE meeting_assistants SET voice = :on::boolean, updated_at = now() WHERE call_id = :call RETURNING ${COLUMNS}`,
      [s('call', callId), s('on', on ? 'true' : 'false')],
    );
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async patchSession(callId: string, patch: Partial<AssistantSession>, when?: { period?: number }) {
    // With a period: one conditional statement, so a late stop of an earlier period never writes over the newer one.
    const period = when?.period;
    const rows = await this.exec(
      `UPDATE meeting_assistants SET session = session || :patch::jsonb, updated_at = now() WHERE call_id = :call${period !== undefined ? ` AND ${PERIOD_SQL} = :period` : ''} RETURNING ${COLUMNS}`,
      [s('call', callId), s('patch', JSON.stringify(patch)), ...(period !== undefined ? [n('period', period)] : [])],
    );
    return rows[0] ? recordFromRow(rows[0]) : null;
  }

  async bumpRefused(callId: string) {
    const rows = await this.exec(
      `UPDATE meeting_assistants SET
         session = jsonb_set(session, '{refusedCalls}', to_jsonb(COALESCE((session->>'refusedCalls')::int, 0) + 1)), updated_at = now()
       WHERE call_id = :call RETURNING (session->>'refusedCalls')::int AS refused`,
      [s('call', callId)],
    );
    return Number(rows[0]?.['refused'] ?? 0);
  }

  async createTurn(turn: AssistantTurn) {
    const rows = await this.exec(
      `INSERT INTO meeting_assistant_turns (call_id, turn_id, tenant, asked_by, tool_name, tool_args, kind, status, action_id, created_at, expires_at, proposal_id)
       SELECT :call, :turn, tenant, :asked, :tool, :args::jsonb, :kind, :status, :action, :at::timestamptz, :expires::timestamptz, :proposal
       FROM meeting_assistants WHERE call_id = :call
       ON CONFLICT (call_id, turn_id) DO NOTHING
       RETURNING ${TURN_COLUMNS}`,
      [s('call', turn.callId), s('turn', turn.turnId), s('asked', turn.askedBy), s('tool', turn.tool.name), s('args', JSON.stringify(turn.tool.args ?? null)),
        s('kind', turn.kind), s('status', turn.status), sOrNull('action', turn.actionId ?? null), s('at', iso(turn.createdAt)), s('expires', iso(turn.expiresAt)),
        sOrNull('proposal', turn.proposalId ?? null)],
    );
    if (rows[0]) return { turn: turnFromRow(rows[0]), created: true };
    const existing = await this.getTurn(turn.callId, turn.turnId);
    if (!existing) throw new Error('meeting assistant turn vanished between insert and read (or the call has no assistant)');
    return { turn: existing, created: false };
  }

  async getTurn(callId: string, turnId: string) {
    const rows = await this.exec(`SELECT ${TURN_COLUMNS} FROM meeting_assistant_turns WHERE call_id = :call AND turn_id = :turn`, [s('call', callId), s('turn', turnId)]);
    return rows[0] ? turnFromRow(rows[0]) : null;
  }

  async listTurns(callId: string, filter: TurnFilter = {}) {
    const rows = await this.exec(
      `SELECT ${TURN_COLUMNS} FROM meeting_assistant_turns
       WHERE call_id = :call${filter.askedBy ? ' AND asked_by = :asked' : ''}${filter.statuses ? ` AND status IN (${list(filter.statuses)})` : ''}
       ORDER BY created_at ASC, turn_id ASC`,
      [s('call', callId), ...(filter.askedBy ? [s('asked', filter.askedBy)] : [])],
    );
    return rows.map(turnFromRow);
  }

  async claimTurn(callId: string, turnId: string, claim: { claimId: string; claimedAt: number }, nowMs: number) {
    // One conditional update: of two simultaneous claims the database lets exactly one through.
    const rows = await this.exec(
      `UPDATE meeting_assistant_turns SET claim_id = :claim, claimed_at = :at::timestamptz,
         expires_at = CASE WHEN kind = 'write' THEN GREATEST(expires_at, :at::timestamptz + interval '${WRITE_FINISH_MS / 1000} seconds') ELSE expires_at END
       WHERE call_id = :call AND turn_id = :turn AND claim_id IS NULL AND expires_at > :now::timestamptz
         AND ((kind = 'write' AND status = 'running') OR (kind <> 'write' AND status = 'pending'))
       RETURNING ${TURN_COLUMNS}`,
      [s('call', callId), s('turn', turnId), s('claim', claim.claimId), s('at', iso(claim.claimedAt)), s('now', iso(nowMs))],
    );
    return rows[0] ? turnFromRow(rows[0]) : null;
  }

  async dueTurns(nowMs: number, limit: number) {
    const rows = await this.exec(
      `SELECT ${TURN_COLUMNS} FROM meeting_assistant_turns
       WHERE status IN ('pending', 'running') AND expires_at <= :now::timestamptz
       ORDER BY expires_at ASC, turn_id ASC LIMIT :limit`,
      [s('now', iso(nowMs)), n('limit', limit)],
    );
    return rows.map(turnFromRow);
  }

  async moveTurn(callId: string, turnId: string, change: TurnChange) {
    const rows = await this.exec(
      `UPDATE meeting_assistant_turns SET status = :to, action_id = COALESCE(:action, action_id)
       WHERE call_id = :call AND turn_id = :turn AND status IN (${list(change.from)})
       RETURNING ${TURN_COLUMNS}`,
      [s('call', callId), s('turn', turnId), s('to', change.to), sOrNull('action', change.actionId ?? null)],
    );
    return rows[0] ? turnFromRow(rows[0]) : null;
  }

  async sweepLines(cutoffMs: number, keep: readonly string[] = []) {
    const k = keptLobbies(keep);
    const rows = await this.exec(
      `WITH gone AS (DELETE FROM meeting_transcript_lines WHERE at <= :cutoff::timestamptz
                       AND call_id NOT IN (SELECT call_id FROM meeting_assistants WHERE state IN ('listening', 'paused')${k.sql ? ` OR ${k.sql}` : ''}) RETURNING 1) SELECT count(*) AS removed FROM gone`,
      [s('cutoff', iso(cutoffMs)), ...k.params],
    );
    return Number(rows[0]?.['removed'] ?? 0);
  }

  async expiredCalls(cutoffMs: number, limit: number, keep: readonly string[] = []) {
    const k = keptLobbies(keep);
    const rows = await this.exec(
      `SELECT ${COLUMNS} FROM meeting_assistants
       WHERE state NOT IN ('listening', 'paused') AND COALESCE(left_at, invited_at) <= :cutoff::timestamptz${k.sql ? ` AND NOT ${k.sql}` : ''}
       ORDER BY COALESCE(left_at, invited_at) ASC, call_id ASC LIMIT :limit`,
      [s('cutoff', iso(cutoffMs)), n('limit', limit), ...k.params],
    );
    return rows.map(recordFromRow);
  }

  async purgeCall(callId: string) {
    // One statement, every table named (the foreign keys would cascade anyway): nothing is touched unless the call is not listening or paused.
    const rows = await this.exec(
      `WITH eligible AS (SELECT call_id FROM meeting_assistants WHERE call_id = :call AND state NOT IN ('listening', 'paused')),
            lines AS (DELETE FROM meeting_transcript_lines WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1),
            minutes AS (DELETE FROM meeting_minutes WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1),
            turns AS (DELETE FROM meeting_assistant_turns WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1),
            actions AS (DELETE FROM meeting_assistant_actions WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1),
            proposals AS (DELETE FROM meeting_assistant_proposals WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1),
            gone AS (DELETE FROM meeting_assistants WHERE call_id IN (SELECT call_id FROM eligible) RETURNING 1)
       SELECT count(*) AS removed FROM gone`,
      [s('call', callId)],
    );
    return Number(rows[0]?.['removed'] ?? 0) > 0;
  }

  async listByState(states: readonly AssistantState[], limit: number) {
    const rows = await this.exec(`SELECT ${COLUMNS} FROM meeting_assistants WHERE state IN (${list(states)}) ORDER BY invited_at ASC, call_id ASC LIMIT :limit`, [n('limit', limit)]);
    return rows.map(recordFromRow);
  }
  async callsOfLobby(lobby: string, limit: number) {
    const rows = await this.exec(`SELECT ${COLUMNS} FROM meeting_assistants WHERE lobby = :lobby ORDER BY invited_at ASC, call_id ASC LIMIT :limit`, [s('lobby', lobby), n('limit', limit)]);
    return rows.map(recordFromRow);
  }
  async getMinutes(callId: string) {
    const rows = await this.exec(`SELECT ${MINUTES_COLUMNS} FROM meeting_minutes WHERE call_id = :call`, [s('call', callId)]);
    return rows[0] ? minutesFromRow(rows[0]) : null;
  }

  async putMinutes(m: MinutesRecord) {
    const rows = await this.exec(
      `INSERT INTO meeting_minutes (call_id, tenant, lobby, initiative_id, call_name, started_at, ended_at, invited_by, attendees, summary, decisions, action_items, topics, line_count, truncated, writer, created_at, attempts, retryable, through_seq)
       VALUES (:call, :tenant, :lobby, :initiative, :name, :started::timestamptz, :ended::timestamptz, :by, :attendees::jsonb, :summary, :decisions::jsonb, :items::jsonb, :topics::jsonb, :lines, :truncated, :writer, :created::timestamptz, :attempts, :retryable, :through)
       ON CONFLICT (call_id) DO NOTHING
       RETURNING ${MINUTES_COLUMNS}`,
      [s('call', m.callId), s('tenant', m.tenant), s('lobby', m.lobby), sOrNull('initiative', m.initiativeId), s('name', m.callName), s('started', iso(m.startedAt)), s('ended', iso(m.endedAt)),
        s('by', m.invitedBy), s('attendees', JSON.stringify(m.attendees)), s('summary', m.summary), s('decisions', JSON.stringify(m.decisions)), s('items', JSON.stringify(m.actionItems)),
        s('topics', JSON.stringify(m.topics)), n('lines', m.lineCount), { name: 'truncated', value: { booleanValue: m.truncated } }, s('writer', m.writer), s('created', iso(m.createdAt)),
        n('attempts', m.attempts ?? 1), { name: 'retryable', value: { booleanValue: m.retryable === true } }, nOrNull('through', m.throughSeq ?? null)],
    );
    if (rows[0]) return { minutes: minutesFromRow(rows[0]), created: true };
    const existing = await this.getMinutes(m.callId);
    if (!existing) throw new Error('meeting minutes vanished between insert and read (or the call has no assistant)');
    return { minutes: existing, created: false };
  }

  async listMinutes(f: MinutesFilter) {
    const rows = await this.exec(
      `SELECT ${MINUTES_COLUMNS} FROM meeting_minutes
       WHERE tenant = :tenant AND deleted_at IS NULL AND attendees @> to_jsonb(:user::text)${f.initiativeId ? ' AND initiative_id = :initiative' : ''}${f.before !== undefined ? ' AND ended_at < :before::timestamptz' : ''}
       ORDER BY ended_at DESC, call_id ASC LIMIT :limit`,
      [s('tenant', f.tenant), s('user', f.userId), ...(f.initiativeId ? [s('initiative', f.initiativeId)] : []), ...(f.before !== undefined ? [s('before', iso(f.before))] : []), n('limit', f.limit)],
    );
    return rows.map(minutesFromRow);
  }

  async tombstoneMinutes(callId: string, by: string, at: number) {
    // One statement, so it is all or nothing and safe to repeat: the lines go, the minutes row is written or blanked as a tombstone, and the
    // other tables that hold words are blanked in the same step (audit M2): the record's pending requests, each turn's tool arguments and
    // each action's result text; the proposals (statements, reasons, arguments) are deleted. Open turns and cards are expired in the same step, so a late result is refused. A call with no assistant record has nothing to hold the tombstone row.
    // The record's row is locked first and read as it is after any invitation back that committed meanwhile: while Milo is in the call
    // again nothing is touched (go is false). The record is marked erased in the same step, so an invitation back waiting on the lock
    // finds the mark when it re-reads the row and does not move it.
    const rows = await this.exec(
      `WITH rec AS (SELECT state FROM meeting_assistants WHERE call_id = :call FOR UPDATE),
            ok AS (SELECT NOT EXISTS (SELECT 1 FROM rec WHERE state IN ('listening', 'paused')) AS go),
            gone AS (DELETE FROM meeting_transcript_lines WHERE call_id = :call AND (SELECT go FROM ok) RETURNING 1),
            requests AS (UPDATE meeting_assistants SET pending_requests = '[]'::jsonb, session = session || jsonb_build_object('erasedAt', :erasedAt::bigint)
                           WHERE call_id = :call AND (SELECT go FROM ok) RETURNING 1),
            turns AS (UPDATE meeting_assistant_turns SET tool_args = to_jsonb(:removed::text), status = CASE WHEN status IN ('pending', 'running') THEN 'expired' ELSE status END WHERE call_id = :call AND (SELECT go FROM ok) RETURNING 1),
            actions AS (UPDATE meeting_assistant_actions SET args_digest = '', result_text = CASE WHEN result_text IS NULL THEN NULL ELSE :removed END,
                          status = CASE WHEN status IN ('waiting', 'confirmed') THEN 'expired' ELSE status END WHERE call_id = :call AND (SELECT go FROM ok) RETURNING 1),
            proposals AS (DELETE FROM meeting_assistant_proposals WHERE call_id = :call AND (SELECT go FROM ok) RETURNING 1),
            marked AS (
              INSERT INTO meeting_minutes (call_id, tenant, lobby, initiative_id, started_at, ended_at, invited_by, writer, created_at, deleted_at, deleted_by)
              SELECT call_id, tenant, lobby, initiative_id, invited_at, COALESCE(left_at, invited_at), invited_by, 'none', :at::timestamptz, :at::timestamptz, :by
              FROM meeting_assistants WHERE call_id = :call AND (SELECT go FROM ok)
              ON CONFLICT (call_id) DO UPDATE SET call_name = '', attendees = '[]'::jsonb, summary = '', decisions = '[]'::jsonb, action_items = '[]'::jsonb, topics = '[]'::jsonb,
                line_count = 0, truncated = false, writer = 'none', retryable = false, addition_owed = false, deleted_at = :at::timestamptz, deleted_by = :by
              RETURNING 1)
       SELECT (SELECT count(*) FROM gone) AS removed, (SELECT go FROM ok) AS go`,
      [s('call', callId), s('at', iso(at)), s('by', by), s('removed', REMOVED_BY_INVITER), n('erasedAt', at)],
    );
    const go = rows[0]?.['go'];
    if (go === false || go === 'f' || go === 'false') return null;
    return Number(rows[0]?.['removed'] ?? 0);
  }

  async claimMinutesAttempt(callId: string, expect: number, max: number) {
    // One conditional update: two presses (or a press and the sweep) at once count once, and the cap holds across processes.
    const rows = await this.exec(
      `UPDATE meeting_minutes SET attempts = attempts + 1
       WHERE call_id = :call AND deleted_at IS NULL AND writer = 'none' AND retryable AND attempts = :expect AND attempts < :max RETURNING 1`,
      [s('call', callId), n('expect', expect), n('max', max)],
    );
    return rows.length > 0;
  }

  // Open questions and who edited are not columns yet (the SQL path keeps summary, decisions and action items).
  async editMinutes(m: MinutesRecord) {
    const rows = await this.exec(
      `UPDATE meeting_minutes SET summary = :summary, decisions = :decisions::jsonb, action_items = :items::jsonb WHERE call_id = :call AND deleted_at IS NULL RETURNING 1`,
      [s('call', m.callId), s('summary', m.summary), s('decisions', JSON.stringify(m.decisions)), s('items', JSON.stringify(m.actionItems))],
    );
    return rows.length > 0;
  }

  async rewriteMinutes(m: MinutesRecord) {
    const rows = await this.exec(
      `UPDATE meeting_minutes SET call_name = :name, attendees = :attendees::jsonb, summary = :summary, decisions = :decisions::jsonb, action_items = :items::jsonb,
         topics = :topics::jsonb, line_count = :lines, truncated = :truncated, writer = :writer, retryable = :retryable, ended_at = :ended::timestamptz, through_seq = :through
       WHERE call_id = :call AND deleted_at IS NULL AND writer = 'none' RETURNING 1`,
      [s('call', m.callId), s('name', m.callName), s('attendees', JSON.stringify(m.attendees)), s('summary', m.summary), s('decisions', JSON.stringify(m.decisions)),
        s('items', JSON.stringify(m.actionItems)), s('topics', JSON.stringify(m.topics)), n('lines', m.lineCount), { name: 'truncated', value: { booleanValue: m.truncated } },
        s('writer', m.writer), { name: 'retryable', value: { booleanValue: m.retryable === true } }, s('ended', iso(m.endedAt)), nOrNull('through', m.throughSeq ?? null)],
    );
    return rows.length > 0;
  }

  async listRetryableMinutes(maxAttempts: number, limit: number) {
    const rows = await this.exec(
      `SELECT ${MINUTES_COLUMNS} FROM meeting_minutes WHERE deleted_at IS NULL
         AND ((writer = 'none' AND retryable AND attempts < :max) OR (writer <> 'none' AND addition_owed AND addition_attempts < :max))
       ORDER BY created_at ASC, call_id ASC LIMIT :limit`,
      [n('max', maxAttempts), n('limit', limit)],
    );
    return rows.map(minutesFromRow);
  }

  /** The guard every addition statement shares: live minutes with a draft, still covering exactly the lines the caller read. */
  private static readonly THROUGH = `call_id = :call AND deleted_at IS NULL AND writer <> 'none' AND through_seq IS NOT DISTINCT FROM :expect`;

  async appendMinutes(callId: string, expectThroughSeq: number | null, add: MinutesAddition) {
    // One conditional statement: the stored lists are extended in place (a work item recorded meanwhile on an earlier item stays), and
    // of two additions at once only the one that read the current `through_seq` writes.
    const rows = await this.exec(
      `UPDATE meeting_minutes SET summary = COALESCE(:summary, summary), decisions = decisions || :decisions::jsonb, action_items = action_items || :items::jsonb,
         topics = topics || :topics::jsonb, ended_at = :ended::timestamptz,
         attendees = attendees || COALESCE((SELECT jsonb_agg(to_jsonb(p.u)) FROM jsonb_array_elements_text(:attendees::jsonb) AS p(u)
                                            WHERE NOT (meeting_minutes.attendees @> to_jsonb(p.u))), '[]'::jsonb),
         line_count = :lines, through_seq = :through, truncated = truncated OR :truncated,
         additions = CASE WHEN :added THEN additions + 1 ELSE additions END,
         notified_at = CASE WHEN :added THEN NULL ELSE notified_at END,
         addition_owed = CASE WHEN :added THEN false ELSE addition_owed END,
         addition_attempts = CASE WHEN :added THEN 0 ELSE addition_attempts END
       WHERE ${SqlAssistantStore.THROUGH}
       RETURNING ${MINUTES_COLUMNS}`,
      [s('call', callId), nOrNull('expect', expectThroughSeq), sOrNull('summary', add.summary), s('decisions', JSON.stringify(add.decisions)), s('items', JSON.stringify(add.actionItems)),
        s('topics', JSON.stringify(add.topics)), s('ended', iso(add.endedAt)), s('attendees', JSON.stringify(add.attendees)), n('lines', add.lineCount), n('through', add.throughSeq),
        { name: 'truncated', value: { booleanValue: add.truncated } }, { name: 'added', value: { booleanValue: add.added } }],
    );
    return rows[0] ? minutesFromRow(rows[0]) : null;
  }

  async oweMinutesAddition(callId: string, expectThroughSeq: number | null, owed: { attempts: number; endedAt: number; attendees: string[] }) {
    const rows = await this.exec(
      `UPDATE meeting_minutes SET addition_owed = true, addition_attempts = :attempts, ended_at = :ended::timestamptz,
         attendees = attendees || COALESCE((SELECT jsonb_agg(to_jsonb(p.u)) FROM jsonb_array_elements_text(:attendees::jsonb) AS p(u)
                                            WHERE NOT (meeting_minutes.attendees @> to_jsonb(p.u))), '[]'::jsonb)
       WHERE ${SqlAssistantStore.THROUGH} RETURNING 1`,
      [s('call', callId), nOrNull('expect', expectThroughSeq), n('attempts', owed.attempts), s('ended', iso(owed.endedAt)), s('attendees', JSON.stringify(owed.attendees))],
    );
    return rows.length > 0;
  }

  async claimMinutesAddition(callId: string, expect: number, max: number) {
    const rows = await this.exec(
      `UPDATE meeting_minutes SET addition_attempts = addition_attempts + 1
       WHERE call_id = :call AND deleted_at IS NULL AND writer <> 'none' AND addition_owed AND addition_attempts = :expect AND addition_attempts < :max RETURNING 1`,
      [s('call', callId), n('expect', expect), n('max', max)],
    );
    return rows.length > 0;
  }

  async claimMinutesNotice(callId: string, at: number) {
    const rows = await this.exec(
      `UPDATE meeting_minutes SET notified_at = :at::timestamptz WHERE call_id = :call AND deleted_at IS NULL AND notified_at IS NULL RETURNING 1`,
      [s('call', callId), s('at', iso(at))],
    );
    return rows.length > 0;
  }

  async setActionItemWorkItem(callId: string, index: number, workItemId: string) {
    // One conditional update inside the jsonb list (no column needed; an older row's items simply lack the key): two presses at once
    // record one id.
    const rows = await this.exec(
      `UPDATE meeting_minutes SET action_items = jsonb_set(action_items, ARRAY[:idx::text, 'workItemId'], to_jsonb(:wid::text))
       WHERE call_id = :call AND deleted_at IS NULL AND jsonb_typeof(action_items -> :idx::int) = 'object' AND (action_items -> :idx::int ->> 'workItemId') IS NULL RETURNING 1`,
      [s('call', callId), n('idx', index), s('wid', workItemId)],
    );
    return rows.length > 0;
  }

  async sweepMinutes(cutoffMs: number, keep: readonly string[] = []) {
    const k = keptLobbies(keep);
    const rows = await this.exec(
      `WITH gone AS (DELETE FROM meeting_minutes WHERE created_at <= :cutoff::timestamptz${k.sql ? ` AND NOT ${k.sql}` : ''} RETURNING 1) SELECT count(*) AS removed FROM gone`,
      [s('cutoff', iso(cutoffMs)), ...k.params],
    );
    return Number(rows[0]?.['removed'] ?? 0);
  }

  async createProposal(p: Proposal) {
    // The tenant comes from the call's record, as for turns and actions: no record, no row.
    const rows = await this.exec(
      `INSERT INTO meeting_assistant_proposals (call_id, proposal_id, tenant, statement, outcome, args_digest, named, executor, source, evidence, state, responses, created_at, updated_at, version, asked_by)
       SELECT :call, :id, tenant, :statement, :outcome::jsonb, :digest, :named::jsonb, :executor, :source, :evidence::jsonb, :state, :responses::jsonb, :at::timestamptz, :at::timestamptz, 1, :asked
       FROM meeting_assistants WHERE call_id = :call
       ON CONFLICT (call_id, proposal_id) DO NOTHING
       RETURNING ${PROPOSAL_COLUMNS}`,
      [s('call', p.callId), s('id', p.id), s('statement', p.statement), s('outcome', JSON.stringify(p.outcome)), s('digest', p.argsDigest),
        s('named', JSON.stringify(p.named)), s('executor', p.executor), s('source', p.source), s('evidence', JSON.stringify(p.evidence)),
        s('state', p.state), s('responses', JSON.stringify(p.responses)), s('at', iso(p.createdAt)), sOrNull('asked', p.askedBy ?? null)],
    );
    if (rows[0]) return { proposal: proposalFromRow(rows[0]), created: true };
    const existing = await this.getProposal(p.callId, p.id);
    if (!existing) throw new Error('meeting assistant proposal vanished between insert and read (or the call has no assistant)');
    return { proposal: existing, created: false };
  }

  async getProposal(callId: string, id: string) {
    const rows = await this.exec(`SELECT ${PROPOSAL_COLUMNS} FROM meeting_assistant_proposals WHERE call_id = :call AND proposal_id = :id`, [s('call', callId), s('id', id)]);
    return rows[0] ? proposalFromRow(rows[0]) : null;
  }

  async listProposals(callId: string) {
    const rows = await this.exec(`SELECT ${PROPOSAL_COLUMNS} FROM meeting_assistant_proposals WHERE call_id = :call ORDER BY created_at ASC, proposal_id ASC`, [s('call', callId)]);
    return rows.map(proposalFromRow);
  }

  async saveProposal(next: Proposal, expectedVersion: number) {
    // One conditional update on the version read: of two answers written at once exactly one lands, and the other reads again.
    const rows = await this.exec(
      `UPDATE meeting_assistant_proposals SET state = :state, responses = :responses::jsonb, dismissed_by = :dismissed, executor = :executor,
         run = :run::jsonb, expires_at = :expires::timestamptz, updated_at = :at::timestamptz, version = version + 1
       WHERE call_id = :call AND proposal_id = :id AND version = :version
       RETURNING ${PROPOSAL_COLUMNS}`,
      [s('call', next.callId), s('id', next.id), s('state', next.state), s('responses', JSON.stringify(next.responses)), sOrNull('dismissed', next.dismissedBy),
        s('executor', next.executor), sOrNull('run', next.run ? JSON.stringify(next.run) : null),
        sOrNull('expires', next.expiresAt === null ? null : iso(next.expiresAt)), s('at', iso(next.updatedAt)), n('version', expectedVersion)],
    );
    return rows[0] ? proposalFromRow(rows[0]) : null;
  }

  async setProposalExpiry(callId: string, expiresAt: number) {
    const rows = await this.exec(
      `WITH set AS (UPDATE meeting_assistant_proposals SET expires_at = :expires::timestamptz, version = version + 1
                    WHERE call_id = :call AND expires_at IS NULL RETURNING 1) SELECT count(*) AS changed FROM set`,
      [s('call', callId), s('expires', iso(expiresAt))],
    );
    return Number(rows[0]?.['changed'] ?? 0);
  }

  async dueProposals(nowMs: number, limit: number) {
    const rows = await this.exec(
      `SELECT ${PROPOSAL_COLUMNS} FROM meeting_assistant_proposals
       WHERE state IN ('open', 'objected', 'consented') AND expires_at <= :now::timestamptz
       ORDER BY expires_at ASC, proposal_id ASC LIMIT :limit`,
      [s('now', iso(nowMs)), n('limit', limit)],
    );
    return rows.map(proposalFromRow);
  }
}
