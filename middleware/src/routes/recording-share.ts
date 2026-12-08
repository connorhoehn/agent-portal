// /api/recording-share: the guest's door to one shared Social recording (ledger S-12, audit AU-12).
//
// Mounted in index.ts outside every staff gate, because the person using it has no account here. One route:
//
//   POST /view {token}   the recording a live link opens, its playback and its transcript, by names only
//                        (lib/recording-share-view.ts). A malformed, unknown, expired or revoked token, a sharer
//                        who may no longer manage recordings or has left the call's record, and a deleted
//                        recording all get the same 404, the same body and (padded to a floor) the same time,
//                        so a link cannot be probed. Throttled per client as routes/drop.ts is.
//
// The token rides in the link's fragment (/shared/recording#<token>), which no browser sends to a server, and
// reaches this route in the body, never the path: no log line, metric label or Referer carries it. Nothing here
// prints it, and every answer says `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
//
// The guest reaches nothing else: no session is issued, and the answer names no other recording, person id,
// room or route.

import express, { Router, type Request, type Response } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { openShare } from '../providers/social-recording-shares.js';
import { guestRecordingView } from '../lib/recording-share-view.js';

export const recordingShareRouter: Router = Router();

export const RECORDING_LINK_REFUSAL = 'This link is not available. It may have expired or been withdrawn.';
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 30;
const REFUSAL_FLOOR_MS = 150;
const hits = new Map<string, { count: number; resetAt: number }>();

/** For tests: start every client's window afresh. */
export function resetRecordingShareThrottle(): void { hits.clear(); }

function throttled(key: string): boolean {
  const now = Date.now();
  const slot = hits.get(key);
  if (!slot || now >= slot.resetAt) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (hits.size > 5000) for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
    return false;
  }
  slot.count++;
  return slot.count > MAX_REQUESTS_PER_WINDOW;
}

recordingShareRouter.use((req: Request, res: Response, next: express.NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (throttled(req.ip || req.socket.remoteAddress || 'unknown')) {
    res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    return;
  }
  next();
});

recordingShareRouter.post('/view', asyncHandler(async (req, res) => {
  const started = Date.now();
  const token = (req.body as { token?: unknown } | undefined)?.token;
  const share = await openShare(token);
  const view = share ? await guestRecordingView(share).catch(() => null) : null;
  if (!view) {
    const wait = REFUSAL_FLOOR_MS - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    res.status(404).json({ error: RECORDING_LINK_REFUSAL });
    return;
  }
  res.json({ recording: view });
}));
