// Ledger CO-2 (audit AG-8): the ⌘K palette lists the initiative's record actions from the
// server's registry (GET /api/graph/projects/:id/actions), not a list of its own. A row puts
// a sentence to finish in the composer and opens the Agent pane; the agent proposes, the
// person applies. The voice navigator moves onto the same registry in the next slice.
import { useEffect, useMemo, useState } from 'react';
import { useRegisterCommands, type Command } from '@connorhoehn/ui-components/shared';
import { listRecordActions, paletteActions, type RecordActionInfo } from './recordActions';

const RECORD_WORDS: Record<string, string> = { work_item: 'work item', decision: 'decision', initiative: 'initiative' };

/** The registry's actions as palette rows, registered in one call (ui-components 2.554.0 useRegisterCommands). */
export function RecordActionCommands({ projectId, onPick }: { projectId: string; onPick: (starter: string) => void }) {
  const [actions, setActions] = useState<RecordActionInfo[]>([]);
  useEffect(() => {
    let live = true;
    void listRecordActions(projectId).then(list => { if (live) setActions(list); });
    return () => { live = false; };
  }, [projectId]);
  useRegisterCommands(useMemo<Command[]>(() => paletteActions(actions).map(action => ({
    id: `record-action:${action.name}`,
    label: `Ask the agent: ${action.label}`,
    hint: `A ${RECORD_WORDS[action.record] ?? 'record'} change you Apply`,
    group: 'This initiative',
    keywords: ['agent', 'change', action.record, ...action.label.toLowerCase().split(/\W+/)],
    run: () => { onPick(action.starter); },
  })), [actions, onPick]));
  return null;
}
