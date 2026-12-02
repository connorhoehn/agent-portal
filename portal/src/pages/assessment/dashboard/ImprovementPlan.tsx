// The improvement plan — what a team's baseline actually asks of them.
//
// Three things carried over verbatim from the source's ImprovementPlan.tsx:
// there is no grade or ranking against other teams; the three kinds of entry
// (close the claim / advance the practice / answer the question) are visibly
// distinct, not only by colour; and nothing here starts an agent run —
// "Draft story" is a real POST (gated on RunAssessmentAgent), but a person
// chooses it, it is never automatic.

import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Chip,
  CollapsibleSection,
  EmptyState,
  Inline,
  InlineAlert,
  LoadingState,
  MetaLine,
  SectionLabel,
  Stack,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { sendJson } from '../../../lib/writeJson';
import { useCapabilities } from '../../../lib/capabilities';
import { UnavailableNotice } from '../../../components/UnavailableNotice';
import { StoryCard } from './StoriesPanel';
import {
  certificationFor,
  countsSentence,
  emptyStateFor,
  groupPlan,
  kindMeta,
  normalizePlan,
  type ApiRecommendationsResponse,
  orderedRecommendations,
  unassessedGroupHeading,
  type Recommendation,
  type StoriesResponse,
  type RecommendationKind,
  type RecommendationsResponse,
} from '../assessmentFormat';
import { dimensionCertificationStatement } from '../types';
import { LevelBadge } from './LevelBadge';

const KIND_TONE: Record<RecommendationKind, ChipTone> = {
  close_claim: 'warning',
  advance: 'info',
  answer: 'neutral',
};

function KindChip({ kind }: { kind: RecommendationKind }) {
  const meta = kindMeta(kind);
  return (
    <Chip tone={KIND_TONE[kind]} uppercase size="xs" title={meta.meaning}>
      {meta.label}
    </Chip>
  );
}

function KindLegend({ kinds }: { kinds: RecommendationKind[] }) {
  if (kinds.length === 0) return null;
  return (
    <Card padding="md" className="bg-surface-hover ring-1 ring-border">
      <Stack gap="sm">
        {kinds.map((kind) => (
          <Stack key={kind} gap="xs" className="sm:flex-row sm:items-start sm:gap-3">
            <Inline className="shrink-0 sm:w-44"><KindChip kind={kind} /></Inline>
            <Stack gap="none" className="text-xs leading-relaxed text-text-secondary">{kindMeta(kind).meaning}</Stack>
          </Stack>
        ))}
      </Stack>
    </Card>
  );
}

type RunState = { status: 'running' | 'completed' | 'failed' | 'stopped' | string; summary?: string; error?: string | null };

/**
 * AT-6 (audit AS-28): a plan entry's stories, where "Draft story" was asked.
 * The draft is launched for the team (so the run is listed under it), its
 * state is shown on the entry while it runs, and the story it wrote appears
 * here, read in place, with Accept, Revise and Discard.
 */
function EntryStories({ teamId, rec }: { teamId: string; rec: Recommendation }) {
  const { can } = useCapabilities();
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const storiesUrl = `/api/assessment/teams/${encodeURIComponent(teamId)}/stories`;
  const { data, refresh } = useFetch<StoriesResponse>(storiesUrl);
  const { data: run } = useFetch<RunState>(runId ? `/api/assessment/runs/${encodeURIComponent(runId)}` : null, runId ? 1500 : undefined);
  const stories = (data?.stories ?? []).filter((st) => st.dimension_id === rec.dimension_id);
  const live = stories.some((st) => (st.review_state ?? 'draft') !== 'discarded');

  useEffect(() => {
    if (!runId || !run || run.status === 'running') return;
    setRunId(null);
    setOutcome(run.status === 'completed' ? null : (run.error || run.summary || 'The draft did not finish.'));
    refresh();
  }, [run, runId, refresh]);

  const draft = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      const res = await sendJson<{ run_id: string }>('/api/assessment/runs', 'POST', {
        command: 'develop-jira-story', team_id: teamId, args: { team: teamId, dimension: rec.dimension_id },
      });
      setRunId(res.run_id);
    } catch (err) {
      toastError(null, 'Could not start the draft', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="sm">
      <SectionLabel>{stories.length === 0 ? 'No story drafted for this yet' : stories.length === 1 ? 'Story drafted for this entry' : 'Stories drafted for this entry'}</SectionLabel>
      {stories.map((story) => <StoryCard key={story.filename} teamId={teamId} story={story} onChanged={refresh} />)}
      {runId && (
        <InlineAlert tone="info" data-testid="story-drafting">
          Drafting the story: the agent is reading the team&apos;s levels and evidence for dimension {rec.dimension_id}.
        </InlineAlert>
      )}
      {outcome && <InlineAlert tone="error" data-testid="story-draft-failed">{outcome}</InlineAlert>}
      {!live && !runId && can('RunAssessmentAgent') && (
        <Inline>
          <Button variant="primary" size="sm" disabled={busy} onClick={draft} data-testid="draft-story">
            {busy ? 'Starting…' : stories.length ? 'Draft another story' : 'Draft story'}
          </Button>
        </Inline>
      )}
    </Stack>
  );
}

