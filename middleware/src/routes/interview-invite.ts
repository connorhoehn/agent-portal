// /api/interview-invite: the candidate's door (docs/interviews-tenant-plan.md, row I2.1; decision 3).
//
// Mounted in index.ts outside /api/interviews and without any staff gate, because the person using it has
// no account here. Exactly two routes, and nothing else a guest can reach this round:
//
//   POST /exchange    the link's token (in the body) for a guest session cookie (lib/interviews/invite/guest.ts).
//                     Unauthenticated and throttled as routes/drop.ts is. A wrong, malformed, expired or
//                     revoked token, or one whose interview is closed, gets the same status, the same body
//                     and (padded to a floor) the same time, so a link cannot be probed.
//   GET /interview    the guest's own interview: the opening's title, the round's name and length, the time.
//                     No panel names, nothing from the candidate's record, no state the panel has not shown.
//
// The token and its hash never reach a log line, an error message, a metric label or a Referer: nothing
// here prints them, the answers say `Referrer-Policy: no-referrer`, and the link carries the token in the
// fragment, which the portal page reads and removes. With INTERVIEWS_ENABLED off both are not-found.
//
// Row I2.2 adds three more, at the end of the file: the guest's realtime token (only while guest realtime is
// on, lib/interviews/invite/realtime.ts), and the waiting room's knock and its answer
// (lib/interviews/invite/admission.ts). The call, its chat and the pad are then reached over the gateway with
// that token (lib/interviews/lobby.ts). Runs are a later row.

import express, { Router, type Request, type Response } from 'express';
import { consentGuestRouter } from './interview-invite-consents.js';
import { padGuestRouter } from './interview-invite-pad.js';
import { runsGuestRouter } from './interview-invite-runs.js';
import { miloGuestRouter } from './interview-invite-milo.js';
import { mediaGuestRouter } from './interview-invite-media.js';
import { chatReadsGuestRouter } from './interview-invite-chat-reads.js';
import { asyncHandler } from '../lib/async-handler.js';
import { runWithDbTenant } from '../providers/db-tenant.js';
import { interviewsStore } from '../lib/interviews/store-select.js';
import { INTERVIEWS_TENANT, type Interview } from '../lib/interviews/types.js';
import { GUEST_REFUSAL, guestCookieOf, newGuestSession, replacedGuestInvite, requireGuest, setGuestCookie } from '../lib/interviews/invite/guest.js';
import { inviteDeadReason, inviteExpiresAt } from '../lib/interviews/invite/rules.js';
import { inviteStore } from '../lib/interviews/invite/store.js';
import { hashInviteToken, wellFormedToken } from '../lib/interviews/invite/token.js';
import { interviewsFlagGate } from './interviews.js';
import { realtimeSigningSecret } from '../lib/realtime-token.js';
import { GUEST_DISPLAY_NAME, guestRealtimeEnabled, guestSubject, mintGuestRealtimeToken } from '../lib/interviews/invite/realtime.js';
import { admissionOf, applyAdmission } from '../lib/interviews/invite/admission.js';
import { publishInterviewHint } from '../lib/interviews/live-hint.js';
import { ringWaiting, waitingTold } from '../lib/interviews/waiting-room.js';
import { guestRoomState, guestRoomView } from '../lib/interviews/invite/room.js';
import { config } from '../config.js';
import { interviewsNow } from '../lib/interviews/clock.js';
import { cantMakeMove, checkCantMake, noticeWritten, ringCantMake } from '../lib/interviews/cant-make.js';
import type { WriteResult } from '../lib/interviews/store.js';
import { candidateCaptionsOn, captionsAfter, guestCaptions } from '../lib/interviews/invite/captions.js';
import { consentStore } from '../lib/interviews/consent/store.js';
import { roundDoorShutUntil } from '../lib/interviews/invite/door.js';
import { guestAliasFor } from '../lib/interviews/invite/aliases.js';

export const interviewInviteRouter: Router = Router();

