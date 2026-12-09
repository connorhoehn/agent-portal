// The money plan — storage (schema/money_plan_schema.sql).
//
// Three things the budgets did not have: the period's TOTAL and the reserved
// FLOOR for the necessary bots (one row per calendar month), the log of every
// allocation change (who, from, to, and the words it came from), and people's
// REQUESTS for more money with the owner's decision and reason. Allocations
// themselves stay where they were (initiative_budgets, user_budgets); this
// module never writes them. lib/money-picture.ts reads all of it together.

import { randomUUID } from 'node:crypto';
import type { SqlParameter } from '@aws-sdk/client-rds-data';
import { exec } from './aurora.js';
import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { moneyChanges, moneyPlans, moneyRequests, type MockMoneyRequest } from '../mock/money-plan.js';

function s(name: string, value: string): SqlParameter { return { name, value: { stringValue: value } }; }
function maybe(name: string, v: string | null | undefined): SqlParameter { return v ? s(name, v) : { name, value: { isNull: true } }; }
function num(name: string, v: number | null): SqlParameter { return v == null ? { name, value: { isNull: true } } : { name, value: { doubleValue: v } }; }
function toStr(v: unknown): string { return typeof v === 'string' ? v : v == null ? '' : String(v); }
function toNumOrNull(v: unknown): number | null { if (v == null) return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
const iso = (v: unknown): string => new Date(toStr(v)).toISOString();

/** A missing money-plan table reads as "no plan yet", never a 500. */
export function missingMoneyTable(err: unknown): boolean {
  return /money_(plans|changes|requests)/.test(String((err as Error)?.message ?? '')) && /does not exist/.test(String((err as Error)?.message ?? ''));
}

export function periodKeyOf(d: Date = clock.now()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface MoneyPlan { periodKey: string; totalUsd: number | null; floorUsd: number | null; setBy: string | null; updatedAt: string | null }
export type MoneySubjectKind = 'total' | 'floor' | 'person' | 'initiative' | 'request';
export interface MoneyChange {
  id: string; periodKey: string; subjectKind: MoneySubjectKind; subjectId: string | null; subjectName: string | null;
  fromUsd: number | null; toUsd: number | null; said: string | null; actorId: string | null; at: string;
}
export type MoneyRequestStatus = 'pending' | 'approved' | 'declined' | 'withdrawn';
export type MoneyRequest = MockMoneyRequest;

export async function getPlan(periodKey: string = periodKeyOf()): Promise<MoneyPlan> {
  const empty: MoneyPlan = { periodKey, totalUsd: null, floorUsd: null, setBy: null, updatedAt: null };
  if (config.mock.aurora) return { ...empty, ...(moneyPlans.rows().find((p) => p.periodKey === periodKey) ?? {}) };
  try {
    const rows = await exec(`SELECT period_key, total_usd::float8 AS total, floor_usd::float8 AS floor, set_by, updated_at FROM money_plans WHERE period_key = :k`, [s('k', periodKey)]);
    const r = rows[0];
    return r ? { periodKey, totalUsd: toNumOrNull(r['total']), floorUsd: toNumOrNull(r['floor']), setBy: r['set_by'] == null ? null : toStr(r['set_by']), updatedAt: iso(r['updated_at']) } : empty;
  } catch (err) {
    if (missingMoneyTable(err)) return empty;
    throw err;
  }
}

/** Set the period's total or its floor (undefined leaves a field alone). */
export async function setPlan(periodKey: string, patch: { totalUsd?: number | null; floorUsd?: number | null }, setBy: string): Promise<MoneyPlan> {
  if (config.mock.aurora) {
    const rows = moneyPlans.rows();
    let row = rows.find((p) => p.periodKey === periodKey);
    if (!row) { row = { periodKey, totalUsd: null, floorUsd: null, setBy, updatedAt: clock.nowIso() }; rows.push(row); }
    if (patch.totalUsd !== undefined) row.totalUsd = patch.totalUsd;
    if (patch.floorUsd !== undefined) row.floorUsd = patch.floorUsd;
    row.setBy = setBy;
    row.updatedAt = clock.nowIso();
    return getPlan(periodKey);
  }
  await exec(
    `INSERT INTO money_plans (period_key, total_usd, floor_usd, set_by) VALUES (:k, :t, :f, :by)
     ON CONFLICT (period_key) DO UPDATE SET
       total_usd = ${patch.totalUsd !== undefined ? 'EXCLUDED.total_usd' : 'money_plans.total_usd'},
       floor_usd = ${patch.floorUsd !== undefined ? 'EXCLUDED.floor_usd' : 'money_plans.floor_usd'},
       set_by = EXCLUDED.set_by, updated_at = NOW()`,
    [s('k', periodKey), num('t', patch.totalUsd ?? null), num('f', patch.floorUsd ?? null), s('by', setBy)],
  );
  return getPlan(periodKey);
}

export async function listChanges(periodKey: string = periodKeyOf()): Promise<MoneyChange[]> {
  if (config.mock.aurora) {
    return moneyChanges.rows().filter((c) => c.periodKey === periodKey)
      .map((c) => ({ ...c, subjectKind: c.subjectKind as MoneySubjectKind }))
      .sort((a, b) => b.at.localeCompare(a.at));
  }
  try {
    const rows = await exec(
      `SELECT id, period_key, subject_kind, subject_id, subject_name, from_usd::float8 AS from_usd, to_usd::float8 AS to_usd, said, actor_id, at
         FROM money_changes WHERE period_key = :k ORDER BY at DESC LIMIT 200`, [s('k', periodKey)]);
    return rows.map((r) => ({
      id: toStr(r['id']), periodKey: toStr(r['period_key']), subjectKind: toStr(r['subject_kind']) as MoneySubjectKind,
      subjectId: r['subject_id'] == null ? null : toStr(r['subject_id']), subjectName: r['subject_name'] == null ? null : toStr(r['subject_name']),
      fromUsd: toNumOrNull(r['from_usd']), toUsd: toNumOrNull(r['to_usd']), said: r['said'] == null ? null : toStr(r['said']),
      actorId: r['actor_id'] == null ? null : toStr(r['actor_id']), at: iso(r['at']),
    }));
  } catch (err) {
    if (missingMoneyTable(err)) return [];
    throw err;
  }
}

export async function recordChange(c: Omit<MoneyChange, 'id' | 'at' | 'periodKey'> & { periodKey?: string }): Promise<void> {
  const row: MoneyChange = { ...c, id: `mc-${randomUUID().slice(0, 8)}`, periodKey: c.periodKey ?? periodKeyOf(), at: clock.nowIso() };
  if (config.mock.aurora) { moneyChanges.rows().push(row); return; }
  try {
    await exec(
      `INSERT INTO money_changes (id, period_key, subject_kind, subject_id, subject_name, from_usd, to_usd, said, actor_id)
       VALUES (:id, :k, :kind, :sid, :sname, :from, :to, :said, :actor)`,
      [s('id', row.id), s('k', row.periodKey), s('kind', row.subjectKind), maybe('sid', row.subjectId), maybe('sname', row.subjectName),
        num('from', row.fromUsd), num('to', row.toUsd), maybe('said', row.said), maybe('actor', row.actorId)],
    );
  } catch (err) {
    if (!missingMoneyTable(err)) throw err;
  }
}

function rowToRequest(r: Record<string, unknown>): MoneyRequest {
  const opt = (k: string) => (r[k] == null ? null : toStr(r[k]));
  return {
    id: toStr(r['id']), periodKey: toStr(r['period_key']), requesterId: toStr(r['requester_id']), amountUsd: Number(r['amount_usd']) || 0,
    reason: toStr(r['reason']), forLabel: opt('for_label'), forHref: opt('for_href'), status: toStr(r['status']) as MoneyRequestStatus,
    decidedBy: opt('decided_by'), decisionReason: opt('decision_reason'), decidedAt: r['decided_at'] == null ? null : iso(r['decided_at']),
    createdAt: iso(r['created_at']),
  };
}

/** This period's requests, newest first; `requesterId` narrows to one person's. */
export async function listRequests(opts: { periodKey?: string; requesterId?: string } = {}): Promise<MoneyRequest[]> {
  const k = opts.periodKey ?? periodKeyOf();
  if (config.mock.aurora) {
    return moneyRequests.rows().filter((r) => r.periodKey === k && (!opts.requesterId || r.requesterId === opts.requesterId))
      .map((r) => ({ ...r })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  try {
    const rows = await exec(
      `SELECT id, period_key, requester_id, amount_usd::float8 AS amount_usd, reason, for_label, for_href, status, decided_by, decision_reason, decided_at, created_at
         FROM money_requests WHERE period_key = :k ${opts.requesterId ? 'AND requester_id = :r' : ''} ORDER BY created_at DESC LIMIT 200`,
      [s('k', k), ...(opts.requesterId ? [s('r', opts.requesterId)] : [])]);
    return rows.map(rowToRequest);
  } catch (err) {
    if (missingMoneyTable(err)) return [];
    throw err;
  }
}

export async function getRequest(id: string): Promise<MoneyRequest | null> {
  if (config.mock.aurora) { const r = moneyRequests.rows().find((x) => x.id === id); return r ? { ...r } : null; }
  const rows = await exec(
    `SELECT id, period_key, requester_id, amount_usd::float8 AS amount_usd, reason, for_label, for_href, status, decided_by, decision_reason, decided_at, created_at
       FROM money_requests WHERE id = :id`, [s('id', id)]);
  return rows[0] ? rowToRequest(rows[0]) : null;
}

export async function createRequest(input: { requesterId: string; amountUsd: number; reason: string; forLabel: string | null; forHref: string | null }): Promise<MoneyRequest> {
  const row: MoneyRequest = {
    id: `mr-${randomUUID().slice(0, 8)}`, periodKey: periodKeyOf(), ...input, status: 'pending',
    decidedBy: null, decisionReason: null, decidedAt: null, createdAt: clock.nowIso(),
  };
  if (config.mock.aurora) { moneyRequests.rows().push(row); return { ...row }; }
  await exec(
    `INSERT INTO money_requests (id, period_key, requester_id, amount_usd, reason, for_label, for_href, status)
     VALUES (:id, :k, :r, :amt, :reason, :fl, :fh, 'pending')`,
    [s('id', row.id), s('k', row.periodKey), s('r', row.requesterId), num('amt', row.amountUsd), s('reason', row.reason), maybe('fl', row.forLabel), maybe('fh', row.forHref)],
  );
  return row;
}

/** Decide a pending request. Null when it is not pending any more (someone decided first). */
export async function decideRequest(id: string, status: 'approved' | 'declined' | 'withdrawn', by: string, reason: string | null): Promise<MoneyRequest | null> {
  if (config.mock.aurora) {
    const r = moneyRequests.rows().find((x) => x.id === id);
    if (!r || r.status !== 'pending') return null;
    Object.assign(r, { status, decidedBy: by, decisionReason: reason, decidedAt: clock.nowIso() });
    return { ...r };
  }
  const rows = await exec(
    `UPDATE money_requests SET status = :st, decided_by = :by, decision_reason = :why, decided_at = NOW()
      WHERE id = :id AND status = 'pending'
      RETURNING id, period_key, requester_id, amount_usd::float8 AS amount_usd, reason, for_label, for_href, status, decided_by, decision_reason, decided_at, created_at`,
    [s('id', id), s('st', status), s('by', by), maybe('why', reason)]);
  return rows[0] ? rowToRequest(rows[0]) : null;
}
