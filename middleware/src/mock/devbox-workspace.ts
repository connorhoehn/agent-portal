// The offline devbox workspace — what a microVM's checkout looks like with no
// microVM.
//
// WHY THIS EXISTS. Everything downstream of `dispatchGovernedRun` talks to a
// real AgentCore runtime: `lib/project-runner.ts` shells `git status` into it
// to find out what a run changed, `lib/sdlc-pipeline.ts` shells `git diff` and
// `git commit` into it to capture and pin the change, `lib/change-delivery.ts`
// shells `git cat-file` into it to check the change is still there. Offline
// every one of those throws, so a governed run produced no change, the
// governance pipeline never ran, and the whole capture → review → gate →
// deliver loop was unreachable in `dev:mock` even though every provider under
// it was mocked. The devbox is not a provider, so the write-path judge never
// saw it either.
//
// WHAT IT MODELS. One work branch per devbox session: a list of commits and,
// when a run has left work behind, the uncommitted change on top of them. That
// is exactly the amount of git the pipeline asks about — is the tree dirty,
// what is the diff, commit it and give me the sha, does this sha still exist,
// roll back to its parent. Nothing else is modelled and nothing else is
// pretended: `mock/devbox-shell.ts` answers an unrecognised command with a
// `fatal:` line, which every caller already treats as a git failure, so a new
// probe added upstream fails loudly here instead of silently reading as "the
// tree is clean".
//
// WHAT THE AGENT WRITES. A mock cannot write code, so it cannot invent a diff
// for an arbitrary prompt without lying about what it did. Instead the work
// products below are declared, and a run selects one by a stated keyword in
// its prompt — so what an offline run produces is predictable, inspectable,
// and covers the three branches the gate engine actually has: a clean change
// that auto-approves, a change the reviewer sends back, and a clean change on
// a protected path that needs a human.

import { createHash } from 'node:crypto';
import { clock, defineFixture } from './core/index.js';
import { diffFiles, diffStat } from './static-review.js';
import { demoAuthProducts, type AnsweredPhase, type ProductStep } from './demo-auth-products.js';

// ─── Work products ──────────────────────────────────────────────────────────
//
// Real unified diffs with hunk headers whose `+` counts match their bodies —
// the reviewer pins findings to new-side line numbers inside these hunks, and
// `parsePorcelainFiles` and the protected-paths gate both read these paths.

const SAMPLER_DIFF = `diff --git a/src/collector/sampler.ts b/src/collector/sampler.ts
index 2a1b3c4..5d6e7f8 100644
--- a/src/collector/sampler.ts
+++ b/src/collector/sampler.ts
@@ -14,7 +14,12 @@ export interface SamplerConfig {
 export function shouldSample(cfg: SamplerConfig, traceId: string): boolean {
-  return Math.random() < cfg.rate;
+  // Deterministic per trace: a random draw per span meant one trace was
+  // sampled in some services and dropped in others, so a trace that was kept
+  // arrived with holes in it.
+  const h = [...traceId].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
+  return (h % 10_000) / 10_000 < cfg.rate;
 }
diff --git a/src/collector/sampler.test.ts b/src/collector/sampler.test.ts
new file mode 100644
index 0000000..9a8b7c6
--- /dev/null
+++ b/src/collector/sampler.test.ts
@@ -0,0 +1,8 @@
+import { shouldSample } from './sampler';
+
+describe('shouldSample', () => {
+  it('is stable for one trace id', () => {
+    const cfg = { rate: 0.5 };
+    expect(shouldSample(cfg, 'abc123')).toBe(shouldSample(cfg, 'abc123'));
+  });
+});
`;

const THROTTLE_DIFF = `diff --git a/src/alerts/throttle.ts b/src/alerts/throttle.ts
index 7c8d9e0..1f2a3b4 100644
--- a/src/alerts/throttle.ts
+++ b/src/alerts/throttle.ts
@@ -22,9 +22,13 @@ export class Throttle {
   admit(alert: Alert): boolean {
-    validateWindow(this.windowMs);
     const seen = this.counts.get(alert.name) ?? 0;
+    console.log('throttle', alert.name, seen);
     if (seen >= this.limit) return false;
     this.counts.set(alert.name, seen + 1);
+    // TODO: the window never resets, so this throttles for ever after the
+    // first burst. Needs a sweep on an interval.
     return true;
   }
 }
`;

