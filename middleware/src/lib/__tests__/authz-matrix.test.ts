// Regression lock on the role -> capability matrix defined by the SEED Cedar
// policies. This session materially reworked the authorization model (added
// ManageSprints, ManageIngest gating, grant-scoped DispatchAgentRun, an
// org-leader ApproveTransaction threshold, etc.), and there was no test that
// pinned the resulting matrix — a stray edit to a `.cedar` seed could silently
// widen or narrow a role's authority.
//
// SOURCE OF TRUTH — why we parse the `.cedar` seeds directly here:
//   - middleware/src/lib/role-registry.ts is the *production* derivation of
//     this matrix, but it reads `import.meta.url` at module scope (and stats
//     the seeds dir on load). Under ts-jest's CommonJS transform that is not
//     importable — every existing test that touches it MOCKS it out
//     (see routes/__tests__/identity.test.ts). Importing it here would test a
//     mock, not the policies.
//   - So this test reads the SAME seed files role-registry.ts reads and
//     replicates its exact enforcement-derivation logic (`permittedActions`),
//     keeping the derivation dependency-free (the design intent behind
//     lib/cedar-parse.ts). If role-registry.ts's parser and this one ever
//     disagree, that is itself a signal worth catching.
//
// This test performs NO network / AVP / supertest work: it is pure filesystem
// reads + string parsing, so it is fully deterministic offline.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Locate middleware/seeds/ from this test's directory, with the same fallback
// shape role-registry.ts uses so the test survives a dist-test transform.
// ---------------------------------------------------------------------------
function seedsDir(): string {
  for (const candidate of [
    join(__dirname, '..', '..', '..', 'seeds'), // src/lib/__tests__ -> middleware/seeds
    join(__dirname, '..', '..', 'seeds'),
    join(process.cwd(), 'seeds'),
    '/app/seeds',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Cannot locate middleware/seeds/ directory from the test');
}

// ---------------------------------------------------------------------------
// Parsing — mirrors role-registry.ts `permittedActions` exactly.
//   * strips `//` comments
//   * splits on the `permit` keyword; a `forbid` block is never a grant
//   * an unconstrained `action,` (the admin blanket permit) is a wildcard
//   * otherwise collects every OrgIQ::Action::"X" inside the permit statement
// ---------------------------------------------------------------------------
function permittedActions(cedar: string): string[] {
  const noComments = cedar.replace(/\/\/[^\n]*/g, '');
  const actions = new Set<string>();
  for (const permitBlock of noComments.split(/\bpermit\b/).slice(1)) {
    const stmt = permitBlock.split(';')[0] ?? '';
    if (/,\s*action\s*,/.test(stmt)) return ['*']; // admin blanket permit
    for (const m of stmt.matchAll(/OrgIQ::Action::"([^"]+)"/g)) actions.add(m[1]!);
  }
  return [...actions];
}

/** Action ids that appear inside `forbid` statements (explicit denials). */
function forbiddenActions(cedar: string): string[] {
  const noComments = cedar.replace(/\/\/[^\n]*/g, '');
  const actions = new Set<string>();
  for (const forbidBlock of noComments.split(/\bforbid\b/).slice(1)) {
    const stmt = forbidBlock.split(';')[0] ?? '';
    for (const m of stmt.matchAll(/OrgIQ::Action::"([^"]+)"/g)) actions.add(m[1]!);
  }
  return [...actions];
}

/** Every action id referenced ANYWHERE in a policy (permit + forbid). */
function referencedActions(cedar: string): string[] {
  const noComments = cedar.replace(/\/\/[^\n]*/g, '');
  const actions = new Set<string>();
  for (const m of noComments.matchAll(/OrgIQ::Action::"([^"]+)"/g)) actions.add(m[1]!);
  return [...actions];
}

interface Role {
  id: string;
  tenant: string | null; // null = cross-tenant (admin)
  source: string;
  cedar: string;
  granted: string[];
  forbidden: string[];
}

// Load every role once, keyed by "<tenant|*>/<id>".
function loadRoles(): Map<string, Role> {
  const rolesDir = join(seedsDir(), 'roles');
  const roles = new Map<string, Role>();
  const add = (id: string, tenant: string | null, path: string) => {
    const cedar = readFileSync(path, 'utf8');
    roles.set(`${tenant ?? '*'}/${id}`, {
      id,
      tenant,
      source: path,
      cedar,
      granted: permittedActions(cedar),
      forbidden: forbiddenActions(cedar),
    });
  };
  for (const entry of readdirSync(rolesDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.cedar')) {
      add(entry.name.replace(/\.cedar$/, ''), null, join(rolesDir, entry.name));
    } else if (entry.isDirectory()) {
      for (const f of readdirSync(join(rolesDir, entry.name))) {
        if (f.endsWith('.cedar')) {
          add(f.replace(/\.cedar$/, ''), entry.name, join(rolesDir, entry.name, f));
        }
      }
    }
  }
  return roles;
}

const roles = loadRoles();
const sorted = (xs: string[]) => [...xs].sort();

function role(key: string): Role {
  const r = roles.get(key);
  if (!r) throw new Error(`Seed role not found: ${key} (have: ${[...roles.keys()].join(', ')})`);
  return r;
}

// ===========================================================================
// The matrix. Each role's granted set is asserted EXACTLY (set equality is the
// real lock: it fails on any widening AND any narrowing). Explicit has/hasn't
// spot-checks below re-state the security-critical grants for intent.
// ===========================================================================

const MATRIX: Record<string, { tenant: string | null; granted: string[] }> = {
  'orgiq/member': {
    tenant: 'orgiq',
    // ConnectLocalCompute is personal, not fleet, authority: every node a
    // member pairs is bound to their own sub, and dispatching work TO a
    // machine stays behind DispatchAgentRun.
    granted: ['Search', 'ViewOrgChart', 'ViewObservability', 'LabelFeedback', 'ConnectLocalCompute',
      // Reading what a run was told is open to everyone who can see work; deciding
      // a runbook proposal is not (ReviewRunbook, below).
      'ViewSessionBrief',
      // Comment on any work item they can read (28 November item 7).
      'ViewWorkItems',
      // Mint a voice navigator session (docs/voice-navigator-spec.md §6).
      'VoiceNavigate', 'InviteMeetingAssistant',
      // G54: anyone can be named a decider; routes/decisions.ts scopes it.
      'DecideDecision', 'RaiseDecision'],
  },
  'orgiq/sme': {
    tenant: 'orgiq',
    granted: [
      'Search', 'ViewOrgChart', 'ViewObservability', 'LabelFeedback', 'ViewWorkItems',
      // ManageDevbox is role-wide on purpose: it opens the Computers surface,
      // and lib/devbox-visibility.ts then scopes the fleet to this SME's own
      // computers plus the ones shared on initiatives they are attached to.
      // Granting the capability is not granting the fleet.
      'DispatchAgentRun', 'ManageSprints', 'ManageDevbox', 'OperateDevbox', 'EnterEnvironment',
      // Standing up template bots / loop crons for mundane work is the SME's
      // own job — the dispatch pipeline's money brakes still govern the spend.
      'ManageBots', 'ConnectLocalCompute',
      // ReviewRunbook is role-wide; routes/runbooks.ts scopes an SME to the
      // runbooks they own or whose initiative they are attached to.
      'ViewSessionBrief', 'ReviewRunbook',
      // DE-42: the agent-code authorities split out of ManageDevbox, each
      // conditioned on onInitiative (shell and task also on ownsBox).
      // ManageSdlcPolicies is deliberately absent (DE-43).
      'OpenDevboxShell', 'RunDevboxTask', 'DecideAgentChange', 'DeliverAgentChange',
      'VoiceNavigate', 'InviteMeetingAssistant', 'DecideDecision', 'RaiseDecision',
    ],
  },
  'orgiq/program-owner': {
    tenant: 'orgiq',
    granted: [
      // The solution/program owner: runs the cadence and the automations
      // across the whole board, and allocates the per-initiative budget they
      // are accountable for — same allocation authority as hr-admin and
      // org-leader. Transaction approval and the admin surface stay closed.
      // ManageBudgets only on initiatives they own (a forbid, §9 item 8a).
      'Search', 'ViewOrgChart', 'ViewObservability', 'LabelFeedback', 'ViewWorkItems',
      'DispatchAgentRun', 'ManageSprints', 'ManageBots', 'ManageBudgets',
      'ViewSessionBrief', 'ReviewRunbook', 'VoiceNavigate', 'InviteMeetingAssistant', 'DecideDecision', 'RaiseDecision', 'CreateInitiative',
    ],
  },
  'orgiq/org-leader': {
    tenant: 'orgiq',
    granted: [
      'Search', 'ViewOrgChart', 'ViewLeaderboard', 'ViewObservability', 'LabelFeedback', 'ViewWorkItems',
      'ManageCanary', 'DispatchAgentRun', 'ManageBudgets', 'ManageSprints', 'ManageBots',
      'ApproveTransaction', 'EnterEnvironment', 'ManageEnvironments', 'ConnectLocalCompute',
      'ViewSessionBrief', 'ReviewRunbook',
      // The lab's drive (11 Nov 2026): a leader who dispatches runs can start, rename,
      // stop and hand work to a lab computer. The lab's configuration (ManageDevbox)
      // and the shell (OpenDevboxShell) stay with the operators.
      'OperateDevbox', 'RunDevboxTask',
      // Start an initiative by hand (package 14 of the value sweep).
      'CreateInitiative',
      // §9 item 8b: the SDLC policy editor. The guardrail editor is admin's
      // alone since 28 November (item 6); org-leader reads it by role.
      'ManageSdlcPolicies', 'VoiceNavigate', 'InviteMeetingAssistant', 'DecideDecision', 'RaiseDecision',
    ],
  },
  'orgiq/hr-admin': {
    tenant: 'orgiq',
    granted: [
      'Search', 'ViewOrgChart', 'ViewLeaderboard', 'ViewSalary', 'ViewPerformance',
      'EditPolicy', 'EditSchema', 'ViewIdentityAdmin', 'ViewObservability',
      'LabelFeedback', 'ViewWorkItems', 'ManageIngest', 'ManageCanary', 'ManageKB', 'ManageDevbox',
      'OperateDevbox', 'ManageBots', 'ManageUsers', 'DispatchAgentRun', 'ManageBudgets', 'ManageEnvironments',
      'ConnectLocalCompute', 'ViewSessionBrief',
      // DE-42: hr-admin held all of these through ManageDevbox and keeps them
      // (losing shell/task is an open decision). It no longer edits SDLC
      // policies: that is ManageSdlcPolicies, which a devbox operator never
      // holds (§9 item 8b).
      'OpenDevboxShell', 'RunDevboxTask', 'DecideAgentChange', 'DeliverAgentChange',
      'VoiceNavigate', 'InviteMeetingAssistant', 'DecideDecision', 'RaiseDecision',
    ],
  },
  'assessment/assessor': {
    tenant: 'assessment',
    granted: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions',
      'RunAssessmentAgent', 'Search', 'LabelFeedback',
      // Voice: reads and navigation only outside orgiq and social (docs/voice-navigator-gaps.md Q1).
      'VoiceNavigate',
    ],
  },
  'assessment/lead-assessor': {
    tenant: 'assessment',
    granted: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions',
      'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageKnowledge', 'ViewObservability', 'VoiceNavigate',
      // Archive, restore and reset a team (ledger AT-3): leads and above, not the assessor.
      'ManageTeamLifecycle',
    ],
  },
  'assessment/program-lead': {
    tenant: 'assessment',
    granted: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions',
      'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageKnowledge', 'ViewObservability',
      'ManageAssessmentConfig', 'ManageUsers', 'VoiceNavigate', 'ManageTeamLifecycle',
    ],
  },
  // The social tenant (seeds/roles/social/):
  // a participant posts and calls; a moderator manages the spaces; the
  // community admin owns configuration and the tenant's users.
  'social/participant': {
    tenant: 'social',
    granted: ['ViewSocial', 'PostMessage', 'StartCall', 'VoiceNavigate', 'InviteMeetingAssistant'],
  },
  'social/moderator': {
    tenant: 'social',
    granted: ['ViewSocial', 'PostMessage', 'StartCall', 'ManageChannels', 'ManageTeams', 'ManageRecordings', 'VoiceNavigate', 'InviteMeetingAssistant'],
  },
  'social/community-admin': {
    tenant: 'social',
    granted: [
      'ViewSocial', 'PostMessage', 'StartCall', 'ManageChannels', 'ManageTeams', 'ManageRecordings',
      'ManageSocialConfig', 'ManageUsers', 'VoiceNavigate', 'InviteMeetingAssistant',
    ],
  },
  // The pipelines tenant (seeds/roles/pipelines/):
  // separation of duties between who writes a definition and who
  // approves its steps.
  'pipelines/author': {
    tenant: 'pipelines',
    granted: ['ViewPipelines', 'AuthorDefinition', 'RunPipeline', 'VoiceNavigate'],
  },
  'pipelines/operator': {
    tenant: 'pipelines',
    granted: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun', 'VoiceNavigate'],
  },
  'pipelines/pipeline-admin': {
    tenant: 'pipelines',
    granted: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun', 'ManagePipelineConfig', 'ManageUsers', 'VoiceNavigate'],
  },
  // The access tenant (seeds/roles/access/):
  // a requester asks, an approver decides but never configures or
  // writes a grant by hand, the access-admin configures and provisions.
  'access/requester': {
    tenant: 'access',
    granted: ['ViewAccess', 'RequestAccess', 'VoiceNavigate'],
  },
  'access/approver': {
    tenant: 'access',
    granted: ['ViewAccess', 'RequestAccess', 'DecideAccess', 'VoiceNavigate'],
  },
  'access/access-admin': {
    tenant: 'access',
    granted: ['ViewAccess', 'RequestAccess', 'DecideAccess', 'ManageAccessCatalog', 'ManageAccessPolicy', 'ProvisionAccess', 'ManageUsers', 'VoiceNavigate'],
  },
  // The interviews tenant (seeds/roles/interviews/, docs/interviews-tenant-plan.md
  // decision 2): every role reads the tenant (which rows is a route rule,
  // lib/interviews/scope.ts); the recruiter arranges, the interviewer conducts,
  // the hiring manager decides, and none of them holds another's authority.
  // No VoiceNavigate: the voice navigator is not offered in this tenant yet.
  'interviews/recruiter': {
    tenant: 'interviews',
    granted: ['ViewInterviews', 'ManageCandidates', 'AssignInterviews'],
  },
  'interviews/interviewer': {
    tenant: 'interviews',
    // InviteMeetingAssistant: Milo in an interview (row I3.2); the interview's policy narrows it to the lead.
    granted: ['ViewInterviews', 'ConductInterview', 'InviteMeetingAssistant'],
  },
  'interviews/hiring-manager': {
    tenant: 'interviews',
    granted: ['ViewInterviews', 'DecideCandidate'],
  },
  '*/admin': {
    tenant: null,
    granted: ['*'], // cross-tenant blanket permit
  },
};

