// Guard chains index.ts puts in front of a router at its mount. They live here,
// not inline in index.ts, so a route test can mount its router behind the exact
// chain the app uses and prove the wrong caller is refused (audit E-3).
import { requireTenant, requireAction, readForRolesElseAction } from './authz.js';

/** Observability read floor: orgiq tenant + ViewObservability (every /api/observability mount). */
export const viewObs = [requireTenant('orgiq'), requireAction('ViewObservability')];

/** /api/scores: leadership data, ViewLeaderboard (org-leader / hr-admin / admin). */
export const scoresGuard = [requireTenant('orgiq'), requireAction('ViewLeaderboard')];

/**
 * /api/ingest: reading jobs/storage/crawl status is open to org-leader and hr-admin;
 * every other call (and every write) needs ManageIngest.
 */
export const ingestGuard = [requireTenant('orgiq'), readForRolesElseAction(['org-leader', 'hr-admin'], 'ManageIngest')];
