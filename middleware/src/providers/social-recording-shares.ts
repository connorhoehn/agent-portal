// Guest links to one Social recording (ledger S-12, audit AU-12).
//
// A person who may manage recordings and was on the call mints a link for someone outside: the link carries a
// 256-bit random token (the interview invite's, lib/interviews/invite/token.ts) in its fragment, and only the
// token's SHA-256 is stored, so a read of this table hands nobody a working link. A link is alive until it
// expires (seven days by default, never past the recording's own expiry) or someone revokes it; revoking is a
// column, never a delete, so the row is also the record of who shared, who revoked and how often it was opened.
//
// Postgres `social_recording_shares` (schema/social_schema.sql) live; the registered fixture
// `social.recording-shares` (mock/social-platform.ts) under MOCK_AURORA. This module only stores. Who may
// mint, list or revoke, and what a guest reads, are decided in routes/social.ts and routes/recording-share.ts.

import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { socialRecordingSharesFixture, type SocialRecordingShareRow } from '../mock/social-platform.js';
import { hashInviteToken, newInviteToken, sameHash, wellFormedToken } from '../lib/interviews/invite/token.js';
import { exec } from './aurora.js';
import { runAsSystem } from './db-tenant.js';

export type { SocialRecordingShareRow };

/** How long a link may live, in days. Seven unless the sharer picks another. */
export const SHARE_DAYS = [1, 7, 30] as const;
export const DEFAULT_SHARE_DAYS = 7;
/** At most this many live links per recording, so a loop cannot mint without bound. */
export const MAX_LIVE_SHARES = 20;

const str = (name: string, value: string) => ({ name, value: { stringValue: value } });
const COLUMNS = `id, recording_id, token_hash, created_by, created_at::text AS created_at, expires_at::text AS expires_at,
  revoked_at::text AS revoked_at, revoked_by, open_count, last_opened_at::text AS last_opened_at`;

