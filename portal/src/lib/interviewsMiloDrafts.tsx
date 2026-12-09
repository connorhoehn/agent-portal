// Milo's drafts by instruction (candidates lane, 8 December). The page's composer takes the instruction ("draft the
// decline note"); Milo answers a proposal (POST /api/interviews/milo/drafts, which writes nothing); the proposal is shown
// as a prompt in the same dock with Apply and Discard; Apply goes through the page's own write (the kit save, the notes
// save, the recruiter's stage move or the hiring manager's decision), so the server's own rules still decide.

import { T } from '@connorhoehn/ui-components/shared';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { useMemo, useRef, useState } from 'react';
import type { CollectionCommandAdapter } from '../components/collections/CollectionCommandHost';
import { INTERVIEWS_API, type ApplicationStage } from './interviews';
import { writeJson } from './writeJson';

interface KitShape { rounds: unknown[]; competencies: unknown[]; questions: unknown[] }

export type MiloDraft =
  | { kind: 'kit'; title: string; openingId: string; kit: KitShape; added: { rounds: number; competencies: number; questions: number }; from: string[]; lines: string[] }
  | { kind: 'questions'; title: string; openingId: string; round: { index: number; name: string }; questions: Array<{ id: string; prompt: string }>; from: string[]; lines: string[] }
  | { kind: 'summary'; title: string; candidateId: string; text: string; from: string[]; lines: string[] }
  | { kind: 'decline'; title: string; candidateId: string; applicationId: string; stage: ApplicationStage; basedOn: number; text: string; from: string[]; lines: string[] };

export interface DraftContext { openingId?: string; candidateId?: string; scope: string }

/** The instructions Milo drafts for, as the help says them. The server's milo-drafts.ts draftKindOf is the rule. */
export const MILO_DRAFT_EXAMPLES: Readonly<Record<'opening' | 'candidate', readonly string[]>> = {
  opening: ['draft the kit from our last two'],
  candidate: ['write the questions for round 2 from what round 1 left open', 'summarize this candidate so far for the hiring manager', 'draft the decline note'],
};

/** Mirrors the server's draftKindOf: whether the composer should ask Milo rather than run a page command. */
export function asksMilo(text: string): boolean {
  const t = text.toLowerCase();
  return (/\b(decline|rejection|turn(ing)? down|not moving forward)\b/.test(t) && /\b(note|email|message|letter|draft|write)\b/.test(t))
    || (/\bkit\b/.test(t) && /\b(draft|build|make|write|create|start)\b/.test(t))
    || (/\bquestions?\b/.test(t) && /\bround\b/.test(t))
    || /\b(summari[sz]e|summary|brief|so far)\b/.test(t);
}

export async function requestDraft(instruction: string, ctx: DraftContext): Promise<{ ok: true; draft: MiloDraft } | { ok: false; error: string }> {
  const r = await writeJson<{ draft: MiloDraft }>(`${INTERVIEWS_API}/milo/drafts`, 'POST', { instruction, ...(ctx.openingId ? { openingId: ctx.openingId } : {}), ...(ctx.candidateId ? { candidateId: ctx.candidateId } : {}) });
  return r.ok && r.data?.draft ? { ok: true, draft: r.data.draft } : { ok: false, error: r.error ?? 'Milo could not draft that. Try again.' };
}

async function readJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    return res.ok ? (await res.json()) as T : null;
  } catch { return null; }
}

interface OpeningRead { opening: { revision: number; rounds: unknown[]; competencies: unknown[]; questions: Array<{ id: string }> } }
interface CandidateRead { candidate: { candidate: { notes?: string | null; notesVersion: string | null } } }

