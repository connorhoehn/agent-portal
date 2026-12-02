// Ledger W-10 (audit WB-36): on the mock a runbook can be seen to change what a run does. The simulated
// run says, of every runbook its brief gave it, whether it followed it, found it did not apply, or departed
// from it with a reason, and a runbook it followed shows in what the run did.
import { simulatedRunFixture } from '../run-report-fixtures.js';

const offered = (id: string, title: string, reason: string) => ({ id, title, reason });

describe('the simulated run reports against the runbooks it was given', () => {
  it('follows a runbook given for its labels and its words, and the summary and checks say so', () => {
    const fx = simulatedRunFixture(
      { title: 'Error-budget dashboard per team', labels: ['slo'] },
      [offered('rb-slo-dashboards', 'SLO dashboards', 'labels slo; shares dashboard, budget; org-wide')],
    );
    expect(fx.runbooks).toEqual([expect.objectContaining({ id: 'rb-slo-dashboards', followed: 'yes' })]);
    expect(fx.summary).toContain('SLO dashboards');
    expect(fx.verification.some((v) => /SLO dashboards/.test(v.command))).toBe(true);
  });

  it('a pinned runbook is followed; one matched on a label alone is not applicable, with a reason', () => {
    const fx = simulatedRunFixture(
      { title: 'Remove the shim health probe', labels: ['decom'] },
      [offered('rb-pinned', 'Pinned procedure', 'pinned on the work item'), offered('rb-tenant-cutover', 'Tenant cutover', 'labels decom; on this initiative')],
    );
    expect(fx.runbooks).toEqual([
      expect.objectContaining({ id: 'rb-pinned', followed: 'yes' }),
      expect.objectContaining({ id: 'rb-tenant-cutover', followed: 'no', note: expect.stringMatching(/^Not applicable/) }),
    ]);
  });

  it('a run that hit something no runbook covers finds the runbooks it was given did not apply', () => {
    const fx = simulatedRunFixture({ title: 'Logout leaves the legacy shim cookie alive', labels: ['session'] }, [offered('rb-a', 'A', 'labels session; shares cookie, logout')]);
    expect(fx.key).toBe('teaches');
    expect(fx.runbooks).toEqual([expect.objectContaining({ id: 'rb-a', followed: 'no', note: expect.stringMatching(/^Not applicable/) })]);
    expect(fx.skillsLoaded).toEqual([]);
  });

  it('every fixture says something of every runbook it was given (none is left unsaid)', () => {
    const given = [offered('rb-a', 'A', 'labels session; shares cookie, logout'), offered('rb-b', 'B', 'shares cookie, domain')];
    for (const item of [
      { title: 'Logout leaves the legacy shim cookie alive', labels: ['session'] },
      { title: 'Cold-start p99 breaches SLA after scale-to-zero', labels: ['latency'], projectId: 'p-inference-platform' },
    ]) {
      const fx = simulatedRunFixture(item, given);
      expect(fx.runbooks.map((r) => r.id).sort()).toEqual(['rb-a', 'rb-b']);
    }
  });

  it('the cold-start obstacle makes the run depart from a runbook it would have followed, at a step, with a reason', () => {
    const fx = simulatedRunFixture(
      { title: 'Cold-start p99 breaches SLA after scale-to-zero', labels: ['latency'], projectId: 'p-inference-platform' },
      [offered('rb-cold-start', 'Cold-start checks', 'labels latency; shares cold, start')],
    );
    expect(fx.runbooks).toEqual([expect.objectContaining({ id: 'rb-cold-start', followed: 'partly', wrongStep: expect.any(Number), note: expect.stringMatching(/GPU/) })]);
  });

  it('still accepts bare ids (an older brief without titles or reasons): not applicable', () => {
    const fx = simulatedRunFixture({ title: 'Error-budget dashboard per team', labels: ['slo'] }, ['rb-x']);
    expect(fx.runbooks).toEqual([expect.objectContaining({ id: 'rb-x', followed: 'no' })]);
  });
});