// ── the throttle (routes/drop.ts's, kept separate so one door's flood does not close the other) ──
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 30;
/** The captions read polls (a few seconds apart for a whole round), so it has its own window, so it never closes the exchange. */
const MAX_CAPTION_READS_PER_WINDOW = 60;
type Slots = Map<string, { count: number; resetAt: number }>;
const hits: Slots = new Map();
const captionHits: Slots = new Map();
function throttled(slots: Slots, key: string, max: number): boolean {
  const now = Date.now();
  const slot = slots.get(key);
  if (!slot || now >= slot.resetAt) {
    slots.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (slots.size > 5000) for (const [k, v] of slots) if (now >= v.resetAt) slots.delete(k);
    return false;
  }
  slot.count++;
  return slot.count > max;
}
/** For tests: start every client's window afresh. */
export function resetInviteThrottle(): void { hits.clear(); captionHits.clear(); }

const limiter = (slots: Slots, max: number) => (req: Request, res: Response, next: express.NextFunction): void => {
  if (throttled(slots, req.ip || req.socket.remoteAddress || 'unknown', max)) {
    res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    return;
  }
  next();
};
const rateLimit = limiter(hits, MAX_REQUESTS_PER_WINDOW);
const captionsRateLimit = limiter(captionHits, MAX_CAPTION_READS_PER_WINDOW);

