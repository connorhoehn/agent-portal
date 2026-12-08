// GET /api/interviews/search?q=&limit= (ledger S-5, audit CM-12): Candidates' name search, the palette's record section.
//
// It searches candidates by name and openings by title, and nothing else (no notes, scorecards or résumés). It reads
// the same scoped world every other read here does (lib/interviews/scope.ts through indexFor), so a row outside the
// reader's scope is never found: the recruiter finds everyone, an interviewer the candidates and openings of the
// rounds they sit on, a hiring manager those of their own openings. Each row is offered only to the roles whose page
// opens it (portal App.tsx): a candidate's profile opens for the recruiter, the hiring manager and the interviewer, an
// opening for those three and the admin. The answer has the shape of the other tenants' /search (tenant-search.ts).
//
// Not indexed (the manifest's `searchIndexed` stays false): the tenant's world is small and already loaded per request.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../../lib/async-handler.js';
import { resolveSession } from '../../lib/authz.js';
import { indexFor } from '../../lib/interviews/request.js';
import type { WorldIndex } from '../../lib/interviews/views.js';
import type { ApplicationStage } from '../../lib/interviews/types.js';

export const searchRouter = Router();

/** The roles whose page opens each kind of row (portal App.tsx: candidates/:id and openings/:id). */
export const CANDIDATE_OPENERS: ReadonlySet<string> = new Set(['recruiter', 'hiring-manager', 'interviewer']);
export const OPENING_OPENERS: ReadonlySet<string> = new Set(['recruiter', 'hiring-manager', 'interviewer', 'admin']);

export interface InterviewsSearchRow {
  type: 'candidate' | 'opening';
  id: string; title: string; kind: string; href: string; subtitle?: string;
}

const STAGE_LABEL: Record<ApplicationStage, string> = {
  applied: 'Applied', screening: 'Screening', interviewing: 'Interviewing', debrief: 'Debrief', offer: 'Offer',
  hired: 'Hired', 'on-hold': 'On hold', rejected: 'Not moving forward', withdrawn: 'Withdrawn',
};
const STATE_LABEL = { open: 'Open', paused: 'Paused', closed: 'Closed' } as const;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** 0 when a query word starts no word of the name; otherwise higher for the whole name, then its start. */
export function nameScore(name: string, q: string): number {
  const terms = wordsOf(q), words = wordsOf(name);
  if (!terms.length || !terms.every((t) => words.some((w) => w.startsWith(t)))) return 0;
  const whole = words.join(' '), asked = terms.join(' ');
  return whole === asked ? 3 : whole.startsWith(asked) ? 2 : 1;
}

/** The rows of the reader's scoped world whose names match, best first, then by name. */
export function searchInterviews(ix: WorldIndex, role: string, q: string): InterviewsSearchRow[] {
  const scored: Array<{ row: InterviewsSearchRow; score: number }> = [];
  if (CANDIDATE_OPENERS.has(role)) {
    const applied = new Map<string, string[]>();
    for (const r of ix.candidateRows()) applied.set(r.candidate.id, [...(applied.get(r.candidate.id) ?? []), `${r.opening.title}, ${STAGE_LABEL[r.stage]}`]);
    for (const c of ix.candidates.values()) {
      const score = nameScore(c.name, q);
      const where = applied.get(c.id);
      if (score && where) scored.push({ score, row: { type: 'candidate', id: c.id, title: c.name, kind: 'Candidate', href: `/interviews/candidates/${encodeURIComponent(c.id)}`, subtitle: where.join(' · ') } });
    }
  }
  if (OPENING_OPENERS.has(role)) {
    for (const o of ix.world.openings) {
      const score = nameScore(o.title, q);
      if (score) scored.push({ score, row: { type: 'opening', id: o.id, title: o.title, kind: 'Opening', href: `/interviews/openings/${encodeURIComponent(o.id)}`, subtitle: `${o.team} · ${STATE_LABEL[o.state]}` } });
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title) || a.row.id.localeCompare(b.row.id)).map((x) => x.row);
}

searchRouter.get('/search', asyncHandler(async (req, res) => {
  const q = String(req.query['q'] ?? '').trim();
  if (q.length > 200) throw new ValidationError('q must be 200 characters or fewer');
  const limit = Number(req.query['limit'] ?? 8);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ValidationError('limit must be an integer between 1 and 50');
  res.setHeader('Cache-Control', 'private, no-store');
  const rows = q ? searchInterviews(await indexFor(req), resolveSession(req)!.role, q) : [];
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.type] = (counts[r.type] ?? 0) + 1;
  res.json({ query: q, results: rows.slice(0, limit), counts, total: rows.length });
}));