const AUTH_COOKIE_DIFF = `diff --git a/src/auth/session-cookie.ts b/src/auth/session-cookie.ts
index 4b5c6d7..8e9f0a1 100644
--- a/src/auth/session-cookie.ts
+++ b/src/auth/session-cookie.ts
@@ -31,6 +31,7 @@ export function cookieOptions(secure: boolean): CookieOptions {
   return {
     httpOnly: true,
     sameSite: 'lax',
+    partitioned: secure,
     secure,
     path: '/',
   };
 }
`;

const SIGNING_KEY_DIFF = `diff --git a/src/tokens/jwks-cache.ts b/src/tokens/jwks-cache.ts
index 3c4d5e6..7a8b9c0 100644
--- a/src/tokens/jwks-cache.ts
+++ b/src/tokens/jwks-cache.ts
@@ -18,4 +18,8 @@ export class JwksCache {
   keyFor(kid: string): JsonWebKey | undefined {
-    return this.current.get(kid);
+    // During a rotation a token can still carry the key being retired. Look it
+    // up in the previous set until that set's grace window closes, so nobody
+    // is signed out halfway through a rotation.
+    if (this.current.has(kid)) return this.current.get(kid);
+    return this.previousUntil > Date.now() ? this.previous.get(kid) : undefined;
   }
 }
diff --git a/src/tokens/jwks-cache.test.ts b/src/tokens/jwks-cache.test.ts
new file mode 100644
index 0000000..4e5f6a7
--- /dev/null
+++ b/src/tokens/jwks-cache.test.ts
@@ -0,0 +1,9 @@
+import { JwksCache } from './jwks-cache';
+
+describe('JwksCache during a rotation', () => {
+  it('still finds the retiring key inside its grace window', () => {
+    const cache = new JwksCache();
+    cache.rotate({ kid: 'next' }, { graceMs: 60_000 });
+    expect(cache.keyFor('previous')).toBeDefined();
+  });
+});
`;

const FEED_DEDUPE_DIFF = `diff --git a/src/ingest/upsert-events.ts b/src/ingest/upsert-events.ts
index 6b7c8d9..0e1f2a3 100644
--- a/src/ingest/upsert-events.ts
+++ b/src/ingest/upsert-events.ts
@@ -9,6 +9,9 @@ export async function upsertEvents(db: Db, rows: EventRow[]): Promise<number> {
   const sql = \`
     INSERT INTO events (event_id, payload_version, payload)
     VALUES \${placeholders(rows.length, 3)}
-    ON CONFLICT (event_id) DO UPDATE SET payload = EXCLUDED.payload\`;
+    ON CONFLICT (event_id, payload_version) DO NOTHING\`;
+  // The vendor reuses an event id for a corrected payload, so the id alone
+  // kept both versions. Keyed on the id and the payload version, a repeated
+  // backfill window changes nothing.
   return db.execute(sql, rows.flatMap((r) => [r.eventId, r.payloadVersion, r.payload]));
 }
diff --git a/src/ingest/upsert-events.test.ts b/src/ingest/upsert-events.test.ts
new file mode 100644
index 0000000..5a6b7c8
--- /dev/null
+++ b/src/ingest/upsert-events.test.ts
@@ -0,0 +1,10 @@
+import { upsertEvents } from './upsert-events';
+import { memoryDb, row } from '../test/memory-db';
+
+describe('upsertEvents', () => {
+  it('writes nothing when the same window is backfilled twice', async () => {
+    const db = memoryDb();
+    await upsertEvents(db, [row('e1', 2)]);
+    expect(await upsertEvents(db, [row('e1', 2)])).toBe(0);
+  });
+});
`;

