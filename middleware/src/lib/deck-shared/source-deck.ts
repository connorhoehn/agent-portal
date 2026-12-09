// A deck from anything (ledger K-1): ONE drafter for every kind of source.
//
// A source reader (source-readers.ts, one small function per kind) reads the
// record the way its own page does, with that page's read rule, and returns a
// `SourceDigest`: the record's real facts sorted by what they are (a headline
// number, figures, dated steps, two options, risks, a decision in someone's
// words, people, steps, a table of numbers, detail). This file turns a digest
// into a deck. It never invents a number: every value on a slide is one the
// reader put in the digest, and every slide cites the record (or the
// sub-record) its facts came from, so the Sources slide lists them.
//
// The layout follows the content, never a run of title-and-bullets slides: a
// headline figure is a big number, two options a comparison, dates a timeline,
// risks icon cards, a decision a quote, steps a process, numbers a table.
//
// Audience and length are instructions, not form fields: "for the steering
// group, five slides" or "for engineers, with the detail" (`parseDeckBrief`).
// The audience picks which slides rank first and the style; the length keeps
// the best N (title and closing included; the Sources slide is extra).

import {
  validateDeckSpec, type DeckChart, type DeckSlide, type DeckSource, type DeckSpec,
} from '@connorhoehn/realtime-modules/deck';
import type { DeckStyle } from '@connorhoehn/realtime-modules/deck/layout';
import type { Request } from 'express';
import { clip } from './plan.js';
import { withSourcesSlide } from './sources-slide.js';
import { withDeckStyle, type DeckHostTenant } from './themes.js';
import { iconFor } from './offline-proposer.js';

export const SOURCE_KINDS = [
  'document', 'thread', 'meeting', 'run-report', 'pipeline-run', 'workflow',
  'team-review', 'assessment-report', 'debrief', 'access-review',
] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const isSourceKind = (v: unknown): v is SourceKind => typeof v === 'string' && (SOURCE_KINDS as readonly string[]).includes(v);

/** What a kind is called on a slide's eyebrow and in the decks list ("Made from a pipeline run"). */
export const SOURCE_KIND_LABEL: Readonly<Record<SourceKind, string>> = {
  document: 'Document', thread: 'Conversation', meeting: 'Meeting', 'run-report': 'Run report', 'pipeline-run': 'Pipeline run',
  workflow: 'Workflow', 'team-review': 'Team review', 'assessment-report': 'Assessment report', debrief: 'Candidate debrief',
  'access-review': 'Access review',
};

interface Cited { src?: DeckSource }
export interface DigestFigure extends Cited { value: string; label: string; delta?: string; context?: string }

/** A record's facts, sorted by what they are. Every field but the first four is optional: a reader fills what its record has. */
export interface SourceDigest {
  kind: SourceKind;
  /** The record's own name ("Northstar onboarding review"). */
  title: string;
  /** The main citation: the record itself. */
  record: DeckSource;
  /** Two to six short lines that say what the record is about, most important first. */
  summary: string[];
  /** One line under the title ("Pipeline run · 3 December 2026"). */
  subtitle?: string;
  /** The one number the record is about. */
  headline?: DigestFigure & { title?: string; story?: string[] };
  /** Two to four figures. */
  figures?: DigestFigure[];
  figuresTitle?: string;
  chart?: Cited & { title: string; chart: DeckChart; figures?: DigestFigure[] };
  /** Dated steps, oldest first (three or more make a timeline). */
  dates?: Array<{ date: string; label: string; detail?: string }> & Cited;
  datesTitle?: string;
  /** Two options weighed against each other. */
  options?: Cited & { title?: string; left: { title: string; points: string[] }; right: { title: string; points: string[] }; verdict?: string };
  /** Risks, gaps or concerns (three or four make cards; fewer go to the summary). */
  risks?: Array<{ title: string; text: string }>;
  risksTitle?: string;
  risksSrc?: DeckSource;
  /** A decision or verdict, in the words it was recorded in. */
  decision?: Cited & { text: string; by: string; title?: string };
  /** Other words worth quoting. */
  quotes?: Array<Cited & { text: string; by: string }>;
  people?: Array<{ name: string; role: string; detail?: string }>;
  peopleTitle?: string;
  /** Steps in order (three to five make a process). */
  steps?: Array<{ title: string; text?: string }>;
  stepsTitle?: string;
  /** The numbers as a table (engineers, and the appendix). */
  table?: Cited & { title: string; header: string[]; rows: string[][] };
  /** Detail slides for a technical audience. */
  detail?: Array<Cited & { title: string; lines: string[] }>;
  /** What happens next (closing slide). */
  nextSteps?: string[];
  /** Who to ask (closing slide's contact). */
  contact?: string;
}

