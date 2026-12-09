// The debrief's panel read (candidates lane, 8 December): across an application's submitted scorecards, where the
// panel agrees and where it differs, competency by competency, with the recap's quoted evidence beside each, and what is
// left open for the next round (a competency nobody covered, one the panel split on, one rated low, a red flag ticked).
// Pure over the debrief view and the recaps the route read; the debrief page shows it above the side-by-side table.

import type { RecapBody } from '../recap/service.js';
import type { DebriefApplication } from './view.js';

export interface CompetencyRead {
  competencyId: string;
  competency: string;
  /** Each rater's latest rating, in the order the rounds ran. */
  ratings: Array<{ by: string; round: string; rating: 1 | 2 | 3 | 4 }>;
  verdict: 'agree-strong' | 'agree-weak' | 'split' | 'one-voice' | 'unrated';
  /** One sentence: what the ratings say together. */
  line: string;
  /** Up to two quotes from the recaps of this application's rounds, each with where it was said. */
  evidence: Array<{ text: string; quote: string; where: string }>;
}

export interface PanelRead {
  competencies: CompetencyRead[];
  agree: string[];
  differ: string[];
  openForNext: string[];
  recommendations: { yes: number; no: number };
}

const WORD: Readonly<Record<number, string>> = { 1: 'weak', 2: 'mixed', 3: 'solid', 4: 'strong' };

/** Recaps keyed by interview id (only the rounds whose recap the reader may open). */
export function panelRead(app: DebriefApplication, recaps: ReadonlyMap<string, RecapBody>): PanelRead {
  const competencies: CompetencyRead[] = app.competencies.map((c) => {
    const ratings = app.rounds.flatMap((r) => r.scorecards.flatMap((s) => s.ratings.filter((x) => x.competencyId === c.id)
      .map((x) => ({ by: s.interviewer.name, round: r.name, rating: x.rating }))));
    const values = ratings.map((r) => r.rating);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const verdict: CompetencyRead['verdict'] = !values.length ? 'unrated'
      : values.length === 1 ? 'one-voice'
        : hi - lo >= 2 || (lo <= 2 && hi >= 3) ? 'split'
          : lo >= 3 ? 'agree-strong' : 'agree-weak';
    const who = (pred: (n: number) => boolean) => ratings.filter((r) => pred(r.rating)).map((r) => `${r.by} ${r.rating} in ${r.round}`).join(', ');
    const line = verdict === 'unrated' ? `Nobody has rated ${c.name} yet.`
      : verdict === 'one-voice' ? `Only ${ratings[0]!.by} rated ${c.name}: ${WORD[ratings[0]!.rating]} (${ratings[0]!.rating} of 4).`
        : verdict === 'split' ? `The panel splits on ${c.name}: ${who((n) => n >= 3)} against ${who((n) => n <= 2)}.`
          : `The panel agrees ${c.name} is ${verdict === 'agree-strong' ? 'solid or better' : 'below the bar'} (${who(() => true)}).`;
    const evidence = app.rounds.flatMap((r) => {
      const rc = recaps.get(r.interviewId);
      const comp = rc?.competencies.find((x) => x.id === c.id);
      return (comp?.evidence ?? []).map((e) => ({
        text: e.text, quote: e.source.quote,
        where: e.source.kind === 'transcript' ? `${r.name}, transcript` : `${r.name}, ${e.source.label}`,
      }));
    }).slice(0, 2);
    return { competencyId: c.id, competency: c.name, ratings, verdict, line, evidence };
  });

  const agree = competencies.filter((c) => c.verdict === 'agree-strong' || c.verdict === 'agree-weak').map((c) => c.line);
  const differ = competencies.filter((c) => c.verdict === 'split').map((c) => c.line);

  const open = new Set<string>();
  for (const r of app.rounds) {
    const rc = recaps.get(r.interviewId);
    for (const n of rc?.notCovered ?? []) {
      // Only when no round has evidence for it and nobody rated it from what they heard elsewhere.
      const read = competencies.find((c) => c.competencyId === n.id);
      if (read && (read.evidence.length || read.ratings.length > 1)) continue;
      open.add(`${n.name}: ${r.name} did not reach it, so ask about it next.`);
    }
    for (const f of r.redFlags) open.add(`Red flag in ${r.name}: ${f.text} Check it in the next round.`);
  }
  for (const c of competencies) {
    if (c.verdict === 'split') open.add(`${c.competency}: the panel split, so give the next round a question on it.`);
    else if (c.verdict === 'agree-weak') open.add(`${c.competency}: rated below the bar; decide whether another round would change that.`);
    else if (c.verdict === 'unrated' && app.rounds.some((r) => r.competencyIds.includes(c.competencyId))) open.add(`${c.competency}: no evidence yet.`);
  }
  const cards = app.rounds.flatMap((r) => r.scorecards);
  return {
    competencies, agree, differ, openForNext: [...open],
    recommendations: { yes: cards.filter((s) => s.recommendation === 'yes' || s.recommendation === 'strong-yes').length, no: cards.filter((s) => s.recommendation === 'no' || s.recommendation === 'strong-no').length },
  };
}
