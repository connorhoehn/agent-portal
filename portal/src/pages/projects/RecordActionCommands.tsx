// Ledger CO-2 (audit AG-8): the ⌘K palette lists the initiative's record actions from the
// server's registry (GET /api/graph/projects/:id/actions), not a list of its own. A row puts
// a sentence to finish in the composer and opens the Agent pane; the agent proposes, the
// person applies. The voice navigator moves onto the same registry in the next slice.
import { useEffect, useMemo, useState } from 'react';
import { useRegisterCommands, type Command } from '@connorhoehn/ui-components/shared';
import { listRecordActions, paletteActions, type RecordActionInfo } from './recordActions';
import { ASSISTANT_NAME } from '../../lib/assistantName';

const RECORD_WORDS: Record<string, string> = { work_item: 'work item', decision: 'decision', initiative: 'initiative' };

/** The registry's actions as palette rows, registered in one call (ui-components 2.554.0 useRegisterCommands). */
/** `onCanChange` hears whether this person can apply any of them here, so the composer's placeholder can say so. */
export function RecordActionCommands({ projectId, onPick, onCanChange }: { projectId: string; onPick: (starter: string) => void; onCanChange?: (canChange: boolean | null) => void }) {
  const [actions, setActions] = useState<RecordActionInfo[]>([]);
  useEffect(() => {
    let live = true;
    void listRecordActions(projectId).then(read => { if (live) { setActions(read.actions); onCanChange?.(read.canChange); } });
    return () => { live = false; };
  }, [projectId, onCanChange]);
  useRegisterCommands(useMemo<Command[]>(() => paletteActions(actions).map(action => ({
    id: `record-action:${action.name}`,
    label: `Ask ${ASSISTANT_NAME}: ${action.label}`,
    hint: `A ${RECORD_WORDS[action.record] ?? 'record'} change you Apply`,
    group: 'This initiative',
    keywords: ['agent', 'change', action.record, ...action.label.toLowerCase().split(/\W+/)],
    run: () => { onPick(action.starter); },
  })), [actions, onPick]));
  return null;
}
