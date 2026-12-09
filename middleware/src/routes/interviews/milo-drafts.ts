// Milo's drafts by instruction (candidates lane): POST /milo/drafts { instruction, openingId?, candidateId? } answers one
// proposal (lib/interviews/milo-drafts.ts). It writes nothing; the person applies it through the page's own write.

import { Router } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { indexFor } from '../../lib/interviews/request.js';
import { draftDecline, draftKindOf, draftKit, draftQuestions, draftSummary, roundNamed, type DraftOutcome } from '../../lib/interviews/milo-drafts.js';

export const miloDraftsRouter = Router();

const HELP = 'Milo drafts four things here: a kit from your last two openings, questions for a round from what the earlier rounds left open, a summary of a candidate so far, and a decline note.';

miloDraftsRouter.post('/milo/drafts', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
  const instruction = typeof b['instruction'] === 'string' ? b['instruction'].trim().slice(0, 500) : '';
  const kind = draftKindOf(instruction);
  if (!kind) { res.status(400).json({ error: HELP }); return; }
  const ix = await indexFor(req);
  const openingId = typeof b['openingId'] === 'string' ? b['openingId'] : null;
  const candidateId = typeof b['candidateId'] === 'string' ? b['candidateId'] : null;
  const opening = openingId ? ix.openings.get(openingId) : undefined;
  let out: DraftOutcome;
  if (kind === 'kit') {
    out = opening ? draftKit(ix, opening) : { ok: false, status: 400, message: 'Open the opening the kit is for, then ask again.' };
  } else if (!candidateId || !ix.candidates.get(candidateId)) {
    out = { ok: false, status: 400, message: 'Open the candidate this is about, then ask again.' };
  } else if (kind === 'questions') out = await draftQuestions(ix, candidateId, roundNamed(instruction));
  else if (kind === 'summary') out = await draftSummary(ix, candidateId);
  else out = await draftDecline(ix, candidateId);
  if (!out.ok) { res.status(out.status).json({ error: out.message }); return; }
  res.json({ draft: out.draft });
}));
