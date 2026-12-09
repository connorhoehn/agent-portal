// Milo's drafts by instruction (candidates lane, 8 December). A person types what they want in the page's composer;
// Milo reads the records the person may read and answers with a proposal the person applies through the page's own
// write (the kit save, the notes save, the stage move or the hiring manager's decision). Nothing here writes.
//
//   kit        "draft the kit for a senior backend opening from our last two"   the opening's kit, merged with the two
//                                                                                most recently opened other openings' kits
//   questions  "write the questions for round 2 from what round 1 left open"    new questions for round N's type, one per
//                                                                                competency the earlier rounds left open
//   summary    "summarize this candidate so far for the hiring manager"         a short brief from the debrief's read
//   decline    "draft the decline note"                                          a kind, specific note to the candidate
//
// Drafts are composed from the records, not by a model: they cost nothing, they say only what the records hold, and the
// mock and the real path are the same. Every draft names the records it read (`from`).

import { debriefView } from './debrief/view.js';
import { withPanelRead } from './debrief/with-panel-read.js';
import type { PanelRead } from './debrief/panel-read.js';
import type { ApplicationStage, KitCompetency, KitQuestion, KitRound, Opening, OpeningKit } from './types.js';
import type { WorldIndex } from './views.js';

export type DraftKind = 'kit' | 'questions' | 'summary' | 'decline';

export type MiloDraft =
  | { kind: 'kit'; title: string; openingId: string; kit: OpeningKit; added: { rounds: number; competencies: number; questions: number }; from: string[]; lines: string[] }
  | { kind: 'questions'; title: string; openingId: string; round: { index: number; name: string }; questions: KitQuestion[]; from: string[]; lines: string[] }
  | { kind: 'summary'; title: string; candidateId: string; text: string; from: string[]; lines: string[] }
  | { kind: 'decline'; title: string; candidateId: string; applicationId: string; stage: ApplicationStage; basedOn: number; text: string; from: string[]; lines: string[] };

export type DraftOutcome = { ok: true; draft: MiloDraft } | { ok: false; status: 400 | 404; message: string };

const ORDINALS: Readonly<Record<string, number>> = { one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5 };

/** Which draft an instruction asks for; null when it asks for none of them. */
export function draftKindOf(instruction: string): DraftKind | null {
  const t = instruction.toLowerCase();
  if (/\b(decline|rejection|turn(ing)? down|not moving forward)\b/.test(t) && /\b(note|email|message|letter|draft|write)\b/.test(t)) return 'decline';
  if (/\bkit\b/.test(t) && /\b(draft|build|make|write|create|start)\b/.test(t)) return 'kit';
  if (/\bquestions?\b/.test(t) && /\bround\b/.test(t)) return 'questions';
  if (/\b(summari[sz]e|summary|brief|so far)\b/.test(t)) return 'summary';
  return null;
}

/** "round 2", "second round", "round two": the 1-based round named; null when none is. */
export function roundNamed(instruction: string): number | null {
  const t = instruction.toLowerCase();
  const n = /\bround\s+(\d+|one|two|three|four|five)\b/.exec(t) ?? /\b(first|second|third|fourth|fifth)\s+round\b/.exec(t);
  if (!n) return null;
  const v = n[1]!;
  return /^\d+$/.test(v) ? Number(v) : ORDINALS[v] ?? null;
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';

// ── kit ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function draftKit(ix: WorldIndex, opening: Opening): DraftOutcome {
  const sources = ix.world.openings.filter((o) => o.id !== opening.id && o.kit.rounds.length)
    .sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt)).slice(0, 2);
  if (!sources.length) return { ok: false, status: 404, message: 'There is no other opening with a kit to draft from yet.' };
  const kit: OpeningKit = { rounds: [...opening.kit.rounds], competencies: [...opening.kit.competencies], questions: [...opening.kit.questions] };
  const added = { rounds: 0, competencies: 0, questions: 0 };
  const compByName = new Map(kit.competencies.map((c) => [c.name.toLowerCase(), c.id]));
  const ids = new Set([...kit.rounds.map((r) => r.id), ...kit.competencies.map((c) => c.id), ...kit.questions.map((q) => q.id)]);
  const fresh = (base: string): string => { let id = base.slice(0, 44); let n = 2; while (ids.has(id)) id = `${base.slice(0, 44)}-${n++}`; ids.add(id); return id; };
  // An empty kit starts from the most recent opening's whole kit; a kit with content takes only what both openings share
  // (the competencies and rounds every opening here uses), so a backend kit does not pick up an iOS kit's Swift round.
  const empty = kit.rounds.length === 0;
  const both = (name: string, pick: (o: Opening) => readonly { name: string }[]): boolean =>
    sources.length < 2 || sources.every((o) => pick(o).some((x) => x.name.toLowerCase() === name.toLowerCase()));
  for (const [n, src] of sources.entries()) {
    const whole = empty && n === 0;
    const compMap = new Map<string, string>();
    for (const c of src.kit.competencies) {
      const have = compByName.get(c.name.toLowerCase());
      if (have) { compMap.set(c.id, have); continue; }
      if (!whole && !both(c.name, (o) => o.kit.competencies)) continue;
      if (kit.competencies.length >= 12) continue;
      const id = fresh(slug(c.name));
      kit.competencies.push({ ...c, id } as KitCompetency);
      compByName.set(c.name.toLowerCase(), id);
      compMap.set(c.id, id);
      added.competencies += 1;
    }
    for (const r of src.kit.rounds) {
      if (kit.rounds.some((x) => x.name.toLowerCase() === r.name.toLowerCase()) || kit.rounds.length >= 6) continue;
      if (!whole && !both(r.name, (o) => o.kit.rounds)) continue;
      kit.rounds.push({ ...r, id: fresh(slug(r.name)), competencyIds: r.competencyIds?.map((c) => compMap.get(c)).filter((c): c is string => !!c) } as KitRound);
      added.rounds += 1;
    }
    for (const q of src.kit.questions) {
      const comp = compMap.get(q.competencyId);
      if (!comp || kit.questions.some((x) => x.prompt === q.prompt) || kit.questions.length >= 40) continue;
      kit.questions.push({ ...q, id: fresh(slug(q.prompt.split(/\s+/).slice(0, 5).join(' '))), competencyId: comp });
      added.questions += 1;
    }
  }
  const from = sources.map((s) => `${s.title} kit`);
  return {
    ok: true,
    draft: {
      kind: 'kit', title: `A kit for ${opening.title}, from ${sources.map((s) => s.title).join(' and ')}`, openingId: opening.id, kit, added, from,
      lines: [
        `${kit.rounds.length} rounds: ${kit.rounds.map((r) => `${r.name} (${r.minutes} minutes)`).join(', ')}.`,
        `${kit.competencies.length} competencies: ${kit.competencies.map((c) => c.name).join(', ')}.`,
        `${kit.questions.length} questions in the bank, ${added.questions} new from the two kits.`,
        added.rounds + added.competencies + added.questions === 0 ? 'This kit already holds everything the two kits have.' : 'Apply saves it as this opening\'s kit; you can edit it after.',
      ],
    },
  };
}

