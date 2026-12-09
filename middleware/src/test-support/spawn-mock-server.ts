// A real mock BFF in a child process, on a port it is known to own (audit E-10).
//
// The old pattern found a free port by listening on 0 and closing, then spawned the server on it and trusted the first
// /api/health answer. Between the close and the server's listen another process (another suite, another agent's dev server)
// could take the port: the child died with EADDRINUSE, and the health probe got its answer from the stranger. Here a server
// is trusted only once its own log says it listens on the port, and a lost port is retried on a new one.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

/** dev:mock's leading VAR=value words, as the package script sets them. */
export function devMockEnv(root: string): Record<string, string> {
  const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['dev:mock'] as string;
  const env: Record<string, string> = {};
  for (const tok of script.split(/\s+/)) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(tok);
    if (!m) break;
    env[m[1]!] = m[2]!;
  }
  return env;
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

export interface MockServer {
  child: ChildProcess;
  base: string;
  /** The last 4000 characters of the child's output. */
  log: () => string;
  stop: () => void;
}

/**
 * Spawn `tsx src/index.ts` from `root` with dev:mock's environment plus `env`, on a fresh port, and resolve once the child
 * itself reports listening on it and answers /api/health. A child that loses its port is replaced on another, up to `tries`.
 */
export async function spawnMockServer(root: string, env: Record<string, string>, opts: { bootMs?: number; tries?: number } = {}): Promise<MockServer> {
  const bootMs = opts.bootMs ?? 120_000;
  const tries = opts.tries ?? 4;
  let last = '';
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    let log = '';
    const child = spawn(process.execPath, [join(root, 'node_modules', '.bin', 'tsx'), 'src/index.ts'], {
      cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...devMockEnv(root), ...env, PORT: String(port), JEST_WORKER_ID: '' },
    });
    child.stdout?.on('data', (d: Buffer) => { log = (log + d.toString()).slice(-4000); });
    child.stderr?.on('data', (d: Buffer) => { log = (log + d.toString()).slice(-4000); });
    const stop = () => { if (child.pid && child.exitCode === null) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } } };
    const mine = new RegExp(`listening on \\S+:${port}\\b`);
    const until = Date.now() + bootMs;
    let up = false;
    while (Date.now() < until) {
      if (child.exitCode !== null) break;
      if (mine.test(log)) {
        try { up = (await fetch(`${base}/api/health`)).status < 500; } catch { /* not yet */ }
        if (up) break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (up) return { child, base, log: () => log, stop };
    stop();
    last = log;
    // Only a lost port is worth another try; anything else is the server's own failure.
    if (!/EADDRINUSE/.test(log)) break;
  }
  throw new Error(`the server did not come up: ${last.slice(-1500)}`);
}
