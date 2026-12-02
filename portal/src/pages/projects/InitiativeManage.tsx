// Ledger W-4 (audit WP-6): an initiative's name and summary edited in place,
// and closing (with a reason, confirmed in place) and reopening it. Shown in
// the Details pane; each control appears only when the initiative read's
// `manage` says this person may use it (initiativeManageModel.ts), and the
// server enforces the same rule (PATCH /api/graph/projects/:id).

import { useState } from 'react';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { ConfirmButton, InlineAlert, Stack, T } from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../lib/writeJson';
import { ReasonedAction } from '../runbooks/ReasonedAction';
import type { ProjectDetail } from '../project-detail/types';
import { closedLine, initiativeManageView } from './initiativeManageModel';

const NAME_MAX = 200;
const SUMMARY_MAX = 2000;

function refusal(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'The change could not be saved. Try again.';
}

/** The name and summary: editable in place for those who may, plain text otherwise. */
export function InitiativeIdentity({ project, onChanged }: { project: ProjectDetail; onChanged: () => void }) {
  const view = initiativeManageView(project);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (body: { name?: string; summary?: string | null }) => {
    setSaving(true); setError(null);
    try {
      await sendJson(`/api/graph/projects/${encodeURIComponent(project.id)}`, 'PATCH', body);
      onChanged();
    } catch (err) {
      setError(refusal(err));
    } finally { setSaving(false); }
  };
  if (!view.rename) {
    return project.summary
      ? <T size="sm" tone="secondary" wrap as="p" className="line-clamp-3" title={project.summary} data-testid="initiative-details-summary">{project.summary}</T>
      : null;
  }
  return (
    <Stack gap="xs" data-testid="initiative-manage-identity">
      <InlineEditableText label="Initiative name" tone="title" required maxLength={NAME_MAX} value={project.name} disabled={saving}
        onCommit={(v) => { if (v !== project.name) void save({ name: v }); }} data-testid="initiative-name-edit" />
      <InlineEditableText label="Summary" tone="muted" multiline rows={3} maxLength={SUMMARY_MAX} value={project.summary ?? ''}
        placeholder="Say what this initiative is for" disabled={saving}
        onCommit={(v) => { if (v !== (project.summary ?? '')) void save({ summary: v || null }); }} data-testid="initiative-summary-edit" />
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
    </Stack>
  );
}

/** Close (reason, confirmed in place) or reopen, for the owner or an org-wide role. */
export function InitiativeLifecycle({ project, onChanged }: { project: ProjectDetail; onChanged: () => void }) {
  const view = initiativeManageView(project);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/graph/projects/${encodeURIComponent(project.id)}`;
  if (view.close) {
    return (
      <ReasonedAction label="Close initiative" fieldLabel="Why is it closing?" testId="initiative-close"
        hint="Recorded with your name. It stays readable, takes no new work, and can be reopened."
        placeholder="Folded into another initiative, finished, no longer needed…"
        question="Close this initiative?" confirmLabel="Close it"
        onConfirm={async (reason) => {
          try { await sendJson(url, 'PATCH', { status: 'closed', reason }); onChanged(); return null; } catch (err) { return refusal(err); }
        }} />
    );
  }
  if (view.reopen) {
    return (
      <Stack gap="xs">
        <ConfirmButton label="Reopen initiative" question="Reopen this initiative?" confirmLabel="Reopen" size="sm"
          onConfirm={async () => {
            setError(null);
            try { await sendJson(url, 'PATCH', { status: 'open' }); onChanged(); } catch (err) { setError(refusal(err)); }
          }} data-testid="initiative-reopen" />
        {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
      </Stack>
    );
  }
  return null;
}

/** The closed notice at the top of the initiative's page, for every reader. */
export function InitiativeClosedNotice({ project }: { project: ProjectDetail }) {
  if (project.status !== 'closed') return null;
  return (
    <InlineAlert tone="info" data-testid="initiative-closed-notice">
      {`${closedLine(project.closure)}. It takes no new work; its records stay readable.`}
    </InlineAlert>
  );
}
