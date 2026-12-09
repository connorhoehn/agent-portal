export interface HealthProbeStatus {
  ok: boolean;
  error?: string;
}

export interface HealthProbeSnapshot extends HealthProbeStatus {
  checkedAt?: number;
  refreshing?: boolean;
  stale?: boolean;
}

/** Diagnostics refresh independently of HTTP health polls. Never report an
 * untested dependency as healthy, or start another probe while one is pending.
 * With `timeoutMs`, a probe that has not answered by then fails with
 * "timed out after Nms", so a hung dependency reads as a failure instead of
 * leaving one refresh pending forever. */
export function createHealthProbe(
  ttlMs: number,
  run: () => Promise<HealthProbeStatus>,
  summarize: (error: unknown) => string,
  timeoutMs?: number,
) {
  const bounded = timeoutMs === undefined ? run : () => new Promise<HealthProbeStatus>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeout(timeoutMs)), timeoutMs);
    timer.unref?.();
    run().then(resolve, reject).finally(() => clearTimeout(timer));
  });
  let cached: { status: HealthProbeStatus; checkedAt: number } | undefined;
  let pending: Promise<HealthProbeStatus> | undefined;
  let generation = 0;

  function check(): Promise<HealthProbeStatus> {
    if (cached && Date.now() - cached.checkedAt < ttlMs) return Promise.resolve({ ...cached.status });
    if (pending) return pending;
    const currentGeneration = generation;
    const work = Promise.resolve().then(bounded).catch(error => ({ ok: false, error: error instanceof ProbeTimeout ? error.message : summarize(error) })).then(status => {
      if (currentGeneration === generation) cached = { status: { ...status }, checkedAt: Date.now() };
      return { ...status };
    }).finally(() => { if (pending === work) pending = undefined; });
    pending = work;
    return work;
  }

  function view(): HealthProbeSnapshot {
    if (!cached) return { ok: false, error: 'CheckPending', refreshing: true };
    return { ...cached.status, checkedAt: cached.checkedAt,
      refreshing: !!pending, stale: Date.now() - cached.checkedAt >= ttlMs };
  }

  return {
    check,
    snapshot(): HealthProbeSnapshot {
      void check();
      return view();
    },
    /**
     * The verdict as of now: a fresh cached one as is, otherwise this request
     * waits for the refresh (bounded by `timeoutMs`) instead of answering with
     * the previous poll's. Never rejects.
     */
    async current(): Promise<HealthProbeSnapshot> {
      await check();
      return view();
    },
    reset(): void { generation++; cached = undefined; pending = undefined; },
  };
}

/** A probe that did not answer within its bound. */
export class ProbeTimeout extends Error {
  constructor(ms: number) { super(`timed out after ${ms}ms`); this.name = 'ProbeTimeout'; }
}
