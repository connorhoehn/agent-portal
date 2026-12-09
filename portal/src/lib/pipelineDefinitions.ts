// The pipelines tenant's definitions, runbooks and approvals as the portal
// reads them — the wire shape of middleware/src/lib/pipeline-definitions.ts
// (served by /api/pipelines/definitions, /runbooks, /approvals) and the labels
// the Definitions, Runbooks, Approvals and Sources pages share.
//
// Pure, no React, so pages/pipelines/__tests__ runs it under plain `node --test`.

import type { DefinitionKind, PipelineRunStatus } from './pipelineRuns.ts';

export interface DefinitionStep { id: string; label: string; detail?: string | null }
export interface DefinitionTrigger { type: 'manual' | 'schedule' | 'webhook' | 'document-event'; detail: string }

export interface RunDigest { id: string; status: PipelineRunStatus; startedAt: string | null }

export interface PipelineDefinition {
  id: string;
  tenant: 'pipelines';
  contextTenant: 'orgiq' | 'assessment';
  kind: DefinitionKind;
  title: string;
  description: string | null;
  owner: string | null;
  /** The owner as a name (a person, or the agent that runs it). */
  ownerName?: string | null;
  version: number;
  source: { table: string; id: string };
  steps: DefinitionStep[];
  triggers: DefinitionTrigger[];
  approverRoles: string[];
  enabled: boolean;
  recorded: boolean;
  orphaned: boolean;
  meta: Record<string, unknown>;
  runCount: number;
  lastRun: RunDigest | null;
  effectiveApproverRoles: string[];
  approversDefaulted: boolean;
}

export interface DryRunRecord {
  id: string;
  definitionId: string;
  status: PipelineRunStatus;
  jobId: string | null;
  triggeredBy: string | null;
  model: string | null;
  estimateUsd: number | null;
  costUsd: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface RunbookState {
  candidateId: string;
  proposedKind: string | null;
  candidateStatus: string | null;
  dryRunRunId: string | null;
  lastDryRun: DryRunRecord | null;
  dryRunCount: number;
  promotionToSkill: { ok: true; runId: string } | { ok: false; reason: string };
  /** Who promoted it in Pipelines, and when (PL-2); null for a seeded promotion or none yet. */
  promotedByName?: string | null;
  promotedAt?: string | null;
  /** PL-2: written in Pipelines (not learned in Work), by whom, and its last edit. */
  authored?: boolean;
  authoredByName?: string | null;
  editedByName?: string | null;
  editedAt?: string | null;
  /** Dry-runs started before the last edit: they judged the old steps and no longer count. */
  dryRunsBeforeEdit?: number;
}

export interface RunbookRow extends PipelineDefinition { runbook: RunbookState }

export interface DefinitionsResponse {
  definitions: PipelineDefinition[];
  total: number;
  unavailable: Array<{ source: string; error: string }>;
  defaultApproverRole: string;
}

export interface ApprovalRequest {
  id: string;
  type: 'pipeline.approval.requested';
  source: 'agent_jobs' | 'agent_change_requests' | 'lab_consults';
  sourceId: string;
  runId: string | null;
  stepId: string;
  definitionId: string | null;
  title: string;
  question: string;
  detail: string | null;
  requestedAt: string | null;
  requiredRoles: string[];
  rolesDefaulted: boolean;
  contextTenant: string;
  decidedThrough: string;
  /** A question that names its decider waits on that person (PL-1); null otherwise. */
  waitingOn?: { personId: string; name: string } | null;
  /** Whether this viewer may decide it, as the server answers it. */
  mayDecide?: boolean;
}

/** Which definition kinds each Sources page lists (design §5.3: the three producers). */
export const SOURCE_KINDS = { agents: 'agent', bots: 'bot', commands: 'assessment-command' } as const;
export type SourcePageId = keyof typeof SOURCE_KINDS;

export const DEFINITION_KIND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Any kind' },
  { value: 'runbook', label: 'Workflow' },
  { value: 'bot', label: 'Bot' },
  { value: 'assessment-command', label: 'Assessment command' },
  { value: 'agent', label: 'Agent' },
];