/** Every exchange answers no sooner than this, so a refusal and a success take the same time to arrive. */
export const EXCHANGE_FLOOR_MS = 200;
const settle = async (startedAt: number): Promise<void> => {
  const wait = EXCHANGE_FLOOR_MS - (Date.now() - startedAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
};

/** A token that cannot match, hashed in place of a malformed one so every refusal costs the same work. */
const NEVER = 'A'.repeat(43);

/** What the guest may read about their interview. */
export interface GuestInterviewView {
  opening: { title: string };
  round: { name: string; minutes: number };
  scheduledAt: string | null;
  /** While the waiting room is still shut (lib/interviews/invite/door.ts): when it opens; null once it is open or the round has no time. */
  doorOpensAt: string | null;
}

async function guestView(interview: Interview): Promise<GuestInterviewView | null> {
  const store = interviewsStore();
  const [applications, openings] = await Promise.all([store.listApplications(), store.listOpenings()]);
  const application = applications.find((a) => a.id === interview.applicationId);
  const opening = application ? openings.find((o) => o.id === application.openingId) : undefined;
  if (!opening) return null;
  const round = opening.kit.rounds.find((r) => r.id === interview.roundId);
  return {
    opening: { title: opening.title },
    round: { name: round?.name ?? (interview.type === 'technical' ? 'Technical interview' : 'Interview'), minutes: interview.minutes },
    scheduledAt: interview.scheduledAt,
    doorOpensAt: roundDoorShutUntil(interview, interviewsNow()),
  };
}

function guestHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

interviewInviteRouter.post('/exchange', interviewsFlagGate, rateLimit, asyncHandler(async (req, res) => {
  const startedAt = Date.now();
  guestHeaders(res);
  const token = (req.body as Record<string, unknown> | undefined)?.['token'];
  const hash = hashInviteToken(wellFormedToken(token) ? token : NEVER);
  const opened = await runWithDbTenant(INTERVIEWS_TENANT, async () => {
    const invites = inviteStore();
    const invite = await invites.findInviteByHash(hash);
    const interview = invite ? (await interviewsStore().listInterviews()).find((i) => i.id === invite.interviewId) ?? null : null;
    const now = interviewsNow();
    if (!invite || !interview || inviteDeadReason(invite, interview, now) !== null) return null;
    const view = await guestView(interview);
    if (!view) return null;
    // Reuse: the link keeps working, every opening is recorded, and this session replaces the one before.
    const { sid, sessionHash } = newGuestSession();
    const recorded = await invites.recordOpening(invite.id, now.toISOString(), sessionHash);
    if (!recorded) return null;
    return { sid, invite: recorded, view, expiresAt: inviteExpiresAt(recorded, interview) };
  });
  if (!opened) {
    await settle(startedAt);
    res.status(404).json(GUEST_REFUSAL);
    return;
  }
  await setGuestCookie(res, opened.invite.id, opened.sid, opened.expiresAt);
  await settle(startedAt);
  res.json({ interview: opened.view });
}));

/**
 * Ledger C-30 (CM-64): "Continue here". A browser whose session another opening of the same link replaced takes the link
 * back: a fresh session for this browser, recorded as another opening, which replaces the other one (as /exchange does).
 * Only a genuine cookie of that link while the link still works; anything else is the one not-found.
 */
interviewInviteRouter.post('/reclaim', interviewsFlagGate, rateLimit, asyncHandler(async (req, res) => {
  guestHeaders(res);
  const replaced = await replacedGuestInvite(guestCookieOf(req));
  const opened = replaced ? await runWithDbTenant(INTERVIEWS_TENANT, async () => {
    const view = await guestView(replaced.interview);
    if (!view) return null;
    const { sid, sessionHash } = newGuestSession();
    const recorded = await inviteStore().recordOpening(replaced.invite.id, interviewsNow().toISOString(), sessionHash);
    return recorded ? { sid, invite: recorded, view, expiresAt: inviteExpiresAt(recorded, replaced.interview) } : null;
  }) : null;
  if (!opened) { res.status(404).json(GUEST_REFUSAL); return; }
  await setGuestCookie(res, opened.invite.id, opened.sid, opened.expiresAt);
  res.json({ interview: opened.view });
}));

interviewInviteRouter.use(padGuestRouter);
interviewInviteRouter.use(consentGuestRouter);
interviewInviteRouter.use(runsGuestRouter);
interviewInviteRouter.use(miloGuestRouter);
interviewInviteRouter.use(mediaGuestRouter);
interviewInviteRouter.use(chatReadsGuestRouter);
interviewInviteRouter.get('/interview', interviewsFlagGate, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const interview = (await interviewsStore().listInterviews()).find((i) => i.id === req.guest!.interviewId);
  const view = interview ? await guestView(interview) : null;
  if (!interview || !view) { res.status(404).json(GUEST_REFUSAL); return; }
  // Who the candidate is meeting (lane GUEST): the lead's display name and how many others sit on the panel. Nothing
  // else of the panel's (decision 4): no ids, no emails, no other names. A lead the directory does not know is null.
  const { listUsers } = await import('../providers/identity.js');
  const users = await listUsers().catch(() => []);
  const lead = users.find((u) => u.id === interview.leadId)?.displayName ?? null;
  // Whether the candidate has told the recruiter they cannot make the time, and when: never the note back, nothing of the recruiter's.
  res.json({ interview: { ...view, panel: { lead, others: interview.panelIds.length }, cantMake: interview.cantMake ? { sentAt: interview.cantMake.at } : null } });
}));

// ── Row I2.2 (lane SEAT): the guest's realtime token and the waiting room ────────────────────────────────────

const NOT_YET = 'Finish the steps on this page before you ask to join.';
const TOO_EARLY = 'Your interview has not started yet. Come back a few minutes before its time.';
const NEEDED_PART = 'Your answers are saved. This interview needs a part you said no to, so it cannot start as it is set up.';

/** The guest's realtime token. Not-found while guest realtime is off: platform-api would take it as an identity (realtime.ts). */
interviewInviteRouter.get('/realtime-token', interviewsFlagGate, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const secret = realtimeSigningSecret();
  if (!guestRealtimeEnabled() || !secret) { res.status(404).json(GUEST_REFUSAL); return; }
  // D1: the browser-facing realtime endpoints, as the staff bridge sends them (routes/session.ts), so the candidate's
  // page opens the gateway socket and the call on the same services. Nothing else is new in this answer.
  const gatewayUrl = config.realtime?.gatewayUrl;
  const platformApiUrl = config.realtime?.platformApiUrl;
  const videoUrl = config.realtime?.videoUrl;
  res.json({
    ...await mintGuestRealtimeToken(req.guest!, secret),
    ...(gatewayUrl ? { gatewayUrl } : {}),
    ...(platformApiUrl ? { platformApiUrl } : {}),
    ...(videoUrl ? { videoUrl } : {}),
  });
}));

