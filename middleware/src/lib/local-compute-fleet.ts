// Local-compute presence registry — the live sessions running on developers'
// OWN machines, as announced by the local claude-mem plugin.
//
// Sibling of devbox-fleet.ts and deliberately in-memory like it: a session is
// presence, not a record. The durable half (the paired machine, its token) is
// compute_nodes in Aurora (providers/local-compute.ts); the plugin re-announces
// within one heartbeat after a middleware restart, so persisting sessions would
// only produce rows that lie about liveness.
//
// EPHEMERAL, AND STILL RESETTABLE. That argument is about durability and it is
// intact — nothing here reaches a database, and the store still dies with the
// process. It is not an argument for being unresettable: an auditor who ends a
// session or heartbeats a node back from `stale` has changed the world for
// whoever looks next, and the only way back used to be restarting the
// middleware. So the rows live in the `local-presence` fixture
// (mock/local-compute.ts), which is in-memory too and costs nothing at run
// time, and `POST /api/__mock/reset` puts the world back.
//
// `subscribers` below stays a module-level `Set` deliberately. It holds live
// SSE callbacks — open HTTP responses, not data — and a reset that cleared
// them would silently detach every `/api/local-compute/stream` with no error
// and no reconnect. Data is resettable; connections are not data.
//
// Status is DERIVED from last_seen, never claimed by the client:
//   ≤ 90s    connected
//   ≤ 5min   stale       (missed heartbeats; machine may be asleep)
//   beyond   offline     (sessions dropped from listings)
// The 5-minute horizon matches the announce protocol's idle heartbeat.

import { clock } from '../mock/core/index.js';
import { localPresence, presenceRowFor, upsertPresenceRow } from '../mock/local-compute.js';

export type NodePresenceStatus = 'connected' | 'stale' | 'offline';

/**
 * How a paired workstation appears in `agent_jobs.box_id`.
 *
 * The queue's `box_id` is a bare TEXT column with no foreign key — deliberately,
 * so a non-devbox executor can hold a claim — but everything that walks the
 * queue assumed a box id names a *microVM* it can invoke, stop and tail through
 * AgentCore. A local node cannot be any of those things, so the id has to say
 * which kind it is, and the prefix is that discriminator.
 *
 * Three places branch on it, each of which did the wrong thing without it:
 * `job-dispatcher.ts` (do not adopt it as an idle box, do not push work to it),
 * `devbox-reaper.ts` (do not try to stop it through an API that has never heard
 * of it), and the queue's own boot recovery (do not requeue its in-flight work).
 *
 * A prefix rather than a column because it travels with the id itself. The value
 * is read back out of Aurora by code paths that never see the node row, and a
 * discriminator that requires a join is a discriminator someone will forget.
 */
export const LOCAL_BOX_PREFIX = 'local:';

/** The `agent_jobs.box_id` a paired node claims work under. */
export function localBoxId(nodeId: string): string {
  return `${LOCAL_BOX_PREFIX}${nodeId}`;
}

/** Whether a queue `box_id` belongs to a paired workstation rather than a microVM. */
export function isLocalBoxId(boxId: string | null | undefined): boolean {
  return typeof boxId === 'string' && boxId.startsWith(LOCAL_BOX_PREFIX);
}

/** The node id inside a local box id, or null if it is not one. */
export function nodeIdFromBoxId(boxId: string | null | undefined): string | null {
  return isLocalBoxId(boxId) ? boxId!.slice(LOCAL_BOX_PREFIX.length) : null;
}

/** The local memory sidecar's own account of how synced it is. Computed on the
 *  machine (outbox depth, hub cursor age), relayed verbatim — the middleware
 *  has no better source of truth about a laptop's SQLite than the laptop. */
export interface LocalMemoryState {
  mode: 'synced' | 'pending' | 'offline' | 'disabled';
  /** Rows in the sidecar's outbox still awaiting upload (synced_at IS NULL). */
  pendingOps?: number;
  lastPushAt?: number;
  /** How stale the machine's read replica is, seconds. */
  pullCursorAgeS?: number;
  importedPacks?: string[];
}