/** Apply a draft through the page's own write. The answer is the receipt, or the server's refusal as an error. */
export async function applyDraft(d: MiloDraft): Promise<{ receipt: string } | { error: string }> {
  const failed = (e: string | null, fallback: string) => ({ error: e ?? fallback });
  switch (d.kind) {
    case 'kit':
    case 'questions': {
      const read = await readJson<OpeningRead>(`${INTERVIEWS_API}/openings/${encodeURIComponent(d.openingId)}`);
      if (!read) return { error: 'The opening could not be read. Nothing was saved.' };
      const o = read.opening;
      const kit = d.kind === 'kit' ? d.kit : {
        rounds: o.rounds, competencies: o.competencies,
        questions: [...o.questions, ...d.questions.filter((q) => !o.questions.some((x) => x.id === q.id))],
      };
      const r = await writeJson<{ fields?: Array<{ message: string }> }>(`${INTERVIEWS_API}/openings/${encodeURIComponent(d.openingId)}/kit`, 'PUT', { revision: o.revision, kit });
      if (!r.ok) return failed(r.data?.fields?.[0]?.message ?? r.error, 'The kit was not saved.');
      return { receipt: d.kind === 'kit' ? 'The kit is saved on the opening.' : `${d.questions.length} questions added to the kit's bank for ${d.round.name}.` };
    }
    case 'summary': {
      const read = await readJson<CandidateRead>(`${INTERVIEWS_API}/candidates/${encodeURIComponent(d.candidateId)}`);
      if (!read) return { error: 'The candidate could not be read. Nothing was saved.' };
      const before = (read.candidate.candidate.notes ?? '').trim();
      const notes = [before, `${d.title} (Milo's summary, ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}): ${d.text}`].filter(Boolean).join('\n\n');
      const r = await writeJson(`${INTERVIEWS_API}/candidates/${encodeURIComponent(d.candidateId)}/notes`, 'PUT', { notes, notesVersion: read.candidate.candidate.notesVersion });
      return r.ok ? { receipt: 'The summary is in the candidate\'s notes.' } : failed(r.error, 'The notes were not saved.');
    }
    case 'decline': {
      const reason = d.text.replace(/\s+/g, ' ').slice(0, 1000);
      const app = encodeURIComponent(d.applicationId);
      const r = d.stage === 'applied' || d.stage === 'screening' || d.stage === 'offer'
        ? await writeJson(`${INTERVIEWS_API}/applications/${app}/move`, 'POST', { move: d.stage === 'offer' ? 'decline' : 'pass', basedOn: d.basedOn, reason })
        : await writeJson(`${INTERVIEWS_API}/applications/${app}/stage`, 'POST', { decision: 'reject', basedOn: d.basedOn, reason });
      return r.ok ? { receipt: 'Recorded, with the note as the reason. Copy the note to the candidate from the stage history.' } : failed(r.error, 'The decision was not recorded.');
    }
  }
}

/**
 * The page's adapter with Milo's drafts in front of it: an instruction Milo drafts for is sent to Milo and its proposal
 * waits in the dock as a prompt (Apply / Discard); anything else runs as the page's own command, as before.
 */
export function useMiloDrafts(base: CollectionCommandAdapter, ctx: DraftContext, onApplied: () => void): { adapter: CollectionCommandAdapter; prompts: ComposerPrompt[] } {
  const [draft, setDraft] = useState<{ d: MiloDraft; n: number } | null>(null);
  const counter = useRef(0);
  const applied = useRef(onApplied);
  applied.current = onApplied;
  const { openingId, candidateId, scope } = ctx;
  const adapter = useMemo<CollectionCommandAdapter>(() => {
    const examples = [...base.examples, ...(candidateId ? MILO_DRAFT_EXAMPLES.candidate : openingId ? MILO_DRAFT_EXAMPLES.opening : [])];
    return {
      ...base, examples, does: 'commands',
      scopeNote: `${base.scopeNote} Milo drafts what you ask for here (${examples.slice(base.examples.length).map((e) => `“${e}”`).join(', ')}); nothing changes until you apply it.`,
      async execute(text: string) {
        if (!asksMilo(text)) return base.execute(text);
        const out = await requestDraft(text, { openingId, candidateId, scope });
        if (!out.ok) throw new Error(out.error);
        counter.current += 1;
        setDraft({ d: out.draft, n: counter.current });
        return { message: `Milo drafted ${out.draft.title.charAt(0).toLowerCase()}${out.draft.title.slice(1)}. Review it, then apply or discard.` };
      },
    };
  }, [base, openingId, candidateId, scope]);
  const prompts = useMemo<ComposerPrompt[]>(() => {
    if (!draft) return [];
    const { d } = draft;
    const body = d.kind === 'summary' || d.kind === 'decline' ? d.text
      : d.kind === 'questions' ? d.questions.map((q, k) => `${k + 1}. ${q.prompt}`).join('\n') : null;
    return [{
      id: `interviews-milo-draft:${draft.n}`, scope, eyebrow: 'Milo\'s draft', title: d.title, kind: 'confirm',
      question: d.lines.join(' '),
      fields: [
        ...(body ? [{ label: d.kind === 'questions' ? 'Questions' : 'Draft', value: <T size="sm" wrap className="whitespace-pre-line">{body}</T> }] : []),
        { label: 'Read from', value: d.from.join(', ') },
      ],
      options: [{ id: 'apply', label: 'Apply', emphasis: 'primary' }, { id: 'discard', label: 'Discard' }],
      onAnswer: async (a) => {
        if (a.kind !== 'confirm' || !a.confirmed) { setDraft(null); return { receipt: 'Discarded. Nothing changed.' }; }
        const out = await applyDraft(d);
        if ('error' in out) return { error: out.error };
        setDraft(null);
        applied.current();
        return out;
      },
    }];
  }, [draft, scope]);
  return { adapter, prompts };
}
