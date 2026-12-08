// Test plumbing for the voice navigator: a virtual clock with timers, a fake
// fetch with a request log, and the middleware's own modules loaded by path
// (so the portal's copies are checked against the real thing, not a fixture).

import type { Palette, ToolContext } from '../tools.ts';
import type { Action } from '../../capabilities';

const MIDDLEWARE = new URL('../../../../../middleware/src/lib/voice/', import.meta.url);

/**
 * middleware/src/lib/voice/<file>, compiled with esbuild (the middleware uses
 * TypeScript that plain type stripping refuses) and imported from a data URL.
 * The files it loads import only types and node builtins.
 */
export async function middlewareVoice<T = Record<string, unknown>>(file: string): Promise<T> {
  const { readFile } = await import('node:fs/promises');
  const { transform } = await import('esbuild');
  const source = await readFile(new URL(file, MIDDLEWARE), 'utf8');
  const { code } = await transform(source, { loader: 'ts', format: 'esm', target: 'node22' });
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as T;
}

/**
 * The real palette table: components/shell/portalCommands.ts bundled with
 * esbuild (it is React-bound, so node cannot load it), its session hook
 * stubbed out. The tests gate navigate with exactly what the dock passes.
 */
export async function loadPalette(): Promise<Palette & { pages: Array<{ label: string; path: string; tenant: string; roles?: string[]; pageId?: string }> }> {
  const { build } = await import('esbuild');
  const { mkdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const portal = fileURLToPath(new URL('../../../../', import.meta.url));
  const out = `${portal}node_modules/.cache/voice-dock-test`;
  mkdirSync(out, { recursive: true });
  await build({
    stdin: { contents: "export { PAGES, isPageVisible } from './src/components/shell/portalCommands.ts';", resolveDir: portal, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'error', outfile: `${out}/palette-${process.pid}.mjs`,
    plugins: [{
      name: 'palette-stubs',
      setup(b) {
        b.onResolve({ filter: /lib\/auth$/ }, () => ({ path: 'auth', namespace: 'stub' }));
        // The compute entry pulls xterm's stylesheet at import; the palette table needs none of it.
        b.onResolve({ filter: /^@connorhoehn\/ui-components\/compute$/ }, () => ({ path: 'compute', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
          loader: 'js',
          contents: a.path === 'auth' ? 'export const useSession = () => ({ session: null }); export const holdsInterviewSeats = () => false;'
            : 'export const openShell = () => {}; export const useComputeOptional = () => null;',
        }));
      },
    }],
  });
  // One bundle per process: the suite runs test files in parallel, and a shared file was read half-written.
  const m = await import(`${out}/palette-${process.pid}.mjs`) as { PAGES: Palette['pages']; isPageVisible: Palette['visible'] };
  const { rmSync } = await import('node:fs');
  rmSync(`${out}/palette-${process.pid}.mjs`, { force: true });
  return { pages: [...m.PAGES], visible: m.isPageVisible };
}

export const PALETTE = await loadPalette();

export class FakeClock {
  t = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = (): number => this.t;
  setTimer = (fn: () => void, ms: number): number => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  };
  clearTimer = (id: unknown): void => { this.timers.delete(id as number); };
  /** Advance in steps, firing due timers in time order and letting promises settle between them. */
  async advance(ms: number, step = 10): Promise<void> {
    const end = this.t + ms;
    while (this.t < end) {
      this.t = Math.min(end, this.t + step);
      for (;;) {
        const due = [...this.timers.entries()].filter(([, v]) => v.at <= this.t).sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
        if (!due.length) break;
        const [id, timer] = due[0]!;
        this.timers.delete(id);
        timer.fn();
        await flush();
      }
      await flush();
    }
  }
}

// The one real-async step under the fake clock is the argument hash (tools.ts, crypto.subtle.digest), which runs on
// the thread pool: on a loaded runner it can outlast five immediates, and the row it gates is then read too early
// (CI raced on this twice). Count the digests in flight and let flush wait for them.
let digestsInFlight = 0;
{
  const subtle = globalThis.crypto.subtle;
  const digest = subtle.digest.bind(subtle);
  Object.defineProperty(subtle, 'digest', {
    configurable: true, writable: true,
    value: (...args: Parameters<SubtleCrypto['digest']>) => {
      digestsInFlight++;
      return digest(...args).finally(() => { digestsInFlight--; });
    },
  });
}

export async function flush(): Promise<void> {
  for (let round = 0; round < 200; round++) {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    if (digestsInFlight === 0) return;
    await new Promise((r) => setTimeout(r, 1));
  }
}

export interface LoggedRequest { method: string; url: string; body: unknown }

export type Route = (req: LoggedRequest) => { status: number; body: unknown } | undefined;

export function fakeFetch(routes: Route[]) {
  const log: LoggedRequest[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    let body: unknown;
    try { body = init?.body ? JSON.parse(String(init.body)) : undefined; } catch { body = init?.body; }
    const req = { method: init?.method ?? 'GET', url, body };
    log.push(req);
    for (const r of routes) {
      const hit = r(req);
      if (hit) return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'no route' }), { status: 404 });
  };
  return { fetch, log };
}

