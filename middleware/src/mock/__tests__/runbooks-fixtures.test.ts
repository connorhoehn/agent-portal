// The five runbook fixtures: registered, scenario-aware, and undone by reset.
import { fixtureRegistry, declaredScenariosFor } from '../core/index.js';
import {
  fixtureRunbookSources, runbookApplicationsFixture, runbookProposalsFixture, runbookVersionsFixture, runbooksFixture, sessionBriefsFixture,
} from '../runbooks.js';
import { RowsRunbookStore } from '../../lib/runbooks/store-rows.js';
import { versionOf } from '../../lib/runbooks/version.js';
import { tenantCutoverV2 } from '../../lib/runbooks/__tests__/fixtures/good.js';

const KEYS = ['runbooks', 'runbook-versions', 'runbook-proposals', 'runbook-applications', 'session-briefs'];
const fixtures = [runbooksFixture, runbookVersionsFixture, runbookProposalsFixture, runbookApplicationsFixture, sessionBriefsFixture];

afterEach(() => fixtureRegistry.resetAll('default'));

describe('runbook fixtures', () => {
  it('registers all five and declares empty, large and the demo world', () => {
    for (const k of KEYS) expect(fixtureRegistry.get(k)).toBeDefined();
    for (const f of fixtures) expect([...declaredScenariosFor(f)].sort()).toEqual(['default', 'empty', 'large', 'runbooks-demo', 'runbooks-tools-demo']);
  });

  it('default is populated and self-consistent: every version belongs to a runbook, current_version exists', () => {
    const runbooks = runbooksFixture.rows();
    expect(runbooks.length).toBeGreaterThan(0);
    for (const r of runbooks) expect(runbookVersionsFixture.rows().some((v) => v.runbook_id === r.id && v.version === r.current_version)).toBe(true);
    for (const v of runbookVersionsFixture.rows()) expect(runbooks.some((r) => r.id === v.runbook_id)).toBe(true);
    // The seeded proposals: a failed run's edit to the cutover runbook (mock/runbooks.seed.ts) and a run's edit
    // that changes a tool's files (mock/runbook-bundles.ts).
    expect(fixtureRegistry.get('runbook-proposals')!.rows().map((p) => (p as { id: string }).id).sort())
      .toEqual(['prop-saml-idp-initiated', 'prop-tenant-cutover-callback']);
  });

  it('default carries one frozen brief on a done Auth Migration job, and the runbook application that names it', () => {
    const briefs = sessionBriefsFixture.rows();
    expect(briefs.map((b) => b.run_ref)).toEqual(['job-auth-maint-1']);
    const [brief] = briefs;
    expect(brief!.initiative_id).toBe('p-auth-migration');
    // The brief records the org's skill library its box synced, the CSRF-gate skill in it.
    expect(brief!.skill_library?.skills.some((k) => k.name === 'rb-auth-pr-csrf-gate')).toBe(true);
    // The brief carries the runbook the run then followed — chosen by the real selector for the bot's
    // mission in the auth-service repo — not "No runbook matched this work." beside an application
    // that says it was followed (the gap lane D left).
    const given = brief!.sections.filter((s) => s.kind === 'runbook');
    expect(given.map((s) => s.ref)).toEqual(['rb-auth-pr-csrf-gate', 'rb-tenant-cutover']);
    expect(given[0]!.reason).toMatch(/repo orgiq-auth-service/);
    expect(brief!.markdown).not.toContain('No runbook matched this work.');
    expect(brief!.markdown).toContain('Get an auth-service pull request through the CSRF check');
    // And the run's application rows agree with the brief: the first followed, the second not used.
    const applied = runbookApplicationsFixture.rows().filter((a) => a.run_ref === 'job-auth-maint-1');
    expect(applied.map((a) => [a.runbook_id, a.outcome, a.brief_id]).sort()).toEqual([
      ['rb-auth-pr-csrf-gate', 'followed', brief!.id],
      ['rb-tenant-cutover', 'not_used', brief!.id],
    ]);
    const app = runbookApplicationsFixture.rows().find((a) => a.run_ref === 'job-auth-maint-1');
    expect(app?.brief_id).toBe(brief!.id);
    expect(Date.parse(app!.at)).toBeGreaterThan(Date.parse(brief!.assembled_at));
    expect(Date.parse(app!.at)).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('empty is empty and large is large, for every fixture', () => {
    for (const f of fixtures) {
      expect(f.rows('empty')).toEqual([]);
      expect(f.rows('large').length).toBeGreaterThan(f.rows('default').length);
    }
    expect(runbooksFixture.rows('large').length).toBeGreaterThan(100);
  });

  it('reset undoes every write made through the store', async () => {
    const store = new RowsRunbookStore(fixtureRunbookSources);
    const before = runbooksFixture.rows().map((r) => r.id);
    const rb = (await store.getRunbook('rb-sso-new-origin'))!;
    await store.putVersion(versionOf({ runbook_id: rb.id, version: 2, doc: tenantCutoverV2, author: { kind: 'person', id: 'p-001' } }), rb.current_version, '2026-10-14T00:00:00.000Z');
    await store.decideProposal({ proposal_id: 'prop-tenant-cutover-callback', decision: 'rejected', decided_by: 'p-001', at: '2026-10-14T00:00:00.000Z' });
    expect((await store.getRunbook(rb.id))!.current_version).toBe(2);
    expect((await store.getProposal('prop-tenant-cutover-callback'))!.status).toBe('rejected');

    fixtureRegistry.resetAll();
    expect((await store.getRunbook(rb.id))!.current_version).toBe(1);
    expect((await store.getProposal('prop-tenant-cutover-callback'))!.status).toBe('open');
    expect(runbooksFixture.rows().map((r) => r.id)).toEqual(before);
  });

  it('the store follows the live scenario', async () => {
    const store = new RowsRunbookStore(fixtureRunbookSources);
    fixtureRegistry.resetAll('empty');
    expect((await store.listRunbooks()).items).toEqual([]);
    fixtureRegistry.resetAll('large');
    expect((await store.listRunbooks({ limit: 10 })).next).not.toBeNull();
  });
});
