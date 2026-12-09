// A proposal opened from a row's button (a warning's "Add $12" or "Ask for $12"),
// shown in the page layout where the person clicked: the same AgentProposalCard
// and the same check-then-apply path as the composer (moneyPlan.ts), never a modal.
import { useState } from 'react';
import { AgentProposalCard } from '@connorhoehn/ui-components';
import { Banner } from '@connorhoehn/ui-components/shared';
import type { CollectionCommandResult } from '../../components/collections/CollectionCommandHost';

export function useInlineProposal(): { node: React.ReactNode; open: (result: Promise<CollectionCommandResult>) => void } {
  const [result, setResult] = useState<CollectionCommandResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const open = (p: Promise<CollectionCommandResult>) => {
    setNotice(null);
    void p.then((r) => { if (r.proposal) setResult(r); else setNotice(r.message); }, (e: unknown) => setNotice(e instanceof Error ? e.message : 'That could not be proposed.'));
  };
  const proposal = result?.proposal;
  const node = (
    <>
      {notice && <Banner variant="info" data-testid="money-inline-notice" onDismiss={() => setNotice(null)}>{notice}</Banner>}
      {proposal && (
        <AgentProposalCard
          data-testid="money-inline-proposal"
          title={proposal.title}
          operations={proposal.operations}
          state={applying ? 'applying' : 'waiting'}
          {...(proposal.hint ? { hint: proposal.hint } : {})}
          onDiscard={() => { setResult(null); setNotice('Discarded. Nothing was changed.'); }}
          onApply={(reasons) => {
            setApplying(true);
            void proposal.apply(reasons).then((text) => setNotice(text), (e: unknown) => setNotice(e instanceof Error ? e.message : 'The change failed.'))
              .finally(() => { setApplying(false); setResult(null); });
          }}
        />
      )}
    </>
  );
  return { node, open };
}
