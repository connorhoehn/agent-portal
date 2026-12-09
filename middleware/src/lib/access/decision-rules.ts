// Policies that decide (lane access, 8 December): the decision rules of
// mock/access-rules.ts applied to one request, tried against past requests, and
// written from one instruction.
//
//   * auto-approve — the request is approved by the rule, no person deciding, and
//     provisioned at once; the trail names the rule.
//   * min-approvers — the chain gets enough steps that N distinct people approve
//     (an access-admin step is added); routes/access.ts refuses a person deciding
//     two steps of one request.
//   * manager-not-sole — when the beneficiary's manager would be every step's
//     only decider (they also own the resource), an access-admin step is added.
//
// Pure: the caller passes the rows and the directory.

import type { AccessCatalogRow } from '../../mock/access-catalog.js';
import type { AccessRequestRow } from '../../mock/access-requests.js';
import { durationDays, type AccessRuleRow, type DecisionRuleKind, type RuleMatch } from '../../mock/access-rules.js';
import { stepCandidates } from './chain.js';
import type { AccessDirectory, AccessDuration, DirectoryUser, StepKind } from './types.js';

export interface RuleInput {
  item: AccessCatalogRow;
  beneficiary: DirectoryUser | null;
  duration: AccessDuration;
  kinds: StepKind[];
}

export interface RuleEffect {
  kinds: StepKind[];
  autoApprovedBy: AccessRuleRow | null;
  /** One plain sentence per rule that changed something. */
  notes: string[];
  /** The rules that added a decider. */
  tightenedBy: AccessRuleRow[];
}

/** Does the rule's match cover this request? */
export function ruleMatches(rule: Pick<AccessRuleRow, 'match' | 'kind'>, input: Omit<RuleInput, 'kinds'>, dir: AccessDirectory): boolean {
  const m = rule.match;
  const res = input.item.resource ?? null;
  const resourcesOnly = m.resourcesOnly ?? rule.kind === 'auto-approve';
  if (resourcesOnly && !res) return false;
  if (m.levels?.length && (!res || !m.levels.includes(res.level))) return false;
  if (m.environments?.length && (!res || !m.environments.includes(res.environment))) return false;
  if (m.systems?.length && (!res || !m.systems.some((s) => s.toLowerCase() === res.system.toLowerCase()))) return false;
  if (m.owningTeam) {
    const team = dir.teamOf?.(input.beneficiary?.personId ?? null) ?? null;
    if (!res || !team || team !== res.owningTeam) return false;
  }
  if (m.maxDays != null) {
    const days = durationDays(input.duration);
    if (days === null || days > m.maxDays) return false;
  }
  return true;
}

/** The enabled rules applied to a request about to be filed. A sensitive item is never auto-approved. */
export function applyRules(rules: readonly AccessRuleRow[], input: RuleInput, dir: AccessDirectory): RuleEffect {
  let kinds = [...input.kinds];
  const notes: string[] = [];
  const tightenedBy: AccessRuleRow[] = [];
  const live = rules.filter((r) => r.enabled);
  for (const r of live.filter((x) => x.kind !== 'auto-approve')) {
    if (!ruleMatches(r, input, dir)) continue;
    if (r.kind === 'min-approvers') {
      const need = Math.max(1, r.minApprovers ?? 2);
      if (kinds.length < need && !kinds.includes('access-admin')) {
        kinds = [...kinds, 'access-admin'];
        notes.push(`"${r.title}" adds an access admin, so ${need} people approve.`);
        tightenedBy.push(r);
      }
    } else if (r.kind === 'manager-not-sole' && kinds.includes('manager') && !kinds.includes('access-admin')) {
      const manager = dir.managerOf(input.beneficiary?.personId ?? null);
      const others = kinds.filter((k) => k !== 'manager')
        .flatMap((k) => stepCandidates(k, input.item, input.beneficiary, dir))
        .filter((u) => u.personId !== manager && u.id !== input.beneficiary?.id);
      if (!others.length) {
        kinds = [...kinds, 'access-admin'];
        notes.push(`"${r.title}": the manager would decide alone, so an access admin decides too.`);
        tightenedBy.push(r);
      }
    }
  }
  const auto = !input.item.sensitive && !tightenedBy.length
    ? live.find((r) => r.kind === 'auto-approve' && ruleMatches(r, input, dir)) ?? null : null;
  if (auto) notes.push(`"${auto.title}" approves it at once.`);
  return { kinds, autoApprovedBy: auto, notes, tightenedBy };
}

export interface Trial {
  window: { from: string; to: string; days: number };
  considered: number;
  matched: number;
  /** For an auto-approve rule: of the matched, how many a person later rejected, and how many were revoked after being granted. */
  rejectedByPeople: number;
  revokedLater: number;
  summary: string;
  examples: Array<{ requestId: string; title: string; outcome: string }>;
}

const KIND_VERB: Record<DecisionRuleKind, string> = {
  'auto-approve': 'auto-approved', 'min-approvers': 'added a second approver to', 'manager-not-sole': 'added an approver beside the manager on',
};

