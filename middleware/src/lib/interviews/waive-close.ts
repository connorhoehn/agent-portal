// Closing the owed scorecards of an application that has just closed (ledger C-29, gap audit 2026-11-30 CA-5): the stage
// moves, the hiring manager's reject and withdraw call this after their own write. It reads the whole world, not the
// actor's view, so a blind scorecard rule never leaves a seat owing. Never throws.
import { interviewsNow } from './clock.js';
import { loadWorld } from './store.js';
import { interviewsStore } from './store-select.js';
import type { ApplicationStage } from './types.js';
import { closeOwedScorecards, CLOSING_STAGES } from './waive.js';

export async function closeOwedScorecardsOf(applicationId: string, stage: ApplicationStage, by: string): Promise<string[]> {
  if (!CLOSING_STAGES.has(stage)) return [];
  try {
    const store = interviewsStore();
    const world = await loadWorld(store);
    const rounds = world.interviews.filter((i) => i.applicationId === applicationId);
    const cards = world.scorecards.filter((s) => rounds.some((i) => i.id === s.interviewId));
    return await closeOwedScorecards(store, stage, rounds, cards, by, interviewsNow().toISOString());
  } catch (err) {
    console.warn(`[interviews] closing owed scorecards of ${applicationId} failed: ${(err as Error).message}`);
    return [];
  }
}
