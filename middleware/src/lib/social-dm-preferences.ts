// A person's own preferences for one of their direct messages (ledger S-10, audit CM-33): mute and hide.
//
//   muted     the DM raises no bell item for this person and its unread count reads 0 in their lists
//             (lib/gateway/notify-plugins.ts dmNotifyPlugin, routes/social.ts socialDirectMessages).
//   hiddenAt  when the person hid it: the DM leaves their list until a message newer than this arrives,
//             so a new message brings it back without anyone writing anything. Opening it again
//             (POST /dms) clears it.
//
// One row per (person, DM) once the person has changed something; no row reads as the defaults. Keyed
// by the person, with no tenant: the same DM shows in every tenant's bottom bar, like voice_settings
// (schema/row_level_security.sql), and the routes read and write only the caller's own rows. Two
// implementations behind one interface, chosen as lib/interviews/milo-settings.ts chooses: memory under
// the mock providers, SQL (`social_dm_preferences`, schema/social_schema.sql) otherwise.
import type { SqlParameter } from '@aws-sdk/client-rds-data';
import { config } from '../config.js';

export interface DmPreference {
  channel: string;
  muted: boolean;
  /** ISO time the person hid the DM; null while it shows. */
  hiddenAt: string | null;
  updatedAt: string | null;
}

export interface DmPreferencePatch { muted?: boolean; hiddenAt?: string | null }

export const defaultDmPreference = (channel: string): DmPreference => ({ channel, muted: false, hiddenAt: null, updatedAt: null });

/** Shown in the person's list: never hidden, or a message arrived after they hid it. */
export function dmVisible(pref: Pick<DmPreference, 'hiddenAt'> | undefined, lastMessageAt: string | null): boolean {
  if (!pref?.hiddenAt) return true;
  return !!lastMessageAt && lastMessageAt > pref.hiddenAt;
}

export interface DmPreferenceStore {
  /** Every DM the person has a preference for. */
  listForUser(userId: string): Promise<DmPreference[]>;
  /** Merge `patch` over the stored preference; returns what is now stored. */
  set(userId: string, channel: string, patch: DmPreferencePatch, at: string): Promise<DmPreference>;
}

export class MemoryDmPreferenceStore implements DmPreferenceStore {
  private readonly rows = new Map<string, Map<string, DmPreference>>();
  async listForUser(userId: string): Promise<DmPreference[]> {
    return [...(this.rows.get(userId)?.values() ?? [])].map((p) => ({ ...p }));
  }
  async set(userId: string, channel: string, patch: DmPreferencePatch, at: string): Promise<DmPreference> {
    const mine = this.rows.get(userId) ?? new Map<string, DmPreference>();
    this.rows.set(userId, mine);
    const next = { ...(mine.get(channel) ?? defaultDmPreference(channel)), ...patch, updatedAt: at };
    mine.set(channel, next);
    return { ...next };
  }
}

type SqlExec = (sql: string, params?: SqlParameter[]) => Promise<Record<string, unknown>[]>;
// The Data API hands a TIMESTAMPTZ back with no zone ("2026-12-08 10:00:00"), which JavaScript reads as local
// time; the SELECT formats each one as UTC ISO instead (D-12), like providers/pipeline-definitions.ts.
const utc = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;
const COLUMNS = `channel, muted, ${utc('hidden_at')}, ${utc('updated_at')}`;
export const LIST_DM_PREFERENCES_SQL = `SELECT ${COLUMNS} FROM social_dm_preferences WHERE user_sub = :user_sub`;
export const SET_DM_PREFERENCE_SQL = `INSERT INTO social_dm_preferences (user_sub, channel, muted, hidden_at, updated_at)
  VALUES (:user_sub, :channel, :muted, CAST(:hidden_at AS TIMESTAMPTZ), CAST(:updated_at AS TIMESTAMPTZ))
  ON CONFLICT (user_sub, channel) DO UPDATE SET muted = EXCLUDED.muted, hidden_at = EXCLUDED.hidden_at, updated_at = EXCLUDED.updated_at
  RETURNING ${COLUMNS}`;

const text = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });
/** A timestamp as UTC ISO. One with no zone is UTC (what the database stores), never the process's local time. */
export const iso = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  const t = String(v).replace(' ', 'T');
  const d = new Date(/([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(t) ? t.replace(/([+-]\d{2})$/, '$1:00') : `${t}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const fromRow = (r: Record<string, unknown>): DmPreference => ({
  channel: String(r['channel']),
  muted: r['muted'] === true || r['muted'] === 't' || r['muted'] === 'true',
  hiddenAt: iso(r['hidden_at']),
  updatedAt: iso(r['updated_at']),
});
const missingTable = (err: unknown): boolean => /relation .*social_dm_preferences.* does not exist/i.test((err as Error)?.message ?? '');

export class SqlDmPreferenceStore implements DmPreferenceStore {
  constructor(private readonly exec: SqlExec) {}
  async listForUser(userId: string): Promise<DmPreference[]> {
    try { return (await this.exec(LIST_DM_PREFERENCES_SQL, [text('user_sub', userId)])).map(fromRow); }
    catch (err) { if (missingTable(err)) return []; throw err; }
  }
  async set(userId: string, channel: string, patch: DmPreferencePatch, at: string): Promise<DmPreference> {
    const before = (await this.listForUser(userId)).find((p) => p.channel === channel) ?? defaultDmPreference(channel);
    const next = { ...before, ...patch };
    const out = await this.exec(SET_DM_PREFERENCE_SQL, [
      text('user_sub', userId), text('channel', channel), { name: 'muted', value: { booleanValue: next.muted } },
      next.hiddenAt ? text('hidden_at', next.hiddenAt) : { name: 'hidden_at', value: { isNull: true } }, text('updated_at', at),
    ]);
    if (!out[0]) throw new Error('DM preference not stored');
    return fromRow(out[0]);
  }
}

let current: DmPreferenceStore | null = null;
export function dmPreferenceStore(): DmPreferenceStore {
  return (current ??= config.mock?.aurora
    ? new MemoryDmPreferenceStore()
    : new SqlDmPreferenceStore(async (sql, params) => (await import('../providers/aurora.js')).exec(sql, params)));
}
/** Tests: replace the store; `null` makes the next read choose again. */
export function setDmPreferenceStore(next: DmPreferenceStore | null): void { current = next; }

/** The person's preferences by channel; an unreadable store reads as no preferences (a list never fails on it). */
export async function dmPreferencesFor(userId: string): Promise<Map<string, DmPreference>> {
  try { return new Map((await dmPreferenceStore().listForUser(userId)).map((p) => [p.channel, p])); }
  catch (err) {
    console.warn(`[social] DM preferences unreadable (${(err as Error).message}); listing without them`);
    return new Map();
  }
}
