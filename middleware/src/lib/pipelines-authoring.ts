// Ledger PL-2: writing a workflow in Pipelines.
//
// An author does not fill in a form. They give the Workflows composer a short
// instruction ("New workflow Rotate stale keys: list keys older than 90 days;
// open a ticket for each owner; revoke after a week"), this module's
// deterministic mapper turns it into ONE proposed operation said in a plain
// line, and nothing is written until the author applies it from the composer's
// card. On a workflow's own page the same composer takes the edits: rename it,
// add a step, remove a step, withdraw it, or bring it back.
//
// The states a written workflow goes through are the ladder's own:
//   candidate (written, or edited)  → dry-run (RunPipeline: an author or an operator)
//   → passed dry-run of THIS version → promoted to a skill (ApproveStep: an
//   operator or pipeline admin; never the author, by the separation of duties)
//   candidate → withdrawn ('dismissed') → candidate again (restore).
// An edit moves the version one up, and a dry-run started before the edit
// judged the old steps, so it no longer counts toward promotion.
//
// Pure: no I/O. providers/pipeline-workflows.ts applies what this checks.

import type { ContextTenant } from './pipeline-runs.js';

export const WORKFLOW_TITLE_MIN = 3;
export const WORKFLOW_TITLE_MAX = 120;
export const WORKFLOW_STEP_MIN = 3;
export const WORKFLOW_STEP_MAX = 200;
export const WORKFLOW_MAX_STEPS = 12;
export const WORKFLOW_INSTRUCTION_MAX = 2000;

export type WorkflowActionName =
  | 'workflow.create' | 'workflow.rename' | 'workflow.add-step' | 'workflow.remove-step'
  | 'workflow.withdraw' | 'workflow.restore';

export interface WorkflowOperation { action: WorkflowActionName; args: Record<string, unknown> }

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const q = (s: string) => `“${s}”`;
const TENANT_WORDS: Record<ContextTenant, string> = { orgiq: 'Work', assessment: 'Assessment' };

