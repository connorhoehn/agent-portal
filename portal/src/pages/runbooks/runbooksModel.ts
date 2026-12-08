import type { EvidencePart } from '@connorhoehn/ui-components/shared';
import { runbookDisplayTitle } from './runbookTitles.ts';
// Pure model of the Runbooks destination:
// hrefs, list grouping, health, proposal rows, evidence sentences, the step markers
// derived from applications, the honest messages for the API's refusals, the
// markdown guard and the redirect from the retired /iq/distillation tree.
// No React; relative imports carry their `.ts` so `node --test` runs it.
import { collectionCommandAdapter, resolveCollectionTarget } from '../../components/collections/collectionCommands.ts';
import type { CollectionCommandAdapter } from '../../components/collections/CollectionCommandHost.tsx';
import { NO_NAMES, type Names } from './runbookNames.ts';
import type {
  HealthStatus, LintFinding, LoopEvidence, Proposal, RunbookApplication, RunbookEvidence, RunbookRow, RunbookScope, ScopeKind,
} from './types.ts';

export const RUNBOOKS = '/iq/runbooks';
export const runbookHref = (id: string, tab?: RecordTab | null) => `${RUNBOOKS}/${encodeURIComponent(id)}${tab && tab !== 'read' ? `?tab=${tab}` : ''}`;
export const proposalsHref = () => `${RUNBOOKS}/proposals`;
export const proposalHref = (id: string) => `${RUNBOOKS}/proposals/${encodeURIComponent(id)}`;

export type RecordTab = 'read' | 'history' | 'runs' | 'suggest';
export const RECORD_TABS: readonly RecordTab[] = ['read', 'history', 'runs', 'suggest'];
export function parseTab(value: string | null): RecordTab {
  return (RECORD_TABS as readonly string[]).includes(value ?? '') ? (value as RecordTab) : 'read';
}

// ── Library ──────────────────────────────────────────────────────────────────

export const SCOPE_GROUPS: ReadonlyArray<{ id: ScopeKind; title: string }> = [
  { id: 'org', title: 'Org-wide' },
  { id: 'initiative', title: 'Initiatives' },
  { id: 'repo', title: 'Repositories' },
  { id: 'tool', title: 'Tools' },
];

/** Where a scope points, by name: an initiative's name, a repository's own name, a tool. */
export function scopeTarget(scope: RunbookScope, names: Names = NO_NAMES): string {
  if (scope.kind === 'org') return 'Whole organisation';
  if (scope.kind === 'initiative') return names.initiative(scope.ref);
  return scope.ref ?? '';
}

export function scopeLabel(scope: RunbookScope, names: Names = NO_NAMES): string {
  switch (scope.kind) {
    case 'org': return 'Whole organisation';
    case 'initiative': return `Initiative ${names.initiative(scope.ref)}`;
    case 'repo': return `Repository ${scope.ref ?? ''}`.trim();
    case 'tool': return `Tool ${scope.ref ?? ''}`.trim();
  }
}

export const HEALTH_LABEL: Record<HealthStatus, string> = { proven: 'Proven', drifting: 'Drifting', unproven: 'Unproven' };
export const HEALTH_TONE: Record<HealthStatus, 'success' | 'warning' | 'neutral'> = { proven: 'success', drifting: 'warning', unproven: 'neutral' };

export interface LibraryRow { id: string; groupId: ScopeKind; title: string; subline: string; health: HealthStatus; status: RunbookRow['status'] }

