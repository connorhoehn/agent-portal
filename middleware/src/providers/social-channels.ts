// The social tenant's channel directory (docs/social-tenant-design.md §4.4):
// the name, description and privacy of each `social:ch:<slug>` channel.
//
// Aurora `social_channels` (schema/social_schema.sql) live; the registered
// fixture `social.channels` (mock/social-channels.ts) under MOCK_AURORA.
// Membership and messages are chat state (lib/social-chat.ts), never here.

import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { socialChannelsFixture, type SocialChannelPrivacy, type SocialChannelRow } from '../mock/social-channels.js';
import { exec } from './aurora.js';
import { noteSearchWrite } from '../lib/search-index/writes.js';

export type { SocialChannelPrivacy, SocialChannelRow };

const str = (name: string, value: string | null) =>
  value === null ? { name, value: { isNull: true } } : { name, value: { stringValue: value } };
const COLUMNS = `slug, name, description, privacy, created_by, created_at::text AS created_at,
  archived_at::text AS archived_at, archived_by, archive_reason`;

/** The Data API returns TIMESTAMPTZ as a naive UTC string ("2026-09-29 18:00:00.123+00" or without zone). */
function utcIso(raw: unknown): string {
  const s = String(raw ?? '');
  if (!s) return new Date(0).toISOString();
  const withT = s.includes('T') ? s : s.replace(' ', 'T');
  const zoned = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(withT) ? withT.replace(/([+-]\d{2})$/, '$1:00') : `${withT}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function fromRow(row: Record<string, unknown>): SocialChannelRow {
  return {
    tenant: 'social',
    slug: String(row['slug']),
    name: String(row['name']),
    description: row['description'] == null ? null : String(row['description']),
    privacy: row['privacy'] === 'private' ? 'private' : 'public',
    createdBy: String(row['created_by']),
    createdAt: utcIso(row['created_at']),
    archivedAt: row['archived_at'] == null ? null : utcIso(row['archived_at']),
    archivedBy: row['archived_by'] == null ? null : String(row['archived_by']),
    archiveReason: row['archive_reason'] == null ? null : String(row['archive_reason']),
  };
}

/** The mock row with every column present, the shape `fromRow` gives (store parity). */
function full(row: SocialChannelRow): SocialChannelRow {
  return { ...structuredClone(row), archivedAt: row.archivedAt ?? null, archivedBy: row.archivedBy ?? null, archiveReason: row.archiveReason ?? null };
}

export async function listChannels(): Promise<SocialChannelRow[]> {
  if (config.mock.aurora) return socialChannelsFixture.rows().map(full);
  return (await exec(`SELECT ${COLUMNS} FROM social_channels WHERE tenant = 'social' ORDER BY slug`)).map(fromRow);
}

export async function getChannel(slug: string): Promise<SocialChannelRow | null> {
  if (config.mock.aurora) {
    const row = socialChannelsFixture.rows().find((r) => r.slug === slug);
    return row ? full(row) : null;
  }
  const rows = await exec(`SELECT ${COLUMNS} FROM social_channels WHERE tenant = 'social' AND slug = :slug`, [str('slug', slug)]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export class DuplicateChannelError extends Error {
  constructor(readonly slug: string) {
    super(`a channel named #${slug} already exists`);
  }
}

/** Insert; throws DuplicateChannelError when the slug is taken. */
export async function createChannel(input: { slug: string; name: string; description: string | null; privacy: SocialChannelPrivacy; createdBy: string }): Promise<SocialChannelRow> {
  if (config.mock.aurora) {
    const rows = socialChannelsFixture.rows();
    if (rows.some((r) => r.slug === input.slug)) throw new DuplicateChannelError(input.slug);
    const row: SocialChannelRow = { tenant: 'social', ...input, createdAt: clock.nowIso(), archivedAt: null, archivedBy: null, archiveReason: null };
    rows.push(row);
    await noteSearchWrite({ tenant: 'social', type: 'channel', id: row.slug });
    return full(row);
  }
  const rows = await exec(
    `INSERT INTO social_channels (tenant, slug, name, description, privacy, created_by)
     VALUES ('social', :slug, :name, :description, :privacy, :createdBy)
     ON CONFLICT (tenant, slug) DO NOTHING
     RETURNING ${COLUMNS}`,
    [str('slug', input.slug), str('name', input.name), str('description', input.description), str('privacy', input.privacy), str('createdBy', input.createdBy)],
  );
  if (!rows[0]) throw new DuplicateChannelError(input.slug);
  await noteSearchWrite({ tenant: 'social', type: 'channel', id: input.slug });
  return fromRow(rows[0]);
}

/** Rename and/or re-describe (ledger S-2, CM-7). The slug is the channel's identity and never changes. Null when there is no such channel. */
export async function updateChannel(slug: string, patch: { name?: string; description?: string | null }): Promise<SocialChannelRow | null> {
  if (config.mock.aurora) {
    const row = socialChannelsFixture.rows().find((r) => r.slug === slug);
    if (!row) return null;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.description !== undefined) row.description = patch.description;
    await noteSearchWrite({ tenant: 'social', type: 'channel', id: slug });
    return full(row);
  }
  const rows = await exec(
    `UPDATE social_channels SET
       name = CASE WHEN :setName THEN :name ELSE name END,
       description = CASE WHEN :setDescription THEN :description ELSE description END
     WHERE tenant = 'social' AND slug = :slug
     RETURNING ${COLUMNS}`,
    [str('slug', slug), { name: 'setName', value: { booleanValue: patch.name !== undefined } }, str('name', patch.name ?? null),
      { name: 'setDescription', value: { booleanValue: patch.description !== undefined } }, str('description', patch.description ?? null)],
  );
  if (!rows[0]) return null;
  await noteSearchWrite({ tenant: 'social', type: 'channel', id: slug });
  return fromRow(rows[0]);
}

/** Archive with a reason (`archive` given) or restore (`null`). Null when there is no such channel. */
export async function setChannelArchived(slug: string, archive: { by: string; reason: string } | null): Promise<SocialChannelRow | null> {
  if (config.mock.aurora) {
    const row = socialChannelsFixture.rows().find((r) => r.slug === slug);
    if (!row) return null;
    row.archivedAt = archive ? clock.nowIso() : null;
    row.archivedBy = archive?.by ?? null;
    row.archiveReason = archive?.reason ?? null;
    await noteSearchWrite({ tenant: 'social', type: 'channel', id: slug });
    return full(row);
  }
  const rows = await exec(
    archive
      ? `UPDATE social_channels SET archived_at = now(), archived_by = :by, archive_reason = :reason
         WHERE tenant = 'social' AND slug = :slug RETURNING ${COLUMNS}`
      : `UPDATE social_channels SET archived_at = NULL, archived_by = NULL, archive_reason = NULL
         WHERE tenant = 'social' AND slug = :slug RETURNING ${COLUMNS}`,
    archive ? [str('slug', slug), str('by', archive.by), str('reason', archive.reason)] : [str('slug', slug)],
  );
  if (!rows[0]) return null;
  await noteSearchWrite({ tenant: 'social', type: 'channel', id: slug });
  return fromRow(rows[0]);
}
