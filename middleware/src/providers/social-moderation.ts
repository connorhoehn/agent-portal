// The Social moderation log (ledger S-2, audit CM-8, CM-25): one row per
// message a moderator removed. Postgres `social_moderation_log`
// (schema/social_schema.sql) live; the registered fixture
// `social.moderation-log` (mock/social-channels.ts) under MOCK_AURORA. The
// message's text is never kept: the chat store blanks it on removal.

import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { socialModerationLogFixture, type SocialModerationKind, type SocialModerationRow } from '../mock/social-channels.js';
import { exec } from './aurora.js';

export type { SocialModerationRow };
export type { SocialModerationKind } from '../mock/social-channels.js';

const KINDS: ReadonlySet<string> = new Set<SocialModerationKind>(['message-removed', 'team-member-removed', 'setting-changed', 'recording-shared', 'recording-share-revoked']);
const str = (name: string, value: string) => ({ name, value: { stringValue: value } });
const COLUMNS = `id, channel, message_id, author_id, moderator_id, removed_at::text AS removed_at, reason, kind, detail`;

function utcIso(raw: unknown): string {
  const s = String(raw ?? '');
  const withT = s.includes('T') ? s : s.replace(' ', 'T');
  const zoned = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(withT) ? withT.replace(/([+-]\d{2})$/, '$1:00') : `${withT}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function fromRow(row: Record<string, unknown>): SocialModerationRow {
  return {
    tenant: 'social',
    id: String(row['id']),
    channel: String(row['channel']),
    messageId: String(row['message_id']),
    authorId: String(row['author_id']),
    moderatorId: String(row['moderator_id']),
    removedAt: utcIso(row['removed_at']),
    reason: String(row['reason'] ?? ''),
    kind: KINDS.has(String(row['kind'])) ? row['kind'] as SocialModerationKind : 'message-removed',
    detail: row['detail'] == null ? null : String(row['detail']),
  };
}

export type ModerationEntry = Omit<SocialModerationRow, 'tenant' | 'id' | 'removedAt'> & { removedAt?: string };

/** Record one removal; returns the stored row. */
export async function recordModeration(entry: ModerationEntry): Promise<SocialModerationRow> {
  const row: SocialModerationRow = { tenant: 'social', id: `mod-${randomUUID()}`, ...entry, kind: entry.kind ?? 'message-removed', detail: entry.detail ?? null,
    removedAt: entry.removedAt ?? clock.nowIso() };
  if (config.mock.aurora) {
    socialModerationLogFixture.rows().push(row);
    return structuredClone(row);
  }
  const rows = await exec(
    `INSERT INTO social_moderation_log (tenant, id, channel, message_id, author_id, moderator_id, removed_at, reason, kind, detail)
     VALUES ('social', :id, :channel, :message_id, :author_id, :moderator_id, CAST(:removed_at AS TIMESTAMPTZ), :reason, :kind, :detail)
     RETURNING ${COLUMNS}`,
    [str('id', row.id), str('channel', row.channel), str('message_id', row.messageId), str('author_id', row.authorId),
      str('moderator_id', row.moderatorId), str('removed_at', row.removedAt), str('reason', row.reason),
      str('kind', row.kind ?? 'message-removed'), row.detail == null ? { name: 'detail', value: { isNull: true } } : str('detail', row.detail)],
  );
  return rows[0] ? fromRow(rows[0]) : row;
}

/** Newest first; one channel's when `channel` is given. */
export async function listModeration(opts: { channel?: string; limit?: number } = {}): Promise<SocialModerationRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
  if (config.mock.aurora) {
    return socialModerationLogFixture.rows()
      .filter((r) => !opts.channel || r.channel === opts.channel)
      .sort((a, b) => b.removedAt.localeCompare(a.removedAt) || b.id.localeCompare(a.id))
      .slice(0, limit).map((r) => structuredClone(r));
  }
  const rows = await exec(
    `SELECT ${COLUMNS} FROM social_moderation_log WHERE tenant = 'social'${opts.channel ? ' AND channel = :channel' : ''}
     ORDER BY removed_at DESC, id DESC LIMIT ${limit}`,
    opts.channel ? [str('channel', opts.channel)] : [],
  );
  return rows.map(fromRow);
}
