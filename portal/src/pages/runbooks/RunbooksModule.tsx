// Build → Runbooks: one module frame over three destinations
// — Library, Proposals (with the open count) and, for those who may read the Runs list, Recurring obstacles. The section rail is a SubNavLayout; each
// destination draws ListRailLayout (a flush list rail beside it, then trail → title → record,
// docs/layout-cascade.md). The Proposals count is polled (no gateway channel is needed to be correct).
import { Link, Outlet, useLocation } from 'react-router';
import { ViewportFillRegion } from '@connorhoehn/ui-components';
import {
  Stack, SubNavLayout, activeNavItemClassName, inactiveNavItemClassName, type SubNavItem,
} from '@connorhoehn/ui-components/shared';
import { useShellBreadcrumbItems } from '../../components/shell/Breadcrumbs';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { proposalsHref, RUNBOOKS } from './runbooksModel';
import { obstaclesHref } from './obstaclesModel';
import type { Proposal } from './types';

/** What the module hands its destinations through the route outlet. */
export interface RunbooksOutletContext {
  breadcrumbs: ReturnType<typeof useShellBreadcrumbItems>;
  /** Open proposals, for the rail; null while unknown. */
  openProposals: number | null;
  refreshProposals: () => void;
}

type NavId = 'library' | 'proposals' | 'obstacles';

/** Who the Runs list admits (the bots read gate); the obstacles are read from the same list. */
const OBSTACLE_ROLES: readonly string[] = ['admin', 'hr-admin', 'sme', 'program-owner', 'org-leader'];

export default function RunbooksModule() {
  const { pathname } = useLocation();
  const crumbs = useShellBreadcrumbItems();
  const { session } = useSession();
  const open = useFetch<{ proposals: Proposal[] }>('/api/runbooks/proposals?status=open&limit=200', 30_000);
  const openCount = open.data ? open.data.proposals.length : null;

  const active: NavId = pathname.startsWith(proposalsHref()) ? 'proposals' : pathname.startsWith(obstaclesHref()) ? 'obstacles' : 'library';
  const entries: Array<{ id: NavId; label: string; path: string; hint: string; count?: number; accent?: 'warning' }> = [
    { id: 'library', label: 'Library', path: RUNBOOKS, hint: 'Every runbook, by scope' },
    { id: 'proposals', label: 'Proposals', path: proposalsHref(), hint: 'Edits and new runbooks waiting for a reviewer', ...(openCount != null ? { count: openCount } : {}) },
    ...(session && OBSTACLE_ROLES.includes(session.role) ? [{ id: 'obstacles' as const, label: 'Recurring obstacles', path: obstaclesHref(), hint: 'Walls different runs keep hitting' }] : []),
  ];
  const items: SubNavItem[] = entries.map((e) => ({ path: e.path, label: e.label, ...(e.count != null ? { count: e.count } : {}) }));

  return (
    <ViewportFillRegion bottomGap={0} data-testid="runbooks-module">
      <Stack gap="none" className="h-full min-h-0 bg-surface" data-shell-flush>
        <SubNavLayout
          title="Runbooks"
          items={items}
          storageKey="runbooks-rail"
          railLabel="Runbooks navigation"
          // Under 40rem the section rail becomes one row of links over the page (S-8, WB-58).
          narrow
          contentAs="section"
          contentLabel="Runbooks"
          renderNavItem={(item, children) => {
            const entry = entries.find((e) => e.path === item.path);
            const current = entry?.id === active;
            return (
              <Link
                to={item.path}
                aria-current={current ? 'page' : undefined}
                title={entry?.hint}
                className={current ? activeNavItemClassName : inactiveNavItemClassName}
                data-testid={entry ? `runbooks-nav-${entry.id}` : undefined}
              >
                {children}
              </Link>
            );
          }}
        >
          <Outlet context={{ breadcrumbs: crumbs, openProposals: openCount, refreshProposals: open.refresh } satisfies RunbooksOutletContext} />
        </SubNavLayout>
      </Stack>
    </ViewportFillRegion>
  );
}