function utcIso(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const s = String(raw);
  const withT = s.includes('T') ? s : s.replace(' ', 'T');
  const zoned = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(withT) ? withT.replace(/([+-]\d{2})$/, '$1:00') : `${withT}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function fromRow(row: Record<string, unknown>): SocialRecordingShareRow {
  return {
    tenant: 'social',
    id: String(row['id']),
    recordingId: String(row['recording_id']),
    tokenHash: String(row['token_hash']),
    createdBy: String(row['created_by']),
    createdAt: utcIso(row['created_at']) ?? new Date(0).toISOString(),
    expiresAt: utcIso(row['expires_at']) ?? new Date(0).toISOString(),
    revokedAt: utcIso(row['revoked_at']),
    revokedBy: row['revoked_by'] == null ? null : String(row['revoked_by']),
    openCount: Number(row['open_count'] ?? 0) || 0,
    lastOpenedAt: utcIso(row['last_opened_at']),
  };
}

/** Alive: not revoked and not past its expiry. */
export const shareLive = (row: Pick<SocialRecordingShareRow, 'revokedAt' | 'expiresAt'>, now = clock.now()): boolean =>
  !row.revokedAt && Date.parse(row.expiresAt) > now.getTime();

/** Mint one link. Returns the row and the token, which is never stored and never shown again. */
export async function createShare(input: { recordingId: string; createdBy: string; expiresAt: string }): Promise<{ row: SocialRecordingShareRow; token: string }> {
  const token = newInviteToken();
  const row: SocialRecordingShareRow = {
    tenant: 'social', id: `rshare-${randomUUID()}`, recordingId: input.recordingId, tokenHash: hashInviteToken(token),
    createdBy: input.createdBy, createdAt: clock.nowIso(), expiresAt: input.expiresAt,
    revokedAt: null, revokedBy: null, openCount: 0, lastOpenedAt: null,
  };
  if (config.mock.aurora) {
    socialRecordingSharesFixture.rows().push(row);
    return { row: structuredClone(row), token };
  }
  await exec(
    `INSERT INTO social_recording_shares (tenant, id, recording_id, token_hash, created_by, created_at, expires_at)
     VALUES ('social', :id, :recording_id, :token_hash, :created_by, CAST(:created_at AS TIMESTAMPTZ), CAST(:expires_at AS TIMESTAMPTZ))`,
    [str('id', row.id), str('recording_id', row.recordingId), str('token_hash', row.tokenHash), str('created_by', row.createdBy),
      str('created_at', row.createdAt), str('expires_at', row.expiresAt)],
  );
  return { row, token };
}

/** Every link one recording has had, newest first (live and dead: the caller filters). */
export async function sharesForRecording(recordingId: string): Promise<SocialRecordingShareRow[]> {
  if (config.mock.aurora) {
    return socialRecordingSharesFixture.rows().filter((r) => r.recordingId === recordingId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map((r) => structuredClone(r));
  }
  const rows = await exec(`SELECT ${COLUMNS} FROM social_recording_shares WHERE tenant = 'social' AND recording_id = :recording_id
    ORDER BY created_at DESC, id DESC LIMIT 200`, [str('recording_id', recordingId)]);
  return rows.map(fromRow);
}

/** Revoke one link of one recording. Null when there is no such link; an already revoked link is returned as it is. */
export async function revokeShare(recordingId: string, shareId: string, revokedBy: string): Promise<SocialRecordingShareRow | null> {
  const at = clock.nowIso();
  if (config.mock.aurora) {
    const row = socialRecordingSharesFixture.rows().find((r) => r.id === shareId && r.recordingId === recordingId);
    if (!row) return null;
    if (!row.revokedAt) { row.revokedAt = at; row.revokedBy = revokedBy; }
    return structuredClone(row);
  }
  await exec(`UPDATE social_recording_shares SET revoked_at = CAST(:at AS TIMESTAMPTZ), revoked_by = :by
    WHERE tenant = 'social' AND id = :id AND recording_id = :recording_id AND revoked_at IS NULL`,
  [str('at', at), str('by', revokedBy), str('id', shareId), str('recording_id', recordingId)]);
  const rows = await exec(`SELECT ${COLUMNS} FROM social_recording_shares WHERE tenant = 'social' AND id = :id AND recording_id = :recording_id`,
    [str('id', shareId), str('recording_id', recordingId)]);
  return rows[0] ? fromRow(rows[0]) : null;
}

/**
 * The live link a token opens, counting the open, or null for a malformed, unknown, revoked or expired token:
 * one answer for all four, so a link cannot be probed. A malformed token still hashes, so every refusal costs
 * the same work.
 */
export async function openShare(token: unknown): Promise<SocialRecordingShareRow | null> {
  const hash = hashInviteToken(typeof token === 'string' ? token : '');
  if (!wellFormedToken(token)) return null;
  const now = clock.now();
  if (config.mock.aurora) {
    const row = socialRecordingSharesFixture.rows().find((r) => sameHash(r.tokenHash, hash));
    if (!row || !shareLive(row, now)) return null;
    row.openCount += 1; row.lastOpenedAt = now.toISOString();
    return structuredClone(row);
  }
  // The token is this read's whole authority, and a guest has no tenant: run as the system, so a viewer who is
  // signed in elsewhere (whose scope lacks 'social') still opens the link (schema/row_level_security.sql).
  const rows = await runAsSystem(() => exec(`UPDATE social_recording_shares SET open_count = open_count + 1, last_opened_at = CAST(:at AS TIMESTAMPTZ)
    WHERE tenant = 'social' AND token_hash = :hash AND revoked_at IS NULL AND expires_at > CAST(:at AS TIMESTAMPTZ)
    RETURNING ${COLUMNS}`, [str('at', now.toISOString()), str('hash', hash)]));
  return rows[0] ? fromRow(rows[0]) : null;
}
