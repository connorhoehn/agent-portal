// Ledger W-11, audit WB-53: the HITL alarm fired by itself ten minutes after the mock started, because the
// seeded pending approval's age was fixed at process start. Its age is anchored to the clock now.
import { freezeClock, unfreezeClock } from '../core/index.js';
import { mockOncallHitlAlarmProbe } from '../observability-queries.js';

afterEach(() => unfreezeClock());

test('the seeded pending approval stays under the 10-minute warning however long the mock runs', () => {
  freezeClock('2026-12-01T09:00:00.000Z');
  const first = mockOncallHitlAlarmProbe()[0]!;
  expect(first['pending']).toBe(1);
  freezeClock('2026-12-01T09:45:00.000Z');
  const later = mockOncallHitlAlarmProbe()[0]!;
  expect(Number(later['oldest_age_s'])).toBeLessThan(600);
});