const IDLE_COLLECTIONS_DIFF = `diff --git a/src/reports/idle-collections.ts b/src/reports/idle-collections.ts
index 1a2b3c4..5d6e7f9 100644
--- a/src/reports/idle-collections.ts
+++ b/src/reports/idle-collections.ts
@@ -6,5 +6,9 @@ export function idleCollections(stats: CollectionStats[]): CollectionStats[] {
   return stats
-    .filter((c) => c.queriesLastWeek === 0)
+    // A collection bills the floor of its key group whether or not anyone
+    // queries it, so a nearly quiet one costs the same as an empty one.
+    .filter((c) => c.queriesLastWeek < QUIET_QUERIES_PER_WEEK)
+    .sort((a, b) => a.queriesLastWeek - b.queriesLastWeek);
+ }
diff --git a/src/reports/idle-collections.test.ts b/src/reports/idle-collections.test.ts
new file mode 100644
index 0000000..5d6e7f9
--- /dev/null
+++ b/src/reports/idle-collections.test.ts
@@ -0,0 +1,8 @@
+import { idleCollections } from './idle-collections';
+
+describe('idleCollections', () => {
+  it('lists a collection with fewer than 100 queries a week', () => {
+    const quiet = { name: 'hr-archive', queriesLastWeek: 12 };
+    expect(idleCollections([quiet, { name: 'search', queriesLastWeek: 9000 }])).toEqual([quiet]);
+  });
+});
`;

const PROMPT_CACHE_DIFF = `diff --git a/src/prompts/prompt-cache.ts b/src/prompts/prompt-cache.ts
index 2b3c4d5..6e7f8a0 100644
--- a/src/prompts/prompt-cache.ts
+++ b/src/prompts/prompt-cache.ts
@@ -14,6 +14,10 @@ export class PromptCache {
   async get(name: string): Promise<Prompt> {
     const hit = this.entries.get(name);
     if (hit && hit.expiresAt > Date.now()) return hit.prompt;
-    return this.load(name);
+    // On expiry under load every caller used to reload at once. One load per
+    // name is in flight; the rest wait on it.
+    const pending = this.inFlight.get(name) ?? this.load(name).finally(() => this.inFlight.delete(name));
+    this.inFlight.set(name, pending);
+    return pending;
+  }
diff --git a/src/prompts/prompt-cache.test.ts b/src/prompts/prompt-cache.test.ts
new file mode 100644
index 0000000..6e7f8a0
--- /dev/null
+++ b/src/prompts/prompt-cache.test.ts
@@ -0,0 +1,10 @@
+import { PromptCache } from './prompt-cache';
+
+describe('PromptCache on expiry', () => {
+  it('loads an expired prompt once for many callers', async () => {
+    const load = jest.fn(async () => ({ name: 'supervisor', text: 'v2' }));
+    const cache = new PromptCache(load);
+    await Promise.all([cache.get('supervisor'), cache.get('supervisor'), cache.get('supervisor')]);
+    expect(load).toHaveBeenCalledTimes(1);
+  });
+});
`;

const QUEUE_SCALING_DIFF = `diff --git a/src/scaling/desired-replicas.ts b/src/scaling/desired-replicas.ts
index 3c4d5e6..7f8a9b1 100644
--- a/src/scaling/desired-replicas.ts
+++ b/src/scaling/desired-replicas.ts
@@ -4,5 +4,8 @@ export function desiredReplicas(m: ServingMetrics, limits: Limits): number {
-  const wanted = Math.ceil(m.cpuPercent / limits.targetCpuPercent * m.replicas);
+  // CPU stays low while requests queue behind a model load, so scale on the
+  // queue: one replica per \`requestsPerReplica\` waiting requests.
+  const wanted = Math.ceil(m.queueDepth / limits.requestsPerReplica);
+  return Math.min(limits.max, Math.max(limits.min, wanted));
+ }
diff --git a/src/scaling/desired-replicas.test.ts b/src/scaling/desired-replicas.test.ts
new file mode 100644
index 0000000..7f8a9b1
--- /dev/null
+++ b/src/scaling/desired-replicas.test.ts
@@ -0,0 +1,8 @@
+import { desiredReplicas } from './desired-replicas';
+
+describe('desiredReplicas', () => {
+  it('scales on queue depth even when CPU is idle', () => {
+    const limits = { min: 1, max: 20, requestsPerReplica: 8 };
+    expect(desiredReplicas({ queueDepth: 40, cpuPercent: 5, replicas: 2 }, limits)).toBe(5);
+  });
+});
`;

