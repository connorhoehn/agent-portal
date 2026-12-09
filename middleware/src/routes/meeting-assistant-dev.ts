// Dev-only transcript-line injector for the meeting assistant's mock world:
//
//   POST /api/dev/calls/:callId/transcript-lines
//   body: { userId, text, at?, captionId?, startMs?, endMs?, speakers?, participantId?, speakerName? } or an array of those
//   A line may carry `decide: { tool, args? } | { say }`: the mock's scripted Decide (turn/scripted-decide.ts) then answers that
//   sentence so, whenever the turn owner hears it, instead of from its rule table. Ignored by MEETING_ASSISTANT_LIVE=1 runs.
//
//   POST /api/dev/calls/:callId/assistant-messages
//   body: { kind: 'notice', text }
//      or { kind: 'reply', text, askedBy, askedByName }
//      or { kind: 'action', actionId, askedBy, askedByName, summary, detail?, tool: { name, argsDigest } }
//      or { kind: 'action-status', actionId, to: 'done' | 'failed' | 'expired', resultText? }
//      or { kind: 'private', userId, text }
//   Calls the posting functions of lib/meeting-assistant/chat.ts, so tests and walks see exactly what the real
//   brain's output will look like. Answers 409 when the assistant is not in the call (nothing is posted then).
//
//   POST /api/dev/calls/:callId/assistant-proposals
//   body: { statement, outcome: { kind: 'decision', initiativeId? } | { kind: 'tool', name, args }, executor, named?, evidence?, id? }
//   Creates a proposal (source `dev`) exactly as the watcher will, through the same checks: nobody is consented, the outcome is frozen
//   and digested. 201 with the proposal, 200 when that id exists, 409 when the assistant was never in the call.
//
//   POST /api/dev/calls/:callId/assistant-say
//   body: { text, by }
//   Asks Milo to say approved words aloud through the call's live session (orchestrator.ts `sayHeldText`): held whole, checked against
//   the session's transcript, then relayed or withheld. Answers when that is decided: { outcome: 'spoken' | 'posted' | 'no-call' }.
//
//   GET /api/dev/calls/:callId/assistant-audio
//   The live sink token and channel for the tap simulator, and the audio counters. See the route below.
//
// It exists only when the mock providers are on AND NODE_ENV is not production AND the assistant flag is on
// (lib/meeting-assistant/transcript-source.ts mockTranscriptEnabled); otherwise it answers 404, not 403, like
// the mock control plane (routes/mock-control.ts). Mounted at the root with no session, like that plane, and under
// the same optional shared secret. Lines are handed to whoever is listening to the call through the mock source;
// an assistant that was never invited receives nothing.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { MOCK_CONTROL_SERVICE_AUTH, requireServiceAuth } from '../lib/service-auth.js';
import { moveAction, postAction, postNotice, postPrivately, postReply } from '../lib/meeting-assistant/chat.js';
import { assistantRuntime } from '../lib/meeting-assistant/orchestrator.js';
import { createProposal, ProposalInputError } from '../lib/meeting-assistant/proposals.js';
import { assistantStore } from '../lib/meeting-assistant/store-select.js';
import { scheduleStore } from '../lib/meeting-assistant/schedule.js';
import { initiativeOfLobby } from '../lib/meeting-assistant/store.js';
import { assistantAudio } from '../lib/meeting-assistant/audio-select.js';
import { tapArmer } from '../lib/meeting-assistant/media.js';
import { scriptDecision, type ScriptStep } from '../lib/meeting-assistant/turn/scripted-decide.js';
import { meetingAssistantEnabled, MockTranscriptSource, mockTranscriptEnabled, transcriptSource, type RawLine } from '../lib/meeting-assistant/index.js';

export const meetingAssistantDevRouter = Router();

function gate(_req: Request, res: Response, next: NextFunction): void {
  if (!mockTranscriptEnabled() || !meetingAssistantEnabled()) { res.status(404).json({ error: 'Not found' }); return; }
  next();
}

