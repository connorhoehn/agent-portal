import { useCallback, useRef, useState } from 'react';
import { SidePane, useSidePane } from '@connorhoehn/ui-components';
import { useSession } from '../../lib/auth';
import { InitiativeComposer } from './InitiativeComposer';
import { InitiativeAgentPanel, type InitiativeAgentHandle } from './InitiativeAgentPanel';
import type { InitiativeAgentRequest } from './initiativeAgentRequest';
import { INITIATIVES_LIST_SUBJECT, routeListQuestion } from './initiativesListAsk';
import type { ProjectSummary } from './types';
import { ASSISTANT_NAME } from '../../lib/assistantName';

// The Initiatives list's composer (CO-9). A question opens the shell's right
// pane beside the table and is answered there by the same Agent pane an
// initiative page uses; the list stays where it was. The pane mounts on the
// first question and then stays mounted, so collapsing it never ends a run.
export function InitiativesListComposer({ rows }: { rows: ProjectSummary[] | null }) {
  const { session } = useSession();
  const sidePane = useSidePane();
  const panel = useRef<InitiativeAgentHandle | null>(null);
  const queued = useRef<InitiativeAgentRequest | null>(null);
  const [asked, setAsked] = useState(false);
  // The first question waits for the pane it opened: it is handed over the
  // moment the pane attaches, whenever the shell's host renders it.
  const attach = useCallback((handle: InitiativeAgentHandle | null) => {
    panel.current = handle;
    const waiting = queued.current;
    if (handle && waiting) { queued.current = null; handle.submit(waiting); }
  }, []);

  return (
    <>
      {asked && (
        <SidePane title={`${ASSISTANT_NAME}, for initiatives`} subtitle="All initiatives" paneId="initiatives-agent"
          closeLabel={`Collapse ${ASSISTANT_NAME}`} data-testid="initiatives-agent-pane">
          <InitiativeAgentPanel
            key={`${session?.tenant}:${session?.sub}:${session?.role}`}
            ref={attach}
            transcriptSubject={INITIATIVES_LIST_SUBJECT}
            assistantTitle={`${ASSISTANT_NAME}, for initiatives`}
            emptyTitle="Ask about the initiatives"
            onOpenWorkItem={() => undefined}
          />
        </SidePane>
      )}
      <InitiativeComposer
        subject={{ kind: 'initiatives', rows }}
        onAsk={(request) => {
          const routed = routeListQuestion(request, panel.current);
          if (routed.kind === 'queue') {
            queued.current = routed.request;
            setAsked(true);
            sidePane.reveal();
            return true;
          }
          if (routed.accepted === true) sidePane.reveal();
          return routed.accepted;
        }}
      />
    </>
  );
}