const BACK_GESTURE_DIFF = `diff --git a/src/navigation/back-handler.ts b/src/navigation/back-handler.ts
index 4d5e6f7..8a9b0c2 100644
--- a/src/navigation/back-handler.ts
+++ b/src/navigation/back-handler.ts
@@ -7,5 +7,8 @@ export function onBack(nav: NavState): BackResult {
-  return nav.canGoBack ? 'pop' : 'exit';
+  // An open drawer takes the back gesture first, so the Android back swipe
+  // closes it instead of leaving the screen behind it.
+  if (nav.drawerOpen) return 'close-drawer';
+  return nav.canGoBack ? 'pop' : 'exit';
+ }
diff --git a/src/navigation/back-handler.test.ts b/src/navigation/back-handler.test.ts
new file mode 100644
index 0000000..8a9b0c2
--- /dev/null
+++ b/src/navigation/back-handler.test.ts
@@ -0,0 +1,7 @@
+import { onBack } from './back-handler';
+
+describe('onBack', () => {
+  it('closes an open drawer before leaving the screen', () => {
+    expect(onBack({ drawerOpen: true, canGoBack: true })).toBe('close-drawer');
+  });
+});
`;

const FUSION_DIFF = `diff --git a/src/retrieval/fuse.ts b/src/retrieval/fuse.ts
index 5e6f7a8..9b0c1d3 100644
--- a/src/retrieval/fuse.ts
+++ b/src/retrieval/fuse.ts
@@ -3,6 +3,9 @@ export function fuse(dense: Hit[], keyword: Hit[], k = 60): Hit[] {
   const score = new Map<string, number>();
   for (const list of [dense, keyword]) {
-    list.forEach((h, i) => score.set(h.id, Math.max(score.get(h.id) ?? 0, h.score)));
+    // Reciprocal rank fusion: the two retrievers score on different scales,
+    // so a passage's rank in each list counts, not its raw score.
+    list.forEach((h, i) => score.set(h.id, (score.get(h.id) ?? 0) + 1 / (k + i + 1)));
+   }
diff --git a/src/retrieval/fuse.test.ts b/src/retrieval/fuse.test.ts
new file mode 100644
index 0000000..9b0c1d3
--- /dev/null
+++ b/src/retrieval/fuse.test.ts
@@ -0,0 +1,8 @@
+import { fuse } from './fuse';
+
+describe('fuse', () => {
+  it('ranks a passage both retrievers found above one only dense found', () => {
+    const both = { id: 'a', score: 0.2 }, denseOnly = { id: 'b', score: 0.9 };
+    expect(fuse([denseOnly, both], [both]).map((h) => h.id)).toEqual(['a', 'b']);
+  });
+});
`;

/**
 * What a run that changed nothing still cost.
 *
 * A run with no work product is not a free run — the agent was invoked, read
 * the repository and answered. Named rather than written inline so it reads as
 * a declared price for a declared outcome.
 */
export const IDLE_RUN_COST_USD = 0.01;

