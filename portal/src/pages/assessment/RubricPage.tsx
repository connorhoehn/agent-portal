// /assessment/rubric — the rubric every team is graded against, read-only (AT-7, audit AS-14): the dimensions
// as a list rail, the open dimension's definition, the enterprise standard clause it encodes, and each level
// with what it looks like and what it takes to reach the next. Before, the seventeen dimensions were readable
// only one at a time inside a team's scorecard.
//
// The frame is the one the tenant's other list-and-record pages use (CollectionRecordFrame, as Runs); the
// page opens the dimension named by `?dimension=`, else the first, never a "Pick a…" placeholder (S-9).
import { useNavigate, useSearchParams } from 'react-router';
import { DetailHeader, DetailSection, EmptyState, Inline, Link, SectionLabel, Stack, T } from '@connorhoehn/ui-components/shared';
import { CollectionRecordFrame } from '../../components/collections/CollectionRecordFrame';
import { useFetch } from '../../hooks/useFetch';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { LevelBadge } from './dashboard/LevelBadge';
import { useTeams } from './dashboard/useTeams';
import { enterpriseDocPath } from './dimensionStandards';
import { rubricDimensions, rubricSelection } from './rubricModel';
import type { TeamDetailResponse } from './types';

export default function RubricPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { teams, isLoading: teamsLoading, isError: teamsError, refresh } = useTeams();
  // The rubric is one for every team; any team's detail carries it.
  const firstTeam = teams[0]?.id ?? null;
  const detail = useFetch<TeamDetailResponse>(firstTeam ? `/api/assessment/teams/${encodeURIComponent(firstTeam)}` : null);
  const rows = rubricDimensions(detail.data?.dimensions ?? []);
  const open = rubricSelection(rows, params.get('dimension'));
  useCrumbLabel(open?.id, open ? open.title : null);

  const loading = teamsLoading || (!!firstTeam && detail.isLoading && !detail.data);
  const error = teamsError ? 'The teams could not be read.' : detail.error;

  return (
    <CollectionRecordFrame
      title="Rubric"
      description="The dimensions every team is graded against, their levels and what each level asks for. Read-only."
      listTitle="Dimensions"
      listLabel="dimensions"
      {...(rows.length ? { count: rows.length } : {})}
      groups={[{ id: 'dimensions', title: 'Dimensions', count: rows.length }]}
      rows={rows.map((r) => ({ id: r.id, groupId: 'dimensions', title: `${r.id}. ${r.title}`, subline: `${r.levels.length} levels` }))}
      currentId={open?.id ?? null}
      onOpen={(id) => setParams({ dimension: id }, { replace: true })}
      loading={loading}
      error={error}
      onRetry={() => { refresh(); detail.refresh(); }}
      empty={{ title: 'No rubric yet', description: 'The rubric arrives with the first team; add a team from the Dashboard.' }}
      data-testid="assessment-rubric"
    >
      {open ? (
        <Stack gap="md" data-testid="assessment-rubric-dimension">
          <DetailHeader title={open.title} description={open.definition} />
          <DetailSection title="Measured against" first>
            {open.standard ? (
              <Inline gap="xs" align="center" wrap>
                <T size="sm">{open.standard.clause}</T>
                <Link href={enterpriseDocPath(open.standard.docId)} onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault(); void navigate(enterpriseDocPath(open.standard!.docId));
                }}>Open the standard</Link>
              </Inline>
            ) : (
              <T size="sm" tone="secondary">No enterprise standard governs this dimension yet.</T>
            )}
          </DetailSection>
          {open.levels.map((l) => (
            <DetailSection key={l.level} title={`Level ${l.level}`} data-testid="assessment-rubric-level">
              <Stack gap="xs">
                <Inline gap="sm" align="center">
                  <LevelBadge level={l.level} size="xs" />
                  <SectionLabel>{l.name}</SectionLabel>
                </Inline>
                <T size="sm" tone="secondary" wrap>{l.description}</T>
                {l.key_characteristics.length > 0 && <CriteriaList label="What it looks like" items={l.key_characteristics} />}
                {l.level_up_criteria.length > 0 && <CriteriaList label="To reach the next level" items={l.level_up_criteria} />}
              </Stack>
            </DetailSection>
          ))}
          {open.naDescription && (
            <DetailSection title="Not applicable">
              <T size="sm" tone="secondary" wrap>{open.naDescription}</T>
            </DetailSection>
          )}
        </Stack>
      ) : (
        <EmptyState title="No rubric yet" description="The rubric arrives with the first team; add a team from the Dashboard." />
      )}
    </CollectionRecordFrame>
  );
}

function CriteriaList({ label, items }: { label: string; items: readonly string[] }) {
  return (
    <Stack gap="none">
      <T size="xs" tone="secondary" weight="medium">{label}</T>
      {items.map((c, i) => <T key={i} size="sm" wrap>· {c}</T>)}
    </Stack>
  );
}
