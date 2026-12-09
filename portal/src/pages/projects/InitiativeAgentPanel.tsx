import { ASSISTANT_NAME } from '../../lib/assistantName.ts';
import { AnswerCharge } from '../../components/chat/AnswerCharge';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useNavigate } from 'react-router';
import { useAgentStream } from '@connorhoehn/realtime-modules/agent-streaming/client';
import { Button, Chip, Inline, InlineAlert, MessageBubble, Stack, StatusDot, StatusPill, T } from '@connorhoehn/ui-components/shared';
import { AgentProposalCard } from '@connorhoehn/ui-components';
import { Markdown } from '../../components/Markdown';
import { agentInvokeFetch } from '../../components/chat/agentInvokeFetch';
import { deriveSources, extractSources } from '../../components/chat/answerSources';
import { coalesceAssistantMessages } from '../../components/chat/coalesceMessages';
import { SourceChips } from '../../components/chat/SourceChips';
import { friendlyToolName } from '../../components/chat/toolCallSummary';
import { linkSearchCitations, readSearchEvidence } from '../search/searchModel';
import { createTurnGate } from '../search/turnGate';
import { initiativeAgentBody, initiativeTranscriptSubject, presentationReadReceipt, type InitiativeAgentRequest } from './initiativeAgentRequest';
import { fetchSessionTurns, latestSessionFor, SessionHistoryError } from '../../lib/chatSessions';
import { agentTurnState } from './agentTurnState';
import { announceRecordsChanged } from '../../hooks/useFetch';
import { appliedSummary, applyRecordActions, canUndo, discardRecordProposal, listKeptProposals, proposalCard, proposeRecordActions, restoredTurn, undoRecordActions, type RecordActionTurn } from './recordActions';

/** A request to act, answered with a proposal card (CO-2), kept with the conversation so a reload brings it back. */
type ActionTurn = RecordActionTurn;
/** The reads an applied change can move: work items, decisions, the initiative, sprints and My work. */
const WORK_READS = ['/api/graph/', '/api/sprints', '/api/work', '/api/my-work', '/api/decisions'] as const;

export interface InitiativeAgentHandle {
  submit(request: InitiativeAgentRequest): boolean | string;
}

function stepLabel(name: string): string {
  return ({ search: 'Find relevant context', scoring: 'Find people who can help', advisor: 'Analyze next steps' } as Record<string, string>)[name] ?? friendlyToolName(name);
}