/** Knock: ask the lead to be let in. Allowed when the steps before it are done (admission.ts knockPrecondition). */
interviewInviteRouter.post('/knock', interviewsFlagGate, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  // Ledger C-30 (CM-63): well before the time the waiting room is shut. No knock is stored and no bell rings; the answer
  // says when the interview is and when the room opens, so the page can say so. A round with no time, or one whose call the lead started early, is always open.
  const round = await interviewsStore().getInterview(req.guest!.interviewId);
  const shutUntil = round ? roundDoorShutUntil(round, interviewsNow()) : null;
  if (round && shutUntil) {
    res.status(409).json({ error: TOO_EARLY, reason: 'too-early', scheduledAt: round.scheduledAt, opensAt: shutUntil });
    return;
  }
  const written = await applyAdmission(req.guest!.inviteId, { kind: 'knock' });
  if (written.ok) {
    // The lead's room reads who is waiting now, not on its next poll. A repeated knock changes nothing and says nothing.
    if (written.changed) await publishInterviewHint(req.guest!.interviewId, 'knock');
    // A new waiting spell rings the seats' bells (lib/interviews/waiting-room.ts); a refresh's knock is the same spell.
    // Awaited, so the answer below can already say `told`: fired and forgotten, the candidate read "will be told" until
    // the page's next poll although the bells had gone out (journey piece G1). ringWaiting never throws.
    if (written.changed && written.admission.state === 'waiting') await ringWaiting(req.guest!.interviewId, written.admission.knockedAt);
    res.json({ admission: written.admission, told: await waitingTold(req.guest!.interviewId, written.admission) }); return;
  }
  if (written.reason === 'no-guest') { res.status(404).json(GUEST_REFUSAL); return; }
  if (written.reason === 'precondition' && written.why === 'declined-required') {
    // Row I6.4: the answer stands; the page shows its own page for this, told apart by `reason`.
    res.status(409).json({ error: NEEDED_PART, reason: 'declined-required' });
    return;
  }
  res.status(409).json({ error: written.reason === 'precondition' ? NOT_YET : 'Something changed on this page. Try again.' });
}));

/** The guest's own admission, and whether the seats have been told, for the waiting page to read. */
interviewInviteRouter.get('/admission', interviewsFlagGate, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const admission = admissionOf(await inviteStore().getInvite(req.guest!.inviteId));
  // `told`: one boolean, whether the seats know the candidate is waiting (a bell went out, or a seat is in the call). No who.
  res.json({ admission, told: await waitingTold(req.guest!.interviewId, admission) });
}));

/**
 * D1, the candidate's room (row I2.4, the candidate's side): the call to join, while the lead has let the guest in,
 * and `ended` once the interview is over after that (lib/interviews/invite/room.ts). Anything else is the router's
 * one not-found. The only guest read that still answers after the interview closes; it names no panel member,
 * no question and nothing from the candidate's record.
 */
interviewInviteRouter.get('/room', interviewsFlagGate, requireGuest({ endedAfterAdmission: true }), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const guest = req.guest!;
  const [invite, interviews, applications, openings] = await Promise.all([
    inviteStore().getInvite(guest.inviteId), interviewsStore().listInterviews(), interviewsStore().listApplications(), interviewsStore().listOpenings(),
  ]);
  const interview = interviews.find((i) => i.id === guest.interviewId) ?? null;
  const state = invite && interview ? guestRoomState(invite, interview, admissionOf(invite), interviewsNow()) : null;
  if (!state || !interview) { res.status(404).json(GUEST_REFUSAL); return; }
  const application = applications.find((a) => a.id === interview.applicationId);
  const opening = application ? openings.find((o) => o.id === application.openingId) ?? null : null;
  // P-28 (AU-13): the lead's tile is named by the alias the guest's call uses for the lead, never the lead's user id.
  const leadCallId = await guestAliasFor({ interviewId: interview.id, inviteId: guest.inviteId }, interview.leadId);
  res.json({ room: guestRoomView({ userId: guestSubject(guest.inviteId), displayName: GUEST_DISPLAY_NAME }, interview, opening, state, candidateCaptionsOn(), leadCallId) });
}));

