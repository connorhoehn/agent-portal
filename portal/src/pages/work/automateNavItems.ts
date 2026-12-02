// The Automate rail's entries by role, kept apart from the hook so a test can read them.
// Ledger W-11, audit WB-13: "Changes" named two pages. The org-graph proposals are "Graph updates",
// as their page and the palette already said, and the code review queue is "Code review", back in
// this rail for the roles its route lets in instead of reachable only from the palette.
import type { SubNavItem } from '@connorhoehn/ui-components/shared';

const RUN_ITEMS: SubNavItem[] = [
  { path: '/iq/work', label: 'Inbox' },
  { path: '/iq/work/queue', label: 'Queue' },
  { path: '/iq/runs?executor=fleet', label: 'Runs' },
  { path: '/iq/work/findings', label: 'Findings' },
  { path: '/iq/work/changes', label: 'Graph updates' },
];

/** Roles that reach the Bots surface — mirrors the /admin/bots route gate (and Cedar's ManageBots). */
export const BOTS_ROLES = ['hr-admin', 'sme', 'program-owner', 'org-leader', 'admin'];
/** Roles the /admin/changes route gate lets in (App.tsx). */
export const CODE_REVIEW_ROLES = ['hr-admin', 'program-owner', 'org-leader', 'sme', 'admin'];

export function automateItems(role: string): SubNavItem[] {
  return [
    ...RUN_ITEMS,
    ...(CODE_REVIEW_ROLES.includes(role) ? [{ path: '/admin/changes', label: 'Code review' }] : []),
    ...(BOTS_ROLES.includes(role) ? [{ path: '/admin/bots', label: 'Bots' }] : []),
  ];
}