const TRIGGER_LABEL: Record<DefinitionTrigger['type'], string> = {
  manual: 'Manual', schedule: 'Schedule', webhook: 'Webhook', 'document-event': 'Document event',
};

/** "Schedule · Manual" — the trigger types, in the order the definition lists them. */
export function triggerSummary(triggers: readonly DefinitionTrigger[]): string {
  return triggers.length ? triggers.map((t) => TRIGGER_LABEL[t.type] ?? t.type).join(' · ') : 'none';
}

const ROLE_LABEL: Record<string, string> = { operator: 'Operator', 'pipeline-admin': 'Pipeline admin' };
export const roleLabel = (r: string): string => ROLE_LABEL[r] ?? r;

/** "Operator (default)" when the definition names nobody — design §8. */
export function approverSummary(roles: readonly string[], defaulted: boolean): string {
  const names = roles.map(roleLabel).join(' or ') || 'Operator';
  return defaulted ? `${names} (default)` : names;
}

/** The client mirror of the server's canDecide — pipeline-admin and admin decide anything. */
export function canDecide(role: string | null | undefined, requiredRoles: readonly string[]): boolean {
  if (!role) return false;
  if (role === 'admin' || role === 'pipeline-admin') return true;
  return requiredRoles.includes(role);
}

/**
 * Who decides this step for this viewer (PL-1). A question that names its
 * decider is decided by that person (or a role standing in for any decider):
 * the server says so in `mayDecide`, and anyone else is told who it waits on.
 * Otherwise the step's roles decide, as before.
 */
export function approvalDecision(
  a: Pick<ApprovalRequest, 'requiredRoles' | 'waitingOn' | 'mayDecide'>,
  role: string | null | undefined,
  holdsApprove: boolean,
): { mayDecide: boolean; waitingOn: string | null } {
  const byRole = holdsApprove && canDecide(role, a.requiredRoles);
  if (a.waitingOn && a.mayDecide === false) return { mayDecide: false, waitingOn: `Waiting on ${a.waitingOn.name}` };
  return { mayDecide: byRole && a.mayDecide !== false, waitingOn: null };
}

const APPROVAL_SOURCE_LABEL: Record<ApprovalRequest['source'], string> = {
  agent_jobs: 'Job review', agent_change_requests: 'Change gate', lab_consults: 'Agent question',
};
export const approvalSourceLabel = (s: string): string => APPROVAL_SOURCE_LABEL[s as ApprovalRequest['source']] ?? s;

/** The ladder rung, in words: "Proposed workflow · approved". */
export function rungLabel(state: Pick<RunbookState, 'proposedKind' | 'candidateStatus'>): string {
  const rung = state.proposedKind === 'skill' ? 'Proposed workflow' : 'Workflow';
  return state.candidateStatus && state.candidateStatus !== 'candidate' ? `${rung} · ${state.candidateStatus}` : rung;
}

/**
 * Where a definition of each kind is written (PL-2). Pipelines lists every
 * producer; only a workflow's approvers, dry-runs, re-runs and promotion are
 * decided here. Authoring definitions inside Pipelines is planned work.
 */
export const WRITTEN_WHERE: Record<DefinitionKind, string> = {
  bot: "Written and started in Work, on the bot's page under Bots.",
  agent: "Written in Work's Agent library; a run is asked for from Work's Automate.",
  'assessment-command': "Part of Assessment; it runs from a team's page there.",
  runbook: "Written here by an author from one composer instruction, or learned from Work's Runbooks; it is dry-run, re-run and promoted to a skill here.",
};

/** Where a finished run of each kind is started again (the middleware's RESTARTED_WHERE, plus the source re-run). */
export const RESTARTED_WHERE: Record<DefinitionKind, string> = {
  bot: "A failed or cancelled bot run is re-run here through the bot's own Run now: your Work role, the initiative and the bot's budget checks.",
  agent: "A failed or cancelled job is re-run here through its own Retry: your Work role, the initiative and its money checks. An agent run that is not a queued job is started again where it was asked for.",
  'assessment-command': "A failed or cancelled assessment command is re-run here through its own launch: your Assessment role, a locked round and the running-command cap.",
  runbook: 'A failed or cancelled dry-run is re-run here, through the same money checks.',
};

