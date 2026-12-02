// AgentCore Memory provider — persists conversation events to the deployed
// orgiq_memory resource so sessions survive page reloads / restarts.
//
// Model:
//   - actorId  = the signed-in user within their tenant (`memoryActor`); never
//     taken from a request body or query string
//   - sessionId = a UUID generated client-side, carried through invokes
//   - event     = one user message + one assistant message, written per turn
//
// AgentCore Memory also exposes "long-term memory" extracted from events via
// memory strategies, but we don't query that here — pure event store today.

import {
  BedrockAgentCoreClient,
  CreateEventCommand,
  ListEventsCommand,
  ListSessionsCommand,
  type ListEventsCommandOutput,
  type ListSessionsCommandOutput,
} from '@aws-sdk/client-bedrock-agentcore';
import { config } from '../config.js';
import {
  decodeToolCalls,
  encodeToolCalls,
  isToolCallsPayload,
  type StoredToolCall,
} from '../lib/turn-tool-calls.js';
import { parseTranscriptSubject } from '../lib/transcript-subject.js';
import { appendMockTurn, mockSessions, mockTurns } from '../mock/agent-transcripts.js';

export type { StoredToolCall };

export interface MemoryEvent {
  eventId: string;
  sessionId: string;
  timestamp: string;
  role: 'USER' | 'ASSISTANT' | 'OTHER';
  text: string;
  /**
   * Tool calls the assistant made on this turn — the provenance the portal
   * derives source chips and the tool summary from. Present on ASSISTANT
   * events written after tool-call persistence landed; absent on older ones,
   * which restore exactly as they did before (text, no chips).
   */
  toolCalls?: StoredToolCall[];
  /** The run the answer came from (X-AGUI-Run-Id), so a reloaded answer can show its booked charge (CO-4). */
  runId?: string;
  /** The page subject the turn was asked about (CO-4). */
  subject?: string;
}

export interface MemorySession {
  sessionId: string;
  actorId: string;
  createdAt: string;
  /** What the conversation is about (`initiative:<id>`), when the asking page named it (CO-4). */
  subject?: string;
}


/**
 * Offline (MOCK_AGENTCORE with no MEMORY_ID) transcripts live in the mock's
 * in-memory store (mock/agent-transcripts.ts) instead of being dropped, so an
 * answer survives a reload on dev:mock (CO-4, AG-4). Same actor scoping.
 */
function mockStore(): boolean {
  return !config.agentcore.memoryId && config.mock?.agentcore === true;
}

const _client = (): BedrockAgentCoreClient =>
  new BedrockAgentCoreClient({ region: config.region });


/**
 * Whether AgentCore Memory is configured at all.
 *
 * Exported so `routes/sessions.ts` can say WHY its list is empty without
 * importing `config.ts` — that module reaches `import.meta`, which is a hard
 * TS1343 parse error under this repo's ts-jest CJS transform, and importing it
 * into a route takes that route's whole test suite down with it (it did).
 * Every consumer already mocks this provider, so the fact travels with the
 * thing that owns it.
 */
export function memoryConfigured(): boolean {
  return Boolean(config.agentcore.memoryId) || mockStore();
}

/**
 * The actor's sessions, newest first. With `subject`, only those filed under it:
 * the mock filters its own rows; AgentCore reads the subject off the first event's
 * metadata of the ten newest sessions (a bounded scan, never every session).
 */
export async function listSessions(actorId: string, opts?: { subject?: string | null }): Promise<MemorySession[]> {
  if (mockStore()) {
    return mockSessions(actorId, opts?.subject).map(s => ({ sessionId: s.sessionId, actorId, createdAt: s.createdAt, ...(s.subject ? { subject: s.subject } : {}) }));
  }
  const all = await listMemorySessions(actorId);
  if (!opts?.subject) return all;
  const out: MemorySession[] = [];
  for (const s of all.slice(0, 10)) {
    const events = await listEvents(s.sessionId, actorId);
    const subject = events.find(e => e.subject)?.subject;
    if (subject === opts.subject) out.push({ ...s, subject });
  }
  return out;
}

async function listMemorySessions(actorId: string): Promise<MemorySession[]> {
  const memoryId = config.agentcore.memoryId;
  if (!memoryId) return [];
  try {
    const out: MemorySession[] = [];
    let nextToken: string | undefined = undefined;
    do {
      const resp: ListSessionsCommandOutput = await _client().send(
        new ListSessionsCommand({
          memoryId,
          actorId,
          maxResults: 50,
          nextToken,
        }),
      );
      for (const s of resp.sessionSummaries ?? []) {
        if (!s.sessionId) continue;
        out.push({
          sessionId: s.sessionId,
          actorId: s.actorId ?? actorId,
          createdAt: (s.createdAt instanceof Date ? s.createdAt : new Date()).toISOString(),
        });
      }
      nextToken = resp.nextToken;
    } while (nextToken);
    // Newest first.
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    console.warn('[memory] listSessions failed:', (err as Error).message);
    return [];
  }
}

