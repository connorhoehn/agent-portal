// Ledger PL-2: the write half of a workflow written in Pipelines.
//
// A workflow is a promotion candidate on the RUNBOOK rung (providers/
// promotions.ts). Those are the seeded fixture in every environment: there is
// no Aurora table behind them yet (ledger P-23), so a workflow written here
// lives as long as the process does, exactly like a promotion recorded here.
//
// Only a workflow written in Pipelines is edited in Pipelines. A workflow
// learned from Work's observations is changed where it was learned.

import { randomUUID } from 'node:crypto';
import { clock } from '../mock/core/index.js';
import { promotionCandidates } from '../mock/promotions.js';
import type { SeededCandidate } from './promotions.js';
import { runbookDefinitionIdOf } from './promotions.js';
import type { ContextTenant } from '../lib/pipeline-runs.js';
import { isTerminalRunStatus } from '../lib/pipeline-definitions.js';
import type { WorkflowOperation } from '../lib/pipelines-authoring.js';
import { noteSearchWrite } from '../lib/search-index/writes.js';

export type WorkflowWrite =
  | { ok: true; definitionId: string; candidate: SeededCandidate }
  | { ok: false; status: number; error: string };

export async function createWorkflow(input: { title: string; steps: string[]; contextTenant: ContextTenant; by: string | null }): Promise<WorkflowWrite> {
  const rows = promotionCandidates.rows();
  // Two authors (or a second click) writing the same name: one workflow per name.
  const same = rows.find((c) => c.title.toLowerCase() === input.title.toLowerCase() && c.status !== 'dismissed');
  if (same) return { ok: false, status: 409, error: `A workflow called “${same.title}” already exists; open it to change it, or give this one another name.` };
  const at = clock.nowIso();
  const row: SeededCandidate = {
    id: `wf-${randomUUID().slice(0, 8)}`, proposedKind: 'runbook', title: input.title,
    rationale: 'Written in Pipelines by its author.', observations: [], status: 'candidate', dryRunRunId: null,
    authoredBy: input.by, authoredAt: at, steps: [...input.steps], contextTenant: input.contextTenant, version: 1,
    editedBy: null, editedAt: null,
  };
  rows.push(row);
  const definitionId = runbookDefinitionIdOf(row.id);
  await noteSearchWrite({ tenant: 'pipelines', type: 'runbook', id: definitionId });
  return { ok: true, definitionId, candidate: { ...row } };
}

/** Apply one edit to a workflow written in Pipelines. */
export async function editWorkflow(candidateId: string, op: WorkflowOperation, by: string | null): Promise<WorkflowWrite> {
  const row = promotionCandidates.rows().find((c) => c.id === candidateId);
  const definitionId = runbookDefinitionIdOf(candidateId);
  if (!row) return { ok: false, status: 404, error: `No definition ${definitionId}` };
  if (!row.steps) {
    return { ok: false, status: 409, error: `“${row.title}” was learned from ${row.observations.length} observations in Work's Runbooks, so it is changed there, not here.` };
  }
  if (row.status === 'promoted') return { ok: false, status: 409, error: `“${row.title}” is already a skill, so its steps no longer change here.` };
  if (op.action !== 'workflow.restore' && row.status === 'dismissed') return { ok: false, status: 409, error: `“${row.title}” is withdrawn; restore it before changing it.` };
  const { listRunRecords } = await import('./pipeline-definitions.js');
  const running = (await listRunRecords({ definitionId })).find((r) => !isTerminalRunStatus(r.status));
  if (running) return { ok: false, status: 409, error: `A dry-run of “${row.title}” is ${running.status}; change it once that run ends, so the run judges the steps it was given.` };
  const steps = [...row.steps];
  switch (op.action) {
    case 'workflow.rename': {
      const title = String(op.args['title']);
      const clash = promotionCandidates.rows().find((c) => c.id !== row.id && c.title.toLowerCase() === title.toLowerCase() && c.status !== 'dismissed');
      if (clash) return { ok: false, status: 409, error: `A workflow called “${clash.title}” already exists.` };
      row.title = title; break;
    }
    case 'workflow.add-step':
      if (steps.length >= 12) return { ok: false, status: 409, error: 'A workflow has at most 12 steps.' };
      row.steps = [...steps, String(op.args['step'])]; break;
    case 'workflow.remove-step': {
      const n = Number(op.args['step']);
      if (n > steps.length) return { ok: false, status: 409, error: `“${row.title}” has ${steps.length} steps; there is no step ${n}.` };
      if (steps.length === 1) return { ok: false, status: 409, error: 'That is its only step, and a workflow needs one.' };
      steps.splice(n - 1, 1); row.steps = steps; break;
    }
    case 'workflow.withdraw':
      row.status = 'dismissed'; break;
    case 'workflow.restore':
      if (row.status !== 'dismissed') return { ok: false, status: 409, error: `“${row.title}” is not withdrawn.` };
      row.status = 'candidate'; break;
    default:
      return { ok: false, status: 400, error: 'That is not an edit to a workflow.' };
  }
  // A changed name or step is a new version; the dry-runs before it judged the old one.
  if (op.action === 'workflow.rename' || op.action === 'workflow.add-step' || op.action === 'workflow.remove-step') {
    row.version = (row.version ?? 1) + 1;
    row.editedAt = clock.nowIso();
    row.dryRunRunId = null;
  }
  row.editedBy = by;
  await noteSearchWrite({ tenant: 'pipelines', type: 'runbook', id: definitionId });
  return { ok: true, definitionId, candidate: { ...row } };
}