export function checkTitle(v: unknown): Checked<string> {
  const t = oneLine(v).replace(/^["“']+|["”']+$/g, '').trim();
  if (t.length < WORKFLOW_TITLE_MIN) return { ok: false, error: `a workflow's name needs at least ${WORKFLOW_TITLE_MIN} characters` };
  if (t.length > WORKFLOW_TITLE_MAX) return { ok: false, error: `a workflow's name is at most ${WORKFLOW_TITLE_MAX} characters` };
  return { ok: true, value: t };
}

export function checkStep(v: unknown): Checked<string> {
  const t = oneLine(v).replace(/[.;,]+$/, '').trim();
  if (t.length < WORKFLOW_STEP_MIN) return { ok: false, error: `a step needs at least ${WORKFLOW_STEP_MIN} characters` };
  if (t.length > WORKFLOW_STEP_MAX) return { ok: false, error: `a step is at most ${WORKFLOW_STEP_MAX} characters` };
  return { ok: true, value: t.charAt(0).toUpperCase() + t.slice(1) };
}

export function checkSteps(v: unknown): Checked<string[]> {
  if (!Array.isArray(v) || v.length === 0) return { ok: false, error: 'a workflow needs at least one step' };
  if (v.length > WORKFLOW_MAX_STEPS) return { ok: false, error: `a workflow has at most ${WORKFLOW_MAX_STEPS} steps` };
  const out: string[] = [];
  for (const [i, s] of v.entries()) {
    const c = checkStep(s);
    if (!c.ok) return { ok: false, error: `step ${i + 1}: ${c.error}` };
    out.push(c.value);
  }
  return { ok: true, value: out };
}

/** Steps written as "a; b; c", "a, then b, then c", or one per line. */
export function splitSteps(text: string): string[] {
  return text.split(/\s*(?:;|\n|,?\s+then\s+|\s*→\s*)\s*/i).map((s) => s.trim()).filter(Boolean);
}

/** The tenant a written workflow runs in: the one named, else the first the author holds. */
export function pickContextTenant(named: ContextTenant | null, held: readonly ContextTenant[], all: boolean): Checked<ContextTenant> {
  if (named) {
    if (all || held.includes(named)) return { ok: true, value: named };
    return { ok: false, error: `you hold no ${TENANT_WORDS[named]} role, so a workflow cannot run there for you` };
  }
  const first = all ? 'orgiq' : held[0];
  if (!first) return { ok: false, error: 'a workflow runs in Work or Assessment, and you hold a role in neither; ask for one in Access first' };
  return { ok: true, value: first };
}

const CREATE = /^(?:please\s+)?(?:new|write|create|draft|add|make)\s+(?:a\s+|an\s+)?(?:new\s+)?workflow\b\s*(?:called|named)?\s*(.*)$/is;
const TENANT_HINT = /\s+(?:for|in)\s+(work|assessment)\s*$/i;

/** Does this text look like an instruction to write or change a workflow (rather than a search or filter)? */
export function looksLikeWorkflowInstruction(text: string, onWorkflow: boolean): boolean {
  const t = text.trim();
  if (CREATE.test(t)) return true;
  return onWorkflow && /^(?:please\s+)?(rename|call it|add (?:a )?step|append|remove step|delete step|drop step|withdraw|retire|dismiss|restore|bring (?:it )?back)\b/i.test(t);
}

/**
 * The deterministic mapper: an instruction → one proposed operation, or a
 * note saying what this composer takes. Arguments are checked here, so the
 * proposal never carries something the apply step would refuse for its shape.
 */
export function mapWorkflowInstruction(
  text: string,
  workflow: { title: string; steps: readonly string[]; status: string } | null,
): { op: WorkflowOperation } | { note: string } {
  const raw = text.trim();
  if (!raw) return { note: 'Say what the workflow is called and its steps. Nothing was changed.' };
  if (raw.length > WORKFLOW_INSTRUCTION_MAX) return { note: `An instruction is at most ${WORKFLOW_INSTRUCTION_MAX} characters. Nothing was changed.` };
  const create = CREATE.exec(raw);
  if (create) {
    let rest = create[1] ?? '';
    let contextTenant: ContextTenant | null = null;
    // "… for Assessment" at the very end names the tenant it runs in.
    const hint = TENANT_HINT.exec(rest);
    if (hint) { contextTenant = hint[1]!.toLowerCase() === 'assessment' ? 'assessment' : 'orgiq'; rest = rest.slice(0, hint.index); }
    const m = /^(.+?)\s*(?::|—|\s-\s|\bwith steps?\b:?|\bsteps?:)\s*(.+)$/is.exec(rest.trim());
    if (!m) return { note: 'Name the workflow and list its steps after a colon, for example “New workflow Rotate stale keys: list keys older than 90 days; open a ticket for each owner”. Nothing was changed.' };
    const title = checkTitle(m[1]);
    if (!title.ok) return { note: `That cannot be written: ${title.error}. Nothing was changed.` };
    const steps = checkSteps(splitSteps(m[2] ?? ''));
    if (!steps.ok) return { note: `That cannot be written: ${steps.error}. Nothing was changed.` };
    return { op: { action: 'workflow.create', args: { title: title.value, steps: steps.value, ...(contextTenant ? { contextTenant } : {}) } } };
  }
  if (!workflow) return { note: 'Here the composer writes a new workflow: “New workflow <name>: <step>; <step>”. To change one, open it. Nothing was changed.' };
  let m: RegExpExecArray | null;
  if ((m = /^(?:please\s+)?(?:rename(?: it)?(?: to)?|call it)\s+(.+)$/is.exec(raw))) {
    const title = checkTitle(m[1]);
    if (!title.ok) return { note: `That cannot be done: ${title.error}. Nothing was changed.` };
    if (title.value === workflow.title) return { note: `It is already called ${q(title.value)}. Nothing was changed.` };
    return { op: { action: 'workflow.rename', args: { title: title.value } } };
  }
  if ((m = /^(?:please\s+)?(?:add (?:a )?step|append)\s*:?\s*(.+)$/is.exec(raw))) {
    if (workflow.steps.length >= WORKFLOW_MAX_STEPS) return { note: `A workflow has at most ${WORKFLOW_MAX_STEPS} steps. Nothing was changed.` };
    const step = checkStep(m[1]);
    if (!step.ok) return { note: `That cannot be done: ${step.error}. Nothing was changed.` };
    return { op: { action: 'workflow.add-step', args: { step: step.value } } };
  }
  if ((m = /^(?:please\s+)?(?:remove|delete|drop) step\s+(\d+)\s*$/i.exec(raw))) {
    const n = Number.parseInt(m[1]!, 10);
    if (n < 1 || n > workflow.steps.length) return { note: `This workflow has ${workflow.steps.length} step${workflow.steps.length === 1 ? '' : 's'}; there is no step ${n}. Nothing was changed.` };
    if (workflow.steps.length === 1) return { note: 'That is its only step, and a workflow needs one. Nothing was changed.' };
    return { op: { action: 'workflow.remove-step', args: { step: n } } };
  }
  if (/^(?:please\s+)?(?:withdraw|retire|dismiss)\b/i.test(raw)) {
    if (workflow.status === 'dismissed') return { note: 'It is already withdrawn. Nothing was changed.' };
    return { op: { action: 'workflow.withdraw', args: {} } };
  }
  if (/^(?:please\s+)?(?:restore|bring (?:it )?back)\b/i.test(raw)) {
    if (workflow.status !== 'dismissed') return { note: 'It is not withdrawn. Nothing was changed.' };
    return { op: { action: 'workflow.restore', args: {} } };
  }
  return { note: 'A workflow takes these instructions here: rename it, add a step, remove step N, withdraw it, or restore it. Nothing was changed.' };
}

/** Check an operation sent to apply (it may not be the one proposed). */
export function checkWorkflowOperation(v: unknown): Checked<WorkflowOperation> {
  const o = (v ?? {}) as { action?: unknown; args?: unknown };
  const args = (o.args && typeof o.args === 'object' ? o.args : {}) as Record<string, unknown>;
  switch (o.action) {
    case 'workflow.create': {
      const title = checkTitle(args['title']); if (!title.ok) return title;
      const steps = checkSteps(args['steps']); if (!steps.ok) return steps;
      const ct = args['contextTenant'];
      if (ct !== undefined && ct !== 'orgiq' && ct !== 'assessment') return { ok: false, error: 'contextTenant must be orgiq or assessment' };
      return { ok: true, value: { action: 'workflow.create', args: { title: title.value, steps: steps.value, ...(ct ? { contextTenant: ct } : {}) } } };
    }
    case 'workflow.rename': {
      const title = checkTitle(args['title']); if (!title.ok) return title;
      return { ok: true, value: { action: 'workflow.rename', args: { title: title.value } } };
    }
    case 'workflow.add-step': {
      const step = checkStep(args['step']); if (!step.ok) return step;
      return { ok: true, value: { action: 'workflow.add-step', args: { step: step.value } } };
    }
    case 'workflow.remove-step': {
      const n = args['step'];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return { ok: false, error: 'step must be a step number' };
      return { ok: true, value: { action: 'workflow.remove-step', args: { step: n } } };
    }
    case 'workflow.withdraw': case 'workflow.restore':
      return { ok: true, value: { action: o.action, args: {} } };
    default:
      return { ok: false, error: 'not a workflow action' };
  }
}

/** The plain line a proposal card asks ("Write the workflow “X” with 3 steps"). */
export function workflowLine(op: WorkflowOperation, workflow: { title: string; steps: readonly string[] } | null): string {
  const a = op.args;
  switch (op.action) {
    case 'workflow.create': {
      const steps = a['steps'] as string[];
      const where = a['contextTenant'] ? ` to run in ${TENANT_WORDS[a['contextTenant'] as ContextTenant]}` : '';
      return `Write the workflow ${q(String(a['title']))}${where} with ${steps.length} step${steps.length === 1 ? '' : 's'}: ${steps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`;
    }
    case 'workflow.rename': return `Rename ${q(workflow?.title ?? '')} to ${q(String(a['title']))}`;
    case 'workflow.add-step': return `Add step ${(workflow?.steps.length ?? 0) + 1} to ${q(workflow?.title ?? '')}: ${String(a['step'])}`;
    case 'workflow.remove-step': {
      const n = Number(a['step']);
      return `Remove step ${n} from ${q(workflow?.title ?? '')}${workflow?.steps[n - 1] ? `: ${workflow.steps[n - 1]}` : ''}`;
    }
    case 'workflow.withdraw': return `Withdraw ${q(workflow?.title ?? '')}: it leaves the dry-run list until it is restored`;
    case 'workflow.restore': return `Restore ${q(workflow?.title ?? '')} as a workflow that can be dry-run`;
  }
}

/** The dry-runs that judge the workflow as it stands: none started before its last edit. */
export function currentDryRuns<R extends { startedAt: string }>(records: readonly R[], editedAt: unknown): R[] {
  return typeof editedAt === 'string' && editedAt ? records.filter((r) => r.startedAt >= editedAt) : [...records];
}