describe('seed Cedar role -> capability matrix', () => {
  test('exactly the twenty-one seed roles exist', () => {
    expect(sorted([...roles.keys()])).toEqual(sorted(Object.keys(MATRIX)));
  });

  describe.each(Object.entries(MATRIX))('%s', (key, expected) => {
    test('is scoped to the expected tenant', () => {
      expect(role(key).tenant).toBe(expected.tenant);
    });

    test('grants exactly its expected capability set', () => {
      expect(sorted(role(key).granted)).toEqual(sorted(expected.granted));
    });
  });
});

// ---------------------------------------------------------------------------
// Security-critical positive/negative spot checks (redundant with set equality
// above, but they document intent and pinpoint the exact regression).
// ---------------------------------------------------------------------------
describe('capability boundaries that must not regress', () => {
  const has = (key: string, cap: string) => role(key).granted.includes(cap);

  test('member is a read-only IC — no dispatch, budgets, sprints, ingest, approval, masquerade', () => {
    const m = role('orgiq/member').granted;
    for (const cap of [
      'DispatchAgentRun', 'ManageBudgets', 'ManageSprints', 'ManageIngest',
      'ApproveTransaction', 'Masquerade', 'ManageUsers', 'ViewLeaderboard',
      'EnterEnvironment', 'ManageEnvironments',
    ]) {
      expect(m).not.toContain(cap);
    }
  });

  test('runbook review: member and hr-admin read briefs but never decide a proposal', () => {
    for (const r of ['orgiq/member', 'orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader', 'orgiq/hr-admin']) {
      expect(has(r, 'ViewSessionBrief')).toBe(true);
    }
    for (const r of ['orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader']) expect(has(r, 'ReviewRunbook')).toBe(true);
    for (const r of ['orgiq/member', 'orgiq/hr-admin']) expect(has(r, 'ReviewRunbook')).toBe(false);
  });

  test('deciding a decision (G54): every orgiq role holds the floor; no other tenant\'s role does', () => {
    for (const r of ['orgiq/member', 'orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader', 'orgiq/hr-admin']) expect(has(r, 'DecideDecision')).toBe(true);
    for (const [key, spec] of Object.entries(MATRIX)) if (spec.tenant && spec.tenant !== 'orgiq') expect(has(key, 'DecideDecision')).toBe(false);
  });

  test('asking to enter a workspace (ledger AC-2, PA-8) widens no Cedar set: RequestAccess stays with the Access roles', () => {
    // POST /api/access-requests/entry is the session floor (routes/access-requests-quick.ts `entryAsk`): anyone signed
    // in may ask for a workspace's entry role for themselves. No seed role gains an action for it, and asking for
    // anything else, or for someone else, still needs RequestAccess, which only the three Access roles hold.
    for (const [key, spec] of Object.entries(MATRIX)) {
      expect([key, spec.granted.includes('*') || has(key, 'RequestAccess')]).toEqual([key, spec.tenant === 'access' || spec.tenant === null]);
    }
  });

  test('changing the catalog and a policy\'s override (ledger AC-2, PA-9) is ManageAccessPolicy, held by the access admin alone', () => {
    // POST /api/access/configuration/items (add), /items/:id/retire and /items/:id/restore, and PUT /api/access/policies/:id
    // with `overridable`, all sit behind ManageAccessPolicy; the routes also check the access-admin role itself.
    for (const [key, spec] of Object.entries(MATRIX)) {
      expect([key, spec.granted.includes('*') || has(key, 'ManageAccessPolicy')]).toEqual([key, key === 'access/access-admin' || spec.tenant === null]);
    }
  });

  test('raising a decision (meeting consent): every orgiq role may raise one for the owner; no other tenant\'s role may', () => {
    for (const r of ['orgiq/member', 'orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader', 'orgiq/hr-admin']) expect(has(r, 'RaiseDecision')).toBe(true);
    for (const [key, spec] of Object.entries(MATRIX)) if (spec.tenant && spec.tenant !== 'orgiq') expect(has(key, 'RaiseDecision')).toBe(false);
  });

  test('sme adds dispatch + sprints only; never budgets, ingest, approval, masquerade', () => {
    expect(has('orgiq/sme', 'DispatchAgentRun')).toBe(true);
    expect(has('orgiq/sme', 'ManageSprints')).toBe(true);
    // The role that spends an envelope by assigning computers can open one.
    expect(has('orgiq/sme', 'ManageDevbox')).toBe(true);
    for (const cap of ['ManageBudgets', 'ManageIngest', 'ApproveTransaction', 'Masquerade', 'ManageUsers']) {
      expect(has('orgiq/sme', cap)).toBe(false);
    }
    // The SME reaches environments but does not curate the record of them —
    // getting into a cluster and describing the estate are separate authorities.
    expect(has('orgiq/sme', 'EnterEnvironment')).toBe(true);
    expect(has('orgiq/sme', 'ManageEnvironments')).toBe(false);
  });

  test('editing, starting and completing a sprint (PATCH /api/sprints/:id, ledger W-4) is ManageSprints, as creating one is', () => {
    // routes/sprints.ts gates the PATCH on ManageSprints and then the initiative's own people.
    for (const role of ['orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader']) expect(has(role, 'ManageSprints')).toBe(true);
    expect(has('orgiq/member', 'ManageSprints')).toBe(false);
  });

  test('reopening a decided decision (POST /api/graph/decisions/:id/reopen, ledger W-4) is DecideDecision, then its decider or the initiative\'s leads', () => {
    // routes/decisions.ts asks requireAction('DecideDecision'), then lib/decision-authority.ts mayDecideDecision.
    expect(has('orgiq/org-leader', 'DecideDecision')).toBe(true);
    for (const [key, spec] of Object.entries(MATRIX)) if (spec.tenant && spec.tenant !== 'orgiq') expect(has(key, 'DecideDecision')).toBe(false);
  });

  test('the initiative\'s record actions (GET/POST /api/graph/projects/:id/actions, ledger CO-2) are gated on reading work, and every action keeps its own route\'s action', () => {
    // routes/record-actions.ts asks requireAction('ViewWorkItems'); apply dispatches into the existing routes, which ask
    // DispatchAgentRun (work items, the initiative), RaiseDecision and DecideDecision themselves.
    for (const role of ['orgiq/member', 'orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader']) expect(has(role, 'ViewWorkItems')).toBe(true);
    expect(has('orgiq/member', 'DispatchAgentRun')).toBe(false);
    expect(has('orgiq/org-leader', 'DispatchAgentRun')).toBe(true);
    expect(has('orgiq/org-leader', 'RaiseDecision')).toBe(true);
    // CO-2 slice 2: listing and discarding the asker's own kept proposals (GET .../actions/proposals,
    // POST .../actions/proposals/:proposalId/discard) sit behind the same ViewWorkItems gate and read
    // or write only the asker's own transcript; a proposal's Apply goes through apply above.
    for (const role of ['orgiq/member', 'orgiq/org-leader']) expect(has(role, 'ViewWorkItems')).toBe(true);
  });

  test('program-owner allocates budgets and runs the program, never approval or the admin surface', () => {
    for (const cap of ['DispatchAgentRun', 'ManageSprints', 'ManageBots', 'ManageBudgets']) {
      expect(has('orgiq/program-owner', cap)).toBe(true);
    }
    for (const cap of [
      'ApproveTransaction', 'ManageUsers', 'EditPolicy',
      'Masquerade', 'ManageDevbox', 'ManageIngest', 'ViewLeaderboard',
    ]) {
      expect(has('orgiq/program-owner', cap)).toBe(false);
    }
  });

  test('org-leader holds budgets/sprints/dispatch/approval; not ingest, users, masquerade', () => {
    for (const cap of ['ManageBudgets', 'ManageSprints', 'DispatchAgentRun', 'ApproveTransaction']) {
      expect(has('orgiq/org-leader', cap)).toBe(true);
    }
    for (const cap of ['ManageIngest', 'ManageUsers', 'Masquerade', 'EditPolicy']) {
      expect(has('orgiq/org-leader', cap)).toBe(false);
    }
  });

  test('hr-admin owns the admin surface (ingest/users/policy/devbox) + budgets, but not approval or masquerade', () => {
    for (const cap of [
      'ManageIngest', 'ManageUsers', 'EditPolicy', 'EditSchema',
      'ManageDevbox', 'ManageKB', 'ViewIdentityAdmin', 'ManageBudgets', 'DispatchAgentRun',
    ]) {
      expect(has('orgiq/hr-admin', cap)).toBe(true);
    }
    // hr-admin DOES hold ManageBudgets (grants agent spend); it does NOT approve
    // transactions (separation of duties) and cannot masquerade.
    for (const cap of ['ApproveTransaction', 'Masquerade']) {
      expect(has('orgiq/hr-admin', cap)).toBe(false);
    }
  });

  test('assessor can score but never approve an exception or publish a report', () => {
    expect(has('assessment/assessor', 'ViewAssessment')).toBe(true);
    expect(has('assessment/assessor', 'ScoreAssessment')).toBe(true);
    expect(has('assessment/assessor', 'ApproveException')).toBe(false);
    expect(has('assessment/assessor', 'PublishReport')).toBe(false);
  });

  test('lead-assessor adds exception approval + report publishing, not config', () => {
    expect(has('assessment/lead-assessor', 'ApproveException')).toBe(true);
    expect(has('assessment/lead-assessor', 'PublishReport')).toBe(true);
    expect(has('assessment/lead-assessor', 'ManageAssessmentConfig')).toBe(false);
  });

  // AT-2: publishing a team's result needs PublishReport; signing its round off
  // and starting the next round also need ManageTeamLifecycle. Both leads hold
  // both; the assessor holds neither, so no new capability was needed.
  test('publish, sign off and start a round are the two leads\' and never the assessor\'s', () => {
    for (const key of ['assessment/lead-assessor', 'assessment/program-lead']) {
      expect([key, has(key, 'PublishReport'), has(key, 'ManageTeamLifecycle')]).toEqual([key, true, true]);
    }
    expect(has('assessment/assessor', 'PublishReport')).toBe(false);
    expect(has('assessment/assessor', 'ManageTeamLifecycle')).toBe(false);
  });

  // AT-6 (AS-31): fetching a submission's linked page on the server
  // (POST /api/assessment/submissions/:team/:envelope/links/fetch) is ManageSubmissions, the
  // same gate as marking a link fetched or skipped; no new capability was needed.
  test('fetching a submission link is the submission managers\' (all three assessment roles)', () => {
    for (const key of ['assessment/assessor', 'assessment/lead-assessor', 'assessment/program-lead']) {
      expect([key, has(key, 'ManageSubmissions')]).toEqual([key, true]);
    }
  });

  // AT-6: a drafted story (POST /api/assessment/teams/:id/stories/:file/accept|discard) is accepted
  // or discarded on PublishReport, so the assessor who may draft and revise it (ScoreAssessment,
  // .../revise) cannot accept it; no new capability was needed.
  test('accepting or discarding a story is the two leads\' and never the assessor\'s; all three may revise', () => {
    for (const key of ['assessment/lead-assessor', 'assessment/program-lead']) expect([key, has(key, 'PublishReport')]).toEqual([key, true]);
    expect(has('assessment/assessor', 'PublishReport')).toBe(false);
    for (const key of ['assessment/assessor', 'assessment/lead-assessor', 'assessment/program-lead']) {
      expect([key, has(key, 'ScoreAssessment'), has(key, 'RunAssessmentAgent')]).toEqual([key, true, true]);
    }
  });

  test('program-lead is the only assessment role holding ManageAssessmentConfig', () => {
    expect(has('assessment/program-lead', 'ManageAssessmentConfig')).toBe(true);
    for (const key of ['assessment/assessor', 'assessment/lead-assessor']) {
      expect(has(key, 'ManageAssessmentConfig')).toBe(false);
    }
  });

  test('voice: every role of every voice tenant may mint a session, each scoped to its own tenant (gaps doc Q1)', () => {
    // The interviews tenant is not a voice tenant yet (middleware/src/lib/voice/catalogue.ts
    // VOICE_TENANTS): none of its roles may mint a voice session.
    for (const [key, r] of roles) {
      if (key === '*/admin') continue;
      expect(has(key, 'VoiceNavigate')).toBe(r.tenant !== 'interviews');
    }
    for (const key of ['orgiq/member', 'social/participant', 'assessment/assessor', 'pipelines/author', 'access/requester']) {
      expect(role(key).cedar).toMatch(new RegExp(`principal\\.tenant == "${role(key).tenant}"`));
    }
  });

  test('interviews: each role holds only its own authority, and no other tenant\'s role holds any of them', () => {
    const ACTIONS = ['ViewInterviews', 'ManageCandidates', 'AssignInterviews', 'ConductInterview', 'DecideCandidate'];
    expect(has('interviews/recruiter', 'ConductInterview') || has('interviews/recruiter', 'DecideCandidate')).toBe(false);
    expect(has('interviews/interviewer', 'ManageCandidates') || has('interviews/interviewer', 'AssignInterviews') || has('interviews/interviewer', 'DecideCandidate')).toBe(false);
    expect(has('interviews/hiring-manager', 'ManageCandidates') || has('interviews/hiring-manager', 'AssignInterviews') || has('interviews/hiring-manager', 'ConductInterview')).toBe(false);
    for (const key of ['interviews/recruiter', 'interviews/interviewer', 'interviews/hiring-manager']) {
      expect(role(key).cedar).toMatch(/principal\.tenant == "interviews"/);
    }
    for (const [key, spec] of Object.entries(MATRIX)) {
      if (spec.tenant && spec.tenant !== 'interviews') for (const a of ACTIONS) expect([key, a, has(key, a)]).toEqual([key, a, false]);
    }
  });

  test('interviews openings (row I1.3): creating an opening and editing its details or kit is ManageCandidates, the recruiter\'s alone', () => {
    // routes/interviews/openings.ts gates every write on ManageCandidates (decision 2 gives openings and candidates to one
    // role; lib/authz.ts CAPABILITY_ACTIONS names openings under it). The hiring manager reads their opening's kit and the
    // interviewer the kit of an opening they have a round on (lib/interviews/scope.ts), but neither may write it, and no
    // other tenant's role, an admin-like one included, holds it.
    expect(has('interviews/recruiter', 'ManageCandidates')).toBe(true);
    expect(has('interviews/hiring-manager', 'ManageCandidates')).toBe(false);
    expect(has('interviews/interviewer', 'ManageCandidates')).toBe(false);
    expect(has('access/access-admin', 'ManageCandidates')).toBe(false);
    expect(role('interviews/hiring-manager').cedar).toMatch(/forbid[\s\S]*OrgIQ::Action::"ManageCandidates"[\s\S]*principal\.role == "hiring-manager"/);
  });

  test('interviews assignments (row I1.4): assigning and reassigning are AssignInterviews, answering a seat is ConductInterview', () => {
    // routes/interviews/assignments.ts gates assign and reassign on AssignInterviews (the recruiter's) and answering on
    // ConductInterview (the interviewer's), then checks the seat is the session's own. So the recruiter cannot accept
    // for anyone, the hiring manager writes nothing, and no other tenant's role holds either.
    expect([has('interviews/recruiter', 'AssignInterviews'), has('interviews/recruiter', 'ConductInterview')]).toEqual([true, false]);
    expect([has('interviews/interviewer', 'AssignInterviews'), has('interviews/interviewer', 'ConductInterview')]).toEqual([false, true]);
    expect([has('interviews/hiring-manager', 'AssignInterviews'), has('interviews/hiring-manager', 'ConductInterview')]).toEqual([false, false]);
    expect([has('access/access-admin', 'AssignInterviews'), has('access/access-admin', 'ConductInterview')]).toEqual([false, false]);
    expect(role('interviews/recruiter').cedar).toMatch(/forbid[\s\S]*OrgIQ::Action::"ConductInterview"[\s\S]*principal\.role == "recruiter"/);
  });

  test('interviews cancel, did not take place, withdraw (gap audit 2026-11-20 §1): no new action, the existing ones', () => {
    // routes/interviews/cancel.ts gates Cancel on AssignInterviews, "did not take place" on ConductInterview (then the
    // lead's seat) or AssignInterviews, and withdrawing an application on ManageCandidates; routes/interviews/room.ts
    // opens End to AssignInterviews for a live round the lead left. So the recruiter cancels, ends and withdraws, the
    // interviewer only marks their own round not held, and the hiring manager does none of it.
    expect([has('interviews/recruiter', 'AssignInterviews'), has('interviews/recruiter', 'ManageCandidates')]).toEqual([true, true]);
    expect([has('interviews/interviewer', 'ConductInterview'), has('interviews/interviewer', 'AssignInterviews'), has('interviews/interviewer', 'ManageCandidates')]).toEqual([true, false, false]);
    expect([has('interviews/hiring-manager', 'ConductInterview'), has('interviews/hiring-manager', 'AssignInterviews'), has('interviews/hiring-manager', 'ManageCandidates')]).toEqual([false, false, false]);
  });

  test('interviews candidate edit and the candidate\'s "I can\'t make this time" (gap audit 2026-11-20 §6): no new action', () => {
    // routes/interviews/candidates.ts gates PATCH /candidates/:id on ManageCandidates, and clearing a round's notice
    // (routes/interviews/cant-make.ts) on AssignInterviews, as Cancel is. So the recruiter edits and clears; the
    // interviewer and the hiring manager do neither, and no other tenant's role does. The candidate's own notice is a guest
    // route (routes/interview-invite.ts) behind requireGuest, never an action.
    expect([has('interviews/recruiter', 'ManageCandidates'), has('interviews/recruiter', 'AssignInterviews')]).toEqual([true, true]);
    expect([has('interviews/interviewer', 'ManageCandidates'), has('interviews/interviewer', 'AssignInterviews')]).toEqual([false, false]);
    expect([has('interviews/hiring-manager', 'ManageCandidates'), has('interviews/hiring-manager', 'AssignInterviews')]).toEqual([false, false]);
    expect([has('access/access-admin', 'ManageCandidates'), has('access/access-admin', 'AssignInterviews')]).toEqual([false, false]);
  });

  test('interviews waiting room (gap audit 2026-11-20 §4): no new action, ConductInterview and the seat', () => {
    // routes/interviews/admission.ts gates GET /waiting and POST /admit on ConductInterview, then the seat on that round
    // (lib/interviews/lobby.ts); a panel member may let the candidate in only from the call while the lead is not in it
    // (lib/interviews/waiting-room.ts). So the interviewer admits from a seat, and the recruiter, the hiring manager and
    // every other tenant's role admit nothing (ConductInterview is forbidden to the recruiter outright).
    expect(has('interviews/interviewer', 'ConductInterview')).toBe(true);
    expect([has('interviews/recruiter', 'ConductInterview'), has('interviews/hiring-manager', 'ConductInterview')]).toEqual([false, false]);
    expect(has('access/access-admin', 'ConductInterview')).toBe(false);
    expect(role('interviews/recruiter').cedar).toMatch(/forbid[\s\S]*OrgIQ::Action::"ConductInterview"[\s\S]*principal\.role == "recruiter"/);
  });

  test('interviews private notes and scorecard drafts (gap audit 2026-11-20 §5): no new action, ConductInterview and the seat', () => {
    // routes/interviews/private-notes.ts gates GET/PUT /interviews/:id/my-notes and /scorecard-draft on ConductInterview
    // through the tenant's not-found gate, then the session's own seat on that round; no route names another author. So
    // the interviewer reads and writes only their own, and the recruiter, the hiring manager and every other tenant's role
    // read nothing (the admin's blanket grant passes the action but holds no seat, so reads the not-found too).
    expect(has('interviews/interviewer', 'ConductInterview')).toBe(true);
    expect([has('interviews/recruiter', 'ConductInterview'), has('interviews/hiring-manager', 'ConductInterview')]).toEqual([false, false]);
    expect(has('access/access-admin', 'ConductInterview')).toBe(false);
    expect(role('interviews/recruiter').cedar).toMatch(/forbid[\s\S]*OrgIQ::Action::"ConductInterview"[\s\S]*principal\.role == "recruiter"/);
  });

  test('interviews stage moves (gap audit 2026-11-20 §2): no new action, ManageCandidates', () => {
    // routes/interviews/stage-moves.ts gates POST /applications/:id/move (start screening, mark hired, offer declined,
    // reopen) on ManageCandidates, as withdraw is. So the recruiter moves the stage; the interviewer does not; the
    // hiring manager keeps only their decision on the debrief (DecideCandidate) and is forbidden ManageCandidates; no
    // other tenant's role holds it.
    expect([has('interviews/recruiter', 'ManageCandidates'), has('interviews/recruiter', 'DecideCandidate')]).toEqual([true, false]);
    expect([has('interviews/interviewer', 'ManageCandidates'), has('interviews/hiring-manager', 'ManageCandidates')]).toEqual([false, false]);
    expect(has('interviews/hiring-manager', 'DecideCandidate')).toBe(true);
    expect(has('access/access-admin', 'ManageCandidates')).toBe(false);
  });

  test('interviews settings, read only (gap audit 2026-11-20, minor): no new action, ManageCandidates', () => {
    // routes/interviews/settings.ts gates GET /settings on ManageCandidates through the tenant's not-found gate
    // (lib/interviews/gate.ts). So the recruiter (and the admin, by its blanket grant) reads the deployment's settings;
    // the interviewer and the hiring manager read the not-found; no other tenant's role holds the action.
    expect(has('interviews/recruiter', 'ManageCandidates')).toBe(true);
    expect([has('interviews/interviewer', 'ManageCandidates'), has('interviews/hiring-manager', 'ManageCandidates')]).toEqual([false, false]);
    expect(has('access/access-admin', 'ManageCandidates')).toBe(false);
    expect(role('*/admin').granted).toEqual(['*']);
  });

  test('Social settings and team removal (S-2, CM-9, CM-31): no new action', () => {
    // routes/social.ts: GET /settings is ViewSocial (every Social role reads who may create channels);
    // PATCH /settings is ManageSocialConfig (the community admin only). POST /channels stays ManageChannels,
    // and under channelCreation=admins the handler also asks ManageSocialConfig. DELETE /teams/:id/members/:user
    // stays ManageTeams for someone else (the team's owner, checked in the provider), ViewSocial for yourself.
    expect(['participant', 'moderator', 'community-admin'].map((r) => has(`social/${r}`, 'ViewSocial'))).toEqual([true, true, true]);
    expect(['participant', 'moderator', 'community-admin'].map((r) => has(`social/${r}`, 'ManageSocialConfig'))).toEqual([false, false, true]);
    expect(['participant', 'moderator', 'community-admin'].map((r) => has(`social/${r}`, 'ManageTeams'))).toEqual([false, true, true]);
  });

  test('an orgiq member cannot view the assessment tenant', () => {
    expect(has('orgiq/member', 'ViewAssessment')).toBe(false);
  });

  test('admin is the ONLY role with a blanket grant — and thus the only masquerader', () => {
    // The blanket permit is the sole source of Masquerade authority. Assert no
    // OTHER role names Masquerade in its permit list, and admin is a wildcard.
    expect(role('*/admin').granted).toEqual(['*']);
    for (const [key, r] of roles) {
      if (key === '*/admin') continue;
      expect(r.granted).not.toContain('Masquerade');
      expect(r.granted).not.toEqual(['*']);
    }
  });
});