// ── Gap audit 2026-11-20 §6: "I can't make this time" ───────────────────────────────────────────────────────────────────

const TOLD = 'The recruiter has been told you cannot make this time. They will be in touch about what happens next.';

/**
 * The candidate cannot make the time (lib/interviews/cant-make.ts). Body `{ note? }`, at most 280 characters of plain
 * text. The guest session's own interview only; a round that has started or closed is refused (409). The first notice in
 * the window writes one record and rings the recruiters; a repeat inside it answers the same and does neither. The answer
 * is the confirmation and when the notice was sent: never the note back, nothing else.
 */
interviewInviteRouter.post('/cant-make', interviewsFlagGate, rateLimit, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const checked = checkCantMake(req.body);
  if (!checked.ok) { res.status(400).json({ error: checked.problems[0]!.message, fields: checked.problems }); return; }
  const store = interviewsStore();
  let interview = await store.getInterview(req.guest!.interviewId);
  if (!interview) { res.status(404).json(GUEST_REFUSAL); return; }
  // One read again when someone else wrote the round meanwhile; the move is judged afresh on what was read.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const move = cantMakeMove(interview, checked.value.note, interviewsNow());
    if (!move.ok) { res.status(409).json({ error: move.message }); return; }
    if (move.kind === 'repeat') { res.json({ cantMake: { sentAt: interview.cantMake?.at ?? null }, message: TOLD }); return; }
    const written: WriteResult<Interview> = await store.setCantMake(interview.id, move.notice, interview.revision);
    if (written.ok) {
      noticeWritten(interview.id, move.notice);
      await ringCantMake(written.row);
      res.json({ cantMake: { sentAt: move.notice.at }, message: TOLD });
      return;
    }
    if (written.reason === 'not-found') { res.status(404).json(GUEST_REFUSAL); return; }
    interview = written.row;
  }
  res.status(409).json({ error: 'Something changed on this page. Try again.' });
}));

// ── Gap audit 2026-11-20 §11: the candidate's own live captions (lib/interviews/invite/captions.ts) ───────────────────────

/**
 * GET /captions?after=<seq>: the live transcript's newest lines (at most CAPTIONS_MAX_LINES) after `after`, each only its
 * seq, `you` / `interviewer` / `milo` and its text. Only while INTERVIEWS_CANDIDATE_CAPTIONS is on, the interview is live,
 * this guest was let in and the candidate accepted the transcript; anything else is the one not-found. Its own throttle.
 */
interviewInviteRouter.get('/captions', interviewsFlagGate, captionsRateLimit, requireGuest(), asyncHandler(async (req, res) => {
  guestHeaders(res);
  const guest = req.guest!;
  const enabled = candidateCaptionsOn();
  const [invite, interview, consent] = enabled
    ? await Promise.all([inviteStore().getInvite(guest.inviteId), interviewsStore().getInterview(guest.interviewId), consentStore().getConsent(guest.interviewId)])
    : [null, null, null];
  const body = await guestCaptions({
    enabled,
    interview: interview ? { id: interview.id, callId: interview.callId, state: interview.state } : null,
    admitted: !!invite && invite.interviewId === guest.interviewId && admissionOf(invite).state === 'admitted',
    consent: consent ? { transcription: consent.transcription } : null,
  }, captionsAfter(req.query['after']));
  if (!body) { res.status(404).json(GUEST_REFUSAL); return; }
  res.json(body);
}));
