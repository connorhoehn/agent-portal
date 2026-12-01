// Ledger P-13 (audit AU-6, AU-7, WP-2): budgets and their brake read the spend
// ledger by default, and the Work budget summary reads the spend report's
// sources, so the summary, the report and the brake see the same money.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));

import { getBudget, orgSummary, ledgerOrgSummarySql } from '../budgets.js';
import { getSpendReport } from '../spend-report.js';
import { recordSpend } from '../spend-ledger.js';
import { reserveSpend } from '../../lib/spend-holds.js';
import { spendEntries } from '../../mock/spend-ledger.js';
import { spendHolds } from '../../mock/spend-holds.js';
import { initiativeBudgets, budgetGrants } from '../../mock/budgets.js';
import { userBudgets } from '../../mock/user-budgets.js';
import { freezeClock } from '../../mock/core/index.js';

const AUTH = 'p-auth-migration';
let unfreeze: () => void;
beforeAll(() => { unfreeze = freezeClock('2026-10-15T12:00:00Z'); });
afterAll(() => unfreeze());
beforeEach(() => {
  for (const f of [spendEntries, spendHolds, initiativeBudgets, budgetGrants, userBudgets]) f.reset();
  delete process.env['SPEND_LEDGER'];
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const at = '2026-10-14T09:00:00.000Z';

describe('the budget summary reads the report\'s sources', () => {
  beforeEach(async () => {
    // Work spend on an initiative, Work spend on none, and the Candidates tenant's interview spend.
    await recordSpend({ source: 'agent_invoke', sourceId: 'chat-1', boxId: null, initiativeId: AUTH, actorId: 'u-vera', model: 'nova-pro', costUsd: 0.4, occurredAt: at });
    await recordSpend({ source: 'agent_invoke', sourceId: 'chat-2', boxId: null, initiativeId: null, actorId: 'u-vera', model: 'nova-pro', costUsd: 0.25, occurredAt: at });
    await recordSpend({ source: 'interviews', sourceId: 'iv-1', boxId: null, initiativeId: null, actorId: 'u-rachel', model: 'nova-pro', costUsd: 7.5, occurredAt: at });
  });

  it('equals the spend report\'s month total for a Work reader, interviews left out', async () => {
    const summary = await orgSummary();
    const report = await getSpendReport({ groupBy: 'initiative', period: 'month', sources: 'work' });
    expect(summary.totalSpentThisPeriodUsd).toBeCloseTo(report.totals.knownUsd, 4);
    expect(summary.byTrigger.some((t) => t.trigger === 'interviews')).toBe(false);
    // The unattributed part is the report's no-initiative group, and the parts add up to the whole.
    const none = report.groups.find((g) => g.key == null)?.knownUsd ?? 0;
    expect(summary.unattributedSpentUsd).toBeCloseTo(none, 4);
    const attributed = report.groups.filter((g) => g.key != null).reduce((n, g) => n + g.knownUsd, 0);
    expect(attributed + summary.unattributedSpentUsd!).toBeCloseTo(summary.totalSpentThisPeriodUsd, 4);
  });

  it('equals the admin\'s report when the admin reads every source', async () => {
    const all = await orgSummary({ sources: 'all' });
    const work = await orgSummary();
    const report = await getSpendReport({ groupBy: 'initiative', period: 'month', sources: 'all' });
    expect(all.totalSpentThisPeriodUsd).toBeCloseTo(report.totals.knownUsd, 4);
    // The difference is exactly the interviews tenant's rows: the seeded ones and the one above.
    const bySource = await getSpendReport({ groupBy: 'source', period: 'month', sources: 'all' });
    const interviews = bySource.groups.find((g) => g.key === 'interviews')?.knownUsd ?? 0;
    expect(interviews).toBeGreaterThanOrEqual(7.5);
    expect(all.totalSpentThisPeriodUsd - work.totalSpentThisPeriodUsd).toBeCloseTo(interviews, 4);
  });

  it('filters the source in every SQL sum for Work, and in none for the admin', () => {
    const work = ledgerOrgSummarySql('work');
    // Spent, maintenance and unattributed; the allocation sum reads no ledger rows.
    expect(work.totals.match(/source NOT IN \('interviews'\)/g)).toHaveLength(3);
    expect(work.group('model')).toContain("source NOT IN ('interviews')");
    expect(work.totals).toContain('initiative_id IS NULL');
    const all = ledgerOrgSummarySql('all');
    expect(all.totals).not.toContain('NOT IN');
    expect(all.group('model')).not.toContain('NOT IN');
  });
});

describe('the brake reads the ledger by default', () => {
  it('counts an agent chat\'s booked spend and refuses past the hard cap, holding nothing', async () => {
    const before = (await getBudget(AUTH))!.spentThisPeriodUsd;
    await recordSpend({ source: 'agent_invoke', sourceId: 'chat-big', boxId: null, initiativeId: AUTH, actorId: 'u-vera', model: 'nova-pro', costUsd: 5, occurredAt: at });
    const spent = (await getBudget(AUTH))!.spentThisPeriodUsd;
    expect(spent).toBeCloseTo(before + 5, 4);

    // Allocation below what is spent: the hard cap (1.25 x) is under it too.
    initiativeBudgets.rows().find((b) => b.id === AUTH)!.allocated = spent / 2;
    const held = spendHolds.rows().length;
    const r = await reserveSpend({
      initiativeId: AUTH, actorId: 'u-vera', source: 'agent_invoke', sourceId: 'chat-next',
      forecast: { costUsdP75: 0.05 }, confirmed: { allocation: true, envelope: true, userBudget: true }, expiresInMs: 60_000,
    });
    expect(r.kind).toBe('capped');
    if (r.kind === 'capped') {
      expect(r.spentUsd).toBeCloseTo(spent, 4);
      expect(r.reason).toMatch(/No work was started/);
    }
    expect(spendHolds.rows()).toHaveLength(held);
  });

  it('the off step still sums bot runs only, so the same chat is not counted', async () => {
    process.env['SPEND_LEDGER'] = 'off';
    const before = (await getBudget(AUTH))!.spentThisPeriodUsd;
    await recordSpend({ source: 'agent_invoke', sourceId: 'chat-big', boxId: null, initiativeId: AUTH, actorId: 'u-vera', model: 'nova-pro', costUsd: 5, occurredAt: at });
    expect((await getBudget(AUTH))!.spentThisPeriodUsd).toBeCloseTo(before, 4);
  });
});
