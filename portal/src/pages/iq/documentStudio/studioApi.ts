// The document studio's reads and writes (middleware routes/work-document-studio.ts),
// and the pure helpers the page uses to place a suggestion and reorder sections.
import { sendJson } from '../../../lib/writeJson';

export type DocumentStage = 'draft' | 'in-review' | 'approved';
export interface DocumentSource { kind: string; id: string; label: string; href: string }
export interface StudioReply { id: string; body: string; authorId: string; authorName: string; createdAt: string }
export interface StudioComment { id: string; quote: string; body: string; authorId: string; authorName: string; createdAt: string; resolved: boolean; resolvedBy: string | null; replies: StudioReply[] }
export interface StudioReview { id: string; reviewerId: string; reviewerName: string; requestedBy: string; requestedByName: string; due: string; state: 'requested' | 'approved' | 'changes-requested'; note: string | null; createdAt: string; decidedAt: string | null }
export interface StudioVersion { id: string; label: string; title: string; markdown: string; authorName: string; createdAt: string }
export interface Studio {
  documentId: string; stage: DocumentStage; stageLabel: string; openComments: number; template: string | null; instruction: string | null;
  sources: DocumentSource[]; comments: StudioComment[]; reviews: StudioReview[]; versions: StudioVersion[];
  projectId: string; projectName: string | null; reviewers: Array<{ id: string; name: string; onInitiative: boolean }>; me: string; deckHref: string;
}
export interface DocumentTemplate { id: string; name: string; description: string; example: string; sections: string[] }
export interface Suggestion { id: string; action: string; label: string; before: string; after: string; mode: 'replace' | 'insert-after'; note: string; sources: DocumentSource[] }
export interface StudioRow { stage: DocumentStage; stageLabel: string; openComments: number; reviewers: string[]; template: string | null }
export interface ReviewRequest { reviewId: string; documentId: string; title: string; projectId: string; projectName: string | null; requestedByName: string; due: string; note: string | null; href: string; overdue: boolean }

const base = '/api/graph';
const doc = (id: string) => `${base}/documents/${encodeURIComponent(id)}`;
export const studioUrl = (id: string) => `${doc(id)}/studio`;
export const exportMarkdownUrl = (id: string) => `${doc(id)}/export.md`;
export const templatesUrl = `${base}/document-templates`;
export const projectStudioUrl = (projectId: string) => `${base}/projects/${encodeURIComponent(projectId)}/workspace-documents/studio`;
export const myReviewsUrl = `${base}/document-reviews/mine`;
export const searchUrl = (q: string) => `${base}/workspace-documents/search?${new URLSearchParams({ q })}`;

export const draftDocument = (projectId: string, body: { instruction?: string; template?: string; workItemId?: string | null }) =>
  sendJson<{ document: { id: string; href: string; title: string }; note: string; sources: DocumentSource[] }>(`${base}/projects/${encodeURIComponent(projectId)}/workspace-documents/draft`, 'POST', body);
export const askAgent = (id: string, body: { action?: string; instruction?: string; selection: string; markdown: string }) =>
  sendJson<{ suggestion: Suggestion }>(`${doc(id)}/assist`, 'POST', body);
export const addComment = (id: string, quote: string, body: string) => sendJson<Studio>(`${doc(id)}/comments`, 'POST', { quote, body });
export const replyToComment = (id: string, commentId: string, body: string) => sendJson<Studio>(`${doc(id)}/comments/${encodeURIComponent(commentId)}/replies`, 'POST', { body });
export const resolveComment = (id: string, commentId: string, resolved: boolean) => sendJson<Studio>(`${doc(id)}/comments/${encodeURIComponent(commentId)}`, 'PATCH', { resolved });
export const requestReview = (id: string, reviewerId: string, due: string, note: string) => sendJson<Studio>(`${doc(id)}/reviews`, 'POST', { reviewerId, due, note });
export const answerReview = (id: string, reviewId: string, state: 'approved' | 'changes-requested', note: string) => sendJson<Studio>(`${doc(id)}/reviews/${encodeURIComponent(reviewId)}`, 'PATCH', { state, note });
export const setStage = (id: string, stage: DocumentStage) => sendJson<Studio>(`${doc(id)}/stage`, 'PATCH', { stage });
export const saveVersion = (id: string, label: string) => sendJson<Studio>(`${doc(id)}/versions`, 'POST', { label });
export const restoreVersion = (id: string, versionId: string) => sendJson<{ studio: Studio }>(`${doc(id)}/versions/${encodeURIComponent(versionId)}/restore`, 'POST', {});
export const recordDecision = (projectId: string, statement: string, context: string) =>
  sendJson<{ id: string }>(`${base}/decisions`, 'POST', { initiativeId: projectId, statement, state: 'waiting', source: 'manual', context });

export const stageTone = (stage: DocumentStage) => stage === 'approved' ? 'success' as const : stage === 'in-review' ? 'info' as const : 'neutral' as const;

// ─── Placing text ────────────────────────────────────────────────────────────

