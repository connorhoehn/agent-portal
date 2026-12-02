// Drafted stories — the last thing the baseline produces, made visible.
//
// Nothing here pushes to Jira: the push command is shown to copy and run by
// hand, exactly as the improvement plan shows its drafting command. `status`
// describes the FILE, not the team — "blocked" means a question is still
// open in it, never a judgement on anyone.

import { useState } from 'react';
import {
  Button, CardHeader, CodeBlock, Card, Chip, CollapsibleSection, EmptyState, Inline, InlineAlert, LoadingState, MetaLine, SectionLabel, Stack,
} from '@connorhoehn/ui-components/shared';
import { Markdown } from '../../../components/Markdown';
import { useCapabilities } from '../../../lib/capabilities';
import { sendJson } from '../../../lib/writeJson';
import { toastSuccess } from '../../../lib/toastStore';
import { InlineTextForm } from './DimensionStewardship';
import { useFetch } from '../../../hooks/useFetch';
import { UnavailableNotice } from '../../../components/UnavailableNotice';
import {
  dimensionLabel, needsInputSentence, pushCommandFor, revisionSentence, statusMeta, storyDecisionSentence,
  type Story, type StoriesResponse, type StoryReviewState,
} from '../assessmentFormat';
import { fmtDate } from '../types';

function StatusChip({ status }: { status: Story['status'] }) {
  const meta = statusMeta(status);
  return <Chip tone={meta.chipTone} uppercase size="xs" title={meta.meaning}>{meta.label}</Chip>;
}

function NextStep({ story, teamId }: { story: Story; teamId: string }) {
  if (story.status === 'pushed') {
    return (
      <Stack gap="none" className="text-sm text-text-secondary">
        Pushed as <strong className="font-semibold text-text-primary">{story.jira_key}</strong>. Any further change to
        the ticket happens in Jira rather than here.
      </Stack>
    );
  }
  if (story.status === 'blocked') {
    return (
      <Stack gap="xs">
        <Stack gap="none" className="text-sm text-text-secondary">{needsInputSentence(story)}</Stack>
        <Stack gap="none" className="text-sm text-text-secondary">
          Fill those in inside the story file, then it can be pushed. The push refuses while anything is still
          marked as needing input.
        </Stack>
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      <Stack gap="none" className="text-sm text-text-secondary">
        Copy this command and run it from the repo root. Nothing is pushed from this page.
      </Stack>
      <CodeBlock code={pushCommandFor(teamId, story.filename)} language="bash" />
    </Stack>
  );
}

const reviewTone: Record<StoryReviewState, 'info' | 'success' | 'neutral'> = { draft: 'info', accepted: 'success', discarded: 'neutral' };
const reviewLabel: Record<StoryReviewState, string> = { draft: 'Draft', accepted: 'Accepted', discarded: 'Discarded' };

type StoryForm = null | 'edit' | 'ask' | 'discard';

/**
 * AT-6 (audit AS-29): one story, read in place. A draft offers Accept and
 * Discard (a lead, with a reason for Discard), Edit in place and Ask the
 * agent (anyone who may score); every act is recorded, and earlier versions
 * stay readable under the card. A locked round refuses in its own sentence.
 */
export function StoryCard({ story, teamId, onChanged }: { story: Story; teamId: string; onChanged?: () => void }) {
  const { can } = useCapabilities();
  const [form, setForm] = useState<StoryForm>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dimension = dimensionLabel(story);
  const state: StoryReviewState = story.review_state ?? 'draft';
  const base = `/api/assessment/teams/${encodeURIComponent(teamId)}/stories/${encodeURIComponent(story.filename)}`;
  const revisions = story.revisions ?? [];
  const act = async (path: string, body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson(`${base}/${path}`, 'POST', body);
      setForm(null);
      toastSuccess(null, done, story.title);
      onChanged?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      throw err;
    } finally {
      setBusy(false);
    }
  };
  const quiet = (p: Promise<void>) => { p.catch(() => undefined); };

  return (
    <Card padding="md" data-testid="story-card" data-story={story.filename} className={`border-l-4 ${
      state === 'accepted' ? 'border-l-success' : state === 'discarded' ? 'border-l-border' : 'border-l-info'
    }`}>
      <Inline justify="between" align="start" wrap gap="sm">
        <Stack gap="none" className="min-w-0">
          <SectionLabel>{dimension ?? 'Not tied to a dimension'}</SectionLabel>
          <strong className="mt-0.5 block text-sm font-bold leading-tight text-text-primary" data-testid="story-title">{story.title}</strong>
        </Stack>
        <Inline gap="sm" align="center" className="shrink-0">
          {story.jira_key && <Chip size="xs" mono>{story.jira_key}</Chip>}
          <Chip size="xs" uppercase tone={reviewTone[state]} data-testid="story-review-state">{reviewLabel[state]}</Chip>
          {state === 'accepted' && <StatusChip status={story.status} />}
        </Inline>
      </Inline>
      <Inline gap="sm" wrap align="center" className="mt-2 text-xs text-text-secondary">
        <span>Drafted {fmtDate(story.created_at)}</span>
        {revisions.length > 0 && <span>{revisions.length === 1 ? 'Revised once' : `Revised ${revisions.length} times`}</span>}
      </Inline>
      {storyDecisionSentence(story) && (
        <Stack gap="none" className="mt-2 text-sm text-text-secondary" data-testid="story-decision">{storyDecisionSentence(story)}</Stack>
      )}

      {form === 'edit' ? (
        <Stack gap="none" className="mt-3">
          <InlineTextForm label="Story text" hint="Edit the story as it should read. The current text is kept in its history."
            initial={story.markdown ?? ''} submitLabel="Save revision" testId="story-edit-form" onCancel={() => setForm(null)}
            onSubmit={(markdown) => act('revise', { markdown }, 'Story revised')} />
        </Stack>
      ) : story.markdown ? (
        <Stack gap="none" className="mt-3 rounded-md bg-surface-hover px-4 py-3" data-testid="story-body">
          <Markdown size={13}>{story.markdown}</Markdown>
        </Stack>
      ) : null}

      {form === 'ask' && (
        <Stack gap="none" className="mt-3">
          <InlineTextForm label="What should change?" hint="For example: shorter, and name the repository in each criterion."
            submitLabel="Ask the agent" testId="story-ask-form" onCancel={() => setForm(null)}
            onSubmit={(instruction) => act('revise', { instruction }, 'Story revised')} />
        </Stack>
      )}
      {form === 'discard' && (
        <Stack gap="none" className="mt-3">
          <InlineTextForm label="Why discard this story?" hint="The reason is kept with the story; its text stays readable."
            submitLabel="Discard story" testId="story-discard-form" onCancel={() => setForm(null)}
            onSubmit={(reason) => act('discard', { reason }, 'Story discarded')} />
        </Stack>
      )}

      {error && form === null && <InlineAlert tone="error" className="mt-3" data-testid="story-error">{error}</InlineAlert>}

      {state === 'draft' && form === null && (
        <Inline gap="sm" wrap className="mt-3">
          {can('PublishReport') && (
            <Button variant="primary" size="sm" disabled={busy} data-testid="story-accept"
              onClick={() => quiet(act('accept', {}, 'Story accepted'))}>Accept</Button>
          )}
          {can('ScoreAssessment') && (
            <>
              <Button variant="secondary" size="sm" disabled={busy} data-testid="story-edit" onClick={() => setForm('edit')}>Edit</Button>
              <Button variant="secondary" size="sm" disabled={busy} data-testid="story-ask" onClick={() => setForm('ask')}>Ask the agent to revise</Button>
            </>
          )}
          {can('PublishReport') && (
            <Button variant="ghost" size="sm" disabled={busy} data-testid="story-discard" onClick={() => setForm('discard')}>Discard</Button>
          )}
        </Inline>
      )}

      {state === 'accepted' && <Stack gap="none" className="mt-3"><NextStep teamId={teamId} story={story} /></Stack>}

      {revisions.length > 0 && (
        <CollapsibleSection className="mt-3" title="Earlier versions" badge={<Chip size="xs" mono>{revisions.length}</Chip>} data-testid="story-history">
          <Stack gap="sm" className="px-4 py-3">
            {[...revisions].reverse().map((rev, i) => (
              <Stack key={`${rev.revised_at}-${i}`} gap="xs" data-testid="story-history-entry">
                <MetaLine size="xs" items={[revisionSentence(rev, revisions.length - i)]} />
                <Stack gap="none" className="rounded-md bg-surface-hover px-4 py-3"><Markdown size={13}>{rev.markdown}</Markdown></Stack>
              </Stack>
            ))}
          </Stack>
        </CollapsibleSection>
      )}
    </Card>
  );
}