export const route = (method: string, prefix: string, status: number, body: unknown): Route =>
  (req) => (req.method === method && req.url.startsWith(prefix) ? { status, body } : undefined);

export function toolContext(over: Partial<ToolContext> & { allow?: Action[]; deny?: Action[] } = {}): ToolContext & { navigations: string[] } {
  const navigations: string[] = [];
  const { allow, deny, ...rest } = over;
  return {
    tenant: 'orgiq', role: 'sme', userId: 'u-me', ledger: new Map(), palette: PALETTE, now: () => new Date('2026-11-08T12:00:00Z'),
    can: (a: Action) => (deny ? !deny.includes(a) : allow ? allow.includes(a) : true),
    fetch: async () => { throw new Error('no network in this test'); },
    navigate: (p: string) => { navigations.push(p); },
    ...rest,
    navigations,
  };
}

/** The real live-events log, one parsed object per line (with the probe's t/s/dir fields). */
export async function liveEvents(): Promise<Array<Record<string, unknown>>> {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('../../../../../docs/voice/live-events.jsonl', import.meta.url), 'utf8');
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** A probe line as the data channel would deliver it: the event without the probe's own fields. */
export function wireEvent(line: Record<string, unknown>): string {
  const { t: _t, s: _s, dir: _d, ...event } = line;
  return JSON.stringify(event);
}

/** A tool-call row (POST /:id/events, the legacy form), not a batch of the session log's events. */
export function isToolRow(r: LoggedRequest): boolean {
  return r.url.endsWith('/events') && !(r.body && typeof r.body === 'object' && 'events' in (r.body as object));
}

/** Every session-log event the dock posted, in order, flattened out of its batches. */
export function loggedEvents(log: readonly LoggedRequest[]): Array<Record<string, unknown>> {
  return log.filter((r) => r.url.endsWith('/events') && !isToolRow(r)).flatMap((r) => (r.body as { events: Array<Record<string, unknown>> }).events);
}

/**
 * The record-action registry (CO-2, AG-8) for one initiative: its proposal route checks the typed operations
 * (here: each comes back as proposed, or refused with `refusal`), and its apply answers a result per operation.
 */
export function registryRoutes(initiativeId: string, over: { refusal?: string; needsReason?: { field: string; ask: string }; applied?: boolean } = {}): Route[] {
  const base = `/api/graph/projects/${initiativeId}/actions`;
  return [
    (req) => {
      if (req.method !== 'POST' || req.url !== `${base}/proposal`) return undefined;
      const ops = ((req.body as { operations?: Array<{ action: string; args: Record<string, unknown> }> })?.operations ?? []);
      return { status: 200, body: { kind: 'proposal', reply: 'Here is the change.', dropped: [], engine: 'typed', chargeRunId: null,
        operations: ops.map((o, i) => ({ n: i + 1, ...o, line: o.action, record: { type: 'work_item', id: String(o.args['workItemId'] ?? ''), title: '' },
          ...(over.refusal ? { refusal: over.refusal } : {}), ...(over.needsReason && !o.args['cancelReason'] ? { needsReason: over.needsReason } : {}) })) } };
    },
    (req) => {
      if (req.method !== 'POST' || req.url !== `${base}/apply`) return undefined;
      const ops = ((req.body as { operations?: unknown[] })?.operations ?? []);
      return { status: 200, body: { results: ops.map((_, i) => ({ n: i + 1, ok: over.applied !== false, said: over.applied === false ? 'Only its assignee can change it.' : 'Done' })), dropped: [] } };
    },
  ];
}
/** The writes a test asserts: everything but reads and the registry's proposal check, which writes nothing. */
export const isWrite = (l: LoggedRequest): boolean => l.method !== 'GET' && !/\/actions\/proposal$/.test(l.url);
