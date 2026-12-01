// AT-1 / AS-41: the seeded run ledger holds no run in flight. A seeded
// "running" record had no timer to finish it, so it showed as running for
// ever and every score-dimensions launch for TEAM-003 answered 409.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true } } }));

import * as provider from '../../providers/assessment.js';
import * as M from '../assessment.js';
import { fixtureRegistry } from '../core/index.js';

afterEach(() => {
  jest.clearAllTimers();
  fixtureRegistry.resetAll('default');
});

it('seeds no run as running, and every seeded finished run has finished', () => {
  const runs = M.runs();
  expect(runs.filter((r) => r.status === 'running')).toEqual([]);
  const now = Date.now();
  for (const r of runs) {
    expect(r.finished_at).not.toBeNull();
    expect(Date.parse(r.finished_at!)).toBeLessThanOrEqual(now);
  }
});

it('lets scoring start for the team the seeded run used to block', async () => {
  jest.useFakeTimers();
  try {
    const result = await provider.launchRun('score-dimensions', {}, 'TEAM-003');
    expect(result.ok).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
