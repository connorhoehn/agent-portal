// The Capability Events feed on the mock: the sandbox and browser sessions the
// Capabilities pages list, replayed as the events that would have produced them.
//
// WHY DERIVED. The real feed is an in-memory ring (lib/invocations.ts) that
// fills only when someone runs code or drives a browser, so on `dev:mock` the
// Capability Events page and the Code Interpreter's traces sat empty beside
// session lists claiming seven executions and twelve page loads (audit WB-19).
// Writing a second list of events would give those pages two numbers to
// disagree about, so each event here is one step of a session fixture
// (mock/capabilities.ts): a code session's `SANDBOX_HISTORY` entries, a browser
// session's pages. Change a session and its events move with it; pin a session
// fixture to `empty` and this feed is empty too.
//
// The events are agent runs inside the org, not anyone's own: `tenant` is the
// org's and `userId` is null, so the route shows their text to the org's
// fleet-wide roles and withholds it from a member (routes/observability.ts).

import { codeSessions, browserSessions, SANDBOX_HISTORY, SEARCH_BROWSER_PAGES, ADVISOR_BROWSER_PAGES } from './capabilities.js';
import type { CapabilityEvent } from '../lib/invocations.js';
import type { SandboxExecution } from '../providers/types.js';

const BROWSER_PAGES: Readonly<Record<string, readonly string[]>> = {
  'bs-m1n2o3p4': SEARCH_BROWSER_PAGES,
  'bs-q5r6s7t8': ADVISOR_BROWSER_PAGES,
};

const ERROR_OUTPUT = /^[A-Z][A-Za-z]*Error:/;

function rowsOf<R>(read: () => R[]): R[] {
  try {
    return read();
  } catch {
    return []; // the `error` scenario throws: no sessions listed, no events either
  }
}

/** Evenly spaced instants from `from` to `to`, `n` of them, oldest first. */
function spread(from: string, to: string, n: number): string[] {
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (n <= 1) return [new Date(b).toISOString()];
  return Array.from({ length: n }, (_, i) => new Date(a + ((b - a) * i) / (n - 1)).toISOString());
}

function snippet(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Newest first, the order the ring keeps. */
export function buildMockCapabilityEvents(): CapabilityEvent[] {
  const events: CapabilityEvent[] = [];

  for (const s of rowsOf(() => codeSessions.rows())) {
    const steps = SANDBOX_HISTORY[s.sessionId];
    if (!steps) continue;
    const at = spread(s.startedAt, s.lastActivityAt, steps.length);
    steps.forEach((step, i) => {
      const failed = ERROR_OUTPUT.test(step.output);
      events.push({
        id: `mock-cap-${s.sessionId}-${i}`,
        kind: 'code_execute',
        startedAt: at[i]!,
        durationMs: 180 + ((i * 137) % 900),
        sessionId: s.sessionId,
        detail: {
          agentName: s.agentName,
          language: 'python',
          codeSnippet: snippet(step.code, 160),
          outputSnippet: snippet(step.output || '(no output)', 200),
        },
        ok: !failed,
        ...(failed ? { error: step.output } : {}),
        userId: null,
        tenant: 'orgiq',
      });
    });
  }

  for (const s of rowsOf(() => browserSessions.rows())) {
    const pages = BROWSER_PAGES[s.sessionId];
    if (!pages || pages.length === 0) continue;
    const at = spread(s.startedAt, s.lastActivityAt, pages.length);
    const base = { sessionId: s.sessionId, userId: null, tenant: 'orgiq', ok: true } as const;
    events.push({
      ...base,
      id: `mock-cap-${s.sessionId}-launch`,
      kind: 'browser_launch',
      startedAt: at[0]!,
      durationMs: 2400,
      detail: { agentName: s.agentName, url: pages[0]! },
    });
    pages.slice(1).forEach((url, i) => {
      const last = i === pages.length - 2;
      events.push({
        ...base,
        id: `mock-cap-${s.sessionId}-nav-${i + 1}`,
        kind: 'browser_navigate',
        startedAt: at[i + 1]!,
        durationMs: 650 + ((i * 211) % 1400),
        detail: { agentName: s.agentName, url, pageTitle: last ? s.pageTitle : '' },
      });
    });
  }

  return events.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/**
 * The same sandbox steps as the agents' own executions, keyed by the invocation
 * that ran them: for each code session, the invocation of that agent that
 * started nearest the session did. The Code Interpreter's "Agent Sandbox
 * Executions" panel reads them off the invocation rows.
 */
export function mockSandboxExecutions(
  invocations: ReadonlyArray<{ id: string; agentId: string; startedAt: string }>,
): Map<string, SandboxExecution[]> {
  const out = new Map<string, SandboxExecution[]>();
  for (const s of rowsOf(() => codeSessions.rows())) {
    const steps = SANDBOX_HISTORY[s.sessionId];
    if (!steps) continue;
    const started = Date.parse(s.startedAt);
    let best: { id: string; gap: number } | null = null;
    for (const inv of invocations) {
      if (inv.agentId !== `orgiq-${s.agentName}`) continue;
      const gap = Math.abs(Date.parse(inv.startedAt) - started);
      if (!best || gap < best.gap) best = { id: inv.id, gap };
    }
    if (!best) continue;
    const at = spread(s.startedAt, s.lastActivityAt, steps.length);
    const runs = steps.map((step, i): SandboxExecution => ({
      code: step.code,
      output: step.output,
      durationMs: 180 + ((i * 137) % 900),
      sessionId: s.sessionId,
      timestamp: at[i]!,
      ...(ERROR_OUTPUT.test(step.output) ? { error: step.output } : {}),
    }));
    out.set(best.id, [...(out.get(best.id) ?? []), ...runs]);
  }
  return out;
}