// The central composer owns input; this pane owns the run and its output.
// Mounted even while hidden and keyed by initiative + identity, never by leaf.
export function InitiativeAgentPanel({ ref, projectId: initiativeId, transcriptSubject, onOpenWorkItem, onRecordsChanged, recordActions = false, resolveInitiative, assistantTitle = ASSISTANT_NAME, emptyTitle = 'Run an Agent task beside your work' }: {
  ref?: Ref<InitiativeAgentHandle>;
  /** The initiative the pane answers about; absent on the Initiatives list (CO-9), which files its
   *  conversation under `transcriptSubject` and offers no record actions. */
  projectId?: string;
  transcriptSubject?: string;
  onOpenWorkItem: (id: string) => void;
  /** Offer requests to act as proposal cards (CO-2): the initiative page's own pane only. */
  recordActions?: boolean;
  /** Called after an Apply changed records, so the page can reload them. */
  onRecordsChanged?: () => void;
  /** Without one initiative (the Initiatives list): the initiative a request to act names, so it is proposed there (CO-2). */
  resolveInitiative?: (question: string) => { id: string; name: string } | null;
  assistantTitle?: string;
  emptyTitle?: string;
}) {
  const navigate = useNavigate();
  const gate = useMemo(createTurnGate, []);
  const currentRequest = useRef<InitiativeAgentRequest | null>(null);
  // Each prompt's requests in send order: the same question asked from two
  // contexts keeps each turn's own context chip.
  const requests = useRef(new Map<string, InitiativeAgentRequest[]>());
  const abort = useRef<AbortController | null>(null);
  const [latest, setLatest] = useState<InitiativeAgentRequest | null>(null);
  const [stopped, setStopped] = useState(false);
  // From submit until the turn's run has ended, including the record-actions offer before the run opens.
  const [pending, setPending] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const [latestRunId, setLatestRunId] = useState<string | null>(null);
  // Each answer's run id by message id: restored answers bring theirs from the
  // store, a live one gets the run id its invoke answered in (CO-4, AG-15).
  const [runIdByMessage, setRunIdByMessage] = useState<Record<string, string>>({});
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const projectId = initiativeId ?? '';
  const subject = transcriptSubject ?? initiativeTranscriptSubject(projectId);
  const offersActions = recordActions && (!!initiativeId || !!resolveInitiative); // proposals are filed against one initiative
  // CO-2: requests to act, answered as proposal cards; and the one-line advise-only note (AG-3).
  const [actionTurns, setActionTurns] = useState<ActionTurn[]>([]);
  const [lastWasAction, setLastWasAction] = useState(false);
  const [adviseNote, setAdviseNote] = useState<string | null>(null);
  // The conversation a proposal is kept with when no answer has started one yet (CO-2 slice 2).
  const proposalSession = useRef<string | null>(null);
  const followOutput = useRef(true);
  const stream = useAgentStream({
    url: '/api/agents/orgiq-supervisor/invoke',
    fetch: async (input, init) => {
      const res = await agentInvokeFetch(input, {
        ...init,
        signal: abort.current
          ? AbortSignal.any([abort.current.signal, ...(init?.signal ? [init.signal] : [])])
          : init?.signal,
      });
      // The run id the invoke answered in, so the turn can say what it was charged (P-15, AG-15).
      setLatestRunId(res.headers.get('X-AGUI-Run-Id'));
      return res;
    },
    buildBody: (message, { sessionId }) => initiativeAgentBody(message, currentRequest.current, sessionId ?? proposalSession.current ?? undefined, subject),
    historyFetch: async (sessionId) => {
      const turns = await fetchSessionTurns(sessionId);
      setRunIdByMessage(previous => ({ ...previous, ...turns.runIds }));
      return turns.messages;
    },
  });
  const { messages, steps, activeToolCalls, streamingText, isStreaming, error, sendMessage, loadHistory, reset, sessionId: streamSession } = stream;

  // A reload reopens this person's last conversation about this initiative (CO-4, AG-4).
  // The pane is keyed by initiative and identity, so this runs once per person per page.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const sessionId = await latestSessionFor(subject);
        if (live && sessionId) {
          proposalSession.current = sessionId;
          // Proposal cards come back with the conversation: pending ones as pending, the rest as a record (CO-2 slice 2).
          const [, kept] = await Promise.all([loadHistory(sessionId), offersActions && initiativeId ? listKeptProposals(projectId, sessionId) : Promise.resolve([])]);
          if (live && kept.length) {
            setActionTurns(kept.map(k => restoredTurn(k, sessionId)));
            setLastWasAction(true);
          }
        }
      } catch (err) {
        if (live) setRestoreError(err instanceof SessionHistoryError ? err.message : 'Could not load your last conversation.');
      } finally {
        if (live) setRestoring(false);
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount; the pane is keyed by initiative and identity
  }, []);

  // When a run finishes, its answer is the run whose id the response header carried.
  useEffect(() => {
    if (isStreaming || !latestRunId) return;
    const lastUser = messages.map(message => message.role).lastIndexOf('user');
    const turn = messages.slice(lastUser + 1).filter(message => message.role === 'assistant');
    if (!turn.length) return;
    setRunIdByMessage(previous => turn.every(message => previous[message.id] === latestRunId) ? previous
      : { ...previous, ...Object.fromEntries(turn.map(message => [message.id, latestRunId])) });
  }, [isStreaming, latestRunId, messages]);

  const startNew = () => {
    abort.current?.abort();
    reset();
    requests.current.clear();
    currentRequest.current = null;
    setLatest(null);
    setStopped(false);
    setLatestRunId(null);
    setRunIdByMessage({});
    setRestoreError(null);
    setActionTurns([]);
    setLastWasAction(false);
    setAdviseNote(null);
    proposalSession.current = null;
  };

  const updateTurn = (id: string, patch: Partial<ActionTurn>) => setActionTurns(turns => turns.map(t => (t.id === id ? { ...t, ...patch } : t)));
  const applyTurn = async (turn: ActionTurn) => {
    const { applicable, reasonsMissing } = proposalCard(turn.proposal, turn.reasons);
    if (reasonsMissing) return;
    updateTurn(turn.id, { state: 'applying', error: undefined });
    try {
      const kept = turn.proposalId && turn.sessionId ? { proposalId: turn.proposalId, sessionId: turn.sessionId } : undefined;
      const answer = await applyRecordActions(turn.projectId ?? projectId, applicable, kept);
      // All or nothing: when nothing was written (a refusal, or a record changed since: stale) the card gives way
      // to what stopped it and an Ask again; Apply is never offered on a proposal that cannot be made.
      updateTurn(turn.id, { state: answer.applied ? 'applied' : 'refused', applied: answer.results, at: new Date().toISOString() });
      if (answer.results.some(r => r.ok)) { onRecordsChanged?.(); announceRecordsChanged(WORK_READS); }
    } catch (err) {
      updateTurn(turn.id, { state: 'waiting', error: err instanceof Error ? err.message : 'The changes could not be applied.' });
    }
  };
  const undoTurn = async (turn: ActionTurn) => {
    if (!turn.applied || turn.state !== 'applied') return;
    updateTurn(turn.id, { state: 'undoing', error: undefined });
    try {
      const answer = await undoRecordActions(turn.projectId ?? projectId, turn.applied);
      updateTurn(turn.id, { state: answer.applied ? 'undone' : 'applied', undone: answer.results,
        ...(answer.applied ? {} : { error: answer.stale ? 'Not undone: something changed again since. Nothing was put back.' : 'Not undone: the changes could not be put back.' }) });
      if (answer.applied) { onRecordsChanged?.(); announceRecordsChanged(WORK_READS); }
    } catch (err) {
      updateTurn(turn.id, { state: 'applied', error: err instanceof Error ? err.message : 'The changes could not be undone.' });
    }
  };

  const submit = (request: InitiativeAgentRequest): boolean | string => {
    const token = gate.tryBegin();
    if (token === null) return 'An Agent run is already in progress. Wait for it to finish or stop it in the Agent pane.';
    const captured = { ...request, records: request.records.map(record => ({ ...record })) };
    currentRequest.current = captured;
    requests.current.set(captured.prompt, [...(requests.current.get(captured.prompt) ?? []), captured]);
    abort.current = new AbortController();
    setPending(true);
    setLatest(captured);
    setStopped(false);
    setStartedAt(Date.now());
    setElapsed(0);
    followOutput.current = true;
    // Keep the captured prompt as the transcript key: repeating the same
    // question on another slide cannot relabel the earlier turn. buildBody
    // sends only the raw question plus typed IDs to the server.
    // A request to act is first offered to the record actions (CO-2): a proposal
    // card answers it, and nothing changes until Apply. A question, or a proposal
    // service that cannot be reached, goes on to the agent's answer as before.
    setAdviseNote(null);
    void (async () => {
      let answer: Awaited<ReturnType<typeof proposeRecordActions>> = { kind: 'question' };
      const target = initiativeId ? { id: initiativeId, name: '' } : resolveInitiative?.(captured.question) ?? null;
      if (offersActions && target) {
        const sessionId = streamSession ?? proposalSession.current ?? crypto.randomUUID();
        proposalSession.current = sessionId;
        // A follow-up while a proposal waits for Apply refines it; the server decides whether it reads as one.
        const waiting = [...actionTurns].reverse().find(t => t.state === "waiting" && t.proposalId && (t.projectId ?? projectId) === target.id);
        try { answer = await proposeRecordActions(target.id, captured.question, { sessionId, contextLabel: captured.contextLabel, ...(waiting?.proposalId ? { refines: waiting.proposalId } : {}) }); } catch { answer = { kind: 'question' }; }
      }
      if (answer.kind === 'proposal') {
        setLastWasAction(true);
        const kept = answer.proposalId && answer.sessionId ? { proposalId: answer.proposalId, sessionId: answer.sessionId } : {};
        const replaced = answer.replaces;
        setActionTurns(turns => [...turns.map(t => (replaced && t.proposalId === replaced ? { ...t, state: 'discarded' as const, by: 'your follow-up', at: new Date().toISOString() } : t)),
          { id: answer.proposalId ?? crypto.randomUUID(), question: captured.question, contextLabel: captured.contextLabel ?? (target && !initiativeId ? target.name : null), proposal: answer, state: 'waiting', ...kept, ...(initiativeId ? {} : { projectId: target!.id }) }]);
        return;
      }
      setLastWasAction(false);
      if (answer.kind === 'advise') setAdviseNote(answer.note);
      await sendMessage(captured.prompt);
    })().finally(() => { gate.end(token); abort.current = null; setPending(false); });
    return true;
  };
  useImperativeHandle(ref, () => ({ submit }));
  useEffect(() => () => { abort.current?.abort(); }, []);
  useEffect(() => {
    if (!isStreaming) return;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, startedAt]);
  useEffect(() => {
    const element = transcriptRef.current;
    if (element && followOutput.current) element.scrollTop = element.scrollHeight;
  }, [messages, streamingText, steps, error, actionTurns.length]);

  const displayMessages = coalesceAssistantMessages(messages);
  const lastQuestion = messages.map(message => message.role).lastIndexOf('user');
  const turnMessages = messages.slice(lastQuestion + 1);
  const hasAnswer = turnMessages.some(message => message.role === 'assistant' && !!message.content.trim());
  const turnTools = [...new Map([...turnMessages.flatMap(message => message.toolCalls ?? []), ...activeToolCalls].map(tool => [tool.id, tool])).values()];
  // A tool is complete when its result arrives, not when argument streaming
  // ends. Named phases and attached-context reads are observed stream events.
  const progress = [
    ...turnTools.filter(tool => !steps.length || ['search_context', 'presentation_context'].includes(tool.name)).map(tool => ({
      name: tool.name === 'presentation_context' ? 'Read selected presentation content' : tool.name === 'search_context' ? 'Read attached context' : tool.name === 'local_answer' ? 'Read program data' : friendlyToolName(tool.name),
      done: tool.result !== undefined,
    })),
    ...steps.map(step => ({ name: stepLabel(step.name), done: step.status === 'done' })),
  ];
  const restored = !latest && messages.length > 0;
  const lastAction = lastWasAction ? actionTurns.at(-1) : undefined;
  const actionStatus = !lastAction ? null : lastAction.state === 'waiting' && !proposalCard(lastAction.proposal).applicable.length ? 'Not allowed'
    : ({ waiting: 'Waiting for Apply', applying: 'Applying', applied: 'Applied', discarded: 'Discarded', refused: 'Not applied', undoing: 'Undoing', undone: 'Undone' } as const)[lastAction.state];
  const { status, running, noAnswer } = agentTurnState({ streaming: isStreaming, pending, stopped, error: error ?? null, asked: !!latest, answered: hasAnswer, restored, actionStatus });
  const lastStep = [...steps].reverse().find(step => step.status === 'running');
  const progressLabel = lastStep ? stepLabel(lastStep.name) : streamingText ? 'Writing the result' : activeToolCalls.length ? 'Reading the results' : 'Starting the run';

  return <Stack gap="none" className="min-h-0 flex-1 h-full" data-testid="initiative-agent-panel">
    <Stack gap="xs" className="border-b border-border px-4 py-3 shrink-0 bg-surface-secondary/40">
      <Inline align="center" justify="between" gap="sm">
        <T size="sm" weight="semibold">{assistantTitle}</T>
        {(!!messages.length || !!actionTurns.length) && !running && <Button size="sm" variant="ghost" className="ml-auto" onClick={startNew}>New conversation</Button>}
        <StatusPill label={status} tone={running ? 'info' : actionStatus ? actionStatus === 'Applied' ? 'success' : actionStatus === 'Not allowed' ? 'warning' : 'info' : error ? 'danger' : stopped ? 'warning' : latest && hasAnswer ? 'success' : 'neutral'} />
      </Inline>
      {latest?.contextLabel && <T size="xs" tone="secondary" className="truncate" title={latest.contextLabel}>{latest.contextLabel}</T>}
      {running && <Inline align="center" justify="between" gap="sm" role="status" aria-live="polite">
        <Inline gap="xs" align="center"><StatusDot color="var(--color-primary)" pulse size="xs" /><T size="xs">{progressLabel}</T><T size="xs" tone="secondary">{elapsed}s</T></Inline>
        <Button size="sm" variant="ghost" disabled={stopped} onClick={() => { setStopped(true); abort.current?.abort(); }}>Stop</Button>
      </Inline>}
      {!!progress.length && <Stack as="ol" gap="xs" className="mt-1" aria-label="Agent progress">
        {progress.map((step, index) => <Inline as="li" key={`${step.name}:${index}`} gap="sm" align="center" wrap={false}>
          <T size="xs" aria-hidden className={step.done ? 'text-success' : isStreaming && !stopped ? 'text-primary animate-pulse' : 'text-text-tertiary'}>{step.done ? '✓' : '•'}</T>
          <T size="xs" tone="secondary" className="flex-1">{step.name}</T>
          <T size="xs" tone="secondary">{step.done ? 'Done' : isStreaming && !stopped ? 'In progress' : stopped ? 'Stopped' : 'Incomplete'}</T>
        </Inline>)}
      </Stack>}
    </Stack>
    <Stack ref={transcriptRef} gap="md" className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      onScroll={() => { const element = transcriptRef.current; if (element) followOutput.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60; }}>
      {restoreError && <InlineAlert tone="warning">{restoreError}</InlineAlert>}
      {!latest && !messages.length && !actionTurns.length && !restoring && <Stack gap="xs">
        <T size="sm" weight="semibold">{emptyTitle}</T>
        <T size="sm" tone="secondary" wrap>Use Agent in the composer below. Progress, results, and sources appear here while you keep working.</T>
      </Stack>}
      {(() => { const seen = new Map<string, number>(); return displayMessages.map(message => {
        const nth = message.role === 'user' ? seen.get(message.content) ?? 0 : 0;
        if (message.role === 'user') seen.set(message.content, nth + 1);
        const request = message.role === 'user' ? requests.current.get(message.content)?.[nth] : undefined;
        if (message.role === 'user') return <Stack key={message.id} gap="xs" className="border-t border-border pt-3 first:border-t-0 first:pt-0">
          <T size="sm" weight="semibold" wrap>{request?.question ?? message.content}</T>
          {request?.contextLabel && <Chip size="sm" className="max-w-full truncate self-start" title={request.contextLabel}>{request.contextLabel}</Chip>}
        </Stack>;
        const answer = deriveSources({ content: message.content, toolCalls: message.toolCalls });
        const evidence = readSearchEvidence(message.toolCalls);
        const presentation = presentationReadReceipt(message.toolCalls);
        return <Stack key={message.id} gap="sm">
          <Markdown>{linkSearchCitations(answer.cleaned.replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, ''), evidence)}</Markdown>
          {presentation && <T size="xs" tone="secondary" wrap data-testid="presentation-read-receipt">
            {presentation.provenance === 'visible-draft' ? 'Visible draft read' : 'Saved presentation content read'}: {presentation.title}
            {presentation.scope !== 'deck' ? ` › ${presentation.slideTitles.join(', ')}` : ' · whole presentation'} · {presentation.revisionId}
          </T>}
          {!!evidence.length && <Inline gap="xs" wrap aria-label="Referenced records">
            {evidence.map(record => <Button key={`${record.type}:${record.id}`} size="sm" variant="secondary" className="max-w-full"
              onClick={() => record.type === 'work' && initiativeId && record.href.split('?')[0] === `/iq/projects/${projectId}` ? onOpenWorkItem(record.id) : navigate(record.href)}>
              <T className="block min-w-0 truncate">{record.title}</T>
            </Button>)}
          </Inline>}
          <SourceChips sources={answer.sources} provenance={answer.provenance} />
          {runIdByMessage[message.id] && <AnswerCharge runId={runIdByMessage[message.id]} />}
        </Stack>;
      }); })()}
      {adviseNote && <T size="xs" tone="secondary" wrap data-testid="agent-advise-only">{adviseNote}</T>}
      {actionTurns.map(turn => <ActionTurnView key={turn.id} turn={turn} onApply={() => { void applyTurn(turn); }}
        onUndo={() => { void undoTurn(turn); }}
        onAskAgain={pending || isStreaming ? undefined : () => { submit({ prompt: turn.question, question: turn.question, contextLabel: turn.contextLabel, records: [] }); }}
        onDiscard={() => {
          updateTurn(turn.id, { state: 'discarded', at: new Date().toISOString() });
          if (turn.proposalId && turn.sessionId) void discardRecordProposal(turn.projectId ?? projectId, turn.proposalId, turn.sessionId).catch(() => undefined);
        }}
        onReason={(n, reason) => setActionTurns(turns => turns.map(t => (t.id === turn.id ? { ...t, reasons: { ...t.reasons, [n]: reason } } : t)))} />)}
      {isStreaming && <MessageBubble role="assistant" agentName={assistantTitle} streaming
        content={extractSources(streamingText).cleaned.replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, '')}
        toolCalls={activeToolCalls.map(tool => ({ id: tool.id, name: tool.name === 'presentation_context' ? 'Read selected presentation content' : tool.name === 'search_context' ? 'Read attached context' : tool.name === 'local_answer' ? 'Read program data' : friendlyToolName(tool.name), done: tool.done }))}
        renderMarkdown={content => <Markdown>{content}</Markdown>} />}
      {error && <InlineAlert tone="error">
        <Stack gap="sm"><T size="sm" weight="semibold">Agent task failed</T><T size="sm" wrap>{error}</T><Button size="sm" variant="secondary" disabled={isStreaming} onClick={() => { if (latest) submit(latest); }}>Retry this task</Button></Stack>
      </InlineAlert>}
      {stopped && !isStreaming && <InlineAlert tone="info">Run stopped. The output above may be incomplete.</InlineAlert>}
      {latest && noAnswer && <InlineAlert tone="warning">
        <Stack gap="sm" data-testid="agent-no-answer"><T size="sm" wrap>{noAnswer}</T><Button size="sm" variant="secondary" onClick={() => submit(latest)}>Retry this task</Button></Stack>
      </InlineAlert>}
      {(latest || restored) && !running && <T size="xs" tone="secondary" wrap>Ask a follow-up using Agent in the composer below.</T>}
    </Stack>
  </Stack>;
}