export interface SourceReader {
  kind: SourceKind;
  tenant: DeckHostTenant;
  /** The record's digest when this caller may read it (the record's own page rule), else null (answered as not found). */
  read(req: Request, id: string): Promise<SourceDigest | null>;
  /** The portal path of the record's page (for the decks list's "made from" link). */
  href(id: string): string;
}

const readers = new Map<string, SourceReader>();
export function registerSourceReader(r: SourceReader): void { readers.set(`${r.tenant}:${r.kind}`, r); }
export function sourceReader(tenant: DeckHostTenant, kind: SourceKind): SourceReader | null { return readers.get(`${tenant}:${kind}`) ?? null; }
export function sourceKindsFor(tenant: DeckHostTenant): SourceKind[] { return [...readers.values()].filter((r) => r.tenant === tenant).map((r) => r.kind); }

// ─── The brief: audience and length, from words ──────────────────────────────

export const DECK_AUDIENCES = ['team', 'steering', 'engineers', 'everyone'] as const;
export type DeckAudience = typeof DECK_AUDIENCES[number];
export interface DeckBrief { audience: DeckAudience; length: number | null; detail: boolean }

const NUMBER_WORDS: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const AUDIENCE_LABEL: Record<DeckAudience, string> = { team: 'the team', steering: 'the steering group', engineers: 'engineers', everyone: 'everyone' };
const AUDIENCE_STYLE: Record<DeckAudience, DeckStyle> = { team: 'bold', steering: 'corporate', engineers: 'minimal', everyone: 'playful' };

/** "for the steering group, five slides" → { audience: 'steering', length: 5 }. Words it does not know leave the defaults. */
export function parseDeckBrief(text: string | undefined, fallback: Partial<DeckBrief> = {}): DeckBrief {
  const t = (text ?? '').toLowerCase();
  const audience: DeckAudience =
    /steer|exec|leadership|board|sponsor|director|vp\b|management/.test(t) ? 'steering'
      : /engineer|developer|technical|tech team|\bdevs?\b|architect/.test(t) ? 'engineers'
        : /all[- ]hands|everyone|whole (company|org)|company|town ?hall/.test(t) ? 'everyone'
          : /\bteam\b/.test(t) ? 'team' : fallback.audience ?? 'team';
  const n = /\b(\d{1,2}|three|four|five|six|seven|eight|nine|ten|twelve)[- ]slides?\b/.exec(t);
  const length = n ? (NUMBER_WORDS[n[1]!] ?? Number(n[1])) : /\b(short|brief|quick|one[- ]pager)\b/.test(t) ? 4 : fallback.length ?? null;
  const detail = /with (the |all the )?detail|detailed|in depth|deep[- ]dive|with the numbers|full/.test(t) || (fallback.detail ?? audience === 'engineers');
  return { audience, length: length ? Math.max(3, Math.min(20, length)) : null, detail };
}
export const audienceLabel = (a: DeckAudience): string => AUDIENCE_LABEL[a];

// ─── Composing ───────────────────────────────────────────────────────────────

type Candidate = { slide: Omit<DeckSlide, 'sources'> & { sources?: DeckSource[] }; weight: Record<DeckAudience, number>; order: number; detail?: boolean };
const W = (team: number, steering: number, engineers: number, everyone: number): Record<DeckAudience, number> => ({ team, steering, engineers, everyone });

const c = (s: string | undefined, n: number): string => clip((s ?? '').replace(/\s+/g, ' ').trim(), n);
const fig = (f: DigestFigure) => ({ value: c(f.value, 12), label: c(f.label, 60), ...(f.delta ? { delta: c(f.delta, 24) } : {}), ...(f.context ? { context: c(f.context, 80) } : {}) });
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'slide';