const MAX_BATCH = 200;
const num = (v: unknown, name: string): number | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ValidationError(`${name} must be a non-negative number`);
  return v;
};
const optStr = (v: unknown, name: string, max: number): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new ValidationError(`${name} must be a string of at most ${max} characters`);
  return v;
};

/** A line's scripted decision, if it carries one. */
function parseDecide(v: unknown): ScriptStep | null {
  if (v === undefined) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ValidationError('decide must be an object');
  const d = v as Record<string, unknown>;
  if (typeof d['say'] === 'string' && d['say'].trim() && d['say'].length <= 400) return { say: d['say'].trim() };
  const args = d['args'] ?? {};
  if (typeof d['tool'] !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(d['tool']) || !args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 4096) {
    throw new ValidationError('decide is { tool, args? } or { say }');
  }
  return { call: { name: d['tool'], args: args as Record<string, unknown> } };
}

function parseLine(raw: unknown): RawLine {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('each line must be an object');
  const b = raw as Record<string, unknown>;
  if (typeof b['userId'] !== 'string' || !b['userId'] || b['userId'].length > 128) throw new ValidationError('userId is required');
  if (typeof b['text'] !== 'string') throw new ValidationError('text is required');
  if (b['speakers'] !== undefined && (!Array.isArray(b['speakers']) || b['speakers'].length > 16 || b['speakers'].some((x) => typeof x !== 'string' || !x || x.length > 128))) {
    throw new ValidationError('speakers must be a list of user ids');
  }
  const out: RawLine = { userId: b['userId'], text: b['text'] };
  const at = num(b['at'], 'at'); if (at !== undefined) out.at = at;
  const startMs = num(b['startMs'], 'startMs'); if (startMs !== undefined) out.startMs = startMs;
  const endMs = num(b['endMs'], 'endMs'); if (endMs !== undefined) out.endMs = endMs;
  const captionId = optStr(b['captionId'], 'captionId', 128); if (captionId !== undefined) out.captionId = captionId;
  const participantId = optStr(b['participantId'], 'participantId', 128); if (participantId !== undefined) out.participantId = participantId;
  const speakerName = optStr(b['speakerName'], 'speakerName', 128); if (speakerName !== undefined) out.speakerName = speakerName;
  if (b['speakers'] !== undefined) out.speakers = b['speakers'] as string[];
  return out;
}

meetingAssistantDevRouter.post('/api/dev/calls/:callId/transcript-lines', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const body: unknown = req.body;
    const items = Array.isArray(body) ? body : [body];
    if (!items.length || items.length > MAX_BATCH) throw new ValidationError(`send between 1 and ${MAX_BATCH} lines`);
    const lines = items.map(parseLine);
    const decides = items.map((x) => parseDecide((x as Record<string, unknown>)['decide']));
    lines.forEach((l, i) => { const d = decides[i]; if (d) scriptDecision(l.text, d); });
    let listeners = 0;
    const target = transcriptSource();
    if (!(target instanceof MockTranscriptSource)) { res.status(404).json({ error: 'Not found' }); return; }
    for (const line of lines) listeners = await target.inject(callId, line);
    res.status(202).json({ accepted: lines.length, listeners });
  }));

const need = (v: unknown, name: string, max = 2000): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new ValidationError(`${name} is required (at most ${max} characters)`);
  return v;
};