// ── what a candidate's rounds left open ─────────────────────────────────────────────────────────────────────────────

async function readOf(ix: WorldIndex, candidateId: string, openingId?: string): Promise<{ app: NonNullable<ReturnType<typeof debriefView>>['applications'][number]; read: PanelRead } | null> {
  const view = debriefView(ix, candidateId);
  if (!view) return null;
  const full = await withPanelRead(ix, view);
  const app = full.applications.find((a) => !openingId || a.opening.id === openingId) ?? full.applications[0];
  return app?.panelRead ? { app, read: app.panelRead } : null;
}

export async function draftQuestions(ix: WorldIndex, candidateId: string, roundNo: number | null): Promise<DraftOutcome> {
  const r = await readOf(ix, candidateId);
  if (!r) return { ok: false, status: 404, message: 'There is no candidate here whose rounds Milo can read.' };
  const opening = ix.openings.get(r.app.opening.id)!;
  const held = r.app.rounds.filter((x) => x.scorecards.length);
  const index = (roundNo ?? held.length + 1) - 1;
  const round = opening.kit.rounds[index];
  if (!round) return { ok: false, status: 400, message: `${opening.title}'s kit has ${opening.kit.rounds.length} rounds, so there is no round ${index + 1}.` };
  const open = r.read.competencies.filter((c) => c.verdict === 'split' || c.verdict === 'agree-weak' || c.verdict === 'unrated' || c.verdict === 'one-voice');
  const notCovered = r.read.openForNext.filter((l) => l.includes('did not reach it')).map((l) => l.split(':')[0]!.toLowerCase());
  const targets = [...open].sort((a, b) => Number(notCovered.includes(b.competency.toLowerCase())) - Number(notCovered.includes(a.competency.toLowerCase()))).slice(0, 3);
  if (!targets.length) return { ok: false, status: 404, message: `The earlier rounds left nothing open for ${round.name}: the panel agrees on every competency.` };
  const why = (c: PanelRead['competencies'][number]): string => (c.verdict === 'split' ? 'the panel split on it'
    : c.verdict === 'agree-weak' ? 'it was rated below the bar' : c.verdict === 'one-voice' ? `only ${c.ratings[0]?.by ?? 'one person'} rated it` : 'no round reached it');
  const questions: KitQuestion[] = targets.map((c) => ({
    id: `r${index + 1}-${slug(c.competency)}`.slice(0, 48), competencyId: c.competencyId, roundType: round.type,
    prompt: `Tell me about a recent problem where ${c.competency.toLowerCase()} decided how it went. Take me through it from the start.`,
    followUps: ['What did you decide, and what did you rule out?', 'How did you know it worked, and what would you do differently now?'],
  }));
  const listenFor = targets.map((c) => opening.kit.competencies.find((k) => k.id === c.competencyId)).filter((k): k is KitCompetency => !!k)
    .map((k) => `Listen for, on ${k.name}: ${k.lookFor}`);
  return {
    ok: true,
    draft: {
      kind: 'questions', title: `Questions for ${round.name} (round ${index + 1})`, openingId: opening.id, round: { index, name: round.name }, questions,
      from: [`${r.app.rounds.length ? r.app.rounds.map((x) => x.name).join(', ') : 'The rounds'} scorecards`, 'Milo\'s recaps'],
      lines: targets.map((c) => `${c.competency}: ${why(c)}.`).concat(listenFor, 'Apply adds them to the kit\'s question bank, where the round\'s lead picks them in Prepare.'),
    },
  };
}