// ---------------------------------------------------------------------------
// Explicit forbids — Cedar forbids override any permit, including admin's
// blanket grant while masquerading. Lock the three ApproveTransaction denials.
// ---------------------------------------------------------------------------
describe('explicit ApproveTransaction forbids (separation of duties)', () => {
  test.each(['orgiq/member', 'orgiq/sme', 'orgiq/hr-admin'])(
    '%s explicitly forbids ApproveTransaction and does not permit it',
    (key) => {
      expect(role(key).forbidden).toContain('ApproveTransaction');
      expect(role(key).granted).not.toContain('ApproveTransaction');
    },
  );

  test('org-leader is the sole ApproveTransaction grantee, gated on amount > 10000', () => {
    expect(role('orgiq/org-leader').granted).toContain('ApproveTransaction');
    expect(role('orgiq/org-leader').forbidden).not.toContain('ApproveTransaction');
    // The approval permit is threshold-scoped, not blanket.
    expect(role('orgiq/org-leader').cedar).toMatch(/resource\.amount\s*>\s*10000/);
  });
});

// ---------------------------------------------------------------------------
// Assessment separation of duties: an assessor drafts/proposes but a
// lead-assessor approves and publishes; a lead-assessor still can't touch
// program-wide configuration, which is program-lead only.
// ---------------------------------------------------------------------------
describe('assessment separation-of-duties forbids', () => {
  test('assessor explicitly forbids ApproveException and PublishReport', () => {
    const a = role('assessment/assessor');
    for (const cap of ['ApproveException', 'PublishReport']) {
      expect(a.forbidden).toContain(cap);
      expect(a.granted).not.toContain(cap);
    }
  });

  test('lead-assessor explicitly forbids ManageAssessmentConfig', () => {
    const la = role('assessment/lead-assessor');
    expect(la.forbidden).toContain('ManageAssessmentConfig');
    expect(la.granted).not.toContain('ManageAssessmentConfig');
  });

  test('program-lead carries no forbids of its own', () => {
    expect(role('assessment/program-lead').forbidden).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// WHO MAY REACH AN ENVIRONMENT.
//
// The environments domain's one security-critical question, and the one most
// likely to be widened by accident: `EnterEnvironment` authorizes assuming an
// IAM role against live infrastructure, while its neighbour
// `ManageEnvironments` only authorizes editing a row that describes it. They
// look similar in a policy file and are not remotely the same authority, so
// this block pins both halves and the split between them.
//
// Reading is deliberately absent from this matrix: an environment row is a map
// (account, region, cluster, role NAME), not a key, so the read side is gated
// at the route by readForRolesElseAction for every signed-in tenant role and
// intentionally has no Cedar action of its own.
// ---------------------------------------------------------------------------
describe('environment access (EnterEnvironment)', () => {
  const ENTER = 'EnterEnvironment';
  const MANAGE = 'ManageEnvironments';

  test('exactly sme and org-leader may reach an environment', () => {
    const grantees = [...roles.entries()]
      .filter(([key, r]) => key !== '*/admin' && r.granted.includes(ENTER))
      .map(([key]) => key);
    expect(sorted(grantees)).toEqual(['orgiq/org-leader', 'orgiq/sme']);
  });

  test('member is explicitly forbidden, not merely ungranted', () => {
    // Absence of a permit would already deny. The explicit forbid is stronger:
    // it survives any future broadening permit, the way the ApproveTransaction
    // forbids do.
    const m = role('orgiq/member');
    expect(m.granted).not.toContain(ENTER);
    expect(m.forbidden).toContain(ENTER);
  });

  test('hr-admin curates the record but is forbidden from entering', () => {
    // Separation of duties: being able to correct a cluster ARN in a table is
    // not the authority to assume a role against that cluster.
    const hr = role('orgiq/hr-admin');
    expect(hr.granted).toContain(MANAGE);
    expect(hr.granted).not.toContain(ENTER);
    expect(hr.forbidden).toContain(ENTER);
  });

  test('assessment roles have no environment authority at all', () => {
    for (const key of ['assessment/assessor', 'assessment/lead-assessor', 'assessment/program-lead']) {
      expect(role(key).granted).not.toContain(ENTER);
      expect(role(key).granted).not.toContain(MANAGE);
    }
  });

  test('every grantee also carries a retired-environment forbid', () => {
    // A retired environment is recorded so a postmortem can ask where
    // something used to run — not so somebody can shell into it. This is the
    // attribute escape hatch (resource.envStatus) doing the per-environment
    // work that the singleton resource otherwise cannot express.
    for (const key of ['orgiq/sme', 'orgiq/org-leader']) {
      const r = role(key);
      expect(r.forbidden).toContain(ENTER);
      expect(r.cedar).toMatch(/resource\.envStatus\s*==\s*"retired"/);
    }
  });

  test('the environment condition uses resource attributes, never an environment id', () => {
    // Guards the design decision recorded in lib/authz.ts environmentAttrs:
    // decisions are keyed on environment PROPERTIES so the AVP decision cache
    // stays low-cardinality. A policy naming a specific environment id would
    // mean per-row entities are needed, which is a different (and larger)
    // change than sneaking an id into a condition here.
    for (const r of roles.values()) {
      expect(r.cedar).not.toMatch(/resource\.environmentId/);
      expect(r.cedar).not.toMatch(/OrgIQ::Environment::/);
    }
  });

  test('both environment actions are declared in the Cedar schema', () => {
    const schema = JSON.parse(readFileSync(join(seedsDir(), 'schema.json'), 'utf8'));
    for (const action of [ENTER, MANAGE]) {
      expect(Object.keys(schema.OrgIQ.actions)).toContain(action);
    }
    // The attributes the forbids condition on must exist on the resource shape,
    // or AVP rejects the policy at CreatePolicy time.
    const app = schema.OrgIQ.entityTypes.Application.shape.attributes;
    expect(app.envStatus.type).toBe('String');
    expect(app.envRank.type).toBe('Long');
  });
});

// ---------------------------------------------------------------------------
// Cross-tenant isolation: the enforcement mechanism is the `principal.tenant`
// condition on every tenant-scoped permit. An orgiq role's grants can never
// apply inside assessment (and vice-versa) because the permit only matches
// when principal.tenant equals the role's tenant. Admin is deliberately NOT
// tenant-conditioned (break-glass), so its blanket permit applies in whatever
// tenant the session is parked in.
// ---------------------------------------------------------------------------
describe('cross-tenant isolation', () => {
  test.each([
    ['orgiq/member', 'orgiq'],
    ['orgiq/sme', 'orgiq'],
    ['orgiq/org-leader', 'orgiq'],
    ['orgiq/hr-admin', 'orgiq'],
    ['assessment/assessor', 'assessment'],
    ['assessment/lead-assessor', 'assessment'],
    ['assessment/program-lead', 'assessment'],
  ])('%s guards its permit with principal.tenant == "%s"', (key, tenant) => {
    const r = role(key);
    // The permit only fires in-tenant.
    expect(r.cedar).toMatch(new RegExp(`principal\\.tenant\\s*==\\s*"${tenant}"`));
    // ...and never claims the other tenant.
    const other = tenant === 'orgiq' ? 'assessment' : 'orgiq';
    expect(r.cedar).not.toMatch(new RegExp(`principal\\.tenant\\s*==\\s*"${other}"`));
  });

  test('admin is cross-tenant: no principal.tenant condition', () => {
    expect(role('*/admin').cedar).not.toMatch(/principal\.tenant\s*==/);
  });

  test('assessment roles carry no orgiq management capability, and vice versa', () => {
    // ManageUsers is deliberately excluded here: program-lead holds it
    // scoped to the assessment tenant, the
    // same capability hr-admin holds scoped to orgiq — shared vocabulary,
    // not tenant leakage. Cedar's principal.tenant condition only scopes
    // *when the action is usable* (a program-lead session parked in another
    // tenant can't invoke it at all) — it says nothing about which tenant's
    // grants a request body may name once the action is allowed. That part
    // is enforced in code: routes/identity.ts's PUT /users/:id/grants (and
    // POST /users) reject any tenant key in the body other than the
    // caller's own session tenant for every non-admin role.
    const orgiqOnly = ['ManageBudgets', 'ManageSprints', 'DispatchAgentRun', 'ManageIngest', 'ApproveTransaction'];
    for (const key of ['assessment/assessor', 'assessment/lead-assessor', 'assessment/program-lead']) {
      for (const cap of orgiqOnly) {
        expect(role(key).granted).not.toContain(cap);
      }
    }
    const assessmentOnly = [
      'ViewAssessment', 'ScoreAssessment', 'ApproveException', 'PublishReport',
      'ManageSubmissions', 'RunAssessmentAgent', 'ManageKnowledge', 'ManageAssessmentConfig',
    ];
    for (const key of ['orgiq/member', 'orgiq/sme', 'orgiq/org-leader', 'orgiq/hr-admin']) {
      for (const cap of assessmentOnly) {
        expect(role(key).granted).not.toContain(cap);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Schema completeness: AVP's CreatePolicy rejects any policy referencing an
// action the schema doesn't declare. Guard against a role granting/forbidding
// an action that seeds/schema.json doesn't know about.
// ---------------------------------------------------------------------------
describe('schema completeness (AVP rejects undeclared actions)', () => {
  const schema = JSON.parse(readFileSync(join(seedsDir(), 'schema.json'), 'utf8'));
  const declared: Set<string> = new Set(Object.keys(schema.OrgIQ.actions));

  test('every action referenced by any role is declared in schema.json', () => {
    const undeclared: string[] = [];
    for (const r of roles.values()) {
      for (const action of referencedActions(r.cedar)) {
        if (!declared.has(action)) undeclared.push(`${r.tenant ?? '*'}/${r.id}:${action}`);
      }
    }
    expect(undeclared).toEqual([]);
  });

  test('Masquerade is a declared action even though only the admin blanket permit confers it', () => {
    expect(declared.has('Masquerade')).toBe(true);
  });

  test('schema principal/resource shape matches what the policies condition on', () => {
    // Policies read principal.role, principal.tenant and resource.amount.
    const user = schema.OrgIQ.entityTypes.User.shape.attributes;
    expect(user.role).toEqual({ type: 'String', required: true });
    expect(user.tenant.type).toBe('String');
    expect(schema.OrgIQ.entityTypes.Application.shape.attributes.amount.type).toBe('Long');
  });

});

// ---------------------------------------------------------------------------
// DE-42: ManageDevbox split into shell / task / decide / deliver / policy edit.
// The split keeps every role's effective permissions: exactly the roles that
// held ManageDevbox (sme, hr-admin, admin) hold the new actions. Policy
// editing is ManageSdlcPolicies (§9 item 8b): org-leader and admin only, never
// a role that holds ManageDevbox (the gated do not move the gates, DE-43).
// Since the lab drive (11 Nov 2026) org-leader also holds RunDevboxTask: handing
// work to a lab computer by hand is the DispatchAgentRun authority the role
// already has, in the lab's form — still without ManageDevbox or the shell.
// ---------------------------------------------------------------------------
describe('DE-42 box and agent-change actions', () => {
  const BOX = ['OpenDevboxShell', 'RunDevboxTask', 'DecideAgentChange', 'DeliverAgentChange'];
  const NEW = [...BOX, 'ManageSdlcPolicies'];
  const EXPECTED: Record<string, string[]> = {
    'orgiq/sme': BOX,
    'orgiq/hr-admin': BOX,
    'orgiq/org-leader': ['ManageSdlcPolicies', 'RunDevboxTask'],
  };

  test.each(NEW)('%s is granted to exactly the expected roles, and to none in the other four tenants', (action) => {
    const holders = [...roles.entries()]
      .filter(([key, r]) => key !== '*/admin' && r.granted.includes(action))
      .map(([key]) => key).sort();
    const expected = Object.entries(EXPECTED).filter(([, acts]) => acts.includes(action)).map(([k]) => k).sort();
    expect(holders).toEqual(expected);
    for (const key of holders) expect(role(key).tenant).toBe('orgiq');
  });

  test('every role that held ManageDevbox holds the shell, task, decide and deliver actions', () => {
    for (const [key, r] of roles) {
      if (key === '*/admin' || !r.granted.includes('ManageDevbox')) continue;
      for (const a of ['OpenDevboxShell', 'RunDevboxTask', 'DecideAgentChange', 'DeliverAgentChange']) {
        expect(r.granted).toContain(a);
      }
    }
  });

  test('no role that holds ManageDevbox holds ManageSdlcPolicies, and EditSdlcPolicy is gone (§9 item 8b)', () => {
    for (const [key, r] of roles) {
      if (key === '*/admin') continue;
      if (r.granted.includes('ManageDevbox')) expect([key, r.granted.includes('ManageSdlcPolicies')]).toEqual([key, false]);
      expect(referencedActions(r.cedar)).not.toContain('EditSdlcPolicy');
    }
  });

  test('program-owner and member hold none of them; org-leader holds only the policy editor and, since the lab drive, the task', () => {
    for (const key of ['orgiq/program-owner', 'orgiq/member']) {
      for (const a of NEW) expect(role(key).granted).not.toContain(a);
    }
    for (const a of BOX.filter((a) => a !== 'RunDevboxTask')) expect(role('orgiq/org-leader').granted).not.toContain(a);
    expect(role('orgiq/org-leader').granted).toContain('RunDevboxTask');
  });
});

// ---------------------------------------------------------------------------
// docs/next-steps.md §9 item 8 (a, c, d): the guardrail editor, work-item
// comments and the program-owner budget scope. These roles exist only in the
// orgiq tenant (admin is cross-tenant and holds everything), so each change
// has one test here; the `when` conditions are pinned in cedar-policy-edges.
// ---------------------------------------------------------------------------
describe('§9 item 8: guardrail editor, comments, program-owner budgets', () => {
  const ORGIQ = ['orgiq/member', 'orgiq/sme', 'orgiq/program-owner', 'orgiq/org-leader', 'orgiq/hr-admin'];

  // 28 November item 6: admins only edit the guardrail; org-leader reads it
  // by role (routes/capabilities.ts `readGuardrail`), nobody else sees it.
  test('EditGuardrail: admin only, no tenant role in any tenant', () => {
    const holders = [...roles.entries()].filter(([k, r]) => k !== '*/admin' && r.granted.includes('EditGuardrail')).map(([k]) => k).sort();
    expect(holders).toEqual([]);
  });

  test('ViewWorkItems: every orgiq role, and no role in another tenant', () => {
    const holders = [...roles.entries()].filter(([k, r]) => k !== '*/admin' && r.granted.includes('ViewWorkItems')).map(([k]) => k).sort();
    expect(holders).toEqual([...ORGIQ].sort());
  });

  // Ledger W-5: the member's write on their own item is a personal rule
  // (lib/work-item-edit.ts: the assignee), not a role grant. The member role
  // must not gain the board's write authority to get it.
  test('W-5: a member reads work and never holds the board write authority', () => {
    expect(role('orgiq/member').granted).toContain('ViewWorkItems');
    expect(role('orgiq/member').granted).not.toContain('DispatchAgentRun');
  });

  test('program-owner keeps ManageBudgets but forbids it on initiatives it does not own', () => {
    expect(role('orgiq/program-owner').granted).toContain('ManageBudgets');
    expect(role('orgiq/program-owner').forbidden).toContain('ManageBudgets');
    for (const key of ['orgiq/org-leader', 'orgiq/hr-admin']) expect(role(key).forbidden).not.toContain('ManageBudgets');
  });
});

// ---------------------------------------------------------------------------
// The lab's drive (11 Nov 2026). OperateDevbox — start, rename, stop and remove a
// computer — split out of ManageDevbox so a role can hold it without the lab's
// configuration authority. sme and hr-admin held it through ManageDevbox and
// keep it; org-leader gains it (and RunDevboxTask) because a leader who
// dispatches runs already starts microVMs and hands them work through the
// governed path. program-owner stays on the lab's read tier, and the DE-43
// line holds: no ManageDevbox role edits the SDLC policies, and org-leader
// still holds neither ManageDevbox nor the shell.
// ---------------------------------------------------------------------------
describe('OperateDevbox: the lab drive', () => {
  test('exactly sme, hr-admin and org-leader hold OperateDevbox, all in orgiq', () => {
    const holders = [...roles.entries()]
      .filter(([key, r]) => key !== '*/admin' && r.granted.includes('OperateDevbox'))
      .map(([key]) => key).sort();
    expect(holders).toEqual(['orgiq/hr-admin', 'orgiq/org-leader', 'orgiq/sme']);
    for (const key of holders) expect(role(key).tenant).toBe('orgiq');
  });

  test('every role that holds ManageDevbox holds OperateDevbox — the split narrowed nobody', () => {
    for (const [key, r] of roles) {
      if (key === '*/admin' || !r.granted.includes('ManageDevbox')) continue;
      expect([key, r.granted.includes('OperateDevbox')]).toEqual([key, true]);
    }
  });

  test('org-leader drives the lab without configuring it: OperateDevbox and RunDevboxTask, not ManageDevbox or the shell', () => {
    const leader = role('orgiq/org-leader').granted;
    expect(leader).toEqual(expect.arrayContaining(['OperateDevbox', 'RunDevboxTask', 'DispatchAgentRun']));
    expect(leader).not.toContain('ManageDevbox');
    expect(leader).not.toContain('OpenDevboxShell');
  });

  test('program-owner and member stay on the read tier', () => {
    for (const key of ['orgiq/program-owner', 'orgiq/member']) {
      expect(role(key).granted).not.toContain('OperateDevbox');
      expect(role(key).granted).not.toContain('RunDevboxTask');
    }
  });
});

// ---------------------------------------------------------------------------
// Creating an initiative by hand (docs/create-initiative-design.md, decision 1).
// ---------------------------------------------------------------------------
describe('CreateInitiative', () => {
  test('exactly org-leader and program-owner hold it, both in orgiq; admin passes as an override', () => {
    const holders = [...roles.entries()]
      .filter(([key, r]) => key !== '*/admin' && r.granted.includes('CreateInitiative'))
      .map(([key]) => key).sort();
    expect(holders).toEqual(['orgiq/org-leader', 'orgiq/program-owner']);
    for (const key of holders) expect(role(key).tenant).toBe('orgiq');
  });

  test('member, sme and hr-admin do not hold it', () => {
    for (const key of ['orgiq/member', 'orgiq/sme', 'orgiq/hr-admin']) {
      expect(role(key).granted).not.toContain('CreateInitiative');
    }
  });
});

// ---------------------------------------------------------------------------
// Inviting the meeting assistant into a call (docs/meeting-assistant-design.md, decision 13).
// ---------------------------------------------------------------------------
describe('InviteMeetingAssistant', () => {
  test('exactly the five orgiq roles, the three social roles (S-6) and the interviews interviewer hold it; admin passes as an override; no other tenant', () => {
    const holders = [...roles.entries()]
      .filter(([key, r]) => key !== '*/admin' && r.granted.includes('InviteMeetingAssistant'))
      .map(([key]) => key).sort();
    expect(holders).toEqual(['interviews/interviewer', 'orgiq/hr-admin', 'orgiq/member', 'orgiq/org-leader', 'orgiq/program-owner', 'orgiq/sme', 'social/community-admin', 'social/moderator', 'social/participant']);
  });

  test('interviews: the interviewer holds it in its own tenant only; the recruiter and the hiring manager never', () => {
    expect(role('interviews/interviewer').granted.includes('InviteMeetingAssistant')).toBe(true);
    expect(role('interviews/recruiter').granted.includes('InviteMeetingAssistant')).toBe(false);
    expect(role('interviews/hiring-manager').granted.includes('InviteMeetingAssistant')).toBe(false);
    expect(role('interviews/interviewer').cedar).toMatch(/OrgIQ::Action::"InviteMeetingAssistant"[\s\S]*principal\.tenant == "interviews"/);
  });
});
