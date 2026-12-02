// AT-2: the Reports page's publications. Each team publishes its own result
// on its Rounds tab; this lists when each team last published and by whom,
// and the stored portfolio reports ("Publish report"): each one a snapshot of
// which team results the portfolio stood on, who and when.
import { Link } from 'react-router';
import { DataTable, EmptyState, ErrorState, LoadingState, PageSection, Stack, T } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { lifecycleDate } from './dashboard/teamLifecycleModel';
import { PUBLICATION_KIND_LABELS } from './dashboard/roundsModel';
import type { PortfolioPublication, PortfolioPublicationsResponse, TeamSummary } from './types';

export const PORTFOLIO_PUBLICATIONS_URL = '/api/assessment/reports/publications';

const publicationHref = (teamId: string, publicationId: string) =>
  `/assessment/teams/${encodeURIComponent(teamId)}?tab=rounds&publication=${encodeURIComponent(publicationId)}`;

export function PortfolioPublications({ teams, reloadKey }: { teams: TeamSummary[]; reloadKey: number }) {
  const { data, isLoading, error, refresh } = useFetch<PortfolioPublicationsResponse>(`${PORTFOLIO_PUBLICATIONS_URL}?v=${reloadKey}`);
  if (isLoading && !data) return <LoadingState label="Loading publications…" />;
  if (error || !data) return <ErrorState title="Couldn't load the publications" description={error ?? 'The assessment API did not answer.'} actionLabel="Retry" onAction={refresh} />;
  const latest = data.latest_by_team;
  return (
    <Stack gap="lg">
      <PageSection size="sm" title="Last published" description="Each team publishes its own result on its Rounds & reports tab.">
        <DataTable<TeamSummary>
          data={teams}
          keyField={(t) => t.id}
          striped
          pageSize={20}
          data-testid="reports-last-published"
          columns={[
            { key: 'team', header: 'Team', render: (t) => <T size="sm" weight="medium">{t.name}</T> },
            {
              key: 'when', header: 'Last published', render: (t) => {
                const p = latest[t.id];
                return p
                  ? <Link to={publicationHref(t.id, p.id)}><T size="sm" tone="primary">{lifecycleDate(p.published_at)}</T></Link>
                  : <T size="sm" tone="tertiary">Not published yet</T>;
              },
            },
            { key: 'by', header: 'By', render: (t) => <T size="sm">{latest[t.id]?.published_by_name ?? '—'}</T> },
            { key: 'round', header: 'Round', render: (t) => <T size="sm">{latest[t.id] ? `Round ${latest[t.id]!.round_number}` : '—'}</T> },
            { key: 'kind', header: 'Kind', render: (t) => <T size="sm">{latest[t.id] ? PUBLICATION_KIND_LABELS[latest[t.id]!.kind] : '—'}</T> },
          ]}
        />
      </PageSection>
      <PageSection size="sm" title="Portfolio reports" description="Publish report stores which team results the portfolio stood on, with who and when. A stored report never changes.">
        {data.publications.length === 0 ? (
          <EmptyState title="No portfolio report yet" body="A lead's Publish report is kept here." />
        ) : (
          <DataTable<PortfolioPublication>
            data={data.publications}
            keyField={(p) => p.id}
            striped
            data-testid="reports-portfolio-history"
            staticRows="A stored report is a record; each team's publication opens from Last published."
            columns={[
              { key: 'when', header: 'Published', render: (p) => <T size="sm">{lifecycleDate(p.published_at)}</T> },
              { key: 'by', header: 'By', render: (p) => <T size="sm">{p.published_by_name}</T> },
              { key: 'teams', header: 'Teams published', render: (p) => <T size="sm">{`${p.teams.filter((t) => t.publication_id).length} of ${p.teams.length}`}</T> },
              { key: 'target', header: 'Target', render: (p) => <T size="sm">{`L${p.target_level}`}</T> },
              { key: 'note', header: 'Note', render: (p) => <T size="sm" tone={p.note ? 'primary' : 'tertiary'}>{p.note ?? '—'}</T> },
            ]}
          />
        )}
      </PageSection>
    </Stack>
  );
}
