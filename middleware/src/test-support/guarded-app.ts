// A router mounted behind the guard chain index.ts gives it (lib/mount-guards.ts), with a
// hand-built session, so a route suite can prove the wrong caller is refused (audit E-3).
// The suite mocks config (auth.policyStoreId unset, so open-mode authz answers from the
// seeds) and lib/role-registry.js with test-support/seed-roles, the real Cedar matrix.
import express, { type RequestHandler, type Router } from 'express';
import { errorHandler } from '../lib/async-handler.js';

export function guardedApp(prefix: string, guards: RequestHandler[], router: Router, session: Record<string, unknown> | null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (session) (req as unknown as { session: unknown }).session = { iat: 0, grants: {}, ...session };
    next();
  });
  app.use(prefix, ...guards, router);
  app.use(errorHandler);
  return app;
}

/**
 * Runs `fn` as production answers a request with no session: the suite runs with
 * INSECURE_DEV_MODE on (jest.dev-mode.cjs), whose demo identity would otherwise
 * stand in for the missing session.
 */
export async function withoutDemoIdentity<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env.INSECURE_DEV_MODE;
  delete process.env.INSECURE_DEV_MODE;
  try { return await fn(); } finally { if (saved === undefined) delete process.env.INSECURE_DEV_MODE; else process.env.INSECURE_DEV_MODE = saved; }
}
