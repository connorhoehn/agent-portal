// Role registry derived from the Cedar seed files, so the capabilities shown
// in the Identity UI are the ones actually enforced — no second hand-written
// source of truth to drift. Labels/summaries are presentation-only and live in
// the small static map below.

import { readFileSync, existsSync } from 'node:fs';
import { manifestRoleFiles } from './tenant-roles.js';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface RoleDefinition {
  id: string;
  tenant: string | null; // null = cross-tenant (admin)
  label: string;
  summary: string;
  capabilities: string[];
}

const PRESENTATION: Record<string, { label: string; summary: string }> = {
  member: { label: 'Member', summary: 'Rank-and-file IC. Search the org, see basic profile pages.' },
  sme: { label: 'SME', summary: 'Subject-matter expert on initiatives. Dispatches agent work against a granted budget envelope.' },
  'program-owner': { label: 'Program Owner', summary: 'Solution/program owner. Runs the delivery cadence — sprints, bots, the whole board — and allocates the monthly budget and sprint envelopes on the initiatives they own. No leaderboard access, no identity admin, and never transaction approval.' },
  'org-leader': { label: 'Org Leader', summary: 'VPs / Directors. Full org visibility, leaderboards, and transaction approval over $10k.' },
  'hr-admin': { label: 'HR Admin', summary: 'People Ops. Sees salary + performance, edits guardrails/policies, manages users and ingest.' },
  assessor: { label: 'Assessor', summary: 'Scores dimensions and manages submission intake. No exception approval or report publishing.' },
  'lead-assessor': { label: 'Lead Assessor', summary: 'Approves N/A exceptions, publishes reports, curates the assessment knowledge base.' },
  'program-lead': { label: 'Program Lead', summary: 'Owns the assessment program — rubric target level, configuration, and user management.' },
  participant: { label: 'Participant', summary: 'Member of the social tenant. Posts in channels and DMs, starts and joins calls. No moderation.' },
  moderator: { label: 'Moderator', summary: 'Manages the social tenant\'s channels, teams and recordings. No tenant configuration.' },
  'community-admin': { label: 'Community Admin', summary: 'Owns the social tenant — configuration, moderation and its users.' },
  author: { label: 'Author', summary: 'Records who approves a definition\'s steps, dry-runs and re-runs workflows. Definitions are written where they live (Bots, the Agent library, Runbooks, Assessment). Never approves a step or promotes a workflow.' },
  operator: { label: 'Operator', summary: 'Dry-runs and re-runs workflows, promotes a passed workflow to a skill, approves waiting steps and cancels runs. Never writes the definition they approve.' },
  'pipeline-admin': { label: 'Pipeline Admin', summary: 'An operator plus the pipelines tenant\'s configuration and users.' },
  requester: { label: 'Requester', summary: 'Browses the access catalog and requests access for themselves. Never decides a request.' },
  approver: { label: 'Approver', summary: 'A requester who also decides the approval steps they are eligible for — never their own request, never configuration or a hand-written grant.' },
  'access-admin': { label: 'Access Admin', summary: 'An approver plus the access catalog, separation-of-duties policies, manual revoke and the tenant\'s users.' },
  recruiter: { label: 'Recruiter', summary: 'Owns openings, candidates, assignment and scheduling in the interviews tenant, and sees all of it. Never conducts an interview or decides a stage.' },
  interviewer: { label: 'Interviewer', summary: 'Sees only the interviews assigned to them, with that candidate and opening, and conducts and scores them.' },
  'hiring-manager': { label: 'Hiring Manager', summary: 'Sees their own openings and everything on them, and decides each candidate\'s next stage.' },
  admin: { label: 'Admin', summary: 'Cross-tenant platform operator. Full access; the only role that can masquerade.' },
};

function seedsDir(): string {
  for (const candidate of [
    join(__dirname, '..', '..', 'seeds'),
    join(__dirname, '..', 'seeds'),
    '/app/seeds',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Cannot locate middleware/seeds/ directory');
}

/** Extract the action ids from every `permit` block in a Cedar role file. */
function permittedActions(cedar: string): string[] {
  const noComments = cedar.replace(/\/\/[^\n]*/g, '');
  const actions = new Set<string>();
  for (const permitBlock of noComments.split(/\bpermit\b/).slice(1)) {
    // Ignore forbid blocks that follow; capture only up to the closing `;`.
    const stmt = permitBlock.split(';')[0] ?? '';
    // Unconstrained action (the admin blanket permit) → wildcard.
    if (/,\s*action\s*,/.test(stmt)) return ['*'];
    for (const m of stmt.matchAll(/OrgIQ::Action::"([^"]+)"/g)) actions.add(m[1]!);
  }
  return [...actions];
}

let _cache: RoleDefinition[] | null = null;

export function roleRegistry(): RoleDefinition[] {
  if (_cache) return _cache;
  // The role files tenants/manifest.json registers (DE-29; lib/tenant-roles.ts).
  const out: RoleDefinition[] = manifestRoleFiles(join(seedsDir(), 'roles')).map(({ role, tenant, path }) => ({
    id: role,
    tenant,
    capabilities: permittedActions(readFileSync(path, 'utf8')),
    ...(PRESENTATION[role] ?? { label: role, summary: '' }),
  }));
  _cache = out.sort((a, b) => (a.tenant ?? '').localeCompare(b.tenant ?? '') || a.id.localeCompare(b.id));
  return _cache;
}