export interface LocalSession {
  sessionId: string;
  /** Which harness is running: claude-code | cursor | other. Informational. */
  harness: string;
  projectId?: string;
  repo?: string;
  branch?: string;
  worktree?: string;
  /** One distilled line of what the session is doing — never raw prompt text. */
  intent?: string;
  touching?: string[];
  /** bedrock | anthropic | ollama | vllm | lmstudio | ... */
  modelProvider?: string;
  model?: string;
  /** Fraction (0-1) of the model's context window in use, if the harness knows. */
  contextUsed?: number;
  memory?: LocalMemoryState;
  startedAt?: number;
  lastSeenAt: string;
}

export interface NodePresence {
  nodeId: string;
  status: NodePresenceStatus;
  lastSeenAt: string | null;
  sessions: LocalSession[];
}

/**
 * A machine health snapshot, self-reported by the worker on its periodic
 * `/announce` call (`tools/local-compute-worker.mjs` `announce()`, the call
 * that actually repeats — `/heartbeat` exists but nothing in that worker calls
 * it). Every field is OPTIONAL, independently: a worker degrades silently
 * when a `node:os` read throws, so a partial report (e.g. memory but no load
 * average) is a legitimate shape, not a malformed one.
 */
export interface NodeMetrics {
  /** `os.loadavg()[0]`. */
  loadAvg1?: number;
  /** `os.cpus().length`. */
  cpuCount?: number;
  memTotalMb?: number;
  memFreeMb?: number;
  /** `os.uptime()`, seconds. */
  uptimeS?: number;
  workerVersion?: string;
  /** How many jobs this worker currently holds. */
  activeJobs?: number;
  /**
   * The repositories the operator trusts on this machine to run their own tests
   * (canonical `https://host/owner/name`, tools/local-compute-policy.mjs). Absent from a
   * worker built before repository trust, which the portal says rather than guessing.
   */
  trustedRepos?: string[];
  /** True when the worker is paired with a server on its own machine and so trusts every repository. */
  trustsAll?: boolean;
}

/** A `NodeMetrics` plus the server-stamped instant it was observed. */
export interface NodeMetricsSnapshot extends NodeMetrics {
  at: string;
  /**
   * The worker is older than MIN_REPO_WORKER_VERSION, so the server sends it no repository
   * job (routes/local-compute.ts claim) until its operator updates it. Derived on read.
   */
  workerUpdateRequired?: boolean;
}

/**
 * The oldest worker a repository job is sent to (AU-4). From 1.4.0 a run on a repository its
 * operator has not trusted is started in the CLI's restricted mode (no command or code tool)
 * and the worker does its git; an older worker would give that run a shell.
 */
export const MIN_REPO_WORKER_VERSION = '1.4.0';

/** Whether a reported worker version is at least `min` (dotted numbers; anything else is too old). */
export function workerVersionAtLeast(version: unknown, min: string = MIN_REPO_WORKER_VERSION): boolean {
  if (typeof version !== 'string') return false;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const want = min.split('.').map(Number);
  const got = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i += 1) {
    if (got[i]! !== want[i]!) return got[i]! > want[i]!;
  }
  return true;
}

const CONNECTED_HORIZON_MS = 90_000;
const STALE_HORIZON_MS = 5 * 60_000;
const INTENT_MAX = 200;
const TOUCHING_MAX = 20;

const subscribers = new Set<(nodeId: string) => void>();

/** Presence reads the same clock its fixture writes with, so a test can freeze
 *  one instant and assert the derived status exactly. Unfrozen it is
 *  `Date.now()`. */
function now(): string {
  return clock.nowIso();
}

function notify(nodeId: string): void {
  for (const cb of subscribers) {
    try { cb(nodeId); } catch { /* one bad subscriber must not break the fan-out */ }
  }
}

/** Clamp caller-supplied presence fields — the plugin is trusted to write
 *  presence, not to size it. */
function sanitize(s: LocalSession): LocalSession {
  return {
    ...s,
    intent: s.intent?.slice(0, INTENT_MAX),
    touching: s.touching?.slice(0, TOUCHING_MAX),
    lastSeenAt: now(),
  };
}

/**
 * An announce is an authoritative SNAPSHOT of the node's live sessions — the
 * plugin owns the truth about what is running on its machine, so sessions
 * absent from the snapshot are dropped rather than lingered. (A crash between
 * announces is covered by the staleness horizon, not by tombstones.)
 *
 * `metrics` is a SEPARATE, older-worker-compatible channel: `undefined`/`null`
 * means this call said nothing about metrics — an older worker byte-for-byte
 * unchanged — and the previously stored snapshot (if any) is left alone
 * rather than wiped. A worker that DOES report replaces the whole snapshot,
 * stamped with the observation time.
 */