export async function listEvents(sessionId: string, actorId: string): Promise<MemoryEvent[]> {
  if (mockStore()) {
    return mockTurns(sessionId, actorId).filter(t => !t.proposal).flatMap(t => {
      const base = { eventId: t.eventId, sessionId, timestamp: t.timestamp, ...(t.subject ? { subject: t.subject } : {}) };
      return [
        { ...base, role: 'USER' as const, text: t.userText },
        { ...base, role: 'ASSISTANT' as const, text: t.assistantText, ...(t.toolCalls?.length ? { toolCalls: t.toolCalls } : {}), ...(t.runId ? { runId: t.runId } : {}) },
      ];
    });
  }
  const memoryId = config.agentcore.memoryId;
  if (!memoryId) return [];
  try {
    const out: MemoryEvent[] = [];
    let nextToken: string | undefined = undefined;
    do {
      const resp: ListEventsCommandOutput = await _client().send(
        new ListEventsCommand({
          memoryId,
          sessionId,
          actorId,
          includePayloads: true,
          maxResults: 100,
          nextToken,
        }),
      );
      for (const ev of resp.events ?? []) {
        if (!ev.eventId) continue;
        const ts = (ev.eventTimestamp instanceof Date ? ev.eventTimestamp : new Date()).toISOString();
        // One event holds the whole turn: the user message, the assistant
        // message, and (since tool-call persistence) a TOOL-role payload item
        // carrying the turn's provenance envelope. Collect the envelope first,
        // then attach it to this event's ASSISTANT message so the restored
        // shape matches what the live stream produces.
        const turn: MemoryEvent[] = [];
        let turnToolCalls: StoredToolCall[] | null = null;
        for (const p of ev.payload ?? []) {
          const conv = (p as any).conversational;
          if (!conv) continue;
          const role = String(conv.role ?? 'OTHER').toUpperCase() as MemoryEvent['role'];
          const text =
            conv.content?.text ??
            (typeof conv.content === 'string' ? conv.content : JSON.stringify(conv.content ?? '')) ??
            '';
          if (isToolCallsPayload(text)) {
            turnToolCalls = decodeToolCalls(text) ?? turnToolCalls;
            continue; // bookkeeping, not a message — never rendered as one
          }
          turn.push({
            eventId: ev.eventId,
            sessionId,
            timestamp: ts,
            role: role === 'USER' || role === 'ASSISTANT' ? role : 'OTHER',
            text,
          });
        }
        if (turnToolCalls) {
          for (const m of turn) {
            if (m.role === 'ASSISTANT') m.toolCalls = turnToolCalls;
          }
        }
        // The run id and subject ride on the event's metadata (CO-4).
        const meta = (ev as { metadata?: Record<string, { stringValue?: string }> }).metadata;
        // A record-action proposal or its outcome is kept with the transcript but is not a message (CO-2).
        if (meta?.['kind']?.stringValue === PROPOSAL_KIND) continue;
        const runId = meta?.['runId']?.stringValue;
        const subject = parseTranscriptSubject(meta?.['subject']?.stringValue);
        for (const m of turn) {
          if (subject) m.subject = subject;
          if (runId && m.role === 'ASSISTANT') m.runId = runId;
        }
        out.push(...turn);
      }
      nextToken = resp.nextToken;
    } while (nextToken);
    // Chronological order so the UI replays the conversation naturally.
    return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  } catch (err) {
    console.warn('[memory] listEvents failed:', (err as Error).message);
    return [];
  }
}

export async function recordTurn(opts: {
  sessionId: string;
  actorId: string;
  userMessage: string;
  assistantMessage: string;
  /**
   * The turn's tool calls, as observed on the AG-UI stream. Persisted as a
   * third TOOL-role payload item (capped — see lib/turn-tool-calls) so a
   * restored conversation carries the same provenance the live one showed.
   */
  toolCalls?: StoredToolCall[];
  /** The page subject the question was asked about (CO-4). */
  subject?: string | null;
  /** The run the answer came from, for its charge line (CO-4). */
  runId?: string | null;
}): Promise<void> {
  if (!opts.userMessage.trim() || !opts.assistantMessage.trim()) return;
  if (mockStore()) {
    appendMockTurn({
      actorId: opts.actorId, sessionId: opts.sessionId, subject: parseTranscriptSubject(opts.subject), runId: opts.runId ?? null,
      userText: opts.userMessage, assistantText: opts.assistantMessage, ...(opts.toolCalls?.length ? { toolCalls: opts.toolCalls } : {}),
    });
    return;
  }
  const memoryId = config.agentcore.memoryId;
  if (!memoryId) return;
  const subject = parseTranscriptSubject(opts.subject);
  const metadata = {
    ...(subject ? { subject: { stringValue: subject } } : {}),
    ...(opts.runId ? { runId: { stringValue: opts.runId } } : {}),
  };
  const toolEnvelope = encodeToolCalls(opts.toolCalls);

  const conversation = [
    { conversational: { role: 'USER', content: { text: opts.userMessage } } as any },
    { conversational: { role: 'ASSISTANT', content: { text: opts.assistantMessage } } as any },
  ];
  const write = (payload: typeof conversation): Promise<unknown> =>
    _client().send(
      new CreateEventCommand({
        memoryId,
        actorId: opts.actorId,
        sessionId: opts.sessionId,
        eventTimestamp: new Date(),
        payload,
        ...(Object.keys(metadata).length ? { metadata } : {}),
      }),
    );

  try {
    await write(
      toolEnvelope
        ? [...conversation, { conversational: { role: 'TOOL', content: { text: toolEnvelope } } as any }]
        : conversation,
    );
  } catch (err) {
    // Provenance is an enrichment; the transcript is the thing. If the service
    // rejects the extra TOOL payload item (an oversized envelope, a memory
    // resource that will not take the role), retry with the conversation
    // alone rather than letting a chip cost the user their turn.
    if (toolEnvelope) {
      console.warn('[memory] recordTurn with tool calls failed, retrying without:', (err as Error).message);
      try {
        await write(conversation);
        return;
      } catch (retryErr) {
        console.warn('[memory] recordTurn retry failed:', (retryErr as Error).message);
        return;
      }
    }
    // Don't fail the invocation if memory write fails — log and continue.
    console.warn('[memory] recordTurn failed:', (err as Error).message);
  }
}