// ── summary and decline ─────────────────────────────────────────────────────────────────────────────────────────────

const STAGE_WORDS: Readonly<Record<ApplicationStage, string>> = {
  applied: 'has applied', screening: 'is in screening', interviewing: 'is interviewing', debrief: 'is at the debrief', offer: 'has an offer',
  hired: 'was hired', 'on-hold': 'is on hold', rejected: 'is not moving forward', withdrawn: 'withdrew',
};

export async function draftSummary(ix: WorldIndex, candidateId: string): Promise<DraftOutcome> {
  const c = ix.candidates.get(candidateId);
  const r = c ? await readOf(ix, candidateId) : null;
  if (!c || !r) return { ok: false, status: 404, message: 'There is no candidate here that Milo can summarize.' };
  const opening = ix.openings.get(r.app.opening.id)!;
  const hm = opening.hiringManagerId ? ix.people(opening.hiringManagerId).name : 'the hiring manager';
  const held = r.app.rounds.filter((x) => x.scorecards.length);
  const due = r.app.rounds.flatMap((x) => x.due.map((p) => `${p.name} (${x.name})`));
  const { yes, no } = r.read.recommendations;
  const parts = [
    `${c.name}, ${c.headline}, ${STAGE_WORDS[r.app.stage]} for ${opening.title}.`,
    held.length ? `${held.length} of ${r.app.rounds.length} rounds are scored: ${yes} ${yes === 1 ? 'scorecard says' : 'scorecards say'} hire, ${no} ${no === 1 ? 'says' : 'say'} no.` : 'No round is scored yet.',
    ...r.read.agree.slice(0, 2),
    ...r.read.differ.slice(0, 2),
    ...r.read.competencies.filter((x) => x.evidence.length).slice(0, 2).map((x) => `On ${x.competency}: “${x.evidence[0]!.quote}” (${x.evidence[0]!.where}).`),
    r.read.openForNext.length ? `Still open: ${r.read.openForNext.slice(0, 2).map((l) => l.split(':')[0]).join(', ')}.` : 'Nothing is left open by the rounds so far.',
    due.length ? `Scorecards still due: ${due.join(', ')}.` : '',
  ].filter(Boolean);
  return {
    ok: true,
    draft: {
      kind: 'summary', title: `${c.name} so far, for ${hm}`, candidateId, text: parts.join(' '),
      from: ['The debrief\'s scorecards', 'Milo\'s recaps', 'The stage history'],
      lines: ['Apply adds it to the candidate\'s notes with your name, where the hiring manager reads it on the profile.'],
    },
  };
}

export async function draftDecline(ix: WorldIndex, candidateId: string): Promise<DraftOutcome> {
  const c = ix.candidates.get(candidateId);
  const r = c ? await readOf(ix, candidateId) : null;
  if (!c || !r) return { ok: false, status: 404, message: 'There is no candidate here to draft a note for.' };
  const app = ix.applications.get(r.app.applicationId)!;
  if (app.stage === 'hired' || app.stage === 'rejected' || app.stage === 'withdrawn') {
    return { ok: false, status: 400, message: `${c.name} ${STAGE_WORDS[app.stage]}, so there is nothing to decline.` };
  }
  const opening = ix.openings.get(app.openingId)!;
  const first = c.name.split(/\s+/)[0];
  const strong = r.read.competencies.filter((x) => x.verdict === 'agree-strong').map((x) => x.competency.toLowerCase());
  const met = r.app.rounds.filter((x) => x.scorecards.length).length;
  const text = [
    `Dear ${first},`,
    `Thank you for the time you gave us${met ? ` across ${met === 1 ? 'your interview' : `${met} interviews`}` : ''} for the ${opening.title} role.`,
    strong.length ? `The panel valued your ${strong.slice(0, 2).join(' and ')}.` : '',
    app.stage === 'offer'
      ? 'We understand this offer is not the right step for you now, and we respect that.'
      : 'After careful thought we have decided not to move forward with your application for this role.',
    'We would be glad to hear from you about future openings.',
    `Kind regards, the ${opening.team} hiring team`,
  ].filter(Boolean).join('\n\n');
  return {
    ok: true,
    draft: {
      kind: 'decline', title: `Decline note to ${c.name}`, candidateId, applicationId: app.id, stage: app.stage, basedOn: app.history.length, text,
      from: ['The debrief\'s scorecards', 'The application\'s stage'],
      lines: [app.stage === 'applied' || app.stage === 'screening' ? 'Apply records "Not moving forward" with this note as the reason.'
        : app.stage === 'offer' ? 'Apply records "Offer declined" with this note as the reason.'
          : 'Apply records the hiring manager\'s decision to reject, with this note as the reason.'],
    },
  };
}
