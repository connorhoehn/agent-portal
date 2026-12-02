// The default world's one run report belongs to Auth Migration, so its Learning tab has a run to show.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));

import { olderQueueReports, runReportsFixture, seededReports } from '../run-reports.js';
import { seededWorkItems } from '../work-items.js';
import { FROZEN_RUN, seedBriefs } from '../runbooks.seed.js';

describe('the seeded run report', () => {
  it('is the frozen-brief run on Auth Migration, marked as demo data, offering what its brief offered', () => {
    const [r] = seededReports();
    const brief = seedBriefs()[0]!;
    expect(seededReports()).toHaveLength(1);
    expect(r!.runRef).toBe(FROZEN_RUN.runRef);
    expect(r!.initiativeId).toBe('p-auth-migration');
    expect(r!.cost.basis).toBe('simulated');
    expect(r!.briefId).toBe(brief.id);
    expect(r!.runbooksOffered.map((x) => x.id)).toEqual(brief.sections.filter((s) => s.kind === 'runbook').map((s) => s.ref));
    expect(r!.runbooksOffered.length).toBeGreaterThan(0);
    expect(Date.parse(r!.endedAt)).toBeLessThanOrEqual(Date.now());
  });
});

// Ledger A-9: the default world holds more runs than the Runs page's first page (200), so "Load older runs" is always
// there to walk, and the extra runs are believable queue runs on seeded work items, never filler.
describe('the older queue runs (A-9)', () => {
  it('fill past the first page with runs on seeded work items, each summary naming its item and its assignee', () => {
    expect(runReportsFixture.rows().length).toBeGreaterThan(200);
    const items = new Map(seededWorkItems().map((w) => [w.id, w]));
    const older = olderQueueReports();
    expect(older.length).toBeGreaterThan(195);
    expect(new Set(older.map((r) => r.runRef)).size).toBe(older.length);
    for (const r of older) {
      const item = items.get(r.workItemId!);
      expect(item).toBeDefined();
      expect(r.initiativeId).toBe(item!.projectId);
      expect(r.summary).toContain(item!.title);
      expect(r.summary).toContain(item!.assigneeName!.split(' ')[0]);
      expect(r.obstacles).toEqual([]);
      expect(r.summary).not.toMatch(/CSRF/);
      expect(r.cost.basis).toBe('simulated');
    }
  });

  it('never predate their work item, and all stay a month or more back', () => {
    const items = new Map(seededWorkItems().map((w) => [w.id, w]));
    const monthAgo = Date.now() - 35 * 86_400_000 + 60_000;
    const older = olderQueueReports();
    expect(older.length).toBeGreaterThan(200);
    for (const r of older) {
      const item = items.get(r.workItemId!)!;
      expect(Date.parse(r.startedAt!)).toBeGreaterThan(Date.parse(item.createdAt));
      expect(Date.parse(r.endedAt)).toBeLessThanOrEqual(monthAgo);
      if (item.completedAt) expect(Date.parse(r.endedAt)).toBeLessThanOrEqual(Date.parse(item.completedAt));
      if (r.outcome !== 'done') expect(item.status).toBe('done');
      expect(['p-auth-migration', 'p-observability']).not.toContain(r.initiativeId);
    }
  });
});