export function recordAnnounce(
  nodeId: string,
  sessions: LocalSession[],
  metrics?: NodeMetrics | null,
): NodePresence {
  // Deduplicated by sessionId, last write winning at the first position the id
  // appeared — what the `Map` this replaced did, kept because an announce
  // carrying one id twice must not produce two rows for one session.
  const deduped: LocalSession[] = [];
  const seen = new Map<string, number>();
  for (const s of sessions) {
    if (!s.sessionId) continue;
    const at = seen.get(s.sessionId);
    if (at === undefined) {
      seen.set(s.sessionId, deduped.length);
      deduped.push(sanitize(s));
    } else {
      deduped[at] = sanitize(s);
    }
  }
  const existing = presenceRowFor(nodeId);
  const nextMetrics: NodeMetricsSnapshot | null = metrics
    ? { ...metrics, at: now() }
    : (existing?.metrics ?? null);
  upsertPresenceRow({ nodeId, lastSeenAt: now(), sessions: deduped, metrics: nextMetrics });
  notify(nodeId);
  return presenceOf(nodeId);
}

/** A heartbeat with no session changes — just proof of life. */
export function recordHeartbeat(nodeId: string): void {
  const row = presenceRowFor(nodeId);
  if (!row) return;
  row.lastSeenAt = now();
  notify(nodeId);
}

export function endSession(nodeId: string, sessionId: string): boolean {
  const row = presenceRowFor(nodeId);
  if (!row) return false;
  const i = row.sessions.findIndex((s) => s.sessionId === sessionId);
  if (i < 0) return false;
  row.sessions.splice(i, 1);
  row.lastSeenAt = now();
  notify(nodeId);
  return true;
}

export function statusOfNode(lastSeenAt: string | null): NodePresenceStatus {
  if (!lastSeenAt) return 'offline';
  const age = clock.now().getTime() - Date.parse(lastSeenAt);
  if (age <= CONNECTED_HORIZON_MS) return 'connected';
  if (age <= STALE_HORIZON_MS) return 'stale';
  return 'offline';
}

export function presenceOf(nodeId: string): NodePresence {
  const row = presenceRowFor(nodeId);
  if (!row) return { nodeId, status: 'offline', lastSeenAt: null, sessions: [] };
  const status = statusOfNode(row.lastSeenAt);
  return {
    nodeId,
    status,
    lastSeenAt: row.lastSeenAt,
    // An offline node's sessions are gone as far as anyone watching is
    // concerned — reporting them would offer presence the machine can't back.
    sessions: status === 'offline' ? [] : row.sessions.map(copySession),
  };
}

/** Rows are the live fixture array now, so a reader that got the stored object
 *  could edit presence by reference — and a `touching` array by reference
 *  survives even a shallow copy. */
function copySession(s: LocalSession): LocalSession {
  return { ...s, ...(s.touching ? { touching: [...s.touching] } : {}) };
}

/**
 * The machine's last-reported metrics, or null when it has never reported
 * any — or, same rule as sessions in `presenceOf`, when the machine has aged
 * past the offline horizon. A CPU/memory snapshot from ten minutes ago is
 * presence the machine cannot back any more than an offline session list is.
 */
export function metricsOf(nodeId: string): NodeMetricsSnapshot | null {
  const row = presenceRowFor(nodeId);
  if (!row?.metrics) return null;
  if (statusOfNode(row.lastSeenAt) === 'offline') return null;
  return { ...row.metrics, workerUpdateRequired: !workerVersionAtLeast(row.metrics.workerVersion) };
}

/** Presence change feed. The callback receives the nodeId that changed; the
 *  subscriber re-reads presenceOf() for the current truth. */
export function subscribePresence(cb: (nodeId: string) => void): () => void {
  subscribers.add(cb);
  return () => { subscribers.delete(cb); };
}

/**
 * Test hook — put the seeded presence back and drop every subscriber.
 *
 * `POST /api/__mock/reset` does the first half only: it resets the fixture and
 * leaves open SSE streams attached, which is the difference between a test
 * tearing down a process-shaped world and an auditor restoring a data-shaped
 * one.
 */
export function _resetLocalFleet(): void {
  localPresence.reset();
  subscribers.clear();
}
