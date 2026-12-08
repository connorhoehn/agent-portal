// /social/decks — the decks this reader may open (CO-6): the ones they built, and those of conversations they are a
// current member of. Table first (as Run reports is): one search row, the table above the fold. Delete is the
// builder's alone and confirms in place; everyone else's row has no Delete. A deck is made with /deck in a
// conversation, or New deck there, so the empty state points at that.

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { CollectionPage, ConfirmButton, Inline, useToast } from '@connorhoehn/ui-components/shared';
import { useFlushTrailItems } from '../../../components/shell/FlushPage';
import { useFetch } from '../../../hooks/useFetch';
import { relativeTime } from '../../../lib/relativeTime';
import { deleteSocialDeck, filterSocialDecks, socialDeckListPath, socialDeckPaths, type SocialDeckListRow } from './socialDecksApi';

const sentenceCase = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

export default function SocialDecksListPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const breadcrumbs = useFlushTrailItems();
  const [query, setQuery] = useState('');
  const { data, error, isLoading, refresh } = useFetch<SocialDeckListRow[]>(socialDeckListPath);
  const rows = filterSocialDecks(data ?? [], query);
  const remove = async (deck: SocialDeckListRow) => {
    try {
      await deleteSocialDeck(deck.id);
      toast(`Deleted "${deck.title}"`, { type: 'success' });
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The deck could not be deleted.', { type: 'error' });
    }
  };
  return (
    <CollectionPage<SocialDeckListRow>
      title="Decks" description="Presentations built from your conversations: yours, and those of conversations you are in." breadcrumbs={breadcrumbs}
      data-testid="social-decks"
      toolbar={{ label: 'Deck filters', search: { value: query, onChange: setQuery, placeholder: 'Search decks', 'aria-label': 'Search decks' }, onRefresh: refresh, refreshing: isLoading }}
      loading={isLoading && !data} error={error ? 'The decks could not be loaded.' : undefined} onRetry={refresh}
      table={{
        data: rows, keyField: (d) => d.id, pageSize: 25, 'data-testid': 'social-decks-table',
        rowTestId: (d) => `social-deck-row-${d.id}`,
        onRowClick: (d) => navigate(socialDeckPaths.page(d.id)),
        emptyMessage: query ? 'No decks match.' : 'No decks yet. Type /deck in a conversation to build one from what was said.',
        columns: [
          { key: 'title', header: 'Deck', render: (d) => d.title },
          { key: 'source', header: 'Conversation', render: (d) => sentenceCase(d.source) },
          { key: 'owner', header: 'Built by', render: (d) => (d.owner ? 'You' : d.builtBy) },
          { key: 'updated', header: 'Updated', numeric: true, render: (d) => relativeTime(d.updatedAt) },
        ],
        rowActionsHeader: 'Delete', rowActionsHeaderHidden: true,
        rowActions: (d) => (d.owner ? (
          // stopPropagation on the wrapper: the confirm's buttons must not open the row.
          <Inline gap="xs" align="center" justify="end" wrap={false} onClick={(e) => e.stopPropagation()}>
            <ConfirmButton label="Delete" question={`Delete "${d.title}" and its versions?`} confirmLabel="Delete" tone="destructive"
              onConfirm={() => remove(d)} data-testid={`social-deck-delete-${d.id}`} />
          </Inline>
        ) : null),
      }}
    />
  );
}