/** What an offline run leaves in the checkout. */
export interface WorkProduct {
  id: string;
  /**
   * Lower-cased substring of the task prompt that selects this product.
   * `null` with no `areas` is the fallback — exactly one product may be that.
   */
  keyword: string | null;
  /**
   * W-13 (WB-16): the initiatives whose work this product stands for, by the
   * `wi-<area>-` prefix of the work item id the prompt carries
   * (`renderWorkItemPrompt` writes `[wi-auth-e1-b4]` under the title). Read
   * when no keyword matched, so a run on the auth service does not report a
   * trace-sampler change.
   */
  areas?: string[];
  /** The agent's own closing answer, as `result.result` on the wire. */
  summary: string;
  /** Tool calls the transcript records, in order. */
  toolCalls: Array<{ name: string; target: string }>;
  diff: string;
  /** Dollars the runtime reports for the run — `result.total_cost_usd`. */
  costUsd: number;
  /**
   * The run's plan, emitted as the TodoWrite checklist a Claude Code run keeps
   * (lab contract §1). When present the run is narrated from `steps` rather
   * than `toolCalls`, re-emitting the plan as each step finishes an item.
   */
  plan?: string[];
  steps?: ProductStep[];
  /**
   * A question the run ends on instead of finishing (lab contract §2): the
   * last assistant text ends with '?' and the run stays open until somebody
   * answers it on the same session. Nothing is staged until then — `answered`
   * is the work the agent does once it has its answer.
   */
  question?: string;
  answered?: AnsweredPhase;
  /** `'demo'` paces each event by the demo's beat (mock/demo-pace.ts). */
  pace?: 'demo';
}

function defaultProducts(): WorkProduct[] {
  return [
    {
      id: 'throttle',
      keyword: 'noise',
      summary: 'Added a per-alert admission counter to the throttle so a flapping alert stops paging after the limit.',
      toolCalls: [
        { name: 'Read', target: 'src/alerts/throttle.ts' },
        { name: 'Edit', target: 'src/alerts/throttle.ts' },
      ],
      diff: THROTTLE_DIFF,
      costUsd: 0.11,
    },
    {
      id: 'auth-cookie',
      keyword: 'cookie',
      summary: 'Set the Partitioned attribute on the session cookie when it is issued over a secure connection.',
      toolCalls: [
        { name: 'Grep', target: 'cookieOptions' },
        { name: 'Edit', target: 'src/auth/session-cookie.ts' },
      ],
      diff: AUTH_COOKIE_DIFF,
      costUsd: 0.07,
    },
    {
      id: 'signing-key',
      keyword: null,
      areas: ['auth', 'zt'],
      summary: 'Kept the retiring signing key valid through its grace window so a key rotation signs nobody out, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/tokens/jwks-cache.ts' },
        { name: 'Edit', target: 'src/tokens/jwks-cache.ts' },
        { name: 'Write', target: 'src/tokens/jwks-cache.test.ts' },
      ],
      diff: SIGNING_KEY_DIFF,
      costUsd: 0.08,
    },
    {
      id: 'feed-dedupe',
      keyword: null,
      areas: ['lake', 'rta', 'ds', 'dsapi', 'fs'],
      summary: 'Keyed the event upsert on the event id and its payload version so a repeated backfill window writes nothing, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/ingest/upsert-events.ts' },
        { name: 'Edit', target: 'src/ingest/upsert-events.ts' },
        { name: 'Write', target: 'src/ingest/upsert-events.test.ts' },
      ],
      diff: FEED_DEDUPE_DIFF,
      costUsd: 0.1,
    },
    {
      id: 'idle-collections',
      keyword: null,
      areas: ['cost'],
      summary: 'Lists every search collection with fewer than 100 queries a week as idle, since each one bills the floor of its key group either way, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/reports/idle-collections.ts' },
        { name: 'Edit', target: 'src/reports/idle-collections.ts' },
        { name: 'Write', target: 'src/reports/idle-collections.test.ts' },
      ],
      diff: IDLE_COLLECTIONS_DIFF,
      costUsd: 0.06,
    },
    {
      id: 'prompt-cache',
      keyword: null,
      areas: ['llm'],
      summary: 'Made an expired prompt load once for every waiting caller instead of once each, so a TTL expiry under load no longer stampedes the registry, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/prompts/prompt-cache.ts' },
        { name: 'Edit', target: 'src/prompts/prompt-cache.ts' },
        { name: 'Write', target: 'src/prompts/prompt-cache.test.ts' },
      ],
      diff: PROMPT_CACHE_DIFF,
      costUsd: 0.08,
    },
    {
      id: 'queue-scaling',
      keyword: null,
      areas: ['inf'],
      summary: 'Scaled serving replicas on queue depth instead of CPU, which stays low while requests wait on a model load, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/scaling/desired-replicas.ts' },
        { name: 'Edit', target: 'src/scaling/desired-replicas.ts' },
        { name: 'Write', target: 'src/scaling/desired-replicas.test.ts' },
      ],
      diff: QUEUE_SCALING_DIFF,
      costUsd: 0.07,
    },
    {
      id: 'back-gesture',
      keyword: null,
      areas: ['mob'],
      summary: 'Let an open drawer take the Android back gesture before the screen behind it does, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/navigation/back-handler.ts' },
        { name: 'Edit', target: 'src/navigation/back-handler.ts' },
        { name: 'Write', target: 'src/navigation/back-handler.test.ts' },
      ],
      diff: BACK_GESTURE_DIFF,
      costUsd: 0.05,
    },
    {
      id: 'rank-fusion',
      keyword: null,
      areas: ['rag'],
      summary: 'Fused dense and keyword results by rank instead of raw score, so a passage both retrievers find ranks first, and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/retrieval/fuse.ts' },
        { name: 'Edit', target: 'src/retrieval/fuse.ts' },
        { name: 'Write', target: 'src/retrieval/fuse.test.ts' },
      ],
      diff: FUSION_DIFF,
      costUsd: 0.07,
    },
    {
      id: 'sampler',
      keyword: null,
      summary: 'Made trace sampling deterministic per trace id and pinned it with a test.',
      toolCalls: [
        { name: 'Read', target: 'src/collector/sampler.ts' },
        { name: 'Edit', target: 'src/collector/sampler.ts' },
        { name: 'Write', target: 'src/collector/sampler.test.ts' },
      ],
      diff: SAMPLER_DIFF,
      costUsd: 0.09,
    },
  ];
}

