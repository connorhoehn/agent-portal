// The export of what Milo showed on one interview (row I6.2): a JSON document built from the sections registered in
// registry.ts. The interview carries ids, the round, times and state; the candidate appears by id, never by name. The
// red flags the panel ticked on its submitted scorecards ride beside the sections. A
// section that throws leaves its key with an error code and the export carries on. Nothing here writes a log: the
// route says that an export happened (who, which interview, when) and nothing of what it held.
import type { Interview } from '../types.js';
import type { StoredMiloAdvice } from '../milo-recommendation.js';
import { exportSections } from './registry.js';
import './sections.js';
import { interviewsNow } from '../clock.js';

export interface MiloExport {
  exportedAt: string;
  interview: {
    id: string; applicationId: string; candidateId: string | null; openingId: string | null;
    /** `competencies`: what the round assesses (kit.ts competenciesOfRound), so the suggestions' competency ids read against it. */
    round: { id: string; name: string; type: string; minutes: number; competencies: Array<{ id: string; name: string }> };
    scheduledAt: string | null; endedAt: string | null; state: string;
  };
  /**
   * The red flags ticked on the round's submitted scorecards, each once with who ticked it (scorecard.ts redFlagsTicked);
   * empty when none. Built by the route from the reader's visible world, so the scorecards' blind rule holds.
   */
  redFlags: Array<{ text: string; by: Array<{ id: string; name: string }> }>;
  /**
   * Milo's recommendation as each author was shown it when submitting each version of their scorecard (ledger C-9), oldest
   * first, with the rule that made it. Present only while INTERVIEWS_MILO_RECOMMENDATION is on; absent otherwise.
   */
  miloRecommendations?: ExportedMiloAdvice[];
  sections: Record<string, unknown>;
}

/** One version's stored recommendation in the export. */
export interface ExportedMiloAdvice {
  scorecardId: string; version: number; submittedAt: string; by: { id: string; name: string };
  outcome: StoredMiloAdvice['outcome']; reasons: string[]; rule: string;
}

export interface ExportContext {
  interview: Interview;
  candidateId: string | null;
  openingId: string | null;
  roundName: string;
  /** The competencies the round assesses (kit.ts competenciesOfRound); none when the opening could not be read. */
  competencies?: ReadonlyArray<{ id: string; name: string }>;
  /** The round's ticked red flags (MiloExport.redFlags); none when not given. */
  redFlags?: ReadonlyArray<{ text: string; by: ReadonlyArray<{ id: string; name: string }> }>;
  /** The stored recommendations (MiloExport.miloRecommendations); left out of the document when not given. */
  miloRecommendations?: readonly ExportedMiloAdvice[];
}

export async function buildMiloExport(ctx: ExportContext, now: Date = interviewsNow()): Promise<MiloExport> {
  const i = ctx.interview;
  const sections: Record<string, unknown> = {};
  for (const s of exportSections()) {
    try {
      sections[s.key] = await s.read(i.id);
    } catch {
      sections[s.key] = { error: 'unavailable' };
    }
  }
  return {
    exportedAt: now.toISOString(),
    interview: {
      id: i.id, applicationId: i.applicationId, candidateId: ctx.candidateId, openingId: ctx.openingId,
      round: { id: i.roundId, name: ctx.roundName, type: i.type, minutes: i.minutes, competencies: (ctx.competencies ?? []).map((c) => ({ id: c.id, name: c.name })) },
      scheduledAt: i.scheduledAt, endedAt: i.endedAt, state: i.state,
    },
    redFlags: (ctx.redFlags ?? []).map((f) => ({ text: f.text, by: f.by.map((p) => ({ id: p.id, name: p.name })) })),
    ...(ctx.miloRecommendations ? { miloRecommendations: ctx.miloRecommendations.map((a) => ({ ...a, by: { id: a.by.id, name: a.by.name }, reasons: [...a.reasons] })) } : {}),
    sections,
  };
}
