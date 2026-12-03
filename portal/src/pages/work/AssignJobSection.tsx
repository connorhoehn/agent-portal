// The confirmation step between "this work item could use an agent" and a row
// on the queue. Picking a suggestion used to fill a composer somewhere else on
// the page and quietly wait; now the choice opens this section, at the top of
// "Ready to assign" (ledger S-7, WB-45: not a modal), which says
// exactly what will run — the item, the initiative it moves, the complexity
// and dollar estimate, and the mission the agent will be handed — and queues
// it on explicit confirmation only.

import { useState } from 'react';
import {
  Button, Card, Chip, DetailSection, Divider, Inline, PageSection, Stack,
} from '@connorhoehn/ui-components/shared';
import { KeyValue } from '../../components/KeyValue';
import { sendJson } from '../../lib/writeJson';
import { toastError, toastPending, toastSuccess } from '../../lib/toastStore';
import { usd } from '../../lib/format';
import {
  SUGGESTION_LABEL, SUGGESTION_TONE, T, serves,
  type Job, type WorkSuggestion,
} from './workShared';

export function AssignJobSection({ suggestion, onClose, onQueued }: {
  suggestion: WorkSuggestion | null;
  onClose: () => void;
  onQueued: (job: Job) => void;
}) {
  const [busy, setBusy] = useState(false);
  const s = suggestion;

  async function confirm() {
    if (!s || busy) return;
    setBusy(true);
    const tid = toastPending('Queueing job', s.title);
    try {
      const job = await sendJson<Job>('/api/work/jobs', 'POST', {
        title: s.title, prompt: s.prompt, suggestionId: s.id,
      });
      const sv = serves(job);
      toastSuccess(tid, 'Job queued', sv
        ? `Serving “${sv.itemTitle}” · ${sv.initiativeName} — the first idle computer picks it up within ~10s`
        : 'an idle worker picks it up within ~10s');
      onQueued(job);
    } catch (err) {
      toastError(tid, 'Could not queue job', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!s) return null;

  return (
    <PageSection
      size="sm"
      title="Queue this for an agent"
      className="w-full"
      data-testid="assign-job-section"
    >
        <Stack gap="xs">
          <Inline align="center" gap="sm" className="pb-2">
            <Chip tone={SUGGESTION_TONE[s.kind]} size="sm">{SUGGESTION_LABEL[s.kind]}</Chip>
            <T size="sm" className="font-semibold text-text-primary">{s.title}</T>
          </Inline>
          <KeyValue layout="row" labelWidth="w-[110px]" label="Initiative" value={s.initiativeName} />
          <KeyValue layout="row" labelWidth="w-[110px]" label="Why now" value={s.reason} />
          <KeyValue layout="row" labelWidth="w-[110px]" label="Estimate">
            <T className="tabular-nums">
              {s.storyPoints != null ? `${s.storyPoints} pts` : 'unestimated'}
              {s.estimatedCostUsd != null ? ` · ~${usd(s.estimatedCostUsd)}` : ''}
            </T>
          </KeyValue>
          <KeyValue
            layout="row"
            labelWidth="w-[110px]"
            label="Runs on"
            value="the first idle computer (a microVM with workspace + git), within ~10s"
          />
          <Divider spacing="sm" />
          {/* The mission is what the agent actually receives — showing it here
              is the difference between confirming an action and confirming a
              title. */}
          <DetailSection title="The mission the agent gets" first>
            <Card padding="sm" className="max-h-[180px] overflow-y-auto whitespace-pre-wrap bg-surface-hover/40 text-xs leading-relaxed text-text-secondary">
              {s.prompt}
            </Card>
          </DetailSection>
          <Divider spacing="sm" />
          <T size="xs" className="text-text-tertiary">
            Anything the agent produces still passes review before it ships.
          </T>
          <Inline gap="sm" justify="end" className="pt-2">
            <Button size="sm" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button size="sm" variant="primary" onClick={() => void confirm()} disabled={busy}>
              {busy ? 'Queueing…' : 'Queue job'}
            </Button>
          </Inline>
        </Stack>
    </PageSection>
  );
}
