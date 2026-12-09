// S-13 (ledger AU-1): a job on someone's paired machine keeps its text for the people who read it on Work. The
// Pipelines projection (and the search doc built from it) is read by every Pipelines viewer, so it carries that
// such a job ran, never its error or its output; a cloud job's projection is unchanged.
jest.mock('../../config.js', () => ({ config: { mock: { aurora: true, agentcore: true } } }));

import { projectRuns, type JobSource } from '../pipeline-runs.js';
import { runDoc } from '../search-index/pipelines.js';

const AT = '2026-12-08T10:00:00.000Z';
const job = (id: string, payload: Record<string, unknown>): JobSource => ({
  id, kind: 'local:task', title: 'Tidy notes', status: 'failed', payload, attempts: 1, boxId: 'box-1',
  result: { summary: 'Private machine output', turns: 3 }, error: 'Private error text',
  createdBy: 'u-asker', createdAt: AT, claimedAt: AT, startedAt: AT, finishedAt: AT, botId: null,
});

it("a machine job's Pipelines run, its steps, its transcript artifact and its search doc carry no text of the job", () => {
  const p = projectRuns({ agentJobs: [job('j-machine', { nodeId: 'node-1', prompt: 'PRIVATE PROMPT' })], botRuns: [], agentProjectRuns: [], assessmentRuns: [] });
  const run = p.runs[0]!;
  const seen = JSON.stringify({ run, steps: p.steps.get(run.id), artifacts: p.artifacts, doc: runDoc('pipelines', run, null) });
  expect(seen).not.toMatch(/Private|PRIVATE/);
  expect(run.context.error).toBeNull();
  expect(p.artifacts.find((a) => a.kind === 'transcript')?.title).toBe('Tidy notes');
});

it("a cloud job's run still carries its error and its output's summary", () => {
  const p = projectRuns({ agentJobs: [job('j-cloud', { prompt: 'x' })], botRuns: [], agentProjectRuns: [], assessmentRuns: [] });
  expect(p.runs[0]!.context.error).toBe('Private error text');
  expect(p.artifacts.find((a) => a.kind === 'transcript')?.title).toBe('Private machine output');
});
