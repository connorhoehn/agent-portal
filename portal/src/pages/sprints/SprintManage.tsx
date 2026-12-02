// Ledger W-4 (audit WP-7): a sprint's name, goal and dates edited in place in
// its header, and starting or completing it, confirmed in place. Each control
// appears only when the sprint read's `manage` allows it (sprintManageModel.ts);
// the server enforces the same rule (PATCH /api/sprints/:id).

import { useState } from 'react';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { Button, ConfirmButton, FormField, Inline, InlineAlert, Input, Stack } from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../lib/writeJson';
import { toastSuccess } from '../../lib/toastStore';
import { plural } from '../../lib/plural';
import { datesError, sprintManageView } from './sprintManageModel';
import type { Sprint } from './types';

const NAME_MAX = 200;
const GOAL_MAX = 2000;

function refusal(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'The change could not be saved. Try again.';
}

function useSprintPatch(s: Sprint, onChanged: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (body: Record<string, unknown>): Promise<boolean> => {
    setSaving(true); setError(null);
    try {
      const res = await sendJson<{ message?: string }>(`/api/sprints/${encodeURIComponent(s.id)}`, 'PATCH', body);
      if (res?.message && body['status']) toastSuccess(null, res.message);
      onChanged();
      return true;
    } catch (err) {
      setError(refusal(err));
      return false;
    } finally { setSaving(false); }
  };
  return { error, setError, saving, save };
}

/** The name, editable in place for those who may. */
export function SprintTitle({ s, onChanged }: { s: Sprint; onChanged: () => void }) {
  const { saving, save, error, setError } = useSprintPatch(s, onChanged);
  if (!sprintManageView(s).edit) return <>{s.name}</>;
  return (
    <Stack gap="xs">
      <InlineEditableText label="Sprint name" tone="title" required maxLength={NAME_MAX} value={s.name} disabled={saving}
        onCommit={(v) => { if (v !== s.name) void save({ name: v }); }} data-testid="sprint-name-edit" />
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
    </Stack>
  );
}

/** The goal, editable in place for those who may. */
export function SprintGoal({ s, onChanged }: { s: Sprint; onChanged: () => void }) {
  const { saving, save } = useSprintPatch(s, onChanged);
  if (!sprintManageView(s).edit) return s.goal ? <>{s.goal}</> : null;
  return (
    <InlineEditableText label="Sprint goal" tone="muted" multiline rows={2} maxLength={GOAL_MAX} value={s.goal ?? ''}
      placeholder="Say what this sprint is for" disabled={saving}
      onCommit={(v) => { if (v !== (s.goal ?? '')) void save({ goal: v || null }); }} data-testid="sprint-goal-edit" />
  );
}

/** Change dates (in place), then start or complete, for those who may. */
export function SprintControls({ s, onChanged }: { s: Sprint; onChanged: () => void }) {
  const view = sprintManageView(s);
  const { error, setError, saving, save } = useSprintPatch(s, onChanged);
  const [dates, setDates] = useState<{ startsOn: string; endsOn: string } | null>(null);
  if (!view.edit) return null;
  const open = s.itemCount - s.doneItemCount;
  const dateProblem = dates ? datesError(dates.startsOn, dates.endsOn) : null;
  return (
    <Stack gap="xs" data-testid="sprint-manage">
      {dates ? (
        <Inline gap="sm" align="end" wrap>
          <FormField label="Starts">
            {({ id }) => <Input id={id} type="date" value={dates.startsOn} onChange={(e) => setDates({ ...dates, startsOn: e.target.value })} data-testid="sprint-starts-edit" />}
          </FormField>
          <FormField label="Ends">
            {({ id }) => <Input id={id} type="date" value={dates.endsOn} onChange={(e) => setDates({ ...dates, endsOn: e.target.value })} data-testid="sprint-ends-edit" />}
          </FormField>
          <Button size="sm" variant="primary" disabled={saving || dateProblem != null}
            onClick={async () => { if (await save(dates)) setDates(null); }} data-testid="sprint-dates-save">Save dates</Button>
          <Button size="sm" variant="ghost" onClick={() => { setDates(null); setError(null); }}>Cancel</Button>
        </Inline>
      ) : (
        <Inline gap="sm" wrap>
          <Button size="sm" variant="secondary" onClick={() => setDates({ startsOn: s.startsOn ?? '', endsOn: s.endsOn ?? '' })}
            data-testid="sprint-dates-edit">Change dates</Button>
          {view.start && (
            <ConfirmButton label="Start sprint" question="Start this sprint?" confirmLabel="Start" size="sm"
              onConfirm={async () => { await save({ status: 'active' }); }} data-testid="sprint-start" />
          )}
          {view.complete && (
            <ConfirmButton label="Complete sprint" size="sm" confirmLabel="Complete"
              question={open > 0 ? `Complete it? ${plural(open, 'unfinished item')} will move to the backlog.` : 'Complete this sprint?'}
              onConfirm={async () => { await save({ status: 'completed' }); }} data-testid="sprint-complete" />
          )}
        </Inline>
      )}
      {dates && dateProblem && <InlineAlert tone="warning">{dateProblem}</InlineAlert>}
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)} data-testid="sprint-manage-error">{error}</InlineAlert>}
    </Stack>
  );
}