/** Every slide the digest could fill, with how much each audience wants it and where it sits in the story. */
function candidates(d: SourceDigest, brief: DeckBrief): Candidate[] {
  const out: Candidate[] = [];
  const kind = SOURCE_KIND_LABEL[d.kind];
  const summary = d.summary.filter(Boolean);
  if (d.headline) {
    const h = d.headline;
    out.push({ order: 10, weight: W(9, 10, 6, 10), slide: {
      id: 'headline', layout: 'big-number', title: c(h.title ?? h.label, 120), eyebrow: c(kind, 60),
      figures: [{ ...fig(h), context: c(h.context ?? h.label, 80) }],
      bullets: (h.story ?? summary.slice(0, 2)).slice(0, 3).map((b) => c(b, 200)), sources: h.src ? [h.src] : undefined,
    } });
  }
  if (summary.length) {
    // The summary as cards when it has three or four short points; as the points of a slide otherwise.
    const asCards = summary.length >= 3 && summary.length <= 4 && summary.every((s) => s.length <= 150);
    out.push({ order: 20, weight: W(8, 7, 6, 8), slide: asCards
      ? { id: 'summary', layout: 'cards', title: 'What it comes down to', items: summary.slice(0, 4).map((s, i) => itemOf(s, i)) }
      : { id: 'summary', layout: 'bullets', title: 'In short', bullets: summary.slice(0, 6).map((s) => c(s, 200)) } });
  }
  if (d.figures && d.figures.length >= 2) {
    out.push({ order: 30, weight: W(8, 9, 7, 7), slide: { id: 'figures', layout: 'key-figures', title: c(d.figuresTitle ?? 'The numbers', 120), figures: d.figures.slice(0, 4).map(fig), sources: srcOf(d.figures) } });
  }
  if (d.chart) {
    const figs = d.chart.figures && d.chart.figures.length >= 2 ? d.chart.figures.slice(0, 3).map(fig) : null;
    out.push({ order: 35, weight: W(6, 6, 8, 5), slide: figs
      ? { id: 'chart', layout: 'kpi', title: c(d.chart.title, 120), figures: figs, chart: d.chart.chart, sources: d.chart.src ? [d.chart.src] : undefined }
      : { id: 'chart', layout: 'chart', title: c(d.chart.title, 120), chart: d.chart.chart, sources: d.chart.src ? [d.chart.src] : undefined } });
  }
  if (d.dates && d.dates.length >= 3) {
    out.push({ order: 40, weight: W(7, 7, 6, 8), slide: {
      id: 'timeline', layout: 'timeline', title: c(d.datesTitle ?? 'How it unfolded', 120),
      timeline: d.dates.slice(-6).map((s) => ({ date: c(s.date, 16), label: c(s.label, 40), ...(s.detail ? { detail: c(s.detail, 80) } : {}) })),
      sources: d.dates.src ? [d.dates.src] : undefined,
    } });
  }
  if (d.steps && d.steps.length >= 3) {
    out.push({ order: 45, weight: W(6, 3, 8, 6), slide: {
      id: 'process', layout: 'process', title: c(d.stepsTitle ?? 'How it works', 120),
      items: d.steps.slice(0, 5).map((s, i) => ({ title: c(s.title, 40), ...(s.text ? { text: c(s.text, 140) } : {}), icon: iconFor(`${s.title} ${s.text ?? ''}`, i) })),
    } });
  }
  if (d.options) {
    const o = d.options;
    const side = (s: { title: string; points: string[] }) => ({ title: c(s.title, 40), points: (s.points.length ? s.points : ['Not recorded']).slice(0, 5).map((p) => c(p, 120)) });
    out.push({ order: 50, weight: W(7, 10, 7, 6), slide: {
      id: 'options', layout: 'comparison', title: c(o.title ?? `${o.left.title} or ${o.right.title}?`, 120),
      comparison: { left: side(o.left), right: side(o.right), ...(o.verdict ? { verdict: c(o.verdict, 140) } : {}) }, sources: o.src ? [o.src] : undefined,
    } });
  }
  if (d.risks && d.risks.length) {
    const rs = d.risks.slice(0, 4);
    out.push({ order: 60, weight: W(7, 9, 7, 5), slide: rs.length >= 3
      ? { id: 'risks', layout: 'cards', title: c(d.risksTitle ?? 'What could go wrong', 120), items: rs.map((r, i) => ({ title: c(r.title, 40), text: c(r.text, 140), icon: iconFor(`${r.title} ${r.text}`, i) })), sources: d.risksSrc ? [d.risksSrc] : undefined }
      : { id: 'risks', layout: 'bullets', title: c(d.risksTitle ?? 'What to watch', 120), bullets: rs.map((r) => c(`${r.title}: ${r.text}`, 200)), sources: d.risksSrc ? [d.risksSrc] : undefined } });
  }
  if (d.decision) {
    out.push({ order: 70, weight: W(8, 10, 5, 9), slide: {
      id: 'decision', layout: 'big-quote', title: c(d.decision.title ?? 'What was decided', 120),
      quote: { text: c(d.decision.text, 400), by: c(d.decision.by, 80) }, sources: d.decision.src ? [d.decision.src] : undefined,
    } });
  }
  for (const [i, q] of (d.quotes ?? []).slice(0, 2).entries()) {
    out.push({ order: 72 + i, weight: W(5, 3, 3, 7), slide: { id: `quote-${i + 1}`, layout: 'quote', title: 'In their words', quote: { text: c(q.text, 400), by: c(q.by, 80) }, sources: q.src ? [q.src] : undefined } });
  }
  if (d.people && d.people.length >= 2) {
    out.push({ order: 80, weight: W(5, 4, 3, 7), slide: {
      id: 'people', layout: 'people', title: c(d.peopleTitle ?? 'Who was involved', 120),
      people: d.people.slice(0, 8).map((p) => ({ name: c(p.name, 40), role: c(p.role, 48), ...(p.detail ? { detail: c(p.detail, 80) } : {}) })),
    } });
  }
  if (d.table && d.table.rows.length) {
    const cols = d.table.header.slice(0, 5);
    out.push({ order: 85, detail: true, weight: W(4, 2, 9, 2), slide: {
      id: 'table', layout: 'table', title: c(d.table.title, 120),
      table: { header: cols.map((h) => c(h, 40)), rows: d.table.rows.slice(0, 8).map((r) => cols.map((_, j) => c(r[j] ?? '', 40))) }, sources: d.table.src ? [d.table.src] : undefined,
    } });
  }
  for (const [i, x] of (d.detail ?? []).slice(0, 3).entries()) {
    if (!x.lines.length) continue;
    out.push({ order: 90 + i, detail: true, weight: W(3, 1, 8, 1), slide: { id: `detail-${slug(x.title)}`, layout: 'bullets', title: c(x.title, 120), eyebrow: 'Detail', bullets: x.lines.slice(0, 6).map((l) => c(l, 200)), sources: x.src ? [x.src] : undefined } });
  }
  if (!brief.detail) for (const x of out) if (x.detail) x.weight[brief.audience] = Math.min(x.weight[brief.audience], 3);
  return out;
}

