// W-8 (WB-33): a bot is found by name in Work's search and opens its page; a deleted bot is not
// found. A result answers to the bots list's gate: a read role, or ManageBots.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true } } }));
jest.mock('../../authz.js', () => ({
  isAllowed: jest.fn(async (p: { role: string }, action: string) => {
    if (action === 'Search' || action === 'ViewOrgChart') return true;
    if (action === 'ManageBots') return p.role === 'sme';
    return false;
  }),
}));
jest.mock('../../../providers/recording-search.js', () => ({ listRecordingSearchRecords: jest.fn(async () => ({ records: [], partial: [] })), resolveRecordingSearchRecord: jest.fn(), recordingsAreASource: jest.fn(() => false) }));
import { searchRecords } from '../../../providers/search.js';
import { fixtureRegistry } from '../../../mock/core/index.js';
import { __resetSearchIndex } from '../registry.js';
import { MOCK_BOTS } from '../../../mock/bots.js';
import { deleteBot } from '../../../providers/bots.js';

const as = (role: string) => ({ sub: `u-${role}`, tenant: 'orgiq', role });
const bots = async (role: string, q: string) =>
  (await searchRecords(as(role), { q })).results.filter((r) => (r.type as string) === 'bot');

beforeEach(() => { fixtureRegistry.resetAll(); __resetSearchIndex(); for (const b of MOCK_BOTS) b.deletedAt = null; });

test('a bot is found by its name and opens its page, for the roles that can list bots', async () => {
  const bot = MOCK_BOTS.find((b) => b.name === 'finops-daily-sweep') ?? MOCK_BOTS[0]!;
  for (const role of ['org-leader', 'hr-admin', 'program-owner', 'sme', 'admin']) {
    const rows = await bots(role, bot.name);
    expect(rows.map((r) => r.id)).toContain(bot.id);
    expect(rows.find((r) => r.id === bot.id)!.href).toBe(`/admin/bots/${bot.id}`);
  }
  expect(await bots('member', bot.name)).toEqual([]);
});

test('a deleted bot is not found, on the next query without a rebuild', async () => {
  const bot = MOCK_BOTS.find((b) => b.name === 'finops-daily-sweep') ?? MOCK_BOTS[0]!;
  expect((await bots('org-leader', bot.name)).map((r) => r.id)).toContain(bot.id);
  // A bot with a run in flight is refused; this one is chosen with none, or the delete is skipped.
  expect(await deleteBot(bot.id)).toBe('deleted');
  expect((await bots('org-leader', bot.name)).map((r) => r.id)).not.toContain(bot.id);
});
