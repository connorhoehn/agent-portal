import { ASSISTANT_NAME } from '../../lib/assistantName';
/**
 * What the initiative's Agent pane says about its current turn. A turn is `pending` from the moment
 * it is submitted until its run has ended, including the moment the question is first offered to
 * the record actions, before the run opens: that gap is running, never "No result" (agent answer,
 * 2026-12-02). A turn that ended with no answer, no error and no stop says so in plain words.
 */
export interface AgentTurnInput {
  streaming: boolean;
  pending: boolean;
  stopped: boolean;
  error: string | null;
  /** A question was asked in this conversation (not only restored). */
  asked: boolean;
  answered: boolean;
  restored: boolean;
  /** The last turn was answered by a proposal card: its own state names the turn. */
  actionStatus: string | null;
}

export interface AgentTurnState {
  status: string;
  running: boolean;
  /** The sentence shown when a finished turn brought back nothing; null otherwise. */
  noAnswer: string | null;
}

export function agentTurnState(input: AgentTurnInput): AgentTurnState {
  const running = input.streaming || input.pending;
  const status = running ? input.stopped ? 'Stopping' : 'Running'
    : input.actionStatus ?? (input.stopped ? 'Stopped' : input.error ? 'Failed'
      : input.asked ? input.answered ? 'Complete' : 'No result' : input.restored ? 'Earlier conversation' : 'Ready');
  const noAnswer = status === 'No result'
    ? `No answer came back. The connection may have closed before ${ASSISTANT_NAME} wrote anything, so nothing was saved.`
    : null;
  return { status, running, noAnswer };
}
