// /assessment/decks — every review deck, table first. `?teamId=` narrows it. Delete is the builder's alone and
// confirms in place in the row (K-1); everyone else's row has no Delete.

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button, ConfirmButton, DataTable, ErrorState, Inline, PageHeader, Stack, StatStrip, useToast } from '@connorhoehn/ui-components/shared';
import { useCapabilities } from '../../../lib/capabilities';
import { formatRelativeTime } from '../secondaryFormat';
import { deckPaths, deleteDeck, listDecks, type DeckSummary } from './decksApi';
import { useTeams } from '../dashboard/useTeams';

function DecksListPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const teamId = params.get('teamId') ?? undefined;
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { can } = useCapabilities();
  const { toast } = useToast();
  const remove = async (deck: DeckSummary) => {
    try {
      await deleteDeck(deck.id);
      toast(`Deleted "${deck.title}"`, { type: 'success' });
      setAttempt((n) => n + 1);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The deck could not be deleted.', { type: 'error' });
    }
  };
  // Team names, not ids (AT-8): a deck row and the narrowed header name the team.
  const { teams } = useTeams();
  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? id;

  useEffect(() => {
    const ctl = new AbortController();
    setError(null);
    listDecks(teamId, ctl.signal).then(setDecks).catch((err: unknown) => {
      if (!ctl.signal.aborted) setError(err instanceof Error ? err.message : 'The decks could not be loaded.');
    });
    return () => ctl.abort();
  }, [teamId, attempt]);

  return (
    <Stack gap="md">
      <PageHeader title="Review decks" description={teamId ? teamName(teamId) : 'PowerPoint reviews of each team’s assessment'}
        actions={can('RunAssessmentAgent') ? <Button size="sm" variant="primary" onClick={() => navigate(deckPaths.newPage(teamId))} data-testid="assessment-deck-new-open">New review deck</Button> : undefined} />
      {!error && decks && (
        <StatStrip
          aria-label="Deck summary"
          variant="line"
          items={[
            { label: decks.length === 1 ? 'deck' : 'decks', value: decks.length },
            { label: decks.length === 1 ? 'team' : 'teams', value: new Set(decks.map((d) => d.teamId)).size },
          ]}
        />
      )}
      {error ? (
        <ErrorState title="Couldn't load review decks" description={error} actionLabel="Retry" onAction={() => setAttempt((n) => n + 1)} />
      ) : (
        <DataTable<DeckSummary>
          data={decks ?? []}
          loading={decks === null}
          emptyMessage="No review decks yet. Choose New review deck, or Create review deck from a team's actions menu."
          keyField={(d) => d.id}
          striped
          pageSize={20}
          onRowClick={(d) => navigate(`/assessment/decks/${encodeURIComponent(d.id)}`)}
          columns={[
            { key: 'title', header: 'Deck', render: (d) => d.title },
            { key: 'team', header: 'Team', render: (d) => teamName(d.teamId) },
            { key: 'version', header: 'Latest', render: (d) => d.latestRevision?.label ?? '—' },
            { key: 'updated', header: 'Updated', numeric: true, render: (d) => formatRelativeTime(d.updatedAt) },
          ]}
          rowActionsHeader="Delete"
          rowActionsHeaderHidden
          rowActions={(d) => (d.owner ? (
            // stopPropagation on the wrapper: the confirm's buttons must not open the row.
            <Inline gap="xs" align="center" justify="end" wrap={false} onClick={(e) => e.stopPropagation()}>
              <ConfirmButton label="Delete" question={`Delete "${d.title}" and its versions?`} confirmLabel="Delete" tone="destructive"
                onConfirm={() => remove(d)} data-testid={`assessment-deck-delete-${d.id}`} />
            </Inline>
          ) : null)}
        />
      )}
    </Stack>
  );
}

export default DecksListPage;
