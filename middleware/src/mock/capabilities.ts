// AgentCore capability state: the guardrail, and the live Code Interpreter /
// Browser sessions the Capabilities page lists.
//
// Every timestamp in here was `new Date(Date.now() - N).toISOString()` at
// module scope — contract.ts bug #3, six times over. A browser session that
// claims it was last active five seconds ago is claiming something about NOW;
// baked at import, it claimed something about whenever the process happened to
// start, so a `dev:mock` server left up over lunch showed an "ACTIVE" session
// whose last activity was two hours in the past and a code session that had
// apparently been idle since breakfast. They are `clock` calls inside the rows
// factories now, so a session that says "5s ago" means five seconds before the
// request that rendered it.

import { clock, defineFixture } from './core/index.js';
import { liveRows } from './live.js';

// ── Guardrail ──────────────────────────────────────────────────────────────

export interface MockGuardrail {
  id: string;
  name: string;
  status: string;
  version: string;
  updatedAt: string;
  piiFilters: Array<{ type: string; action: string; enabled: boolean }>;
  contentPolicy: {
    hateEnabled: boolean;
    violenceEnabled: boolean;
    sexualEnabled: boolean;
    insultsEnabled: boolean;
    misconductEnabled: boolean;
    promptAttackEnabled: boolean;
  };
  deniedTopics: Array<{ name: string; definition: string; enabled: boolean }>;
  groundingThreshold: number;
  relevanceThreshold: number;
}

/**
 * The guardrail, as a one-row fixture.
 *
 * One object rather than a list, but it lives behind the registry for the same
 * reason everything else does: the other worlds have to be askable.
 *
 * `empty` — a guardrail that exists and blocks nothing: no PII filters, no
 *           denied topics, every content policy off. That is what "nothing
 *           configured" looks like on this surface, and it is deliberately NOT
 *           a zero-row list — `getGuardrail()` is non-nullable on the provider
 *           interface, so an absent row would force either a 500 (an error
 *           state, which is a different audit) or an invented status string
 *           the real API never sends.
 * `error` — the guardrail is stuck in FAILED, which is what a rejected
 *           UpdateGuardrail leaves behind and what the page's error banner is
 *           written for.
 */
export const guardrail = defineFixture<MockGuardrail>({
  key: 'guardrail',
  scenarios: {
    default: () => [seedGuardrail()],
    empty: () => [
      {
        ...seedGuardrail(),
        piiFilters: [],
        deniedTopics: [],
        contentPolicy: {
          hateEnabled: false,
          violenceEnabled: false,
          sexualEnabled: false,
          insultsEnabled: false,
          misconductEnabled: false,
          promptAttackEnabled: false,
        },
      },
    ],
    error: () => [{ ...seedGuardrail(), status: 'FAILED', updatedAt: clock.hoursAgo(1, { keepWithinToday: true }) }],
  },
});

function seedGuardrail(): MockGuardrail {
  return {
    id: 'gr-mock-001',
    name: 'orgiq-guardrail',
    status: 'READY',
    version: '1',
    updatedAt: clock.daysAgo(1),
    piiFilters: [
      { type: 'EMAIL', action: 'ANONYMIZE', enabled: true },
      { type: 'PHONE', action: 'ANONYMIZE', enabled: true },
      { type: 'SSN', action: 'BLOCK', enabled: true },
      { type: 'NAME', action: 'ANONYMIZE', enabled: false },
    ],
    contentPolicy: {
      hateEnabled: true,
      violenceEnabled: true,
      sexualEnabled: true,
      insultsEnabled: true,
      misconductEnabled: true,
      promptAttackEnabled: true,
    },
    deniedTopics: [
      { name: 'Competitor Analysis', definition: 'Requests about specific competitor products', enabled: true },
      { name: 'Salary Disclosure', definition: 'Requests to reveal individual salary information', enabled: true },
      { name: 'Legal Advice', definition: 'Requests for legal counsel or binding legal opinions', enabled: false },
    ],
    groundingThreshold: 0.75,
    relevanceThreshold: 0.70,
  };
}

/**
 * The live guardrail row, or `null` when none is attached.
 *
 * `providers/guardrails.ts` mutates what this returns in place so a mock
 * session's edits stick — which works because `rows()` hands back the
 * fixture's own array, and `reset()` is what takes an audit's edits back.
 */
export function mockGuardrailRow(): MockGuardrail | null {
  return guardrail.rows()[0] ?? null;
}

// ── Code Interpreter sessions ──────────────────────────────────────────────

export interface CodeSession {
  sessionId: string;
  agentName: string;
  status: 'ACTIVE' | 'IDLE' | 'TERMINATED';
  startedAt: string;
  lastActivityAt: string;
  executionCount: number;
  lastCode: string;
  lastOutput: string;
  memoryUsageMb: number;
}

