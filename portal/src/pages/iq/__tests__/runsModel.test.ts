import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  botRunSummary, canRetryRun, retryOffered, changeHref, costWords, didNotReport, facadeIdOf, isSimulated, learnedDot, reportsByRunRef, reportsQuery, runRefOf, runsListHref, shownOutcome, stepDetail, stepWords, whoRan, exampleFigure, runBotLabel,
} from '../runsModel.ts';

const usd = (n: number) => `$${n.toFixed(2)}`;

describe('runsModel', () => {
  it('names a run by its ref whichever id the link carries', () => {
    assert.equal(runRefOf('job:job-1'), 'job-1');
    assert.equal(runRefOf('job-1'), 'job-1');
    assert.equal(runRefOf('bot-run:abc'), null);
    // A bare ref goes to the façade as it is (it finds a queue job or a governed run by it, ledger W-2).
    assert.equal(facadeIdOf('job-1'), 'job-1');
    assert.equal(facadeIdOf('6fd6ae06-1'), '6fd6ae06-1');
    assert.equal(facadeIdOf('job:job-1'), 'job:job-1');
    assert.equal(facadeIdOf('bot-run:abc'), 'bot-run:abc');
  });

  it('shows a needs-review run by its change\'s current state once the change is decided (W-2, WB-8)', () => {
    assert.deepEqual(shownOutcome('needs-review', 'approved'), { label: 'Approved', tone: 'success' });
    assert.deepEqual(shownOutcome('needs-review', 'delivered'), { label: 'Delivered', tone: 'success' });
    assert.deepEqual(shownOutcome('needs-review', 'rejected'), { label: 'Rejected', tone: 'danger' });
    assert.deepEqual(shownOutcome('needs-review', 'needs_approval'), { label: 'Needs review', tone: 'warning' });
    assert.deepEqual(shownOutcome('needs-review', null), { label: 'Needs review', tone: 'warning' });
    // A run's own end is never overwritten by its change.
    assert.deepEqual(shownOutcome('failed', 'approved'), { label: 'Failed', tone: 'danger' });
    assert.equal(changeHref('cr 1'), '/admin/changes/cr%201');
  });

  it('says who ran it', () => {
    assert.equal(whoRan('local', 'Some bot'), 'Your machine');
    assert.equal(whoRan('fleet', 'Auth dep watch'), 'Auth dep watch');
    assert.equal(whoRan('fleet', null), 'Queue');
    assert.equal(whoRan('governed', undefined), 'Bot');
    assert.equal(whoRan('microvm', null), 'MicroVM');
  });

  it('prints cost as money only when it was billed', () => {
    assert.equal(costWords({ billedUsd: 0.09, reportedUsd: null, basis: 'billed' }, usd), '$0.09');
    assert.equal(costWords({ billedUsd: 0, reportedUsd: 0.04, basis: 'reported' }, usd), '$0.04 reported, not billed');
    assert.equal(costWords({ billedUsd: 0, reportedUsd: null, basis: 'reported' }, usd), 'Reported, not billed');
    assert.equal(costWords({ billedUsd: 0.09, reportedUsd: null, basis: 'simulated' }, usd), 'Demo data');
    assert.equal(costWords({ billedUsd: null, reportedUsd: null, basis: 'unknown' }, usd), '—');
  });

  it('names the person the ledger charged, else the bot, and puts the booked figure beside the demo mark (P-15)', () => {
    const vera = { usd: 0.0341, withheld: false, dispatchedBy: { id: 'u-vera', name: 'Vera Green' }, botId: null, trigger: 'marketplace' };
    assert.equal(whoRan('mock', null, vera), 'Vera Green');
    assert.equal(whoRan('governed', 'Auth dep watch', { ...vera, dispatchedBy: null, botId: 'b-1', trigger: 'cron' }), 'Auth dep watch');
    assert.equal(costWords({ billedUsd: 0.09, reportedUsd: null, basis: 'simulated' }, usd, vera), '$0.03 example (demo data)');
    assert.equal(costWords({ billedUsd: 0.09, reportedUsd: null, basis: 'billed' }, usd, { ...vera, usd: 0.12 }), '$0.12');
    assert.equal(exampleFigure(vera, usd), '$0.03 example');
    assert.equal(exampleFigure({ ...vera, usd: null, withheld: true }, usd), null);
  });

  // W-8 (WB-33): a bot's run names its bot, a deleted one marked; a person who started it is named beside it.
  it("names a bot's run by its bot, deleted ones marked, and the person who started it", () => {
    assert.equal(runBotLabel({ id: 'b-1', name: 'obs-nightly', deleted: false }), 'obs-nightly');
    assert.equal(runBotLabel({ id: 'b-1', name: 'obs-nightly', deleted: true }), 'obs-nightly (deleted)');
    assert.equal(runBotLabel(undefined), null);
    const vera = { usd: 0.5, withheld: false, dispatchedBy: { id: 'u-vera', name: 'Vera Green' }, botId: 'b-1', trigger: 'manual' };
    assert.equal(whoRan('fleet', 'obs-nightly (deleted)', vera), 'obs-nightly (deleted), run by Vera Green');
    assert.equal(whoRan('fleet', 'obs-nightly', { ...vera, dispatchedBy: null }), 'obs-nightly');
  });

  it('says a run did not report, in those words, only when the block was missing or unreadable', () => {
    assert.match(didNotReport({ selfReport: 'missing' }) ?? '', /^This run did not report\./);
    assert.match(didNotReport({ selfReport: 'malformed' }) ?? '', /^This run did not report\./);
    assert.equal(didNotReport({ selfReport: 'ok' }), null);
  });

  it('marks simulated runs and the learned dot', () => {
    const cost = { billedUsd: 0, reportedUsd: null, basis: 'billed' as const };
    assert.equal(isSimulated({ cost, debrief: null }), false);
    assert.equal(isSimulated({ cost: { ...cost, basis: 'simulated' }, debrief: null }), true);
    assert.equal(learnedDot({ debrief: { state: 'filed' } as never }), true);
    assert.equal(learnedDot({ debrief: { state: 'skipped' } as never }), false);
    assert.equal(learnedDot({ debrief: null }), false);
  });

  it('keeps machinery words off the steps', () => {
    assert.equal(stepWords('Claimed by a box'), 'Picked up');
    assert.equal(stepDetail('box 4b27a146'), null);
    assert.equal(stepDetail('by u-vera'), 'by u-vera');
  });

  it('builds the filter query and the list link', () => {
    assert.equal(reportsQuery({ executor: 'governed,mock', initiative: '', outcome: 'failed', debrief: '' }), '?executor=governed%2Cmock&outcome=failed&limit=100');
    assert.equal(runsListHref({ initiative: 'p-auth-migration' }), '/iq/runs?initiative=p-auth-migration');
    assert.equal(runsListHref({}), '/iq/runs');
    assert.equal(runsListHref({ workItem: 'wi-1' }), '/iq/runs?workItem=wi-1');
    assert.equal(reportsQuery({ executor: '', initiative: '', outcome: '', debrief: '', workItem: 'wi-1', runbook: 'rb-a' }), '?workItem=wi-1&runbook=rb-a&limit=100');
    assert.equal(reportsQuery({ executor: '', initiative: '', outcome: '', debrief: '', q: '  CSRF check ' }), '?q=CSRF+check&limit=100');
  });
});

