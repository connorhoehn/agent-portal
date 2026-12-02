// Ledger W-10 (audit WB-37): what the proposer does with their own open proposal, on its page: correct its text
// (linted again before it is saved, like a filing) or withdraw it with a reason, confirmed in place. No modal.
import { useState } from 'react';
import { Button, DetailSection, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { relativeTime } from '../../lib/relativeTime';
import { writeJson } from '../../lib/writeJson';
import { checkDraft } from './lintCheck';
import { ReasonedAction } from './ReasonedAction';
import { ProposalFields } from './RunbookProposalFields';
import { refusalMessage, problemLines } from './runbooksModel';
import type { LintFinding, Proposal } from './types';

export function ProposalOwnerActions({ p, proposedMarkdown, canWithdraw, canCorrect, personName, onChanged }: {
  p: Proposal;
  proposedMarkdown: string | null;
  canWithdraw: boolean;
  canCorrect: boolean;
  personName: (id: string | null) => string;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [markdown, setMarkdown] = useState(proposedMarkdown ?? '');
  const [rationale, setRationale] = useState(p.rationale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [checked, setChecked] = useState<LintFinding[]>([]);
  if (!canWithdraw && !canCorrect && !p.corrected) return null;

  const save = async () => {
    setBusy(true); setError(null); setProblems([]);
    const check = await checkDraft({ kind: p.kind, ...(p.runbook_id ? { runbook_id: p.runbook_id, base_version: p.base_version } : {}), markdown, rationale });
    if (check.kind !== 'clean') {
      setBusy(false);
      if (check.kind === 'refused') { setError(check.error); setProblems(check.problems); setChecked([]); } else setChecked(check.lint);
      return;
    }
    const res = await writeJson<{ code?: string; problems?: unknown }>(`/api/runbooks/proposals/${encodeURIComponent(p.id)}`, 'PUT', { markdown, rationale });
    setBusy(false);
    if (!res.ok) { setError(refusalMessage(res.status, res.data?.code, res.error)); setProblems(problemLines(res.data?.problems)); return; }
    setChecked([]); setEditing(false); onChanged();
  };

  return (
    <DetailSection as="h2" variant="heading" title="Your proposal" className="border-b border-border pb-6" data-testid="proposal-owner">
      <Stack gap="md">
        {p.corrected && (
          <T size="xs" tone="tertiary" data-testid="proposal-corrected">{`Corrected ${p.corrected.times === 1 ? 'once' : `${p.corrected.times} times`}, last ${relativeTime(p.corrected.at)} by ${personName(p.corrected.by)}.`}</T>
        )}
        {editing ? (
          <Stack gap="md" data-testid="proposal-correct-form">
            <ProposalFields
              markdown={markdown} onMarkdown={setMarkdown}
              markdownLabel="Runbook markdown" markdownHint="Fix what the check found; it runs again before the correction is saved." markdownRows={18}
              rationale={rationale} onRationale={setRationale}
              rationaleLabel="Why this change" rationalePlaceholder="What the runbook is for, and why it is needed."
              error={error} problems={problems} lint={checked}
            />
            <Inline gap="sm" align="center">
              <Button variant="primary" size="sm" disabled={busy || !markdown.trim() || !rationale.trim()} onClick={() => { void save(); }} data-testid="proposal-correct-save">{busy ? 'Checking…' : 'Save the correction'}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setEditing(false); setChecked([]); setError(null); }}>Cancel</Button>
            </Inline>
          </Stack>
        ) : (
          <Inline gap="sm" align="start" wrap>
            {canCorrect && <Button variant="secondary" size="sm" onClick={() => setEditing(true)} data-testid="proposal-correct-open">Correct it</Button>}
            {canWithdraw && (
              <ReasonedAction label="Withdraw" fieldLabel="Why withdraw it" testId="proposal-withdraw"
                hint="Recorded with your name and the time; the reviewers are told it is withdrawn."
                placeholder="A colleague already wrote this one."
                question="Withdraw this proposal? Nobody can accept it afterwards." confirmLabel="Withdraw it"
                onConfirm={async (note) => {
                  const res = await writeJson<{ code?: string }>(`/api/runbooks/proposals/${encodeURIComponent(p.id)}/withdraw`, 'POST', { note });
                  if (!res.ok) return refusalMessage(res.status, res.data?.code, res.error);
                  onChanged();
                  return null;
                }} />
            )}
          </Inline>
        )}
      </Stack>
    </DetailSection>
  );
}
