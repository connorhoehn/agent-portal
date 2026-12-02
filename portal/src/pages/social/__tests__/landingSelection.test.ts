// S-9 (audit SW-27): a list page opens its most recent item, not a "Pick a…" placeholder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landingChannel, landingDm, landingTeamChannel, landingRecording } from '../landingSelection.ts';

const ch = (slug: string, joined: boolean, lastMessageAt: string | null) => ({ slug, joined, lastMessageAt });

test('channels open the joined channel with the latest message', () => {
  assert.equal(landingChannel([ch('a', true, '2026-11-01'), ch('b', true, '2026-11-20'), ch('c', false, '2026-11-30')]), 'b');
});

test('channels with no messages open the first joined channel, then the first channel', () => {
  assert.equal(landingChannel([ch('a', false, null), ch('b', true, null)]), 'b');
  assert.equal(landingChannel([ch('a', false, null)]), 'a');
  assert.equal(landingChannel([]), null);
});

test('direct messages open the latest conversation, else the first', () => {
  assert.equal(landingDm([{ channel: 'x', lastMessageAt: null }, { channel: 'y', lastMessageAt: '2026-11-02' }]), 'y');
  assert.equal(landingDm([{ channel: 'x', lastMessageAt: null }]), 'x');
  assert.equal(landingDm([]), null);
});

test('teams open a favourite team\'s first channel, else the first team with a channel', () => {
  const t = (slug: string, favorite: boolean, channels: string[]) => ({ slug, favorite, channels: channels.map((c) => ({ slug: c })) });
  assert.equal(landingTeamChannel([t('ops', false, []), t('eng', false, ['general'])]), 'social:team:eng:general');
  assert.equal(landingTeamChannel([t('eng', false, ['general']), t('fun', true, ['fun-chat'])]), 'social:team:fun:chat');
  assert.equal(landingTeamChannel([t('ops', false, [])]), null);
});

test('recordings open the newest recording', () => {
  assert.equal(landingRecording([{ recordingId: 'r1', startedAt: '2026-11-01' }, { recordingId: 'r2', startedAt: '2026-11-03' }]), 'r2');
  assert.equal(landingRecording([]), null);
});

test('the chat workspace and the recordings pane open their landing item', async () => {
  const { readFileSync } = await import('node:fs');
  const ws = readFileSync(new URL('../SocialChatWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(ws, /landingChannel\(channels\)/);
  assert.match(ws, /landingDm\(conversations\)/);
  assert.match(ws, /landingTeamChannel\(teams\)/);
  const rec = readFileSync(new URL('../RecordingsPane.tsx', import.meta.url), 'utf8');
  assert.match(rec, /landingRecording\(recs\)/);
});
