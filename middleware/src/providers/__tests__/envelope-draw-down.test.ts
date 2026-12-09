// AU-2 M3: drawing booked spend down from a Milo call's envelope. One table of cases, run against the mock store; the same cases
// drive the SQL branch through a recording transaction that checks the one number it computes in JS (how much to take, in hold
// units). The SQL statements themselves were NOT run against Postgres here.
const mockConfig = { region: 'us-east-1', mock: { aurora: true } };
jest.mock('../../config.js', () => ({ config: mockConfig }));
jest.mock('../aurora.js', () => ({ exec: jest.fn(), withTransaction: jest.fn() }));

import { exec, withTransaction } from '../aurora.js';
import { spendHolds } from '../../mock/spend-holds.js';
import { _resetEnvelopeCarry, drawDownEnvelope, mockHolds, releaseEnvelope, type SpendHold } from '../spend-holds.js';

const BASE = 'ma:call-1';
const PREFIXES = [`${BASE}:x`, `${BASE}:join`];

function seed(holds: Array<{ sid: string; usd: number; at: string; status?: SpendHold['status'] }>): void {
  for (const [i, h] of holds.entries()) {
    spendHolds.rows().push({
      id: `h${i}`, initiativeId: 'p-1', grantId: null, actorId: 'u-1', source: 'meeting_assistant', sourceId: h.sid,
      amountUsd: h.usd, basis: 'p75', essential: false, status: h.status ?? 'held', expiresAt: '2999-01-01T00:00:00.000Z',
      createdBy: 'u-1', createdAt: h.at, closedAt: null,
    });
  }
}
const amounts = (): number[] => mockHolds().map((h) => h.amountUsd);
const draw = (usd: number) => drawDownEnvelope('meeting_assistant', BASE, PREFIXES, usd);

beforeEach(() => { mockConfig.mock.aurora = true; spendHolds.reset(); _resetEnvelopeCarry(); });

const INVITE = { sid: BASE, at: '2026-12-08T10:00:00.000Z' };
const JOIN = { sid: `${BASE}:join1`, at: '2026-12-08T10:01:00.000Z' };
const EXT = { sid: `${BASE}:x1`, at: '2026-12-08T10:02:00.000Z' };

interface Case { name: string; holds: Array<{ sid: string; usd: number; at: string; status?: SpendHold['status'] }>; rows: number[]; after: number[]; beyond: number[] }
const CASES: Case[] = [
  { name: 'inside one hold', holds: [{ ...INVITE, usd: 1 }], rows: [0.0255], after: [0.9745], beyond: [0] },
  { name: 'exactly empties a hold', holds: [{ ...INVITE, usd: 0.017 }], rows: [0.017], after: [0], beyond: [0] },
  { name: 'carries to the next hold, oldest first', holds: [{ ...INVITE, usd: 0.01 }, { ...JOIN, usd: 0.5 }], rows: [0.017], after: [0, 0.493], beyond: [0] },
  { name: 'carries across three holds', holds: [{ ...INVITE, usd: 0.005 }, { ...JOIN, usd: 0.005 }, { ...EXT, usd: 1 }], rows: [0.017], after: [0, 0, 0.993], beyond: [0] },
  { name: 'beyond the whole envelope: floored at zero, rest returned', holds: [{ ...INVITE, usd: 0.01 }, { ...JOIN, usd: 0.01 }], rows: [0.05], after: [0, 0], beyond: [0.03] },
  { name: 'an empty envelope returns the whole row', holds: [], rows: [0.017], after: [], beyond: [0.017] },
  { name: 'released and other calls\' holds are untouched', holds: [{ ...INVITE, usd: 0.5, status: 'released' }, { sid: 'ma:call-2', usd: 0.5, at: INVITE.at }, { ...JOIN, usd: 0.02 }], rows: [0.017], after: [0.5, 0.5, 0.003], beyond: [0] },
  { name: 'sub-unit rows carry instead of drifting', holds: [{ ...INVITE, usd: 1 }], rows: [0.00004, 0.00004, 0.00004], after: [0.9999], beyond: [0, 0, 0] },
];

