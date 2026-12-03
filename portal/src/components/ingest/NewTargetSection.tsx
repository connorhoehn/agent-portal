import { PageSection } from '@connorhoehn/ui-components/shared';
import type { CrawlTarget } from './types';
import { TargetForm, type TargetDraft } from './TargetForm';

export type { TargetDraft } from './TargetForm';

/**
 * Creating a crawl target — a section above the targets table, not a record (editing happens on the target's page)
 * and not a modal (ledger S-7, WB-45).
 */
export function NewTargetSection({
  existing,
  onSave,
  onCancel,
}: {
  existing?: CrawlTarget | null;
  onSave: (draft: TargetDraft) => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <PageSection size="sm" title={existing ? 'Edit Crawl Target' : 'New Crawl Target'} className="mb-3" data-testid="new-target-section">
      <TargetForm existing={existing} onSave={onSave} onCancel={onCancel} submitLabel={existing ? 'Save changes' : 'Create target'} />
    </PageSection>
  );
}