export function StoriesPanel({ teamId }: { teamId: string }) {
  const { data, isLoading, error, refresh } = useFetch<StoriesResponse>(
    `/api/assessment/teams/${encodeURIComponent(teamId)}/stories`,
  );

  if (isLoading) return <LoadingState label="Loading drafted stories…" />;
  // Same failure the improvement plan panel had: a request error rendered as
  // "this environment doesn't support stories yet", which was true only
  // before the endpoint shipped — since then it has misreported every
  // transient failure as a missing feature instead of offering a retry.
  if (error) {
    return (
      <UnavailableNotice
        error={error}
        what="the drafted stories"
        source="Stories are read from this team's story files"
        onRetry={refresh}
      />
    );
  }
  if (!data) return <EmptyState title="No drafted stories yet" body="This team has not drafted any stories yet." />;

  const stories = data.stories ?? [];

  return (
    <Stack gap="lg">
      <CardHeader
        as="h2"
        title={
          stories.length === 0
            ? 'Nothing has been drafted for this team yet.'
            : `${stories.length} ${stories.length === 1 ? 'story has' : 'stories have'} been drafted from this team's improvement plan.`
        }
        subtitle="Each story was written from one plan entry. A lead accepts it, revises it or discards it here; only an accepted story goes on to Jira, by a command a person runs from the repo root."
      />

      {stories.length === 0 ? (
        <EmptyState
          title="No story has been drafted for this team yet"
          body="A story is always written from one entry in this team's improvement plan — open the Improvement Plan tab and use its Draft story action."
        />
      ) : (
        <Stack gap="sm">
          {/* `filename` is the identity the wire guarantees; `path` is not
              always present (the card falls back to filename for it too), and
              an undefined key was the "missing key" error on every scorecard. */}
          {stories.map((story) => <StoryCard teamId={teamId} key={story.filename} story={story} onChanged={refresh} />)}
        </Stack>
      )}
    </Stack>
  );
}
