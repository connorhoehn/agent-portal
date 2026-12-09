// Decision rules (lane access, 8 December): policies that decide, beside the
// separation-of-duties pairs in access-policies.ts. A rule either approves a
// request with no person (auto-approve), or adds deciders to it (a minimum
// number of approvers, or "the manager is never the only approver"). Every rule
// is tried against past requests before it is turned on (lib/access/decision-rules.ts
// simulateRule), and filing a request runs the enabled ones (routes/access.ts fileRequest).
//
// Registered, so `POST /api/__mock/reset` restores it; with a durable store it is
// the ninth Access table (`rules`).

import { clock, defineFixture } from './core/index.js';
import type { AccessDuration, ResourceFacts } from '../lib/access/types.js';

export type DecisionRuleKind = 'auto-approve' | 'min-approvers' | 'manager-not-sole';

/** Which requests a rule applies to. Every field present must match; an empty match is every request. */
export interface RuleMatch {
  levels?: Array<ResourceFacts['level']>;
  environments?: Array<ResourceFacts['environment']>;
  /** Only resources in these systems. */
  systems?: string[];
  /** Only when the beneficiary works in the resource's owning team. */
  owningTeam?: boolean;
  /** Only grants no longer than this many days (standing never matches). */
  maxDays?: number;
  /** Only system resources (true) — the default for auto-approve. */
  resourcesOnly?: boolean;
}

export interface AccessRuleRow {
  id: string;
  title: string;
  kind: DecisionRuleKind;
  match: RuleMatch;
  /** `min-approvers`: how many distinct people must approve. */
  minApprovers?: number | null;
  /** Off until its author has tried it against past requests and turned it on. */
  enabled: boolean;
  /** The instruction it was written from, in the author's words. */
  instruction: string;
  /** The last trial against past requests: when, and what it said. */
  lastTrial?: { at: string; summary: string } | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

const rule = (id: string, title: string, kind: DecisionRuleKind, match: RuleMatch, instruction: string, ageDays: number, extra: Partial<AccessRuleRow> = {}): AccessRuleRow => ({
  id, title, kind, match, minApprovers: null, enabled: true, instruction, lastTrial: null,
  createdBy: 'u-priya', createdAt: clock.daysAgo(ageDays), updatedAt: clock.daysAgo(ageDays), updatedBy: 'u-priya', ...extra,
});

export const accessRulesFixture = defineFixture<AccessRuleRow>({
  key: 'access.rules',
  scenarios: {
    default: () => [
      rule('rule-0001', 'Auto-approve read access for the owning team, up to 14 days', 'auto-approve',
        { levels: ['read'], owningTeam: true, maxDays: 14, resourcesOnly: true },
        'auto-approve read access for the owning team up to 14 days', 45,
        { lastTrial: { at: clock.daysAgo(45), summary: 'Would have auto-approved 6 of the last 30 days\' 19 requests; none of the 6 was later revoked.' } }),
      rule('rule-0002', 'Two approvers for production write', 'min-approvers',
        { levels: ['write', 'admin'], environments: ['production'], resourcesOnly: true },
        'two approvers for production write', 60, { minApprovers: 2 }),
      rule('rule-0003', 'The requester\'s manager is never the only approver', 'manager-not-sole', {},
        'the requester\'s manager cannot be the only approver', 60),
    ],
    empty: () => [],
  },
});

/** A request's duration in days, or null for standing. */
export const durationDays = (d: AccessDuration): number | null =>
  d === 'standing' ? null : d.endsWith('h') ? parseInt(d, 10) / 24 : parseInt(d, 10);