function itemOf(text: string, i: number) {
  const m = /^(.{2,40}?)\s*(?::|\s[—–-]\s)\s*(.+)$/.exec(text);
  if (m) return { title: c(m[1], 40), text: c(m[2], 140), icon: iconFor(text, i) };
  const words = text.split(/\s+/);
  return words.length <= 5 ? { title: c(text, 40), icon: iconFor(text, i) } : { title: c(words.slice(0, 4).join(' '), 40), text: c(text, 140), icon: iconFor(text, i) };
}
const srcOf = (xs: Cited[]): DeckSource[] | undefined => { const s = xs.map((x) => x.src).filter((x): x is DeckSource => !!x); return s.length ? [...new Map(s.map((x) => [x.documentId + (x.anchor ?? ''), x])).values()].slice(0, 10) : undefined; };

const DEFAULT_LENGTH: Record<DeckAudience, number> = { team: 7, steering: 6, engineers: 9, everyone: 6 };

export interface ComposedDeck { spec: DeckSpec; brief: DeckBrief; dropped: string[] }

/** The deck for `brief` from a digest: title, the best slides for the audience in story order, a closing slide, and the Sources slide. */
export function composeSourceDeck(d: SourceDigest, brief: DeckBrief, tenant: DeckHostTenant): ComposedDeck {
  const length = brief.length ?? DEFAULT_LENGTH[brief.audience];
  const all = candidates(d, brief);
  const room = Math.max(1, length - 2);
  const ranked = [...all].sort((a, b) => b.weight[brief.audience] - a.weight[brief.audience] || a.order - b.order);
  const kept = ranked.slice(0, room).sort((a, b) => a.order - b.order);
  const dropped = ranked.slice(room).map((x) => x.slide.id);
  const kind = SOURCE_KIND_LABEL[d.kind];
  const title: DeckSlide = {
    id: 'title', layout: 'title', title: c(d.title, 120), eyebrow: c(`${kind} · for ${AUDIENCE_LABEL[brief.audience]}`, 60),
    bullets: d.subtitle ? [c(d.subtitle, 200)] : [], sources: [d.record],
    notes: c(`Made from the ${kind.toLowerCase()} "${d.title}". ${d.summary[0] ?? ''}`, 2000),
  };
  if (!title.bullets?.length) delete title.bullets;
  const next = (d.nextSteps ?? []).filter(Boolean).slice(0, 3).map((s) => c(s, 120));
  const closing: DeckSlide = {
    id: 'closing', layout: 'closing', title: next.length ? 'What happens next' : 'Questions',
    closing: { line: c(next.length ? `${d.title}: the next steps` : `Ask about ${d.title}`, 100), ...(next.length ? { nextSteps: next } : {}), ...(d.contact ? { contact: c(d.contact, 100) } : {}) },
    sources: [d.record],
  };
  const slides: DeckSlide[] = [title, ...kept.map((x) => ({ ...x.slide, sources: x.slide.sources?.length ? x.slide.sources : [d.record] }) as DeckSlide), closing];
  const spec = withSourcesSlide({
    title: c(d.title, 120), subtitle: c(`${kind} deck for ${AUDIENCE_LABEL[brief.audience]}`, 200),
    theme: withDeckStyle({ ref: tenant }, AUDIENCE_STYLE[brief.audience], tenant), slides,
  });
  return { spec, brief: { ...brief, length }, dropped };
}