export function matchesRunbook(r: RunbookRow, q: string, names: Names = NO_NAMES): boolean {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = `${r.id} ${r.title} ${r.summary} ${r.scope.ref ?? ''} ${scopeTarget(r.scope, names)} ${r.scope.kind}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export function libraryRows(runbooks: readonly RunbookRow[], q = '', status: string | null = null, names: Names = NO_NAMES): LibraryRow[] {
  return runbooks
    .filter((r) => matchesRunbook(r, q, names) && (!status || r.status === status))
    .map((r) => ({
      id: r.id, groupId: r.scope.kind, title: runbookDisplayTitle(r.title), health: r.health.status, status: r.status,
      subline: `${scopeTarget(r.scope, names)} · v${r.current_version}${r.status !== 'published' ? ` · ${r.status}` : r.health.status === 'drifting' ? ' · drifting' : ''}${r.open_proposals ? ` · ${r.open_proposals} open` : ''}`,
    }));
}

export function libraryGroups(rows: readonly LibraryRow[]) {
  return SCOPE_GROUPS.map((g) => ({ id: g.id, title: g.title, count: rows.filter((r) => r.groupId === g.id).length })).filter((g) => g.count > 0);
}

export const STATUS_FILTERS: Record<string, string> = { published: 'published', draft: 'draft', retired: 'retired' };

export function libraryCommandAdapter(rows: readonly { id: string; title: string }[], controls: {
  setQuery(v: string): void; setStatus(v: string | null): void; refresh(): void; open(id: string): void;
}): CollectionCommandAdapter {
  return collectionCommandAdapter({ noun: 'runbooks', filters: STATUS_FILTERS }, {
    id: 'runbooks-library-commands', label: 'Runbooks',
    setQuery: controls.setQuery, setFilter: (v) => controls.setStatus(v || null), refresh: controls.refresh,
    scopeNote: 'Search matches runbook titles, summaries and scopes; status filters the list. Open uses one exact runbook ID or title. Commands never edit, accept or retire a runbook.',
    open(target) { const row = resolveCollectionTarget(target, rows); controls.open(row.id); return `Opened ${row.title}.`; },
  });
}

/** Steps with their latest outcome from the newest application of this version. */
export function stepMarkers<T extends { do: string }>(steps: readonly T[], applications: readonly RunbookApplication[], version: number) {
  const latest = [...applications].filter((a) => a.version === version).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  return steps.map((s, i) => {
    const n = i + 1;
    let status: 'done' | 'failed' | 'skipped' | undefined;
    let note: string | undefined;
    if (latest?.outcome === 'followed' || latest?.outcome === 'followed_with_deviation') status = 'done';
    else if (latest?.outcome === 'failed') {
      const at = latest.failed_at_step;
      if (at == null) status = undefined;
      else if (n < at) status = 'done';
      else if (n === at) { status = 'failed'; note = latest.note ?? 'The last run failed here.'; }
      else { status = 'skipped'; note = 'Not reached in the last run.'; }
    }
    if (latest?.outcome === 'followed_with_deviation' && latest.note && n === 1) note = latest.note;
    return { step: s, n, status, note };
  });
}

export const OUTCOME_LABEL: Record<RunbookApplication['outcome'], string> = {
  followed: 'Followed', followed_with_deviation: 'Followed with changes', failed: 'Failed', not_used: 'Not used',
};

/** `job-0001` → the run page the workspace Runs list opens it on. */
export const runPageHref = (runRef: string) => `/iq/runs/${encodeURIComponent(runRef.includes(':') ? runRef : `job:${runRef}`)}`;

/** The brief's run_ref for a /iq/runs/:id id (`job:job-0001` → `job-0001`), or null when the run is not a job. */
export function briefRefOfRun(runId: string | undefined): string | null {
  if (!runId) return null;
  return runId.startsWith('job:') ? runId.slice(4) : null;
}

// ── Proposals ────────────────────────────────────────────────────────────────

export const KIND_LABEL: Record<Proposal['kind'], string> = { new: 'New runbook', edit: 'Edit', retire: 'Retire', restore: 'Restore' };
export const PROPOSAL_STATUS_LABEL: Record<Proposal['status'], string> = { open: 'Open', accepted: 'Accepted', rejected: 'Rejected', merged: 'Merged', withdrawn: 'Withdrawn' };
export const PROPOSAL_STATUS_TONE: Record<Proposal['status'], 'info' | 'success' | 'error' | 'neutral'> = { open: 'info', accepted: 'success', rejected: 'error', merged: 'neutral', withdrawn: 'neutral' };

/** The status a person reads: a proposal that sat open past its fourteen days, or was withdrawn for it, is "Expired". */
export function proposalStatusLabel(p: Pick<Proposal, 'status' | 'expired' | 'closed_reason'>): string {
  if (p.status === 'open' && p.expired) return 'Expired';
  if (p.status === 'withdrawn' && p.closed_reason === 'expired') return 'Expired';
  return PROPOSAL_STATUS_LABEL[p.status];
}

/**
 * The status the proposal card (library ChangeReviewCard) shows: a withdrawn proposal says
 * "Withdrawn" (2.554.0), not "Rejected". A merged one stays closed without being applied.
 */
export function proposalCardStatus(p: Pick<Proposal, 'status'>): 'pending' | 'applied' | 'rejected' | 'withdrawn' {
  if (p.status === 'open') return 'pending';
  if (p.status === 'accepted') return 'applied';
  if (p.status === 'withdrawn') return 'withdrawn';
  return 'rejected';
}

/** The reject route refuses a rejection without a note, so the card asks for one up front. */
export const PROPOSAL_REJECT_REASON_REQUIRED = true;

/** Where a proposal came from, in words. */
export const SOURCE_LABEL: Record<Proposal['source']['kind'], string> = { run: 'A run', person: 'A person', system: 'The library' };

export function proposalTitle(p: Proposal, titles: ReadonlyMap<string, string>): string {
  const title = p.kind === 'new' ? p.proposed?.title ?? 'New runbook'
    : (p.runbook_id && titles.get(p.runbook_id)) || p.proposed?.title || p.runbook_id || 'Runbook';
  return runbookDisplayTitle(title);
}

export function proposalAuthor(p: Proposal, names: Names = NO_NAMES): { name: string; kind: 'human' | 'agent' } {
  if (p.source.kind === 'system') return { name: 'The library', kind: 'agent' };
  return p.source.kind === 'run'
    ? { name: names.run(p.source.run_ref), kind: 'agent' }
    : { name: names.person(p.source.person_id), kind: 'human' };
}

export interface ProposalRow { id: string; groupId: 'open' | 'decided'; title: string; subline: string; kind: Proposal['kind']; status: Proposal['status'] }

export function proposalRows(proposals: readonly Proposal[], titles: ReadonlyMap<string, string>, q = '', names: Names = NO_NAMES): ProposalRow[] {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return proposals
    .map((p): ProposalRow => ({
      id: p.id, kind: p.kind, status: p.status, groupId: p.status === 'open' ? 'open' : 'decided',
      title: proposalTitle(p, titles),
      subline: `${KIND_LABEL[p.kind]}${p.kind === 'retire' && p.retire_evidence ? ` (${p.retire_evidence.run_refs.length} ${p.retire_evidence.run_refs.length === 1 ? 'run' : 'runs'})` : ''} · ${proposalAuthor(p, names).name}${p.status !== 'open' || p.expired ? ` · ${proposalStatusLabel(p).toLowerCase()}` : ''}${p.lint.some((f) => f.severity === 'error') ? ' · lint errors' : ''}`,
    }))
    .filter((r) => terms.every((t) => `${r.id} ${r.title} ${r.subline}`.toLowerCase().includes(t)));
}

export function proposalGroups(rows: readonly ProposalRow[]) {
  return [{ id: 'open', title: 'Open' }, { id: 'decided', title: 'Decided' }]
    .map((g) => ({ ...g, count: rows.filter((r) => r.groupId === g.id).length })).filter((g) => g.count > 0);
}

export const PROPOSAL_STATUS_FILTERS: Record<string, string> = { open: 'open', accepted: 'accepted', rejected: 'rejected', merged: 'merged', withdrawn: 'withdrawn' };
export const PROPOSAL_KIND_FILTERS: Record<string, Proposal['kind']> = { new: 'new', edit: 'edit', retire: 'retire', restore: 'restore' };
export const PROPOSAL_SOURCE_FILTERS: Record<string, Proposal['source']['kind']> = { run: 'run', person: 'person', system: 'system' };

/** The proposals tab's three filters; null means "any". */
export function filterProposals(proposals: readonly Proposal[], f: { kind: string | null; source: string | null; status: string | null }): Proposal[] {
  return proposals.filter((p) => (!f.kind || p.kind === f.kind) && (!f.source || p.source.kind === f.source) && (!f.status || p.status === f.status));
}

export function proposalsCommandAdapter(rows: readonly { id: string; title: string }[], controls: {
  setQuery(v: string): void; setStatus(v: string | null): void; refresh(): void; open(id: string): void;
}): CollectionCommandAdapter {
  return collectionCommandAdapter({ noun: 'proposals', filters: PROPOSAL_STATUS_FILTERS }, {
    id: 'runbooks-proposals-commands', label: 'Proposals',
    setQuery: controls.setQuery, setFilter: (v) => controls.setStatus(v || null), refresh: controls.refresh,
    scopeNote: 'Search matches proposal titles and authors; status filters the list. Open uses one exact proposal ID or title. Commands never accept, reject or merge a proposal.',
    open(target) { const row = resolveCollectionTarget(target, rows); controls.open(row.id); return `Opened ${row.title}.`; },
  });
}

/** Who a runbook will be given to, in words ("This runbook will be given to runs in repository X"). */
export function scopeInWords(scope: RunbookScope, names: Names = NO_NAMES): string {
  switch (scope.kind) {
    case 'org': return 'This runbook will be given to runs anywhere in the organisation.';
    case 'initiative': return `This runbook will be given to runs on the initiative ${names.initiative(scope.ref)}.`;
    case 'repo': return `This runbook will be given to runs in the repository ${scope.ref ?? 'it names'}.`;
    case 'tool': return `This runbook will be given to runs that use ${scope.ref ?? 'the tool'}.`;
  }
}

export const sameScope = (a: RunbookScope, b: RunbookScope) => a.kind === b.kind && (a.ref ?? null) === (b.ref ?? null);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The evidence line at the top of Library: every figure with its count, none as a bare percentage. */
/**
 * The loop's evidence as the library's `EvidenceLine` sentences: every figure carries the count it comes from.
 * The first sentence opens with "In the last N days" (the line's `windowDays`).
 */
export function evidenceSentences(e: LoopEvidence): EvidencePart[][] {
  const out: EvidencePart[][] = [];
  if (e.runs === 0) out.push(['no run has reported.']);
  else if (e.runsGiven === 0) out.push([{ of: e.runs, unit: 'run' }, 'reported and none was given a runbook.']);
  else {
    out.push([{ count: e.runsGiven, of: e.runs, unit: 'run' }, `${e.runsGiven === 1 ? 'was' : 'were'} given a runbook.`]);
    out.push(e.runsSaidFollowed > 0
      ? ['Of those,', { count: e.runsSaidFollowed, of: e.runsGiven, unit: 'run' }, 'said they followed one, and', { count: e.runsSaidFollowedDone, of: e.runsSaidFollowed, unit: 'run' }, 'finished done.']
      : ['Of those,', { count: 0, of: e.runsGiven, unit: 'run' }, 'said they followed one.']);
  }
  const p = e.proposalsFromRuns;
  out.push(['Proposals from runs:', `${p.open} open, ${p.accepted} accepted, ${p.rejected} rejected, ${p.withdrawn} withdrawn or expired of`, { of: p.total, unit: 'proposal' }, 'filed.']);
  return out;
}

const minutes = (s: number | null) => (s == null ? 'no recorded time' : `${Math.round(s / 60)} min`);
const dollars = (n: number | null, runs: number) => (n == null ? 'no cost figure' : `$${n.toFixed(2)} over ${plural(runs, 'run')}`);

/** One runbook's evidence in sentences; the comparison only when the read returned one (five runs on each side). */
export function runbookEvidenceSentences(e: RunbookEvidence): string[] {
  if (e.given === 0) return [`No run in the last ${e.windowDays} days was given this runbook.`];
  const f = e.followed;
  const out = [
    `In the last ${e.windowDays} days ${plural(e.given, 'run')} ${e.given === 1 ? 'was' : 'were'} given it: ${f.yes} said they followed it, ${f.partly} partly, ${f.no} did not, ${f.unsaid} did not say.`,
    `${e.followedDone} of the ${f.yes + f.partly} that followed it finished done.`,
  ];
  const c = e.comparison;
  if (c.available) {
    out.push(`Against ${plural(c.withoutRunbook.runs, 'similar run')} given no runbook: median time ${minutes(c.withRunbook.medianDurationS)} with it (${plural(c.withRunbook.runs, 'run')}) and ${minutes(c.withoutRunbook.medianDurationS)} without it; mean cost ${dollars(c.withRunbook.meanCostUsd, c.withRunbook.costRuns)} with it and ${dollars(c.withoutRunbook.meanCostUsd, c.withoutRunbook.costRuns)} without it.`);
  }
  return out;
}

/** The diff text in the shape DiffViewer parses (a `diff --git` header over the API's ---/+++ hunks). */
export function viewerDiff(text: string | null | undefined, name: string): string {
  const t = (text ?? '').trim();
  if (!t) return '';
  return /^diff --git/m.test(t) ? t : `diff --git a/${name} b/${name}\n${t}\n`;
}

export function lintCounts(findings: readonly LintFinding[]) {
  return { errors: findings.filter((f) => f.severity === 'error').length, warnings: findings.filter((f) => f.severity === 'warning').length };
}

/**
 * The problems a refused proposal lists, one line each. A parse refusal sends
 * `{ line, message }` objects and a files refusal sends strings; anything else
 * is dropped rather than handed to React as a child (audit WB-34).
 */
export function problemLines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p): string[] => {
    if (typeof p === 'string') return p.trim() ? [p] : [];
    if (p && typeof p === 'object' && typeof (p as { message?: unknown }).message === 'string') {
      const { line, message } = p as { line?: unknown; message: string };
      return [typeof line === 'number' ? `line ${line}: ${message}` : message];
    }
    return [];
  });
}

/** What a refused write says, in the reader's words. Never a bare status. */
export function refusalMessage(status: number, code: string | undefined, fallback: string | null): string {
  if (code === 'MASQUERADING' || (status === 403 && /masquerad/i.test(fallback ?? ''))) return 'You are viewing as someone else, so proposals and decisions are switched off. Stop masquerading to continue.';
  if (code === 'RETIRED') return 'This runbook is retired, so nothing can be accepted onto it. Reject the proposal, or merge it into a published runbook.';
  if (code === 'VERSION_CONFLICT' || (status === 409 && /written against/i.test(fallback ?? ''))) return 'This runbook changed since the proposal was written. Review the new diff, then ask for a fresh proposal.';
  if (code === 'PROPOSAL_CLOSED') return 'Someone already decided this proposal. Reload to see the decision.';
  if (code === 'SELF_ACCEPT') return 'You cannot decide your own proposal; another reviewer has to.';
  if (code === 'OUT_OF_SCOPE') return fallback ?? 'You are not a reviewer for this runbook’s scope.';
  if (code === 'EXPIRED') return 'This proposal expired: nobody decided it in fourteen days. Ask for a fresh one.';
  if (code === 'SCRIPTS_UNREAD') return 'Tick each script to say you read it before accepting.';
  if (code === 'WIDEN_UNCONFIRMED') return 'Giving this runbook a wider scope than its run needs a separate confirmation.';
  if (code === 'LINT') return 'The proposal has lint errors, so it cannot be accepted until they are fixed.';
  if (status === 403) return fallback ?? 'You do not have permission for this action.';
  return fallback ?? `The request failed (HTTP ${status}).`;
}

// ── Files ────────────────────────────────────────────────────────────────────

export const shortSha = (sha: string) => sha.slice(0, 12);

/** 0 B, 812 B, 1.4 KB, 2.0 MB: the unit a reader expects, one decimal above bytes. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** 'script' for an executable (755) file, else 'file'. */
export const fileModeLabel = (mode: string) => (mode === '755' ? 'script' : 'file');

/** The label for what kind of file this is, from its extension. Display only; the viewer always renders as text. */
export function fileLanguageLabel(path: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const map: Record<string, string> = { md: 'Markdown', sh: 'Shell', bash: 'Shell', py: 'Python', js: 'JavaScript', mjs: 'JavaScript', ts: 'TypeScript', json: 'JSON', yml: 'YAML', yaml: 'YAML', sql: 'SQL', txt: 'Text', toml: 'TOML' };
  return map[ext] ?? (ext ? ext.toUpperCase() : 'Text');
}

/** "+12 −3 · 2 files (1 added, 1 modified)" for the proposal's file diff. */
export function filesDiffSummary(d: { added: number; removed: number; files: ReadonlyArray<{ status: string }> }): string {
  const by = new Map<string, number>();
  for (const f of d.files) if (f.status !== 'unchanged') by.set(f.status, (by.get(f.status) ?? 0) + 1);
  const n = [...by.values()].reduce((a, b) => a + b, 0);
  const parts = [...by.entries()].map(([k, c]) => `${c} ${k}`).join(', ');
  return `+${d.added} −${d.removed} · ${n} ${n === 1 ? 'file' : 'files'}${parts ? ` (${parts})` : ''}`;
}

export const SECTION_KIND_LABEL: Record<string, string> = {
  framing: 'Framing', work_item: 'The task', initiative: 'The project', decisions: 'Decisions', runbook: 'Runbook', skill_library: 'Org skills', how_to_report: 'How to report back',
};

// ── Markdown from people and boxes ───────────────────────────────────────────

/**
 * Runbook, proposal and brief markdown is written by people and boxes. The
 * library's MarkdownView already drops raw HTML (shown as text) and refuses
 * javascript:/data: URLs; this closes the one gap left: images would make the
 * reader's browser fetch a URL the author chose. Images become their alt text,
 * outside fenced code (code stays verbatim).
 */
export function guardMarkdown(markdown: string): string {
  const parts = markdown.split(/(^```[\s\S]*?^```[^\n]*$)/m);
  return parts.map((part, i) => (i % 2 === 1 ? part : part
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => (alt ? `(image omitted: ${alt})` : '(image omitted)'))
    .replace(/!\[([^\]]*)\]\[[^\]]*\]/g, (_m, alt: string) => (alt ? `(image omitted: ${alt})` : '(image omitted)'))
    .replace(/<img\b[^>]*>/gi, '(image omitted)'))).join('');
}

// ── The retired /iq/distillation tree ────────────────────────────────────────

/** Old Distillation artifact id → the seeded runbook it is now. */
export const ARTIFACT_RUNBOOK: Readonly<Record<string, string>> = {
  'art-004': 'rb-auth-pr-csrf-gate', 'art-009': 'rb-sso-new-origin', 'art-010': 'rb-tenant-cutover',
};

/** Where a retired /iq/distillation URL now lives. Review → Proposals, a known guide → its runbook, everything else → the Library. */
export function distillationRedirect(pathname: string, search = ''): string {
  const params = new URLSearchParams(search);
  const page = pathname.replace(/^\/iq\/distillation\/?/, '').split('/')[0] ?? '';
  if (page === 'review') return proposalsHref();
  const item = params.get('item');
  const runbook = item ? ARTIFACT_RUNBOOK[item] : undefined;
  if (runbook) return runbookHref(runbook);
  return RUNBOOKS;
}

// ── Writing a runbook by hand ────────────────────────────────────────────────

/** The sections a hand-written runbook starts from, in the canonical headings the server reads. */
export const NEW_RUNBOOK_BODY_STARTER = [
  // Every bullet carries text: the server's parser refuses an empty "- " under "## Use when" (audit WB-34).
  '## Use when', '', '- When the situation that calls for it comes up', '',
  '## Steps', '', '1. **Do the first thing**', '   ```sh', '   command', '   ```', '   Expect what you should see', '',
  '## Verify', '', '- How you know it worked',
].join('\n');

export interface NewRunbookDraft {
  name: string; description: string; scopeKind: 'repo' | 'initiative'; scopeRef: string; body: string; rationale: string;
  /** W-13 (WB-39): the work item it came from; the server takes its initiative as the proposal's area only when the proposer is on it. */
  workItemId?: string;
}

/** The request body for a person's `new` proposal, or the one thing missing from the form. */
export function newRunbookRequest(d: NewRunbookDraft): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const name = d.name.trim();
  const description = d.description.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Give the runbook a name.' };
  if (!description) return { ok: false, error: 'Describe what the runbook is for in a sentence.' };
  if (!d.scopeRef.trim()) return { ok: false, error: d.scopeKind === 'repo' ? 'Name the repository it applies to.' : 'Choose the initiative it applies to.' };
  if (!d.body.trim()) return { ok: false, error: 'Write the runbook body.' };
  if (!d.rationale.trim()) return { ok: false, error: 'Say why this runbook is worth keeping.' };
  return {
    ok: true,
    body: {
      kind: 'new',
      markdown: `# ${name.replace(/\s+/g, ' ')}\n\n${description}\n\n${d.body.trim()}\n`,
      rationale: d.rationale.trim(),
      scope: { kind: d.scopeKind, ref: d.scopeRef.trim() },
      ...(d.workItemId ? { source: { work_item_id: d.workItemId } } : {}),
    },
  };
}

