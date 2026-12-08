// The desk's Archived filter (AT-3): teams a lead archived, with who and when,
// and Restore. Only a role holding ManageTeamLifecycle reaches it — the desk
// shows the filter to nobody else, and the server gates the read the same way.

import { useState } from 'react';
import { DataTable, ErrorState, IconButton, Inline, LoadingState, MetaLine, T, UndoIcon } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { sendJson } from '../../../lib/writeJson';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import type { TeamSummary } from '../types';
import { lifecycleDate } from './teamLifecycleModel';

export function ArchivedTeamsTable({ onRestored }: { onRestored: () => void }) {
  const { data, isLoading, error, refresh } = useFetch<TeamSummary[]>('/api/assessment/teams/archived');
  const [busy, setBusy] = useState<string | null>(null);

  async function restore(team: TeamSummary) {
    setBusy(team.id);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(team.id)}/restore`, 'POST');
      toastSuccess(null, 'Team restored', `${team.name} (${team.id}) is back on the desk.`);
      refresh();
      onRestored();
    } catch (err) {
      toastError(null, 'Could not restore', (err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (isLoading && !data) return <LoadingState label="Loading archived teams…" />;
  if (error) return <ErrorState title="Couldn't load the archived teams" description="The roster did not answer." actionLabel="Retry" onAction={refresh} />;

  return (
    <DataTable<TeamSummary>
      narrow
      data-testid="archived-teams"
      data={data ?? []}
      keyField={(t) => t.id}
      striped
      emptyMessage="No archived teams."
      columns={[
        { key: 'name', header: 'Team', render: (t) => (
          <Inline gap="sm" align="baseline" wrap={false}>
            <T size="sm" weight="medium">{t.name}</T>
            <T size="xs" tone="secondary">{t.id}</T>
          </Inline>
        ) },
        { key: 'assessment_lead', header: 'Lead', render: (t) => t.assessment_lead || '—' },
        {
          key: 'archived_at', header: 'Archived',
          render: (t) => <MetaLine size="xs" tone="secondary" items={[lifecycleDate(t.archived_at), t.archived_by ? `by ${t.archived_by}` : null].filter(Boolean) as string[]} />,
        },
        {
          key: 'restore', header: '',
          render: (t) => (
            <IconButton size="sm" variant="ghost" icon={<UndoIcon size={14} />} disabled={busy === t.id} onClick={() => void restore(t)}
              aria-label={busy === t.id ? `Restoring ${t.name}` : `Restore ${t.name}`} title={busy === t.id ? 'Restoring…' : 'Restore'} />
          ),
        },
      ]}
    />
  );
}
