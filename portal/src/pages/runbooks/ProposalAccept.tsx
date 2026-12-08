// Accepting a proposal is a confirmation, never one click. The card's Accept opens a step in place (the library's
// `ChangeReviewCard confirmAccept`) that says in words who the runbook will be given to; when the proposal carries
// scripts it lists each by path with a tick and sends the hash of what was shown (`scripts_read`); giving a run's
// runbook a wider scope than its run needs takes its own tick (`widen_scope`). A refusal for unread scripts
// re-shows the ones still unticked.
import { useEffect, useState, type ComponentProps } from 'react';
import { ChangeReviewCard, type ChangeApplyOutcome, type ChangeReviewConfirmAccept } from '@connorhoehn/ui-components';
import { Checkbox, FormField, Stack, T } from '@connorhoehn/ui-components/shared';

export interface ScriptToRead { path: string; sha256: string }

export interface ProposalAcceptInput {
  /** "Accept this proposal?" / "Retire this runbook?". */
  title: string;
  /** The scope in words. */
  scopeSentence: string;
  scripts: readonly ScriptToRead[];
  /** Set when the reviewer chose a wider scope than the run's own: what it was and what it would become. */
  widening: { from: string; to: string } | null;
  /** Paths the server said were still unread on the last try. */
  unread: readonly string[];
}

/** The confirmation step for the card, and what the reviewer ticked (for the accept request). */
function useProposalAccept({ title, scopeSentence, scripts, widening, unread }: ProposalAcceptInput): {
  confirmAccept: ChangeReviewConfirmAccept; scriptsRead: () => ScriptToRead[]; widen: boolean;
} {
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [widen, setWiden] = useState(false);
  useEffect(() => { if (unread.length) setTicks((t) => { const next = { ...t }; for (const p of unread) next[p] = false; return next; }); }, [unread]);
  const allTicked = scripts.every((s) => ticks[s.path]);
  const body = (
    <Stack gap="sm" data-testid="accept-panel">
      <T size="sm" weight="semibold">{title}</T>
      <T size="sm" wrap data-testid="accept-scope">{scopeSentence}</T>
      {scripts.length > 0 && (
        <Stack gap="sm" data-testid="accept-scripts">
          <T size="sm" tone="secondary" wrap>{`This runbook carries ${scripts.length === 1 ? 'a script' : `${scripts.length} scripts`}, and scripts run on future computers. Tick each one to say you read it.`}</T>
          {scripts.map((s) => (
            <FormField key={s.path} label={`I read ${s.path}`} layout="inline" hint={<T size="xs" tone="tertiary" className="break-all">{`Hash of what you read: ${s.sha256}`}</T>}>
              {({ labelId, id }) => (
                <Checkbox id={id} aria-labelledby={labelId} checked={ticks[s.path] === true} onChange={(v) => setTicks((t) => ({ ...t, [s.path]: v }))} data-testid={`script-tick-${s.path}`} />
              )}
            </FormField>
          ))}
          {unread.length > 0 && <T size="xs" tone="secondary" wrap data-testid="scripts-unread">{`Still unticked: ${unread.join(', ')}`}</T>}
        </Stack>
      )}
      {widening && (
        <Stack gap="sm" data-testid="accept-panel-widen">
          <T size="sm" tone="warning" wrap>{`This runbook came from a run, so it was scoped to ${widening.from}. You are giving it to ${widening.to} instead: runs its own run never touched will be given it.`}</T>
          <FormField label={`Give it to ${widening.to}`} layout="inline">
            {({ labelId, id }) => <Checkbox id={id} aria-labelledby={labelId} checked={widen} onChange={setWiden} data-testid="accept-widen-tick" />}
          </FormField>
        </Stack>
      )}
    </Stack>
  );
  return {
    confirmAccept: {
      body,
      canConfirm: allTicked && (!widening || widen),
      confirmLabel: widening ? 'Widen and accept' : 'Accept',
      onOpenChange: (open) => { if (!open) setWiden(false); },
    },
    scriptsRead: () => scripts.filter((s) => ticks[s.path]),
    widen: Boolean(widening) && widen,
  };
}

/**
 * The proposal's `ChangeReviewCard` with its in-card Accept step. `onAccept` is given what the reviewer
 * ticked and reports whether the server took it; a refusal stays in the card with the step open.
 */
export function ProposalAcceptCard({ accept, onAccept, ...card }: Omit<ComponentProps<typeof ChangeReviewCard>, 'onAccept' | 'confirmAccept'> & {
  /** Null when this reviewer cannot accept the proposal now. */
  accept: ProposalAcceptInput | null;
  onAccept: (scriptsRead: ScriptToRead[], widen: boolean) => Promise<ChangeApplyOutcome>;
}) {
  const step = useProposalAccept(accept ?? NO_ACCEPT);
  if (!accept) return <ChangeReviewCard {...card} />;
  return <ChangeReviewCard {...card} onAccept={() => onAccept(step.scriptsRead(), step.widen)} confirmAccept={step.confirmAccept} />;
}

const NO_ACCEPT: ProposalAcceptInput = { title: '', scopeSentence: '', scripts: [], widening: null, unread: [] };
