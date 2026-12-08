// The local strict profile (ledger P-20): the mock world with no demo identity.
//
// `npm run dev:mock` runs under INSECURE_DEV_MODE, where every caller with no
// cookie becomes a permissive demo user, so the signed-out path cannot be seen
// locally. Without that flag the server refused to boot on the mock: it wants a
// policy store and a signing secret, which only exist in AWS.
//
// AUTH_STRICT_LOCAL=true (`npm run dev:mock:strict`) closes that gap. It boots on
// the mock providers with INSECURE_DEV_MODE off, so a cookie-less caller holds no
// identity and no grants, exactly as in production. Two things stand in for AWS:
//   * authorization decides from the Cedar seed files (lib/authz.ts) — the same
//     policies the managed store is loaded from — instead of denying everything;
//   * the session signing key is the operator-supplied SESSION_SIGNING_KEY_DEV
//     (the npm script draws a random one per boot), never the published dev key.
// Nothing else opens. It refuses to start in production, beside INSECURE_DEV_MODE
// (the two contradict) and without MOCK_AURORA (it is a mock-world profile, so a
// deployed stack can never satisfy it by accident).

import { insecureDevMode, isProductionEnv } from './insecure-dev-mode.js';

const FLAG = 'AUTH_STRICT_LOCAL';

const on = (env: NodeJS.ProcessEnv, key: string): boolean => (env[key] ?? '').trim().toLowerCase() === 'true';

/** The flag is set (whether or not the combination is allowed). */
export function strictLocalRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return on(env, FLAG);
}

/** The strict local profile is in force: requested, and nothing vetoes it. */
export function strictLocalMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return strictLocalRequested(env) && strictLocalProblems(env).length === 0;
}

/** Why a requested strict profile may not run; empty when it may (or when it is not requested). */
export function strictLocalProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!strictLocalRequested(env)) return [];
  const problems: string[] = [];
  if (isProductionEnv(env)) problems.push(`${FLAG}=true is a local profile and is not allowed in production`);
  if (insecureDevMode(env)) problems.push(`${FLAG}=true and INSECURE_DEV_MODE=true contradict each other: the strict profile has no demo identity`);
  if (!on(env, 'MOCK_AURORA')) problems.push(`${FLAG}=true runs on the mock world only: set MOCK_AURORA=true`);
  return problems;
}