/**
 * Whether a Re-run button belongs on this run (PL-2): a failed or cancelled
 * workflow dry-run, bot run, agent job or assessment command. The middleware's
 * `rerunsAtSource` decides the same for the source kinds.
 */
export function canRerun(run: { status: string; context: { kind: string; table?: string; botId?: string | null } }): boolean {
  if (run.status !== 'failed' && run.status !== 'cancelled') return false;
  const c = run.context;
  if (c.kind === 'runbook' || c.table === 'assessment_runs') return true;
  if (c.kind === 'bot') return !!c.botId;
  return c.kind === 'agent' && c.table === 'agent_jobs';
}

/** Whether a Promote button belongs on this workflow: a passed dry-run, not yet a skill, not dismissed. */
export function canPromote(state: Pick<RunbookState, 'promotionToSkill' | 'candidateStatus'>): boolean {
  return state.promotionToSkill.ok && state.candidateStatus !== 'promoted' && state.candidateStatus !== 'dismissed';
}

/** Rule 1, in words: can this runbook become a skill on its dry-run? */
export function promotionVerdict(state: Pick<RunbookState, 'promotionToSkill' | 'proposedKind' | 'candidateStatus' | 'promotedByName' | 'dryRunsBeforeEdit'>): { tone: 'success' | 'warning' | 'neutral'; label: string; detail: string } {
  if (state.candidateStatus === 'promoted') {
    return state.promotedByName
      ? { tone: 'neutral', label: 'Promoted to a skill', detail: `${state.promotedByName} promoted it on its passed dry-run.` }
      : { tone: 'neutral', label: 'Already a skill', detail: 'Promoted before this ledger recorded dry-runs.' };
  }
  if (state.candidateStatus === 'dismissed') return { tone: 'neutral', label: 'Withdrawn', detail: 'Withdrawn by its author; it is not dry-run or promoted until it is restored.' };
  if (state.promotionToSkill.ok) return { tone: 'success', label: 'Dry-run passed', detail: 'A completed dry-run backs a promotion to skill. An operator or pipeline admin promotes it here.' };
  if ((state.dryRunsBeforeEdit ?? 0) > 0) return { tone: 'warning', label: 'Changed since its dry-run', detail: state.promotionToSkill.reason };
  return { tone: 'warning', label: 'Needs a completed dry-run', detail: state.promotionToSkill.reason };
}

/** A definition's page URL — the record beside the catalog's list rail. */
export function definitionHref(id: string): string {
  return `/pipelines/definitions/${encodeURIComponent(id)}`;
}

/** Whether a Dry-run button belongs on this definition. */
export function canDryRun(def: Pick<PipelineDefinition, 'kind' | 'enabled'>): boolean {
  return def.kind === 'runbook' && def.enabled;
}

/** Say which brakes a dry-run passed, for the toast. */
/** The money checks a dry-run passed, as the sentences the server words them in (PA-11). */
export function brakesNote(brakes: readonly string[]): string {
  return brakes.length ? `${brakes.map((b) => b.replace(/[.\s]+$/, '')).join('. ')}.` : '';
}

/** The "Dry-run queued" toast: what was started and the checks it passed; the run's id stays on the run page. */
export function dryRunQueuedNote(title: string, brakes: readonly string[]): string {
  return [`${title.trim().replace(/\.$/, '')}.`, brakesNote(brakes)].filter(Boolean).join(' ');
}

/** The catalog search: title, id, owner and description, case-insensitive. Empty matches all. */
export function matchesDefinition(def: Pick<PipelineDefinition, 'title' | 'id' | 'owner' | 'description'> & { ownerName?: string | null }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [def.title, def.id, def.owner ?? '', def.ownerName ?? '', def.description ?? ''].some((v) => v.toLowerCase().includes(q));
}