function RecommendationCard({ rec, teamId }: { rec: Recommendation; teamId: string }) {
  const cert = certificationFor(rec);
  const statement = dimensionCertificationStatement(cert);

  return (
    <Card padding="md" data-testid="plan-entry" data-dimension={rec.dimension_id} className={`border-l-4 ${
      rec.kind === 'close_claim' ? 'border-l-warning' : rec.kind === 'advance' ? 'border-l-info' : 'border-l-border'
    }`}>
      <Inline justify="between" align="start" wrap gap="sm">
        <Stack gap="none" className="min-w-0">
          <SectionLabel>Dimension {rec.dimension_id}</SectionLabel>
          <strong className="mt-0.5 block text-sm font-bold leading-tight text-text-primary">{rec.dimension_title}</strong>
        </Stack>
        <KindChip kind={rec.kind} />
      </Inline>

      <Stack gap="none" className="mt-2.5 text-sm font-semibold leading-snug text-text-primary">{rec.headline}</Stack>

      <Inline gap="sm" wrap align="center" className="mt-2.5">
        {cert && <LevelBadge level={cert.verified_level} size="xs" />}
        {statement && <MetaLine items={[statement]} size="xs" tone="secondary" />}
        {rec.team_flagged_priority && (
          <strong className="text-xs font-semibold text-text-secondary">The team asked us to look at this one</strong>
        )}
      </Inline>

      <CollapsibleSection
        className="mt-3"
        title="What this involves"
        badge={rec.existing_stories.length > 0 ? <Chip size="xs" mono>{rec.existing_stories.length}</Chip> : undefined}
      >
        <Stack gap="sm" className="px-4 py-3">
          {/* The label was rendered unconditionally while its body was gated,
              so a recommendation with no `why` — which is every close_claim,
              since assessmentFormat sets it to '' — printed a heading with
              nothing under it. The mapper's own comment says "the card hides
              an empty why"; it now does, like every sibling block here. */}
          {rec.why && (
            <Stack gap="none">
              <SectionLabel>Why this is on the list</SectionLabel>
              <Stack gap="none" className="mt-1 text-sm text-text-primary">{rec.why}</Stack>
            </Stack>
          )}
          {rec.what_would_help.length > 0 && (
            <Stack gap="none">
              <SectionLabel>
                {rec.kind === 'close_claim' ? 'What would let us confirm it' : 'What would help most'}
              </SectionLabel>
              <Stack gap="xs" className="mt-1 text-sm text-text-primary">
                {rec.what_would_help.map((t, i) => <Inline key={i} gap="xs" align="start">&bull; {t}</Inline>)}
              </Stack>
            </Stack>
          )}
          {rec.level_up_criteria.length > 0 && (
            <Stack gap="none">
              <SectionLabel>
                {rec.next_level !== null ? `What Level ${rec.next_level} asks for` : 'What the next level asks for'}
              </SectionLabel>
              <Stack gap="xs" className="mt-1 text-sm text-text-primary">
                {rec.level_up_criteria.map((t, i) => <Inline key={i} gap="xs" align="start">&bull; {t}</Inline>)}
              </Stack>
            </Stack>
          )}
          {rec.open_questions.length > 0 && (
            <Stack gap="none">
              <SectionLabel>Questions still open</SectionLabel>
              <Stack gap="xs" className="mt-1 text-sm text-text-primary">
                {rec.open_questions.map((t, i) => <Inline key={i} gap="xs" align="start">&bull; {t}</Inline>)}
              </Stack>
            </Stack>
          )}
          <EntryStories teamId={teamId} rec={rec} />
        </Stack>
      </CollapsibleSection>
    </Card>
  );
}