/** A line of Markdown without its syntax, for matching what a reader selected in the rendered page. */
const plain = (line: string) => line.replace(/^\s{0,3}(#{1,6}\s+|[-*]\s+(\[[ x]\]\s+)?|\d+\.\s+|>\s?)/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`|]/g, '').replace(/\s+/g, ' ').trim();

/** Where a selection made in the rendered page sits in the Markdown: whole lines, so a list stays a list. */
export function locate(markdown: string, selected: string): { from: number; to: number } | null {
  const want = selected.split('\n').map(plain).filter(Boolean);
  if (!want.length) return null;
  const exact = markdown.indexOf(selected.trim());
  const lines = markdown.split('\n');
  const offsets: number[] = []; let at = 0;
  for (const line of lines) { offsets.push(at); at += line.length + 1; }
  const lineOf = (pos: number) => { let i = 0; while (i + 1 < offsets.length && offsets[i + 1]! <= pos) i++; return i; };
  let first = -1, last = -1;
  if (exact >= 0) { first = lineOf(exact); last = lineOf(exact + selected.trim().length - 1); }
  else {
    const head = want[0]!.slice(0, 40), tail = want[want.length - 1]!.slice(-40);
    first = lines.findIndex(l => plain(l).includes(head));
    if (first < 0) return null;
    last = first;
    for (let i = first; i < lines.length; i++) if (plain(lines[i]!).includes(tail)) { last = i; break; }
  }
  return { from: offsets[first]!, to: offsets[last]! + lines[last]!.length };
}

/** Insert a block after a point, or before the page's Sources list when there is no point. */
export function insertionPoint(markdown: string, after: number | null): number {
  if (after !== null) return after;
  const sources = markdown.search(/^## Sources\s*$/m);
  return sources >= 0 ? Math.max(0, sources - 1) : markdown.length;
}

export function applySuggestion(markdown: string, suggestion: Suggestion, range: { from: number; to: number } | null): string {
  if (suggestion.mode === 'replace' && range) return markdown.slice(0, range.from) + suggestion.after + markdown.slice(range.to);
  const at = insertionPoint(markdown, range ? range.to : null);
  return `${markdown.slice(0, at).trimEnd()}\n\n${suggestion.after.trim()}\n\n${markdown.slice(at).trimStart()}`.trimEnd() + '\n';
}

// ─── Sections ────────────────────────────────────────────────────────────────

export interface Section { id: string; heading: string; level: number; from: number; to: number }
/** The page's `##` sections, each running to the next `##` (the preamble before the first is not a section). */
export function sections(markdown: string): Section[] {
  const out: Section[] = [];
  const re = /^(#{2,3})\s+(.+)$/gm; let m: RegExpExecArray | null;
  while ((m = re.exec(markdown))) out.push({ id: `s${out.length}`, heading: m[2]!.trim(), level: m[1]!.length, from: m.index, to: markdown.length });
  const top = out.filter(s => s.level === 2);
  for (let i = 0; i < top.length; i++) top[i]!.to = top[i + 1]?.from ?? markdown.length;
  for (const s of out) if (s.level === 3) s.to = out.find(o => o.from > s.from && o.level <= 3)?.from ?? top.find(t => t.from > s.from)?.from ?? markdown.length;
  return out;
}
/** Move a top-level section to before another (or to the end when `before` is null). */
export function moveSection(markdown: string, id: string, beforeId: string | null): string {
  const top = sections(markdown).filter(s => s.level === 2);
  const moving = top.find(s => s.id === id);
  if (!moving || id === beforeId) return markdown;
  const head = markdown.slice(0, top[0]!.from);
  const blocks = top.map(s => ({ id: s.id, text: markdown.slice(s.from, s.to).trimEnd() }));
  const rest = blocks.filter(b => b.id !== id), block = blocks.find(b => b.id === id)!;
  const at = beforeId ? rest.findIndex(b => b.id === beforeId) : rest.length;
  rest.splice(at < 0 ? rest.length : at, 0, block);
  return `${head}${rest.map(b => b.text).join('\n\n')}\n`;
}

/** Paragraph-level pairs between two versions, for the library ChangeDiff. */
export function diffPairs(before: string, after: string): Array<{ before: string; after: string }> {
  const a = before.split(/\n{2,}/).map(s => s.trim()).filter(Boolean), b = after.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
  const inA = new Set(a), inB = new Set(b);
  const removed = a.filter(x => !inB.has(x)), added = b.filter(x => !inA.has(x));
  const pairs: Array<{ before: string; after: string }> = [];
  for (let i = 0; i < Math.max(removed.length, added.length); i++) pairs.push({ before: removed[i] ?? '', after: added[i] ?? '' });
  return pairs;
}

/** The text a "Decision" or "Recommendation" section records, for the card that sends it to Work. */
export function decisionIn(markdown: string): { statement: string; context: string } | null {
  const s = sections(markdown).find(x => /^(decision|recommendation)$/i.test(x.heading));
  if (!s) return null;
  const body = markdown.slice(s.from, s.to).replace(/^#+.*\n/, '').trim();
  const statement = (body.match(/^[^.!?\n]+[.!?]?/)?.[0] ?? '').replace(/[*_]/g, '').trim();
  if (!statement || /^not yet taken/i.test(statement)) return null;
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1]?.replace(/^(Proposal|Decision):\s*/i, '') ?? '';
  return { statement: (title ? `${title}: ${statement}` : statement).slice(0, 280), context: body.slice(0, 1000) };
}