meetingAssistantDevRouter.post('/api/dev/calls/:callId/assistant-messages', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const notPresent = () => res.status(409).json({ error: 'The assistant is not in this call' });
    switch (b['kind']) {
      case 'notice': {
        const m = await postNotice(callId, need(b['text'], 'text'));
        if (!m) { notPresent(); return; }
        res.status(201).json({ messageId: m.id }); return;
      }
      case 'reply': {
        const m = await postReply(callId, { text: need(b['text'], 'text'), askedBy: need(b['askedBy'], 'askedBy', 128), askedByName: need(b['askedByName'], 'askedByName', 128) });
        if (!m) { notPresent(); return; }
        res.status(201).json({ messageId: m.id }); return;
      }
      case 'action': {
        const tool = (b['tool'] ?? {}) as Record<string, unknown>;
        const detail = b['detail'];
        if (detail !== undefined && (!Array.isArray(detail) || detail.length > 20 || detail.some((x) => typeof x !== 'string' || x.length > 500))) throw new ValidationError('detail must be a list of short strings');
        const out = await postAction(callId, {
          actionId: need(b['actionId'], 'actionId', 128), askedBy: need(b['askedBy'], 'askedBy', 128), askedByName: need(b['askedByName'], 'askedByName', 128),
          summary: need(b['summary'], 'summary', 500), ...(detail ? { detail: detail as string[] } : {}),
          tool: { name: need(tool['name'], 'tool.name', 128), argsDigest: typeof tool['argsDigest'] === 'string' ? tool['argsDigest'].slice(0, 128) : '' },
        });
        if (!out) { notPresent(); return; }
        res.status(out.created ? 201 : 200).json({ messageId: out.message.id, created: out.created }); return;
      }
      case 'action-status': {
        const to = b['to'];
        if (to !== 'done' && to !== 'failed' && to !== 'expired') throw new ValidationError("to must be 'done', 'failed' or 'expired'");
        const moved = await moveAction(callId, need(b['actionId'], 'actionId', 128), {
          from: ['waiting', 'confirmed'], to, by: 'dev', ...(typeof b['resultText'] === 'string' ? { resultText: b['resultText'].slice(0, 1000) } : {}),
        });
        if (!moved) { res.status(409).json({ error: 'No such action, or it is already finished' }); return; }
        res.json({ actionId: moved.actionId, status: moved.status }); return;
      }
      case 'private': {
        const sent = await postPrivately(callId, need(b['userId'], 'userId', 128), { text: need(b['text'], 'text') });
        res.status(sent ? 202 : 409).json({ delivered: sent }); return;
      }
      default: throw new ValidationError('kind must be notice, reply, action, action-status or private');
    }
  }));

/**
 * GET /api/dev/calls/:callId/assistant-audio: for the tap simulator (scripts/meeting-assistant/tap-sim.mjs) and the end-to-end script, the
 * mock world's stand-in for the media server being told where to post. Gives the live sink token and channel (so the simulator can play
 * the taps' part) and what the audio side did with the chunks. The token is shown nowhere outside the mock world: this route does not
 * exist elsewhere, and the plain token is not kept anywhere but the tap armer's mock-world memory.
 */
meetingAssistantDevRouter.get('/api/dev/calls/:callId/assistant-audio', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const audio = assistantAudio().describe(callId);
    res.json({ callId, ...audio, token: tapArmer().localToken(callId) });
  }));

meetingAssistantDevRouter.post('/api/dev/calls/:callId/assistant-proposals', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const record = await assistantStore().get(callId);
    if (!record) { res.status(409).json({ error: 'The assistant is not in this call' }); return; }
    const outcome = (b['outcome'] ?? {}) as Record<string, unknown>;
    try {
      const out = await createProposal(assistantStore(), {
        callId, tenant: record.tenant, source: 'dev', at: Date.now(),
        statement: b['statement'] as string, executor: b['executor'] as string,
        named: (b['named'] ?? []) as string[], evidence: (b['evidence'] ?? []) as number[],
        // A decision with no initiative named records on the call's own initiative.
        outcome: (outcome['kind'] === 'decision' && outcome['initiativeId'] === undefined ? { kind: 'decision', initiativeId: record.initiativeId } : outcome) as never,
        ...(b['id'] !== undefined ? { id: b['id'] as string } : {}),
      });
      res.status(out.created ? 201 : 200).json({ created: out.created, proposal: out.proposal });
    } catch (e) {
      if (e instanceof ProposalInputError) throw new ValidationError(e.message);
      throw e;
    }
  }));

