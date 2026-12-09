// DE-4 prompt promotion — candidate / promote / rollback per agent.
//
// Mounted at /api/iq/prompts (index.ts), beside promptHistoryRouter.
//   GET  /:agent/pointers                  live + candidate pointers (reads: ViewObservability, from the mount)
//   POST /:agent/candidate {version, weight?, promptId?}  release gate, then write the candidate pointer (-> deployed)
//   POST /:agent/promote                   release gate, then candidate -> live, candidate deleted (-> promoted, old live -> superseded)
//   POST /:agent/rollback                  candidate deleted, live untouched (-> rolled_back)
// Writes are ManageCanary, the action every other prompt mutation uses.
// A refused plan is a 409 with the reason; nothing is written. A release the
// gate refuses (lib/prompt-release-gate.ts, ledger AU-3) is a 409 listing the
// unmet checks. Going back to a version that was live before is a rollback and
// is always allowed; the response says so.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import {
  AGENT_RE, applyPointerPlan, findPromptId, planCandidate, planPromote, planRollback, readPointers,
  recordTransitions, type PointerPlan,
} from '../lib/prompt-pointers.js';
import {
  recordReleaseBasis, releaseGate, sendReleaseRefusal, wasLiveBefore, type GateOutcome,
} from '../lib/prompt-release-gate.js';

export const promptPointersRouter = Router();

function agentParam(v: string | string[] | undefined): string {
  const a = Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
  if (!AGENT_RE.test(a)) throw new ValidationError('agent must be a lowercase agent name');
  return a;
}

// Two people releasing at once: each agent's pointer writes run one at a
// time in this process, and each reads the pointers inside its turn, so the
// second sees the first's candidate and is refused ("already the candidate")
// instead of overwriting it. SSM has no conditional put; across replicas the
// last write wins (the pointer is one parameter per agent, written by one
// operator role).
const agentTurns = new Map<string, Promise<unknown>>();
function inTurn<T>(agent: string, work: () => Promise<T>): Promise<T> {
  const prev = agentTurns.get(agent) ?? Promise.resolve();
  const next = prev.then(work, work);
  const settled = next.catch(() => undefined);
  agentTurns.set(agent, settled);
  void settled.then(() => { if (agentTurns.get(agent) === settled) agentTurns.delete(agent); });
  return next;
}

async function finish(plan: PointerPlan, res: import('express').Response, gate?: GateOutcome): Promise<void> {
  if (plan.refused) { res.status(409).json({ ok: false, error: plan.refused, plan }); return; }
  if (gate && !gate.ok && !wasLiveBefore(gate.meta)) { sendReleaseRefusal(res, gate, plan.action); return; }
  const rollback = Boolean(gate && !gate.ok);
  await applyPointerPlan(plan);
  // A rollback candidate keeps the status that says it was live before, so its promote is a rollback too.
  await recordTransitions(rollback ? plan.transitions.filter((t) => t.lifecycleStatus !== 'deployed') : plan.transitions);
  let release: { basis: string | null; rollback: boolean } | undefined;
  if (gate) {
    if (gate.ok && gate.basis) await recordReleaseBasis(gate.promptId, gate.version, gate.basis);
    release = { basis: gate.ok ? gate.basis : null, rollback };
    if (!gate.ok) plan.notes.push(`version ${gate.version} was live before: a rollback, allowed without the release gate (${gate.reason ?? 'unmet'})`);
    else if (gate.basis === 'simulated') plan.notes.push(`released on a simulated eval (development only)`);
  }
  res.json({ ok: true, plan, pointers: await readPointers(plan.agent), ...(release ? { release } : {}) });
}

promptPointersRouter.get('/:agent/pointers', asyncHandler(async (req, res) => {
  const agent = agentParam(req.params['agent']);
  res.json({ agent, ...(await readPointers(agent)) });
}));

promptPointersRouter.post('/:agent/candidate', requireAction('ManageCanary'), asyncHandler(async (req, res) => {
  const agent = agentParam(req.params['agent']);
  const body = (req.body ?? {}) as { version?: unknown; weight?: unknown; promptId?: unknown };
  const version = typeof body.version === 'number' ? String(body.version) : typeof body.version === 'string' ? body.version.trim() : '';
  if (!version) throw new ValidationError('version required');
  if (body.weight !== undefined && typeof body.weight !== 'number') throw new ValidationError('weight must be a number');
  await inTurn(agent, async () => {
    const current = await readPointers(agent);
    const promptId = typeof body.promptId === 'string' && body.promptId ? body.promptId : (current.live?.promptId ?? await findPromptId(agent));
    if (!promptId) { res.status(404).json({ ok: false, error: `no prompt found for agent "${agent}"` }); return; }
    const plan = planCandidate({ agent, current, promptId, version, ...(body.weight !== undefined ? { weight: body.weight as number } : {}) });
    await finish(plan, res, plan.refused ? undefined : await releaseGate(promptId, version));
  });
}));

promptPointersRouter.post('/:agent/promote', requireAction('ManageCanary'), asyncHandler(async (req, res) => {
  const agent = agentParam(req.params['agent']);
  await inTurn(agent, async () => {
    // The gate is asked again here, on the version's facts NOW: a rate
    // recorded, replaced or typed over since the candidate was set, or a
    // sign-off withdrawn, decides this write.
    const plan = planPromote({ agent, current: await readPointers(agent) });
    const cand = plan.refused ? undefined : plan.writes[0]?.pointer;
    await finish(plan, res, cand ? await releaseGate(cand.promptId, cand.version) : undefined);
  });
}));

promptPointersRouter.post('/:agent/rollback', requireAction('ManageCanary'), asyncHandler(async (req, res) => {
  const agent = agentParam(req.params['agent']);
  await inTurn(agent, async () => finish(planRollback({ agent, current: await readPointers(agent) }), res));
}));
