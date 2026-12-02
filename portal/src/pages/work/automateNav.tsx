// The Automate sub-nav — ONE spec shared by IqLayout (/iq/work*) and
// AdminLayout (/admin/bots*, /admin/changes*), so the rail never disappears
// mid-hierarchy: Bots is a child of Automate, not a top-level door, and
// clicking it keeps you inside the same frame. Code review (/admin/changes)
// is back in this rail under its own name (ledger W-11, WB-13).
//
// Keep operational views compact; configuration and code review retain
// their existing role gates.

import type { SubNavItem } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import type { Summary } from './workShared';
import { automateItems } from './automateNavItems';
import { useSession } from '../../lib/auth';

export interface AutomateSpec {
  title: string;
  items: SubNavItem[];
  storageKey: string;
}

export { BOTS_ROLES } from './automateNavItems';
/** Roles that reach the Computer Lab — mirrors the /iq/computers route gate
 *  (App.tsx). A member's role isn't in this list, so the Overview page's
 *  inline "Computer Lab" mention must not render as a link for them — the
 *  route redirects a member straight back to /iq/projects with no
 *  explanation, so a live link only teaches "this breaks." */
// Mirrors Cedar: only `sme.cedar` and `hr-admin.cedar` grant ManageDevbox
// (admin's wildcard covers it). Widening this list without widening Cedar
// only produces a rail item that 403s.
export const DEVBOX_ROLES = ['hr-admin', 'sme', 'admin'];

export function useAutomateSpec(): AutomateSpec {
  const { session } = useSession();
  const role = session?.role ?? '';
  const { data, error, degraded } = useFetch<Summary>(session?.tenant === 'orgiq' ? '/api/work/summary' : null, 15_000, { share: true });
  const counts = !error && !degraded ? data : null;
  return {
    title: 'Automate',
    items: [
      ...automateItems(role).map((item) => ({ ...item, ...(counts && item.path === '/iq/work' ? { count: (counts.consults?.pending ?? 0) + (counts.jobs.awaiting_review ?? 0) + (counts.proposals.pending ?? 0) } : {}), ...(counts && item.path === '/iq/work/findings' ? { count: counts.findings.open } : {}) })),
    ],
    storageKey: 'automate-subnav',
  };
}