const whenWords = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `on ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} at ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
};

/** One request to act: the question, then the proposal card with Apply and Discard, or what Apply did (CO-2). */
function ActionTurnView({ turn, onApply, onDiscard, onReason, onUndo, onAskAgain }: { turn: ActionTurn; onApply: () => void; onDiscard: () => void; onReason: (n: number, reason: string) => void; onUndo: () => void; onAskAgain?: () => void }) {
  const card = proposalCard(turn.proposal, turn.reasons);
  const done = turn.applied ? appliedSummary(turn.applied) : null;
  const summary = [card.applicable.length ? turn.proposal.reply : `${ASSISTANT_NAME} proposed only changes you are not allowed to make.`, ...card.leftOut].filter(Boolean).join(' ');
  return <Stack gap="sm" className="border-t border-border pt-3 first:border-t-0 first:pt-0" data-testid="agent-action-turn">
    <T size="sm" weight="semibold" wrap>{turn.question}</T>
    {turn.contextLabel && <Chip size="sm" className="max-w-full truncate self-start" title={turn.contextLabel}>{turn.contextLabel}</Chip>}
    {/* A cancel, a close or a reopen needs a reason: the card asks for it on that operation and holds Apply until it is given (U-4). */}
    {(turn.state === 'waiting' || turn.state === 'applying') && <AgentProposalCard state={turn.state}
      title={card.nothingToApply ? 'Nothing to apply' : card.applicable.length === 1 ? 'Apply this change?' : `Apply these ${card.applicable.length} changes?`}
      {...(summary ? { summary } : {})} operations={card.operations}
      reasons={turn.reasons ?? {}}
      onReasonChange={(id, reason) => onReason(Number(id), reason)}
      onApply={onApply} onDiscard={onDiscard} hint="Each change runs as you, with your own permissions."
      data-testid="agent-action-proposal" />}
    {done && turn.state !== 'refused' && <InlineAlert tone={done.tone} data-testid="agent-action-applied">
      <Stack gap="xs">{done.lines.map(line => <T key={line} size="sm" wrap>{line}</T>)}</Stack>
    </InlineAlert>}
    {/* All or nothing: nothing was written; say what stopped it, and offer a fresh proposal, never a second Apply. */}
    {turn.state === 'refused' && turn.applied && <InlineAlert tone="warning" data-testid="agent-action-refused">
      <Stack gap="xs">
        <T size="sm" weight="semibold">{turn.applied.some(r => r.stale) ? 'This proposal is out of date; nothing was changed.' : 'Nothing was changed.'}</T>
        {turn.applied.map(r => <T key={r.n} size="sm" wrap>{r.line}: {r.said}</T>)}
        {onAskAgain && <Button size="sm" variant="secondary" className="self-start" onClick={onAskAgain}>Ask again</Button>}
      </Stack>
    </InlineAlert>}
    {(turn.state === 'applied' || turn.state === 'undoing') && canUndo(turn.applied) && <Button size="sm" variant="secondary" className="self-start"
      disabled={turn.state === 'undoing'} onClick={onUndo} data-testid="agent-action-undo">{turn.state === 'undoing' ? 'Undoing' : 'Undo'}</Button>}
    {turn.state === 'undone' && <T size="sm" tone="secondary" data-testid="agent-action-undone">Undone; the records read as they did before.</T>}
    {turn.state === 'discarded' && <T size="sm" tone="secondary" data-testid="agent-action-discarded">Discarded{turn.by ? ` by ${turn.by}` : ''}{turn.at ? ` ${whenWords(turn.at)}` : ''}; nothing was changed.</T>}
    {turn.state === 'applied' && (turn.by || turn.at) && <T size="xs" tone="secondary" data-testid="agent-action-applied-by">Applied{turn.by ? ` by ${turn.by}` : ''}{turn.at ? ` ${whenWords(turn.at)}` : ''}.</T>}
    {turn.error && <InlineAlert tone="error">{turn.error}</InlineAlert>}
    {turn.proposal.chargeRunId && <AnswerCharge runId={turn.proposal.chargeRunId} />}
  </Stack>;
}