/**
 * The work an offline agent can do.
 *
 * `default` — three products covering the three branches `evaluate()` has:
 *             `sampler` is clean and untouched by any policy (auto-approves),
 *             and so are `signing-key`, `feed-dedupe` and the cost, LLM,
 *             inference, mobile and RAG products, the same clean change for
 *             each initiative's work items (picked by area),
 *             `throttle` earns real reviewer findings (comes back
 *             changes_requested), and `auth-cookie` is clean but lands on a
 *             `**​/auth/**` path the protected-paths policy routes to a human.
 * `empty`   — an agent that changes nothing. Declared, because "the run
 *             finished and there was nothing to govern" is a real outcome the
 *             pipeline handles separately and should be reachable offline.
 * `demo`    — the Computer Lab demo's Auth Migration agents
 *             (mock/demo-auth-products.ts) ahead of the default three.
 */
export const devboxWorkProducts = defineFixture<WorkProduct>({
  key: 'devbox-work-products',
  scenarios: {
    default: () => defaultProducts(),
    empty: () => [],
    // The Computer Lab demo's agents, FIRST so their keywords win over the
    // defaults' (`cookie` would otherwise claim the logout bug), then the
    // default three so any other prompt still lands where it always did.
    demo: () => [
      ...demoAuthProducts().map((p): WorkProduct => ({
        ...p,
        // The transcript's tool list, read off the narrated steps rather
        // than restated beside them.
        toolCalls: [...p.steps, ...(p.answered?.steps ?? [])]
          .filter((st) => st.tool)
          .map((st) => ({
            name: st.tool!.name,
            target: String(st.tool!.input['file_path'] ?? st.tool!.input['command'] ?? st.tool!.input['pattern'] ?? ''),
          })),
        pace: 'demo',
      })),
      ...defaultProducts(),
    ],
  },
});

/**
 * Which product a prompt asks for.
 *
 * First declared keyword the prompt contains, else the product for the work
 * item's initiative area (W-13, WB-16), else the fallback. Returns null
 * when the fixture is empty or declares no fallback — the caller renders that
 * as a run that changed nothing, which is a state the pipeline already has.
 */