function UnassessedGroup({ recs }: { recs: Recommendation[] }) {
  return (
    <Card padding="md" className="border-l-4 border-l-border">
      <Inline justify="between" align="start" wrap gap="sm">
        <Stack gap="none" className="min-w-0">
          <strong className="text-sm font-bold leading-tight text-text-primary">{unassessedGroupHeading(recs.length)}</strong>
          <Stack gap="none" className="mt-1 text-sm leading-relaxed text-text-secondary">
            There is not enough on file yet to say anything about{' '}
            {recs.length === 1 ? 'this dimension' : 'these dimensions'}. Answering the questions is what would let an
            assessment start.
          </Stack>
        </Stack>
        <KindChip kind="answer" />
      </Inline>
      <CollapsibleSection
        className="mt-3"
        title="Which dimensions these are"
        badge={<Chip size="xs" mono>{recs.length}</Chip>}
      >
        <Stack gap="md" className="px-4 py-3">
          {recs.map((rec) => (
            <Stack key={`${rec.dimension_id}-${rec.rank}`} gap="none">
              <strong className="text-sm font-semibold text-text-primary">Dimension {rec.dimension_id} — {rec.dimension_title}</strong>
              <Stack gap="none" className="mt-0.5 text-sm text-text-secondary">{rec.headline}</Stack>
            </Stack>
          ))}
        </Stack>
      </CollapsibleSection>
    </Card>
  );
}

export function ImprovementPlan({ teamId }: { teamId: string }) {
  const { data: apiData, isLoading, error, refresh } = useFetch<ApiRecommendationsResponse>(
    `/api/assessment/teams/${encodeURIComponent(teamId)}/recommendations`,
  );
  // The wire shape is the contract; the page model is what the components read.
  const data = useMemo(() => (apiData ? normalizePlan(apiData) : apiData), [apiData]);

  if (isLoading) return <LoadingState label="Building the improvement plan…" />;
  // A failed read is not the same fact as "this team has no plan yet" — the
  // old copy here ("the assessment API here does not serve plans yet") was
  // written before the endpoint shipped and kept firing on every transient
  // error afterward, telling an assessor the feature didn't exist in this
  // environment when the request had simply failed and a retry would work.
  if (error) {
    return (
      <UnavailableNotice
        error={error}
        what="the improvement plan"
        source="Recommendations are computed from this team's dimension scores"
        onRetry={refresh}
      />
    );
  }
  if (!data) return <EmptyState title="No improvement plan yet" body="This team has not been assessed yet." />;

  const recommendations = orderedRecommendations(data);
  const { actionable, unassessed } = groupPlan(recommendations);
  const empty = emptyStateFor(data);
  const counts = countsSentence(data.counts, data.target_level);
  const kindsPresent = (['close_claim', 'advance', 'answer'] as const).filter((k) =>
    recommendations.some((r) => r.kind === k),
  );

  return (
    <Stack gap="lg">
      <Stack gap="xs">
        <SectionLabel>Improvement plan</SectionLabel>
        {data.summary && <Stack gap="none" className="max-w-4xl text-sm font-semibold leading-snug text-text-primary">{data.summary}</Stack>}
        {counts && <Stack gap="none" className="max-w-4xl text-sm leading-relaxed text-text-secondary">{counts}</Stack>}
        <Stack gap="none" className="max-w-4xl text-xs leading-relaxed text-text-tertiary">
          Each entry states what the team has said about itself, how far the evidence reaches today, and what would
          let us confirm more. Nothing here is a comparison against another team.
        </Stack>
      </Stack>

      {empty ? (
        <EmptyState title={empty.title} body={empty.body} />
      ) : (
        <>
          <KindLegend kinds={kindsPresent} />
          {actionable.length > 0 && (
            <Stack gap="sm">
              {actionable.map((rec) => <RecommendationCard key={`${rec.dimension_id}-${rec.rank}`} rec={rec} teamId={teamId} />)}
            </Stack>
          )}
          {unassessed.length > 0 && <UnassessedGroup recs={unassessed} />}
        </>
      )}
    </Stack>
  );
}
