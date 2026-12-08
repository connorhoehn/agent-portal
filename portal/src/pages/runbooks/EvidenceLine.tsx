// The evidence line: what the last 30 days of run reports say about the loop across every runbook, every figure
// with the count it comes from (GET /api/runbooks/evidence). Counted at read time from run rows. The Library opens
// on a runbook (ledger W-10), so the line sits at the foot of each runbook's Runs tab, under that runbook's own
// figures; the Library's empty state still leads with it.
import { EvidenceLine as LibraryEvidenceLine } from '@connorhoehn/ui-components/shared';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { evidenceSentences } from './runbooksModel';
import type { LoopEvidence } from './types';

export function EvidenceLine({ refreshKey = 0, title = 'What the runs said', first = true }: { refreshKey?: number; title?: string; first?: boolean }) {
  const feed = useFetch<{ evidence: LoopEvidence }>(`/api/runbooks/evidence?k=${refreshKey}`, 0);
  if (feed.error && !feed.data) return <UnavailableNotice error={feed.error} what="the evidence line" source="Evidence is counted from run reports" onRetry={feed.refresh} />;
  if (!feed.data) return null;
  const e = feed.data.evidence;
  return (
    <LibraryEvidenceLine sentences={evidenceSentences(e)} windowDays={e.windowDays} as="h2" first={first} title={title}
      description="Counted from run reports, with the number each figure comes from." data-testid="runbooks-evidence" />
  );
}