/** Try a rule against the grant requests submitted in the last `days` days. Writes nothing. */
export function simulateRule(
  rule: Pick<AccessRuleRow, 'kind' | 'match' | 'minApprovers' | 'title'>, requests: readonly AccessRequestRow[], catalog: readonly AccessCatalogRow[],
  dir: AccessDirectory, now: string, names: (userId: string) => string, days = 30,
): Trial {
  const from = new Date(Date.parse(now) - days * 86_400_000).toISOString();
  const considered = requests.filter((r) => r.kind === 'grant' && !r.breakGlass && r.submittedAt >= from && r.submittedAt <= now);
  const matched = considered.filter((r) => {
    const item = catalog.find((i) => i.id === r.itemId);
    if (!item) return false;
    const beneficiary = dir.users.find((u) => u.id === r.beneficiaryId) ?? null;
    if (rule.kind === 'auto-approve' && item.sensitive) return false;
    return ruleMatches(rule, { item, beneficiary, duration: r.duration }, dir);
  });
  const rejectedByPeople = matched.filter((r) => r.status === 'rejected').length;
  const revokedLater = matched.filter((r) => r.status === 'revoked').length;
  const verb = KIND_VERB[rule.kind];
  const month = days === 30 ? 'the last 30 days\'' : `the last ${days} days'`;
  let summary = `This would have ${verb} ${matched.length} of ${month} ${considered.length} requests.`;
  if (rule.kind === 'auto-approve' && matched.length) {
    summary += rejectedByPeople || revokedLater
      ? ` Careful: people rejected ${rejectedByPeople} of those and ${revokedLater} were revoked after being granted.`
      : ' None of them was rejected or later revoked.';
  }
  return {
    window: { from, to: now, days }, considered: considered.length, matched: matched.length, rejectedByPeople, revokedLater, summary,
    examples: matched.slice(0, 8).map((r) => ({
      requestId: r.id, title: `${names(r.beneficiaryId)}: ${catalog.find((i) => i.id === r.itemId)?.title ?? r.itemId}`,
      outcome: r.status === 'active' || r.status === 'expired' ? 'was approved by people' : `was ${r.status}`,
    })),
  };
}

const LEVEL_WORDS: Array<[RegExp, RuleMatch['levels']]> = [
  [/\bread(?:-only| only)?\b/i, ['read']], [/\badmin\b/i, ['admin']], [/\bwrite\b/i, ['write', 'admin']],
];

/** A rule from one instruction ("auto-approve read access for the owning team up to 7 days"), or a line saying what is missing. */
export function parseRuleInstruction(text: string, systems: readonly string[]): { rule: Omit<AccessRuleRow, 'id' | 'createdBy' | 'createdAt' | 'updatedAt' | 'updatedBy'> } | { missing: string } {
  const t = text.trim();
  const match: RuleMatch = {};
  for (const [re, levels] of LEVEL_WORDS) if (re.test(t)) { match.levels = levels; break; }
  if (/\bproduction|\bprod\b/i.test(t)) match.environments = ['production'];
  else if (/\bstaging\b/i.test(t)) match.environments = ['staging'];
  if (/\b(?:owning|own|their own|same) team\b/i.test(t)) match.owningTeam = true;
  const max = /\bup to (\d+|a|one|two|three|four)\s*(day|days|week|weeks|month|months)\b/i.exec(t);
  if (max) {
    const n = /^\d+$/.test(max[1]!) ? parseInt(max[1]!, 10) : ({ a: 1, one: 1, two: 2, three: 3, four: 4 } as Record<string, number>)[max[1]!.toLowerCase()] ?? 1;
    const unit = max[2]!.toLowerCase().startsWith('week') ? 7 : max[2]!.toLowerCase().startsWith('month') ? 30 : 1;
    match.maxDays = n * unit;
  }
  const named = systems.filter((s) => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t));
  if (named.length) match.systems = named;
  const title = t.charAt(0).toUpperCase() + t.slice(1).replace(/[.\s]+$/, '');
  if (/\bauto[- ]?approve|\bapprove automatically|\bno approval needed\b/i.test(t)) {
    match.resourcesOnly = true;
    if (match.maxDays == null) return { missing: 'Say how long an auto-approved grant may last, for example "up to 7 days".' };
    return { rule: { title, kind: 'auto-approve', match, minApprovers: null, enabled: false, instruction: t, lastTrial: null } };
  }
  const two = /\b(two|2|three|3)\s+(?:approvers|approvals|people)\b/i.exec(t);
  if (two) {
    const n = /two|2/i.test(two[1]!) ? 2 : 3;
    match.resourcesOnly = true;
    return { rule: { title, kind: 'min-approvers', match, minApprovers: n, enabled: false, instruction: t, lastTrial: null } };
  }
  if (/\bmanager\b.*\b(?:only|sole|alone)\b|\b(?:only|sole)\b.*\bmanager\b/i.test(t)) {
    return { rule: { title, kind: 'manager-not-sole', match: {}, minApprovers: null, enabled: false, instruction: t, lastTrial: null } };
  }
  return { missing: 'I can write three kinds of rule: auto-approve (say which access and up to how long), a number of approvers ("two approvers for production write"), or "the manager is never the only approver".' };
}

/** The rule in one plain line, for cards and tables. */
export function describeRule(r: Pick<AccessRuleRow, 'kind' | 'match' | 'minApprovers'>): string {
  const m = r.match;
  const what = [m.levels?.length ? (m.levels.includes('read') ? 'read' : m.levels.join(' or ')) : null, m.environments?.join(' or '), m.systems?.join(', ')].filter(Boolean).join(' ');
  const scope = `${what ? `${what} ` : ''}access${m.owningTeam ? ' for people in the owning team' : ''}${m.maxDays != null ? `, up to ${m.maxDays} day${m.maxDays === 1 ? '' : 's'}` : ''}`;
  if (r.kind === 'auto-approve') return `Approves ${scope} with no person deciding; sensitive items always go to people.`;
  if (r.kind === 'min-approvers') return `${r.minApprovers ?? 2} different people approve ${scope}.`;
  return 'When the requester\'s manager would decide alone, an access admin decides too.';
}