describe('drawDownEnvelope, mock store', () => {
  it.each(CASES)('$name', async (c) => {
    seed(c.holds);
    for (const [i, row] of c.rows.entries()) {
      const out = await draw(row);
      expect(out.beyondUsd).toBeCloseTo(c.beyond[i]!, 6);
      expect(out.coveredUsd).toBeCloseTo(row - c.beyond[i]!, 6);
      if (i === c.rows.length - 1) expect(amounts()).toEqual(c.after);
    }
    expect(Math.min(...amounts(), 0)).toBe(0);
  });

  it('three rows at once on $0.02: the hold reaches zero, never below, and the rest is beyond', async () => {
    seed([{ ...INVITE, usd: 0.02 }]);
    const outs = await Promise.all([draw(0.017), draw(0.017), draw(0.017)]);
    expect(amounts()).toEqual([0]);
    expect(outs.reduce((a, o) => a + o.coveredUsd, 0)).toBeCloseTo(0.02, 6);
    expect(outs.reduce((a, o) => a + o.beyondUsd, 0)).toBeCloseTo(0.031, 6);
  });

  it('three rows at once across two holds carry into the second', async () => {
    seed([{ ...INVITE, usd: 0.02 }, { ...JOIN, usd: 1 }]);
    const outs = await Promise.all([draw(0.017), draw(0.017), draw(0.017)]);
    expect(amounts()).toEqual([0, 0.969]);
    expect(outs.every((o) => o.beyondUsd === 0)).toBe(true);
  });

  it('200 six-decimal rows inside a $3.66 envelope: held + spent stays the reservation, never under it and under one hold unit over', async () => {
    seed([{ ...INVITE, usd: 3.66 }]);
    let spent = 0;
    for (let i = 0; i < 200; i += 1) { const row = 0.000851 + (i % 7) * 0.000013; spent += row; await draw(row); }
    const held = amounts()[0]!;
    // Truncated draws leave the carry held (the strict side): never less than reservation - spent, never a whole unit more.
    expect(held - (3.66 - spent)).toBeGreaterThanOrEqual(-1e-9);
    expect(held - (3.66 - spent)).toBeLessThan(0.0001);
  });
});

describe('drawDownEnvelope, SQL branch (recorded, not run against Postgres)', () => {
  it.each(CASES)('$name: takes the same hold units under the envelope lock', async (c) => {
    mockConfig.mock.aurora = false;
    const open = c.holds.filter((h) => h.status !== 'released' && h.sid !== 'ma:call-2');
    let left = open.reduce((a, h) => a + h.usd, 0);
    const calls: string[] = [];
    (withTransaction as jest.Mock).mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(async (sql: string, params: Array<{ name: string; value: { doubleValue?: number } }>) => {
      calls.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
      if (sql.includes('pg_advisory_xact_lock')) return [];
      if (sql.includes('SUM(amount_usd), 0)')) return [{ left_usd: left }];
      const take = params.find((p) => p.name === 'take')!.value.doubleValue!;
      left = Math.round((left - take) * 10_000) / 10_000;
      return [];
    }));
    for (const [i, row] of c.rows.entries()) {
      const out = await draw(row);
      expect(out.beyondUsd).toBeCloseTo(c.beyond[i]!, 6);
    }
    expect(left).toBeCloseTo(c.after.filter((_, i) => c.holds[i]!.status !== 'released' && c.holds[i]!.sid !== 'ma:call-2').reduce((a, b) => a + b, 0), 6);
    expect(calls[0]).toBe('SELECT pg_advisory_xact_lock(hashtext(:k))');
  });
});

describe('releaseEnvelope (review 2: a join or extension hold is never left held)', () => {
  it('releases the invite, extension and late-joiner holds by the call\'s ids; a turn hold and another call\'s are left', async () => {
    seed([{ ...INVITE, usd: 1 }, { ...JOIN, usd: 1 }, { ...EXT, usd: 1 }, { sid: `${BASE}:turn:k1`, usd: 0.01, at: EXT.at }, { sid: 'ma:call-2', usd: 1, at: INVITE.at }]);
    expect(await releaseEnvelope('meeting_assistant', BASE, PREFIXES)).toBe(3);
    expect(mockHolds().map((h) => h.status)).toEqual(['released', 'released', 'released', 'held', 'held']);
  });

  it('a store that cannot be written throws, so the settlement gives its claim back and retries', async () => {
    mockConfig.mock.aurora = false;
    (exec as jest.Mock).mockRejectedValueOnce(new Error('connection reset'));
    await expect(releaseEnvelope('meeting_assistant', BASE, PREFIXES)).rejects.toThrow(/could not release the holds of ma:call-1: connection reset/);
  });
});
