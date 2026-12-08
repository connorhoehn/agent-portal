// What an interviews route needs from a request: the viewer's index over the rows they may read, the
// people lookup, and a path parameter. Shared by routes/interviews.ts and any sub-router mounted on it.

import type { Request } from 'express';
import { resolveSession } from '../authz.js';
import { interviewsStore } from './store-select.js';
import { loadWorld } from './store.js';
import { seatViewer, visibleWorld, type Viewer } from './scope.js';
import { followsSeat, SEAT_ROLE } from './seat.js';
import { WorldIndex, type People } from './views.js';
import { listUsers } from '../../providers/identity.js';

export async function peopleLookup(): Promise<People> {
  const names = new Map((await listUsers()).map((u) => [u.id, u.displayName]));
  return (id: string) => ({ id, name: names.get(id) ?? 'Someone without an account here' });
}

/** The viewer's index over the rows they may read. */
export async function indexFor(req: Request): Promise<WorldIndex> {
  const session = resolveSession(req)!;
  const [world, people] = await Promise.all([loadWorld(interviewsStore()), peopleLookup()]);
  // A route about one interview reads it with the seat the session holds on it, whatever role it works in (row C-7).
  const own: Viewer = { id: session.sub, role: session.role };
  const viewer = session.seatedOn && session.seatedOn === param(req, 'id') ? seatViewer(world, own, session.seatedOn) : own;
  return new WorldIndex(visibleWorld(world, viewer), people, viewer);
}

export const param = (req: Request, name: string): string => String(req.params[name] ?? '');

/**
 * Row C-7: the rounds a hiring manager who also holds `interviewer` sits on outside their own openings, read as their
 * interviewer would read them (scope.ts seatViewer); null for everyone else. GET /interviews lists them after the
 * manager's own, so My interviews holds every seat without a role switch.
 */
export async function seatIndexFor(req: Request): Promise<WorldIndex | null> {
  const session = resolveSession(req)!;
  if (session.role !== 'hiring-manager' || !followsSeat(session)) return null;
  const viewer: Viewer = { id: session.sub, role: SEAT_ROLE };
  const [world, people] = await Promise.all([loadWorld(interviewsStore()), peopleLookup()]);
  const seated = visibleWorld(world, viewer);
  const theirs = new Set(world.openings.filter((o) => o.hiringManagerId === session.sub).map((o) => o.id));
  const outside = new Set(seated.applications.filter((a) => !theirs.has(a.openingId)).map((a) => a.id));
  return new WorldIndex({ ...seated, interviews: seated.interviews.filter((i) => outside.has(i.applicationId)) }, people, viewer);
}