export function selectWorkProduct(prompt: string): WorkProduct | null {
  const p = prompt.toLowerCase();
  const rows = devboxWorkProducts.rows();
  const area = /\[wi-([a-z]+)-/.exec(p)?.[1];
  return rows.find((w) => w.keyword !== null && p.includes(w.keyword))
    ?? (area ? rows.find((w) => w.keyword === null && w.areas?.includes(area)) : undefined)
    ?? rows.find((w) => w.keyword === null && !w.areas)
    ?? null;
}

// ─── Workspaces ─────────────────────────────────────────────────────────────

/** One devbox session's work branch. */
export interface MockWorkspace {
  sessionId: string;
  /** Commit shas, oldest first. Never empty — a checkout has a base commit. */
  commits: string[];
  /** Uncommitted work on top of the commits; null when the tree is clean. */
  pending: { diff: string; files: string[] } | null;
  /** When this workspace was first touched — the clone, in effect. */
  openedAt: string;
}

/**
 * Live workspaces.
 *
 * `default` — none. Offline there is no microVM until something runs in one,
 *             which is also true online: a session exists because a clone or a
 *             run created it. Rows appear as sessions are used and
 *             `POST /api/__mock/reset` takes them away again, so an auditor
 *             never inherits the previous auditor's dirty tree.
 */
export const devboxWorkspaces = defineFixture<MockWorkspace>({
  key: 'devbox-workspaces',
  scenarios: { default: () => [] },
});

/**
 * A sha for the nth commit of a session.
 *
 * Derived, not minted: the same session and index always produce the same sha,
 * so a workspace can be reasoned about across a restart, and two sessions can
 * never collide. 40 hex characters because `commitCapture` refuses anything
 * that is not (`/^[0-9a-f]{40}$/`).
 */
function shaFor(sessionId: string, index: number): string {
  return createHash('sha1').update(`orgiq-mock-devbox:${sessionId}:${index}`).digest('hex');
}

/** The workspace for a session, opened with a base commit on first touch. */
export function workspaceFor(sessionId: string): MockWorkspace {
  const rows = devboxWorkspaces.rows();
  const found = rows.find((w) => w.sessionId === sessionId);
  if (found) return found;
  const created: MockWorkspace = {
    sessionId,
    commits: [shaFor(sessionId, 0)],
    pending: null,
    openedAt: clock.nowIso(),
  };
  rows.push(created);
  return created;
}

/** `git status --porcelain -uall` for the pending work: `??` new, ` M` modified. */
export function porcelain(ws: MockWorkspace): string {
  if (!ws.pending) return '';
  const newFiles = new Set(
    [...ws.pending.diff.matchAll(/^diff --git a\/.* b\/(.*)\nnew file mode/gm)].map((m) => m[1]!),
  );
  return ws.pending.files.map((f) => `${newFiles.has(f) ? '??' : ' M'} ${f}`).join('\n');
}

/** `git diff --stat | tail -1` — computed from the diff, never stored beside it. */
export function pendingStat(ws: MockWorkspace): string {
  return ws.pending ? diffStat(ws.pending.diff) : '';
}

/** Leave a run's work in the tree. Replaces whatever was pending, as a run does. */
export function stageWork(sessionId: string, diff: string): void {
  const ws = workspaceFor(sessionId);
  ws.pending = { diff, files: diffFiles(diff) };
}

/** `git add -A && git commit && git rev-parse HEAD` — the new HEAD, or null on a clean tree. */
export function commitPending(sessionId: string): string | null {
  const ws = workspaceFor(sessionId);
  if (!ws.pending) return null;
  const sha = shaFor(sessionId, ws.commits.length);
  ws.commits.push(sha);
  ws.pending = null;
  return sha;
}

/** Does this commit still exist on the work branch? */
export function hasCommit(sessionId: string, sha: string): boolean {
  return workspaceFor(sessionId).commits.includes(sha);
}

/** `git reset --hard <sha>~1`, with the pipeline's own guards: HEAD only, parent must exist. */
export function resetToParent(sessionId: string, sha: string): boolean {
  const ws = workspaceFor(sessionId);
  if (ws.commits[ws.commits.length - 1] !== sha || ws.commits.length < 2) return false;
  ws.commits.pop();
  ws.pending = null;
  return true;
}
