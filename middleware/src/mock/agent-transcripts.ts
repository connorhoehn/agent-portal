// Agent transcripts, mock side (CO-4, AG-4): the offline stand-in for AgentCore
// Memory, behind the same provider seam (providers/memory.ts). One row per
// turn, keyed by the asker (`memoryActor`) and the session; a row also names the
// page's subject the turn was asked about (`initiative:p-auth-migration`) and
// the run it answered in, so a reloaded pane finds its last session and each
// answer can show its booked charge. Registered, so POST /api/__mock/reset
// empties it. Every read is filtered by actor: only the asker reads a turn.

import { clock } from './core/clock.js';
import { defineFixture } from './core/fixture.js';
import type { StoredToolCall } from '../lib/turn-tool-calls.js';

export interface MockTranscriptTurn {
  eventId: string;
  actorId: string;
  sessionId: string;
  subject: string | null;
  runId: string | null;
  timestamp: string;
  userText: string;
  assistantText: string;
  toolCalls?: StoredToolCall[];
  /** A record-action proposal or its outcome (CO-2): kept with the transcript, never shown as a chat message. */
  proposal?: Record<string, unknown>;
}

export const agentTranscriptsFixture = defineFixture<MockTranscriptTurn>({
  key: 'agent.transcripts',
  scenarios: { default: () => [] },
});

let seq = 0;

export function appendMockTurn(turn: Omit<MockTranscriptTurn, 'eventId' | 'timestamp'>): MockTranscriptTurn {
  const row: MockTranscriptTurn = { ...turn, eventId: `mock-turn-${clock.now().getTime().toString(36)}-${(seq++).toString(36)}`, timestamp: clock.nowIso() };
  agentTranscriptsFixture.rows().push(row);
  return row;
}

/** One session's turns for its asker, oldest first. Another person's session id reads nothing. */
export function mockTurns(sessionId: string, actorId: string): MockTranscriptTurn[] {
  return agentTranscriptsFixture.rows().filter(t => t.sessionId === sessionId && t.actorId === actorId);
}

/** The asker's sessions, newest activity first, optionally only those about one subject. */
export function mockSessions(actorId: string, subject?: string | null): Array<{ sessionId: string; createdAt: string; lastAt: string; subject: string | null }> {
  const bySession = new Map<string, { sessionId: string; createdAt: string; lastAt: string; subject: string | null }>();
  for (const t of agentTranscriptsFixture.rows()) {
    if (t.actorId !== actorId) continue;
    const seen = bySession.get(t.sessionId);
    if (!seen) bySession.set(t.sessionId, { sessionId: t.sessionId, createdAt: t.timestamp, lastAt: t.timestamp, subject: t.subject });
    else { seen.lastAt = t.timestamp; seen.subject ??= t.subject; }
  }
  return [...bySession.values()]
    .filter(s => !subject || s.subject === subject)
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}