describe('debriefWords', () => {
  it('names where a debrief stands, and nothing when none was decided', async () => {
    const { debriefWords } = await import('../runsModel.ts');
    assert.equal(debriefWords({ debrief: null }), '');
    assert.equal(debriefWords({ debrief: { state: 'filed' } as never }), 'Filed a runbook');
    assert.equal(debriefWords({ debrief: { state: 'nothing-to-keep' } as never }), 'Nothing to keep');
  });

  it('retryOffered: Retry follows the queue row\'s mayRequeue (the server\'s rule), not the viewer\'s capabilities', () => {
    // A program owner holds DispatchAgentRun but the requeue route refuses them a job with no initiative (lib/job-authority.ts).
    assert.equal(retryOffered(false, 'failed', 'agent_jobs', 'failed'), false);
    assert.equal(retryOffered(undefined, 'failed', 'agent_jobs', 'failed'), false);
    assert.equal(retryOffered(true, 'failed', 'agent_jobs', 'failed'), true);
    assert.equal(retryOffered(true, 'done', 'agent_jobs', 'done'), false);
  });

  it('canRetryRun: only a failed or cancelled queue job offers Retry', () => {
    assert.equal(canRetryRun('failed', 'agent_jobs'), true);
    assert.equal(canRetryRun('failed', 'bot_runs'), false);
    assert.equal(canRetryRun('cancelled', 'agent_jobs'), true);
    assert.equal(canRetryRun('cancelled', 'bot_runs'), false);
    assert.equal(canRetryRun('done', 'agent_jobs'), false);
    assert.equal(canRetryRun(undefined, 'agent_jobs'), false);
    assert.equal(canRetryRun(undefined, 'agent_jobs', 'failed'), true);
    assert.equal(canRetryRun(undefined, 'agent_jobs', 'completed'), false);
    assert.equal(canRetryRun(undefined, 'bot_runs', 'failed'), false);
  });

  it('botRunSummary counts the window, joins reports by job id, and never invents a cost', () => {
    const rep = (runRef: string, outcome: string, extra: Record<string, unknown> = {}) =>
      ({ runRef, outcome, cost: { billedUsd: null, reportedUsd: null, basis: 'unknown' }, debrief: null, ...extra }) as never;
    const reports = reportsByRunRef([
      rep('j1', 'done', { cost: { billedUsd: 0.5, reportedUsd: null, basis: 'billed' }, debrief: { state: 'filed', proposalId: 'p1' } }),
      rep('j2', 'failed'),
      rep('old', 'done'),
    ]);
    const parse = (t: string) => Date.parse(t);
    const since = Date.parse('2026-10-12T00:00:00Z');
    const firings = [
      { jobId: 'j1', startedAt: '2026-11-01T00:00:00Z' }, { jobId: 'j2', startedAt: '2026-11-02T00:00:00Z' },
      { jobId: null, startedAt: '2026-11-03T00:00:00Z' }, { jobId: 'old', startedAt: '2026-09-01T00:00:00Z' },
    ];
    assert.deepEqual(botRunSummary(firings, reports, since, parse), { firings: 3, reported: 2, done: 1, failed: 1, proposals: 1, billedUsd: 0.5 });
    assert.equal(botRunSummary([firings[1]!], reports, since, parse).billedUsd, null);
  });
});
