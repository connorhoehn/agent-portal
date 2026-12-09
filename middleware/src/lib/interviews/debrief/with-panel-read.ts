// The debrief read with each application's panel read attached (panel-read.ts), its recaps read for the quotes.
// Used by the debrief route and by Milo's drafts (milo-drafts.ts), which read the same open items.

import { readRecap, type RecapBody } from '../recap/index.js';
import type { WorldIndex } from '../views.js';
import { panelRead } from './panel-read.js';
import type { DebriefView } from './view.js';

export async function withPanelRead(ix: WorldIndex, view: DebriefView): Promise<DebriefView> {
  const applications = await Promise.all(view.applications.map(async (a) => {
    const recaps = new Map<string, RecapBody>();
    await Promise.all(a.rounds.filter((r) => r.recapPath).map(async (r) => {
      const i = ix.world.interviews.find((x) => x.id === r.interviewId);
      const opening = ix.openings.get(a.opening.id);
      if (!i || !opening) return;
      try { recaps.set(r.interviewId, await readRecap({ interview: i, opening })); } catch { /* no recap: the read goes on without its quotes */ }
    }));
    return { ...a, panelRead: panelRead(a, recaps) };
  }));
  return { ...view, applications };
}