// POST /api/dev/calls/:callId/typed-message  body: { userId, text }
// What a stored call chat message does for the assistant (lib/call-chat-send.ts): hands it to the runtime's typed path, so a walk can
// type to Milo without driving the composer. Nothing is stored in the chat by this route; Milo's own answer is. 202. Declared last so
// the routes above keep their lines.
meetingAssistantDevRouter.post('/api/dev/calls/:callId/typed-message', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const b = (req.body ?? {}) as Record<string, unknown>;
    await assistantRuntime().onTypedMessage(callId, need(b['userId'], 'userId', 128), need(b['text'], 'text', 2000));
    res.status(202).json({ callId });
  }));

// POST /api/dev/calls/:callId/assistant-say  body: { text, by }
// Approved speech for the scenario suite (scripts/meeting-assistant/scenarios/14-approved-speech.mjs): the same path an interview's
// approved question takes (sayHeldText). Nothing is posted in the chat by this route. 200 { outcome } once the utterance is decided.
meetingAssistantDevRouter.post('/api/dev/calls/:callId/assistant-say', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const callId = req.params['callId'];
    if (typeof callId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(callId)) throw new ValidationError('Invalid call id');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const outcome = await assistantRuntime().sayHeldText(callId, need(b['text'], 'text', 1500), need(b['by'], 'by', 128));
    res.json({ callId, outcome });
  }));

//   POST /api/dev/meetings/schedule
//   body: { tenant, lobby, title, organizerId, invitees?, startsInMinutes?, minutes?, agenda?, miloBy? }
//   Schedules a meeting in the mock world (lib/meeting-assistant/schedule.ts), Milo invited ahead by `miloBy` when given (its payer
//   settled by the same rule as the route's). 201 with the row.
//
//   POST /api/dev/meetings/:id/start-now
//   Moves a scheduled meeting's start to now (its length kept), so the next sweep (every 10 s) can have Milo join its call.
meetingAssistantDevRouter.post('/api/dev/meetings/schedule', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const lobby = need(b['lobby'], 'lobby', 200); const tenant = need(b['tenant'], 'tenant', 40);
    const startsAt = Date.now() + (num(b['startsInMinutes'], 'startsInMinutes') ?? 0) * 60_000;
    const invitees = Array.isArray(b['invitees']) ? b['invitees'].filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
    const miloBy = optStr(b['miloBy'], 'miloBy', 128);
    const initiativeId = initiativeOfLobby(lobby);
    const row = await scheduleStore.create({
      tenant, lobby, initiativeId, title: need(b['title'], 'title', 120), agenda: Array.isArray(b['agenda']) ? b['agenda'].filter((x): x is string => typeof x === 'string').slice(0, 10) : [],
      startsAt, endsAt: startsAt + (num(b['minutes'], 'minutes') ?? 30) * 60_000, organizerId: need(b['organizerId'], 'organizerId', 128), invitees,
      milo: miloBy ? { invitedBy: miloBy, invitedAt: Date.now(), confirmOverBudget: false, payer: { actorId: miloBy, initiativeId } } : null,
    });
    res.status(201).json(row);
  }));

meetingAssistantDevRouter.post('/api/dev/meetings/:id/start-now', gate,
  requireServiceAuth(MOCK_CONTROL_SERVICE_AUTH, 'mock control authentication required'),
  asyncHandler(async (req, res) => {
    const m = await scheduleStore.get(String(req.params['id'] ?? ''));
    if (!m) { res.status(404).json({ error: 'No such meeting' }); return; }
    const length = m.endsAt - m.startsAt; const now = Date.now();
    res.json(await scheduleStore.patch(m.id, { startsAt: now, endsAt: now + length, joined: null, lastProblem: null }));
  }));