/**
 * Code Interpreter sessions.
 *
 * `empty` — no sandbox is running. This is the ordinary state between demos,
 *           and the one the "start a session" affordance is written for; the
 *           page previously could not be seen in it without terminating both
 *           seeded sessions and telling the next auditor in a log.
 * `error` — the AgentCore data plane cannot be listed. Throwing is the point:
 *           it is how an auditor reaches `listCodeSessionsResult`'s degraded
 *           branch over HTTP (`POST /api/__mock/scenario
 *           {"scenario":"error","fixture":"code-sessions"}`) rather than by
 *           unplugging a network, and it is what proves the degraded answer
 *           and the `empty` answer are two different responses. The message is
 *           the one a STALE `CODE_INTERPRETER_ID` really produces — CLAUDE.md
 *           records that every rebuild of OrgIQ-AgentCoreCapabilities mints
 *           fresh ids and leaves .env.aws pointing at the dead ones — because
 *           an invented failure would teach the reader the wrong symptom.
 */
// What each interpreter session has run, oldest first, with what it printed.
// `executionCount` is the length of its list and `lastCode`/`lastOutput` its
// last entry, so the counter and the code it reports cannot disagree
// (middleware/src/mock/core/contract.ts rule 1). The Capability Events feed
// (mock/capability-events.ts) replays these same lists, one event per entry.
export interface SandboxStep { code: string; output: string }

const GRAPH_BUILDER_CODE: SandboxStep[] = [
  { code: 'import json, re\nraw = open("auth-runbook.md").read()', output: '' },
  { code: 'sections = re.split(r"^## ", raw, flags=re.M)\nprint(len(sections))', output: '9' },
  { code: 'people = extract_people(sections)\nprint(people)', output: "['Vera Green', 'Simone Chang', 'Nora DaSilva']" },
  { code: 'decisions = extract_decisions(sections)\nprint(decisions)', output: "['Sunset legacy auth service', 'Adopt OpenTelemetry']" },
  { code: 'edges = link(people, decisions)\nprint(len(edges))', output: '6' },
  { code: 'assert all(e.source and e.target for e in edges)', output: '' },
  {
    code: 'import json\nentities = extract_ner(doc_text)\nprint(json.dumps(entities, indent=2))',
    output: '{"people": ["Vera Green", "Simone Chang", "Nora DaSilva"], "skills": ["OIDC", "JWKS", "Session management"]}',
  },
];
const SCORING_CODE: SandboxStep[] = [
  { code: 'graph = load_subgraph("auth-migration")\nprint(graph.number_of_nodes())', output: '42' },
  { code: 'centrality = betweenness(graph)\nprint(max(centrality, key=centrality.get))', output: 'vera_green' },
  {
    code: 'pagerank = compute_pagerank(graph, damping=0.85, iterations=20)\nprint(sorted(pagerank.items(), key=lambda x: -x[1])[:10])',
    output: "[('vera_green', 0.89), ('simone_chang', 0.73), ('nora_dasilva', 0.61)]",
  },
];
// Two finished sessions, so the past-sessions list is not empty: this
// morning's graph-builder pass over the Observability Platform postmortem,
// and yesterday's scoring refresh for the platform team. The second step
// failed and was retried, which is what an execution error looks like here.
const GRAPH_BUILDER_EARLIER: SandboxStep[] = [
  { code: 'doc = open("otel-collector-postmortem.md").read()\nprint(len(doc.split()))', output: '1840' },
  { code: 'people = extract_people(doc)\nprint(people)', output: "['Nora DaSilva', 'Caleb Turner', 'Owen Brooks']" },
  { code: 'decisions = extract_decisions(doc)\nprint(decisions)', output: "['Self-hosted OTel collectors over vendor agents']" },
  { code: 'edges = link(people, decisions)\nprint(len(edges))', output: '3' },
];
const SCORING_YESTERDAY: SandboxStep[] = [
  { code: 'team = load_team("platform")\nprint(len(team))', output: '11' },
  { code: 'scores = composite(team, window_days=90)\nprint(scores.head(3))', output: 'NameError: name \'composite\' is not defined' },
  { code: 'from scoring import composite\nscores = composite(team, window_days=90)\nprint(scores.head(3))', output: 'eli_garcia 0.81\ncaleb_turner 0.77\nmia_singh 0.74' },
];

/** The sessions and the steps each ran, for the events feed to replay. */
export const SANDBOX_HISTORY: Readonly<Record<string, SandboxStep[]>> = {
  'cs-a1b2c3d4': GRAPH_BUILDER_CODE,
  'cs-e5f6g7h8': SCORING_CODE,
  'cs-k9l0m1n2': GRAPH_BUILDER_EARLIER,
  'cs-p3q4r5s6': SCORING_YESTERDAY,
};

function sessionOf(
  sessionId: string, agentName: string, status: CodeSession['status'],
  startedHoursAgo: number, lastHoursAgo: number, memoryUsageMb: number,
): CodeSession {
  const steps = SANDBOX_HISTORY[sessionId]!;
  const last = steps[steps.length - 1]!;
  return {
    sessionId, agentName, status,
    startedAt: clock.hoursAgo(startedHoursAgo),
    lastActivityAt: clock.hoursAgo(lastHoursAgo),
    executionCount: steps.length,
    lastCode: last.code,
    lastOutput: last.output,
    memoryUsageMb,
  };
}

