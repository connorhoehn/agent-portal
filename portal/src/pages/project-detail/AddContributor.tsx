// Ledger W-4 (audit WP-10): "Add contributor" on an initiative's Contributors
// tab. Membership is governed by Access, so this never writes a contributor:
// it opens the Access request form for this initiative's membership with the
// person already chosen (`?item=initiative:<id>&for=<user>`), switching into
// the Access workspace as the strongest Access role the person holds. The
// server (GET /api/graph/projects/:id/add-contributor) lists exactly whom this
// person may file for and, when that is not everyone, says who can; the page
// shows that and nothing more. Inline, under the tab's table: no dialog.

import { useState } from 'react';
import { Button, Inline, InlineAlert, Select, Stack, T } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { addContributorView, type AddContributorAnswer } from './addContributorModel';

export function AddContributor({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const { enterContext } = useSession();
  const { data, error } = useFetch<AddContributorAnswer>(open ? `/api/graph/projects/${encodeURIComponent(projectId)}/add-contributor` : null);
  const view = data ? addContributorView(data, chosen) : null;

  async function go() {
    if (!view?.target) return;
    setFailed(null);
    try { await enterContext('access', data?.accessRole ?? undefined, view.target); }
    catch (err) { setFailed((err as Error).message || 'Could not open Access.'); }
  }

  if (!open) {
    return (
      <Inline gap="sm" align="center">
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid="add-contributor-open">Add contributor</Button>
        <T size="xs" tone="tertiary">Contributors join through an Access request.</T>
      </Inline>
    );
  }
  return (
    <Stack gap="sm" className="border-t border-border pt-3" data-testid="add-contributor">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {!data && !error && <T size="xs" tone="tertiary">Checking whom you can request it for…</T>}
      {view && view.canOpen && (
        <Inline gap="sm" align="center">
          <Select aria-label="Person to add" value={chosen} placeholder="Choose a person"
            options={view.options} onChange={(event) => setChosen(event.target.value)} data-testid="add-contributor-person" />
          <T size="xs" tone="secondary">as a {data?.role ?? 'contributor'}</T>
          <Button size="sm" variant="primary" disabled={!view.target} onClick={() => void go()} data-testid="add-contributor-request">
            Open the Access request
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        </Inline>
      )}
      {view?.note && <T size="xs" tone={view.canOpen ? 'tertiary' : 'secondary'} wrap data-testid="add-contributor-note">{view.note}</T>}
      {view && !view.canOpen && <Inline gap="sm"><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button></Inline>}
      {failed && <InlineAlert tone="error" onDismiss={() => setFailed(null)}>{failed}</InlineAlert>}
    </Stack>
  );
}