/**
 * Ledger W-10 (audit WB-36): what a run said of a runbook it was given. `no` is what a run says of a runbook
 * that did not apply to its change; `partly` is a departure, with the step and the reason beside it.
 */
export function runbookSaid(followed: 'yes' | 'partly' | 'no' | null, loaded = false): { label: string; tone: 'success' | 'warning' | 'neutral' } {
  if (followed === 'yes') return { label: 'Followed it', tone: 'success' };
  if (followed === 'partly') return { label: 'Departed from it', tone: 'warning' };
  if (followed === 'no') return { label: 'Not applicable', tone: 'neutral' };
  return { label: loaded ? 'Loaded, not reported' : 'Not said', tone: 'neutral' };
}

/**
 * Ledger W-10 (audit WB-37): a lint finding in plain words for the field it is about. `where` is the part of the
 * runbook ("Step 3", "Verify", "Roll back"); `message` is the linter's sentence with its first letter raised.
 */
export function plainLint(f: LintFinding): { where: string; message: string; error: boolean } {
  const step = /^steps\[(\d+)\]/.exec(f.path);
  const head = f.path.split(/[.[]/)[0] ?? '';
  const PART: Record<string, string> = {
    verify: 'Verify', rollback: 'Roll back', steps: 'Steps', summary: 'Summary', title: 'Title', use_when: 'Use when',
    not_for: 'Not for', files: 'Files', frontmatter: 'Frontmatter', description: 'Description', name: 'Name',
  };
  const where = step ? `Step ${Number(step[1]) + 1}` : PART[head] ?? (head ? head.charAt(0).toUpperCase() + head.slice(1).replace(/_/g, ' ') : 'The runbook');
  return { where, message: f.message.charAt(0).toUpperCase() + f.message.slice(1), error: f.severity === 'error' };
}
