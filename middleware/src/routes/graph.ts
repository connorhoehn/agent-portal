import { Router } from 'express';
import { aurora } from '../providers/index.js';
import { asyncHandler } from '../lib/async-handler.js';
import { findHelp } from '../lib/help-search.js';
import { isPersonalDocument } from '../lib/personal-documents.js';
import { isAllowed, resolveSession } from '../lib/authz.js';
import type { Request } from 'express';

export const graphRouter = Router();

// Per-person scores are the leaderboard's (ViewLeaderboard: org-leader,
// hr-admin, admin). This router's ViewOrgChart gate is held by every orgiq
// role, so its answers carry them only for a caller who may see the
// leaderboard (ledger P-18, audit WB-49).
const SCORE_FIELDS = ['influenceScore', 'scoredAt'] as const;
async function seesScores(req: Request): Promise<boolean> {
  const session = resolveSession(req);
  return !!session && await isAllowed(session, 'ViewLeaderboard');
}
function withoutScores<T extends object>(person: T): T {
  const copy = { ...person } as Record<string, unknown>;
  for (const field of SCORE_FIELDS) delete copy[field];
  return copy as T;
}

graphRouter.get('/entities', asyncHandler(async (req, res) => {
  const snapshot = await aurora.fetchGraph();
  res.json(await seesScores(req) ? snapshot : { ...snapshot, nodes: snapshot.nodes.map(withoutScores) });
}));

graphRouter.get('/skills-graph', asyncHandler(async (_req, res) => {
  const snapshot = await aurora.fetchSkillsGraph();
  res.json(snapshot);
}));

graphRouter.get('/projects-graph', asyncHandler(async (_req, res) => {
  const snapshot = await aurora.fetchProjectsGraph();
  res.json(snapshot);
}));

// Who can help with a domain — the SME-tier lookup. Evidence-ranked and
// score-free on purpose: this router's ViewOrgChart gate is held by every
// orgiq role, unlike /api/scores' ViewLeaderboard, so nothing here may leak
// the analytics view. Docs are fetched only for the people actually returned.
// Evidence a reader may see: never a personal document (a performance
// review), even from a corpus loaded before reviews left it (P-27).
async function shareableEvidence(personId: string) {
  return (await aurora.fetchPersonEvidence(personId)).filter((d) => !isPersonalDocument(d));
}

graphRouter.get('/help', asyncHandler(async (req, res) => {
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
  if (!q) {
    res.status(400).json({ error: '`q` query param is required' });
    return;
  }
  const [graph, skillsGraph, projectsGraph] = await Promise.all([
    aurora.fetchGraph(),
    aurora.fetchSkillsGraph(),
    aurora.fetchProjectsGraph(),
  ]);
  const matches = findHelp(q, { graph, skillsGraph, projectsGraph });
  const people = await Promise.all(matches.map(async (m) => ({
    ...m,
    documents: (await shareableEvidence(m.id)).slice(0, 3),
  })));
  res.json({ query: q, people });
}));

graphRouter.get('/people/:personId', asyncHandler(async (req, res) => {
  const personId = req.params['personId'];
  const detail = typeof personId === 'string' ? await aurora.fetchPersonGraph(personId) : null;
  if (!detail) { res.status(404).json({ error: 'Person not found' }); return; }
  res.json(await seesScores(req) ? detail : withoutScores(detail));
}));

// Documents that mention this person — the evidence behind skills/scores.
// Empty array (not 404) when the corpus hasn't been ingested yet.
graphRouter.get('/people/:personId/evidence', asyncHandler(async (req, res) => {
  const personId = req.params['personId'];
  const docs = typeof personId === 'string' ? await shareableEvidence(personId) : [];
  res.json({ documents: docs });
}));