export const codeSessions = defineFixture<CodeSession>({
  key: 'code-sessions',
  scenarios: {
    default: () => [
      sessionOf('cs-a1b2c3d4', 'graph-builder', 'ACTIVE', 5 / 60, 15 / 3600, 128),
      sessionOf('cs-e5f6g7h8', 'scoring', 'IDLE', 15 / 60, 7 / 60, 64),
      sessionOf('cs-k9l0m1n2', 'graph-builder', 'TERMINATED', 3, 2.8, 0),
      sessionOf('cs-p3q4r5s6', 'scoring', 'TERMINATED', 26, 25.7, 0),
    ],
    empty: () => [],
    error: () => {
      throw new Error('ResourceNotFoundException: code interpreter ci-mock-stale not found');
    },
  },
});

/** Live view — see mock/live.ts. */
export const mockCodeSessions: CodeSession[] = liveRows(codeSessions);

// ── Browser sessions ───────────────────────────────────────────────────────

export interface BrowserSession {
  sessionId: string;
  agentName: string;
  status: 'ACTIVE' | 'IDLE' | 'CLOSED';
  startedAt: string;
  lastActivityAt: string;
  currentUrl: string;
  pageTitle: string;
  requestCount: number;
  profileId: string;
}

/**
 * Browser sessions.
 *
 * `empty` — no browser is open. Worth being able to ask for on its own: a
 *           dead `BROWSER_ID` in a deployed environment fails SOFT (the
 *           site-survey fallback cannot tell "no browser" from "this page
 *           needed no JavaScript"), so the empty rendering is the one an
 *           operator will be looking at when something is actually wrong.
 * `error` — and this is the other half of that same sentence: the listing
 *           itself fails. Until `listBrowserSessionsResult` existed the two
 *           were the same `{ sessions: [] }`, which is precisely why the soft
 *           failure was undiagnosable. The message is the real one a stale
 *           BROWSER_PROFILE_ID produces.
 */
// Pages each browser session has requested, oldest first; `requestCount` is the
// length of its list and `currentUrl` its last entry.
export const SEARCH_BROWSER_PAGES = [
  'https://github.com/orgs/connorhoehn/repositories', 'https://github.com/connorhoehn/orgiq-auth-service',
  'https://github.com/connorhoehn/orgiq-auth-service/pulls', 'https://github.com/connorhoehn/orgiq-auth-service/pull/49',
  'https://github.com/connorhoehn/orgiq-auth-service/pull/49/files', 'https://github.com/connorhoehn/orgiq-auth-service/issues',
  'https://github.com/connorhoehn/orgiq-observability', 'https://github.com/connorhoehn/orgiq-observability/pulls',
  'https://github.com/connorhoehn/orgiq-llm-platform', 'https://github.com/connorhoehn/orgiq-llm-platform/pulls',
  'https://github.com/connorhoehn/orgiq-inference-platform', 'https://github.com/connorhoehn/orgiq-inference-platform/pulls',
];
export const ADVISOR_BROWSER_PAGES = [
  'https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-tokens-verifying-a-jwt.html',
  'https://openid.net/specs/openid-connect-core-1_0.html', 'https://datatracker.ietf.org/doc/html/rfc7636', 'about:blank',
];

export const browserSessions = defineFixture<BrowserSession>({
  key: 'browser-sessions',
  scenarios: {
    default: () => [
      {
        sessionId: 'bs-m1n2o3p4',
        agentName: 'search',
        status: 'ACTIVE',
        startedAt: clock.hoursAgo(2 / 60),
        lastActivityAt: clock.hoursAgo(5 / 3600),
        currentUrl: SEARCH_BROWSER_PAGES[SEARCH_BROWSER_PAGES.length - 1]!,
        pageTitle: 'Pull requests · connorhoehn/orgiq-inference-platform',
        requestCount: SEARCH_BROWSER_PAGES.length,
        profileId: 'bp-default',
      },
      {
        sessionId: 'bs-q5r6s7t8',
        agentName: 'advisor',
        status: 'IDLE',
        startedAt: clock.hoursAgo(10 / 60),
        lastActivityAt: clock.hoursAgo(5 / 60),
        currentUrl: ADVISOR_BROWSER_PAGES[ADVISOR_BROWSER_PAGES.length - 1]!,
        pageTitle: '',
        requestCount: ADVISOR_BROWSER_PAGES.length,
        profileId: 'bp-default',
      },
    ],
    empty: () => [],
    error: () => {
      throw new Error('ValidationException: Browser profile not found');
    },
  },
});

/** Live view — see mock/live.ts. */
export const mockBrowserSessions: BrowserSession[] = liveRows(browserSessions);
