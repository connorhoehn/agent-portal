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
/** The initiative a request names: the longest initiative name or key it contains. */
export function initiativeNamed(question: string, rows: ProjectSummary[] | null): { id: string; name: string } | null {
  const q = question.toLowerCase();
  const hits = (rows ?? []).filter(r => r.name && q.includes(r.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length);
  return hits[0] ? { id: hits[0].id, name: hits[0].name } : null;
}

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
            // CO-2: a request to act that names an initiative ("on Auth Migration, move the logout bug to done")
            // is proposed there as a card with Apply, as on its own page; anything else is answered.
            recordActions
            resolveInitiative={(question) => initiativeNamed(question, rows)}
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
