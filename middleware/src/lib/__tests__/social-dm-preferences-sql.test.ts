// S-10 (audit D-12): DM preference timestamps on the SQL path are UTC whatever
// zone the process runs in. The Data API returns a TIMESTAMPTZ with no zone,
// which JavaScript would read as local time; the SELECT now formats UTC ISO
// and the parser treats a zoneless value as UTC.
process.env.TZ = 'America/New_York';

jest.mock('../../config.js', () => ({ config: { mock: { aurora: false }, region: 'us-east-1' } }));

import { iso, LIST_DM_PREFERENCES_SQL, SET_DM_PREFERENCE_SQL, SqlDmPreferenceStore } from '../social-dm-preferences.js';

describe('DM preference timestamps on SQL', () => {
  it('the process really is off UTC here, so a local-time parse would show', () => {
    expect(new Date('2026-12-08T10:00:00').toISOString()).not.toBe('2026-12-08T10:00:00.000Z');
  });

  it('a zoneless database timestamp is read as UTC; a zoned one keeps its zone', () => {
    expect(iso('2026-12-08 10:00:00')).toBe('2026-12-08T10:00:00.000Z');
    expect(iso('2026-12-08 10:00:00.123')).toBe('2026-12-08T10:00:00.123Z');
    expect(iso('2026-12-08T10:00:00.000Z')).toBe('2026-12-08T10:00:00.000Z');
    expect(iso('2026-12-08 10:00:00+02')).toBe('2026-12-08T08:00:00.000Z');
    expect(iso(null)).toBeNull();
    expect(iso('not a time')).toBeNull();
  });

  it('every statement returns both timestamps formatted as UTC ISO', () => {
    for (const sql of [LIST_DM_PREFERENCES_SQL, SET_DM_PREFERENCE_SQL]) {
      for (const col of ['hidden_at', 'updated_at']) {
        expect(sql).toContain(`to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`);
      }
    }
    expect(SET_DM_PREFERENCE_SQL).toMatch(/INSERT INTO social_dm_preferences \(user_sub, channel, muted, hidden_at, updated_at\)/);
  });

  it('a hide set at 10:00 UTC reads back as 10:00 UTC on a New York host', async () => {
    const exec = jest.fn(async (sql: string) => (sql.startsWith('SELECT') ? [] : [
      { channel: 'dm:a:b', muted: false, hidden_at: '2026-12-08 10:00:00', updated_at: '2026-12-08 10:00:00' },
    ]));
    const store = new SqlDmPreferenceStore(exec);
    const out = await store.set('u-1', 'dm:a:b', { hiddenAt: '2026-12-08T10:00:00.000Z' }, '2026-12-08T10:00:00.000Z');
    expect(out).toEqual({ channel: 'dm:a:b', muted: false, hiddenAt: '2026-12-08T10:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z' });
  });
});
