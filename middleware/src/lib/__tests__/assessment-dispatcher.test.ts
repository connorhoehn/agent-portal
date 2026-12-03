jest.mock('../../config.js', () => ({ config: { mock: { aurora: false, agentcore: false } } }));
jest.mock('../../providers/index.js', () => ({ agentcore: { invokeAgent: jest.fn() } }));
jest.mock('../../providers/assessment-aurora.js', () => ({ claimAssessmentRun: jest.fn(), expireAssessmentClaims: jest.fn() }));
jest.mock('../../providers/assessment.js', () => ({ completeRun: jest.fn() }));
jest.mock('../agent-invoke-spend.js', () => ({
  holdAgentInvoke: jest.fn(), recordAgentInvoke: jest.fn(), releaseAgentInvokeHold: jest.fn(),
  usageFromEvent: jest.requireActual('../agent-invoke-spend.js').usageFromEvent,
}));
import { agentcore } from '../../providers/index.js';
import { completeRun } from '../../providers/assessment.js';
import { assessmentRunActor, assessmentSpendRefusal, executeClaim, scoreResult } from '../assessment-dispatcher.js';
import { holdAgentInvoke, recordAgentInvoke, releaseAgentInvokeHold } from '../agent-invoke-spend.js';
import type * as M from '../../mock/assessment.js';
const invoke = agentcore.invokeAgent as jest.Mock;
const complete = completeRun as jest.Mock;
const run = { id: 'run-test', command: 'score-dimensions', team_id: 'TEAM-001' } as M.MockRun;
const claim = { run, dispatch: { agentId: 'orgiq-assessment-scorer', payload: {
  auth: { tenant: 'assessment', sub: 'u-asha' }, evidence: [{ id: 'e1', text: 'CI tests run' }],
} } };
beforeEach(() => {
  jest.clearAllMocks(); complete.mockResolvedValue({ ok: true });
  (holdAgentInvoke as jest.Mock).mockResolvedValue({ kind: 'held', holdId: 'hold-1', initiativeId: null, grantId: null, amountUsd: 0.05 });
  (recordAgentInvoke as jest.Mock).mockResolvedValue({ costUsd: 0.001, costBasis: 'estimated' });
  (releaseAgentInvokeHold as jest.Mock).mockResolvedValue(undefined);
});
const score = { dimension_id: '1', current_level: 2, confidence: 'moderate', rationale: 'CI evidence',
  evidence_excerpts: ['CI tests run'], follow_up_questions: [], evidence_class: 'documented', self_claimed_level: null };
it('dispatches trusted structured input and completes via deterministic scoring seam', async () => {
  invoke.mockResolvedValue({ text: JSON.stringify({ scores: [score] }), raw: {} });
  await executeClaim(claim);
  expect(invoke).toHaveBeenCalledWith('orgiq-assessment-scorer', expect.objectContaining({
    timeoutMs: 900000, structuredInput: { ...claim.dispatch.payload, run_id: run.id },
  }));
  expect(complete).toHaveBeenCalledWith(run.id, expect.objectContaining({ status: 'completed',
    scoring_log: [expect.objectContaining({ dimension_id: '1', suggested_level: 2 })] }));
});
it.each([
  { text: '', raw: { error: 'forbidden' } },
  { text: 'not JSON', raw: {} },
  { text: '{"scores":[]}', raw: {} },
])('records failed output instead of leaving a running row or claiming completion', async result => {
  invoke.mockResolvedValue(result);
  await executeClaim(claim);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(complete).toHaveBeenCalledWith(run.id, expect.objectContaining({ status: 'failed' }));
});
it('transport failure becomes a terminal ledger failure', async () => {
  invoke.mockRejectedValue(new Error('Runtime not found'));
  await executeClaim(claim);
  expect(complete).toHaveBeenCalledWith(run.id, { status: 'failed', error: 'Runtime not found' });
});
it('rejects model output with unsupported level before score application', () => {
  expect(() => scoreResult(JSON.stringify({ scores: [{ ...score, current_level: 99 }] }))).toThrow('invalid');
});

it('rejects a valid rubric dimension outside the persisted submission input', () => {
  expect(() => scoreResult(JSON.stringify({ scores: [score] }), ['10'])).toThrow('out-of-scope');
});

describe('spend hold around the agent run (ledger P-12)', () => {
  const spend = jest.requireMock('../agent-invoke-spend.js') as Record<string, jest.Mock>;
  const launched = { run: { ...run, launched_by: 'u-asha' }, dispatch: claim.dispatch };
  it('takes a hold for the launcher before dispatch and settles it with the booked charge', async () => {
    const usage = { usage: { inputTokens: 1000, outputTokens: 200 } };
    invoke.mockResolvedValue({ text: JSON.stringify({ scores: [score] }), raw: { usage } });
    await executeClaim(launched);
    expect(spend['holdAgentInvoke']).toHaveBeenCalledWith({ actorId: 'u-asha', initiativeId: null, sourceId: 'assessment-run-run-test' });
    expect(spend['holdAgentInvoke']!.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0]!);
    expect(spend['recordAgentInvoke']).toHaveBeenCalledWith(expect.objectContaining({
      sourceId: 'assessment-run-run-test', actorId: 'u-asha', feature: 'assessment:score-dimensions',
    }));
    expect(spend['releaseAgentInvokeHold']).not.toHaveBeenCalled();
  });
  it('releases the hold when the agent never answers', async () => {
    invoke.mockRejectedValue(new Error('Runtime not found'));
    await executeClaim(launched);
    expect(spend['releaseAgentInvokeHold']).toHaveBeenCalledWith('hold-1');
    expect(spend['recordAgentInvoke']).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledWith(run.id, { status: 'failed', error: 'Runtime not found' });
  });
  it('a run refused for budget is not dispatched and fails with the reason in plain words', async () => {
    spend['holdAgentInvoke']!.mockResolvedValueOnce({ kind: 'capped', reason: 'your monthly budget of $5.00 is used up' });
    await executeClaim(launched);
    expect(invoke).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledWith(run.id, { status: 'failed',
      error: assessmentSpendRefusal('your monthly budget of $5.00 is used up') });
    expect(assessmentSpendRefusal('x')).toBe('This run did not start because its spend was refused: x');
  });
  it('charges the dispatch session when the run names no launcher', () => {
    expect(assessmentRunActor(claim)).toBe('u-asha');
  });
});
