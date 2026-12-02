// Social's workspace settings (ledger S-2, audit CM-9). The first one: who may
// create a channel. `moderators` (the default) lets everyone who holds
// ManageChannels create one; `admins` keeps channel creation to Social admins
// (ManageSocialConfig), for a workspace that wants a curated channel list.
// Postgres `social_settings` (schema/social_schema.sql) live; the registered
// fixture `social.settings` (mock/social-channels.ts) under MOCK_AURORA. A key
// that was never written reads as its default.

import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { socialSettingsFixture } from '../mock/social-channels.js';
import { exec } from './aurora.js';

export type ChannelCreation = 'moderators' | 'admins';
export interface SocialSettings { channelCreation: ChannelCreation; updatedBy: string | null; updatedAt: string | null }

export const CHANNEL_CREATION_VALUES: readonly ChannelCreation[] = ['moderators', 'admins'];
const KEY = 'channel-creation';
const str = (name: string, value: string) => ({ name, value: { stringValue: value } });
const asCreation = (raw: unknown): ChannelCreation => (raw === 'admins' ? 'admins' : 'moderators');

export async function readSocialSettings(): Promise<SocialSettings> {
  if (config.mock.aurora) {
    const row = socialSettingsFixture.rows().find((r) => r.key === KEY);
    return { channelCreation: asCreation(row?.value), updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt ?? null };
  }
  const rows = await exec(`SELECT value, updated_by, updated_at::text AS updated_at FROM social_settings WHERE tenant = 'social' AND key = :key`, [str('key', KEY)]);
  const row = rows[0];
  return { channelCreation: asCreation(row?.['value']), updatedBy: row ? String(row['updated_by']) : null, updatedAt: row ? String(row['updated_at']) : null };
}

/** Store who may create channels; returns the settings as they now read. */
export async function writeChannelCreation(value: ChannelCreation, by: string): Promise<SocialSettings> {
  const at = clock.nowIso();
  if (config.mock.aurora) {
    const rows = socialSettingsFixture.rows();
    const existing = rows.find((r) => r.key === KEY);
    if (existing) Object.assign(existing, { value, updatedBy: by, updatedAt: at });
    else rows.push({ tenant: 'social', key: KEY, value, updatedBy: by, updatedAt: at });
    return readSocialSettings();
  }
  await exec(
    `INSERT INTO social_settings (tenant, key, value, updated_by, updated_at) VALUES ('social', :key, :value, :by, CAST(:at AS TIMESTAMPTZ))
     ON CONFLICT (tenant, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    [str('key', KEY), str('value', value), str('by', by), str('at', at)],
  );
  return readSocialSettings();
}