/** The composed deck, checked by the format; a slide the format refuses is dropped and named rather than failing the whole deck. */
export function draftSourceDeck(d: SourceDigest, brief: DeckBrief, tenant: DeckHostTenant): { spec: DeckSpec; warnings: string[] } {
  const { spec } = composeSourceDeck(d, brief, tenant);
  const warnings: string[] = [];
  let slides = spec.slides;
  for (const slide of spec.slides) {
    const one = validateDeckSpec({ title: 'probe', slides: [slide] });
    if (!one.ok) { warnings.push(`Left out "${typeof slide.title === 'string' ? slide.title : slide.id}": ${one.errors[0]}`); slides = slides.filter((s) => s !== slide); }
  }
  const checked = validateDeckSpec({ ...spec, slides });
  if (!checked.ok) throw new Error(`the drafted deck is not valid: ${checked.errors.slice(0, 3).join('; ')}`);
  return { spec: checked.spec, warnings };
}

/** The numbers of a deck as one table (the appendix): every figure, chart value and table row its slides already show. */
export function numbersOf(spec: DeckSpec): string[][] {
  const rows: string[][] = [];
  const t = (x: unknown) => (typeof x === 'string' ? x : Array.isArray(x) ? x.map((r) => (r as { text?: string }).text ?? '').join('') : '');
  for (const s of spec.slides) {
    for (const f of s.figures ?? []) rows.push([c(f.label, 40), c(f.value, 40), c(t(s.title), 40)]);
    if (s.chart) s.chart.labels.forEach((l, i) => s.chart!.series.forEach((se) => rows.push([c(`${l}${s.chart!.series.length > 1 ? ` (${se.name})` : ''}`, 40), String(se.values[i] ?? ''), c(t(s.title), 40)])));
    for (const st of s.funnel ?? []) rows.push([c(st.label, 40), c(st.value, 40), c(t(s.title), 40)]);
  }
  return rows;
}