// ── Record-action proposals (CO-2) ──────────────────────────────────────────
// A proposal card and its outcome are kept with the conversation's transcript,
// as events of the same session, so a reload brings them back. Only the asker
// (the actor) reads them. Mock: rows of the mock transcript store carrying
// `proposal`. Real: an event whose metadata says `kind: record-proposal`, the
// question and reply as its conversation and the proposal as a TOOL-role JSON
// payload item (metadata values are short). listEvents skips these events.

const PROPOSAL_KIND = 'record-proposal';
const PROPOSAL_PREFIX = 'record-proposal:';

export interface ProposalEvent { timestamp: string; data: Record<string, unknown> }

export async function recordProposalEvent(opts: {
  sessionId: string; actorId: string; subject?: string | null; userText: string; assistantText: string; data: Record<string, unknown>;
}): Promise<void> {
  const subject = parseTranscriptSubject(opts.subject);
  if (mockStore()) {
    appendMockTurn({ actorId: opts.actorId, sessionId: opts.sessionId, subject, runId: null, userText: opts.userText, assistantText: opts.assistantText, proposal: opts.data });
    return;
  }
  const memoryId = config.agentcore.memoryId;
  if (!memoryId) return;
  try {
    await _client().send(new CreateEventCommand({
      memoryId, actorId: opts.actorId, sessionId: opts.sessionId, eventTimestamp: new Date(),
      payload: [
        { conversational: { role: 'USER', content: { text: opts.userText || '(record action)' } } as any },
        { conversational: { role: 'ASSISTANT', content: { text: opts.assistantText || '(record action)' } } as any },
        { conversational: { role: 'TOOL', content: { text: PROPOSAL_PREFIX + JSON.stringify(opts.data) } } as any },
      ],
      metadata: { kind: { stringValue: PROPOSAL_KIND }, ...(subject ? { subject: { stringValue: subject } } : {}) },
    }));
  } catch (err) {
    console.warn('[memory] recordProposalEvent failed:', (err as Error).message);
  }
}

/** The asker's proposal events in one session, oldest first. */
export async function listProposalEvents(sessionId: string, actorId: string): Promise<ProposalEvent[]> {
  if (mockStore()) return mockTurns(sessionId, actorId).flatMap(t => (t.proposal ? [{ timestamp: t.timestamp, data: t.proposal }] : []));
  const memoryId = config.agentcore.memoryId;
  if (!memoryId) return [];
  const out: ProposalEvent[] = [];
  try {
    let nextToken: string | undefined = undefined;
    do {
      const resp: ListEventsCommandOutput = await _client().send(new ListEventsCommand({ memoryId, sessionId, actorId, includePayloads: true, maxResults: 100, nextToken }));
      for (const ev of resp.events ?? []) {
        const meta = (ev as { metadata?: Record<string, { stringValue?: string }> }).metadata;
        if (meta?.['kind']?.stringValue !== PROPOSAL_KIND) continue;
        for (const p of ev.payload ?? []) {
          const text = (p as any).conversational?.content?.text;
          if (typeof text !== 'string' || !text.startsWith(PROPOSAL_PREFIX)) continue;
          try {
            out.push({ timestamp: (ev.eventTimestamp instanceof Date ? ev.eventTimestamp : new Date()).toISOString(), data: JSON.parse(text.slice(PROPOSAL_PREFIX.length)) });
          } catch { /* a damaged item is skipped */ }
        }
      }
      nextToken = resp.nextToken;
    } while (nextToken);
  } catch (err) {
    console.warn('[memory] listProposalEvents failed:', (err as Error).message);
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
