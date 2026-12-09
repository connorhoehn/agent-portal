// The deterministic proposer's longer reach (ledger K-1): what the local mock and a
// refused spend answer when a person types an instruction under a deck.
//
// One instruction may carry several edits ("add a slide on risks after this one,
// then switch to the editorial style"): it is split into clauses, each clause is
// read on its own, and the operations are joined in order. A slide added earlier
// in the same instruction is "it" or "this one" for the clauses after it (it is
// named by a `new-<n>` handle the operations contract resolves).
//
// A follow-up refines the proposal still waiting for Apply: "also …" adds to it,
// "… instead" replaces its last edit, "drop the last one" takes an edit out, and
// any other instruction is added to it. The composer sends the waiting proposal
// as `previous`; nothing is saved until the person applies the whole list.
//
// Words written here are structural (titles from what the person said, bullets
// moved between layouts, starter prompts for a new slide): never figures.

import type { DeckOutline, ProposeInput } from './propose.js';

type Rec = Record<string, unknown>;
type Slide = DeckOutline['slides'][number];

export interface PreviousProposal { instruction: string; operations: Rec[] }

interface Ctx {
  outline: DeckOutline;
  /** The slide "this" and "it" mean: the selected slide, or the one this instruction just added. */
  current: string | null;
  /** Handles minted for slides added by this instruction. */
  refs: number;
  /** Slide ids the earlier clauses of this instruction touched, last first. */
  touched: string[];
  /** Said after the reply: what a clause understood but had nothing to do for. */
  notes: string[];
}

const cap = (s: string, n: number): string => {
  const t = s.trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n + 1).replace(/\s+\S*$/, '').replace(/[,;:\s-]+$/, '');
  return cut || t.slice(0, n);
};
const sentence = (s: string): string => s.trim().replace(/^./, (c) => c.toUpperCase());
const strip = (s: string): string => s.trim().replace(/^["'“‘](.*)["'”’]$/, '$1').replace(/[.!?]+$/, '').trim();
const titleCase = (s: string): string => sentence(strip(s));

const isRef = (s: string | null): boolean => !!s && /^new-[a-z0-9-]+$/.test(s);

function slideAt(ctx: Ctx, said: string | undefined): string | null {
  const s = (said ?? '').trim().toLowerCase().replace(/^the\s+/, '').replace(/\s+slide$/, '').replace(/[.,]+$/, '');
  if (!s || /^(?:this|this one|it|that|that one|this slide|these bullets|the bullets|these|them|here)$/.test(s)) return ctx.current;
  if (/^(?:the\s+)?(?:new|last added|one (?:I|you) just added)(?:\s+one)?$/.test(s)) return ctx.touched.find(isRef) ?? ctx.current;
  if (/^(?:last|the last|end)$/.test(s)) return ctx.outline.slides.at(-1)?.slideId ?? null;
  if (/^(?:first|the first|start|cover)$/.test(s)) return ctx.outline.slides[0]?.slideId ?? null;
  const n = /^(?:slide\s*)?(\d{1,2})$/.exec(s);
  if (n) return ctx.outline.slides[Number(n[1]) - 1]?.slideId ?? null;
  const hit = ctx.outline.slides.find((x) => x.title.toLowerCase().includes(s)) ?? ctx.outline.slides.find((x) => x.layout === s.replace(/\s+/g, '-'));
  return hit?.slideId ?? null;
}
const slideOf = (ctx: Ctx, id: string | null): Slide | undefined => (id ? ctx.outline.slides.find((s) => s.slideId === id) : undefined);

const LAYOUT_WORDS: Readonly<Record<string, string>> = {
  kpi: 'kpi', 'key figures': 'key-figures', 'key figure': 'key-figures', figures: 'key-figures', numbers: 'key-figures', 'big number': 'big-number',
  'two column': 'two-column', 'two columns': 'two-column', columns: 'two-column', 'image text': 'image-text', 'big quote': 'big-quote', 'full image': 'image-full',
  steps: 'process', 'process flow': 'process', flow: 'process', roadmap: 'timeline', plan: 'timeline', schedule: 'timeline', grid: 'cards', card: 'cards',
  list: 'bullets', 'bullet list': 'bullets', bullet: 'bullets', 'title slide': 'title', cover: 'title', divider: 'section', 'thank you': 'closing',
  'section divider': 'section', team: 'people', comparison: 'comparison', compare: 'comparison', '2x2': 'matrix', quadrant: 'matrix', pictures: 'image',
};
const LAYOUTS = [
  'title', 'section', 'bullets', 'two-column', 'chart', 'quote', 'image', 'key-figures', 'table', 'comparison', 'timeline', 'agenda', 'closing',
  'big-quote', 'process', 'cards', 'matrix', 'big-number', 'image-text', 'image-full', 'people', 'funnel', 'kpi',
];
function layoutFrom(words: string): string | null {
  const w = words.trim().toLowerCase().replace(/^(?:an?|the)\s+/, '').replace(/\s+(?:slide|layout|view)$/, '').replace(/\s+/g, ' ');
  if (LAYOUT_WORDS[w]) return LAYOUT_WORDS[w]!;
  const dashed = w.replace(/ /g, '-');
  if (LAYOUTS.includes(dashed)) return dashed;
  const plural = dashed.replace(/s$/, '');
  return LAYOUTS.includes(plural) ? plural : null;
}

// ── tightening ───────────────────────────────────────────────────────────────

const WORDY: ReadonlyArray<[RegExp, string]> = [
  [/\bin order to\b/gi, 'to'], [/\bis able to\b/gi, 'can'], [/\bare able to\b/gi, 'can'], [/\bat this point in time\b/gi, 'now'],
  [/\bdue to the fact that\b/gi, 'because'], [/\ba number of\b/gi, 'several'], [/\bwe are going to\b/gi, 'we will'], [/\bis going to\b/gi, 'will'],
  [/\bit is important to note that\s*/gi, ''], [/\bplease note that\s*/gi, ''], [/\bin terms of\b/gi, 'for'], [/\bwith regard to\b/gi, 'on'],
  [/\bfor the purpose of\b/gi, 'for'], [/\bprior to\b/gi, 'before'], [/\bsubsequent to\b/gi, 'after'], [/\bin the event that\b/gi, 'if'],
  [/\bthe majority of\b/gi, 'most'], [/\bmake a decision\b/gi, 'decide'], [/\bin addition,?\s*/gi, ''], [/\bas well as\b/gi, 'and'],
  [/\b(?:very|really|actually|basically|currently|just|quite|simply|essentially|overall|significantly)\s+/gi, ''],
  [/\s*\([^)]{0,80}\)/g, ''],
];
/** The same words, shorter: wordy phrases replaced, fillers dropped, a long sentence cut at its dash or semicolon. */
export function tighten(text: string, maxWords = 14): string {
  let out = text;
  for (const [re, to] of WORDY) out = out.replace(re, to);
  out = out.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:])/g, '$1').trim();
  if (out.split(/\s+/).length > maxWords) {
    const head = out.split(/\s+[—–-]\s+|;\s+|:\s+/)[0]!;
    if (head.split(/\s+/).length >= 3) out = head;
  }
  if (out.split(/\s+/).length > maxWords) {
    const comma = out.split(/,\s+/)[0]!;
    if (comma.split(/\s+/).length >= 4) out = comma;
  }
  out = out.replace(/[.;,]+$/, '').trim();
  return out ? sentence(out) : text;
}

// ── turning bullets into another layout ──────────────────────────────────────

const ICON_BY_WORD: ReadonlyArray<[RegExp, string]> = [
  [/risk|threat|danger|fail|incident|outage/i, 'triangle-alert'], [/security|secur|privacy|access|permission/i, 'shield-check'],
  [/cost|spend|budget|money|price|\$/i, 'coins'], [/customer|user|people|team|hire|staff/i, 'users'], [/ship|launch|release|deliver|go live/i, 'rocket'],
  [/data|database|store|record/i, 'database'], [/time|deadline|late|slip|date|week|month/i, 'clock'], [/goal|target|aim|objective/i, 'target'],
  [/grow|increase|up|improv|faster/i, 'trending-up'], [/drop|decreas|down|slow/i, 'trending-down'], [/decid|agree|approv|sign/i, 'handshake'],
  [/test|check|review|audit|verif/i, 'list-checks'], [/plan|roadmap|milestone|phase/i, 'milestone'], [/learn|train|skill/i, 'graduation-cap'],
  [/idea|insight|theme|why/i, 'lightbulb'], [/code|build|engineer|api/i, 'code'], [/talk|chat|message|feedback|interview/i, 'message-square'],
];
export const iconFor = (text: string, i: number): string => ICON_BY_WORD.find(([re]) => re.test(text))?.[1] ?? (['target', 'lightbulb', 'rocket', 'users', 'flag'][i % 5]!);

/** A bullet as a titled item: the words before its colon or dash, or its first few words. */
function asItem(bullet: string, i: number): { title: string; text?: string; icon: string } {
  const b = tighten(strip(bullet), 16);
  if (b.length <= 40) return { title: b, icon: iconFor(b, i) };
  const m = /^(.{2,40}?)\s*(?::|\s[—–-]\s)\s*(.+)$/.exec(b);
  if (m) return { title: cap(m[1]!, 40), text: cap(m[2]!, 140), icon: iconFor(b, i) };
  const words = b.split(/\s+/);
  if (words.length <= 5) return { title: cap(b, 40), icon: iconFor(b, i) };
  return { title: cap(words.slice(0, 4).join(' '), 40), text: cap(sentence(words.slice(4).join(' ')), 140), icon: iconFor(b, i) };
}
const DATE_HEAD = /^((?:Q[1-4]|H[12])(?:\s*\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:\s+\d{1,4})?|week\s*\d+|wk\s*\d+|day\s*\d+|phase\s*\d+|step\s*\d+|month\s*\d+|\d{4}(?:-\d{2})?(?:-\d{2})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|now|next|later|today|then)\b\s*[:—–-]?\s*/i;
function asStep(bullet: string, i: number, n: number): { date: string; label: string; detail?: string } {
  const b = tighten(strip(bullet), 16);
  const d = DATE_HEAD.exec(b);
  const rest = d ? b.slice(d[0].length) : b;
  const date = d ? cap(sentence(d[1]!), 16) : n <= 3 ? (['Now', 'Next', 'Later'][i] ?? `Step ${i + 1}`) : `Step ${i + 1}`;
  const item = asItem(rest || b, i);
  return { date, label: item.title, ...(item.text ? { detail: cap(item.text, 80) } : {}) };
}

/** What `layout` holds when the slide's bullets are carried into it; null when the server's own carry is enough. */
function fieldsFromBullets(layout: string, bullets: readonly string[], slide?: Slide): Rec | null {
  const b = bullets.map(strip).filter(Boolean);
  if (!b.length) return null;
  switch (layout) {
    case 'timeline': return { timeline: b.slice(0, 6).map((x, i, all) => asStep(x, i, all.length)) };
    case 'process': return { items: b.slice(0, 5).map(asItem) };
    case 'cards': return { items: b.slice(0, 4).map(asItem) };
    case 'agenda': return { agenda: { items: b.slice(0, 6).map((x) => cap(x, 80)) } };
    case 'table': return { table: { header: ['Point', 'Detail'], rows: b.slice(0, 8).map((x, i) => { const it = asItem(x, i); return [cap(it.title, 40), cap(it.text ?? '–', 40)]; }) } };
    case 'two-column': { const half = Math.ceil(b.length / 2); return { columns: [b.slice(0, half), b.slice(half)] }; }
    case 'funnel': return { funnel: b.slice(0, 5).map((x) => { const it = asItem(x, 0); return { label: cap(it.title, 40), value: '–', ...(it.text ? { detail: cap(it.text, 60) } : {}) }; }) };
    case 'closing': return { closing: { line: cap(slide?.title ?? 'Thank you', 100), nextSteps: b.slice(0, 3).map((x) => cap(x, 120)) } };
    default: return null;
  }
}

/** Two sides from what the person named, each taking the bullets that mention it (or half of the rest). */
function comparisonOf(a: string, b: string, bullets: readonly string[]): Rec {
  const A = cap(titleCase(a), 40), B = cap(titleCase(b), 40);
  const words = (s: string) => s.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const aw = words(A), bw = words(B);
  const left: string[] = [], right: string[] = [], rest: string[] = [];
  for (const x of bullets.map(strip)) {
    const xw = x.toLowerCase();
    if (aw.some((w) => xw.includes(w)) && !bw.some((w) => xw.includes(w))) left.push(x);
    else if (bw.some((w) => xw.includes(w)) && !aw.some((w) => xw.includes(w))) right.push(x);
    else rest.push(x);
  }
  for (const x of rest) (left.length <= right.length ? left : right).push(x);
  const side = (title: string, points: string[]) => ({
    title, points: (points.length ? points : [`What ${title} gives us`, `What ${title} costs us`]).slice(0, 5).map((p) => cap(p, 120)),
  });
  return { comparison: { left: side(A, left), right: side(B, right) } };
}

// ── a new slide on a topic ───────────────────────────────────────────────────

interface TopicSlide { layout: string; title: string; fields?: Rec; eyebrow?: string }
const TOPICS: ReadonlyArray<[RegExp, (topic: string) => TopicSlide]> = [
  [/risk|concern|threat|worr/i, (t) => ({ layout: 'cards', title: titleCase(t), fields: { items: [
    { title: 'What could slip', text: 'The dependency most likely to move the date, and who watches it', icon: 'clock' },
    { title: 'What could break', text: 'The change with the widest reach if it goes wrong, and the rollback', icon: 'triangle-alert' },
    { title: 'What we do not know', text: 'The open question that would change the plan, and when it is answered', icon: 'circle-alert' },
  ] } })],
  [/next step|action|ask|what we need|decision/i, (t) => ({ layout: 'process', title: titleCase(t), fields: { items: [
    { title: 'Agree', text: 'The decision this room is asked to make today', icon: 'handshake' },
    { title: 'Assign', text: 'Who owns each follow-up, by name', icon: 'user-check' },
    { title: 'Check in', text: 'When we look at this again, and what we will measure', icon: 'calendar-check' },
  ] } })],
  [/timeline|roadmap|plan|schedule|milestone/i, (t) => ({ layout: 'timeline', title: titleCase(t), fields: { timeline: [
    { date: 'Now', label: 'Where we are' }, { date: 'Next', label: 'The next milestone' }, { date: 'Later', label: 'The finish line' },
  ] } })],
  [/team|people|who|owner|staff/i, (t) => ({ layout: 'people', title: titleCase(t) })],
  [/metric|number|figure|kpi|result|outcome|impact/i, (t) => ({ layout: 'key-figures', title: titleCase(t) })],
  [/agenda|today|overview|contents/i, (t) => ({ layout: 'agenda', title: titleCase(t) })],
  [/question|q&a|discussion/i, (t) => ({ layout: 'section', title: titleCase(t), fields: { bullets: ['What we would like your view on'] } })],
  [/option|choice|trade-?off|alternative/i, (t) => ({ layout: 'comparison', title: titleCase(t) })],
  [/quote|voice|customer said|feedback/i, (t) => ({ layout: 'big-quote', title: titleCase(t) })],
  [/lesson|learn|went well|retro/i, (t) => ({ layout: 'two-column', title: titleCase(t), fields: { columns: [['What went well'], ['What we would change']] } })],
];
function topicSlide(topic: string): TopicSlide {
  const t = strip(topic).replace(/^(?:the|our)\s+/i, '');
  for (const [re, make] of TOPICS) if (re.test(t)) return make(t);
  return { layout: 'bullets', title: titleCase(t), fields: { bullets: [`The one point to make about ${t.toLowerCase()}`, 'What it means for us', 'What we ask of this room'] } };
}

// ── one clause ───────────────────────────────────────────────────────────────

const VERB = String.raw`(?:add|insert|make|turn|change|convert|switch|use|move|remove|delete|drop|tighten|trim|shorten|tidy|rename|retitle|set|put|emphasi[sz]e|highlight|swap|apply|give)`;

function placeAfter(ctx: Ctx, said: string | undefined, before = false): { after?: string; atStart?: boolean } | null {
  if (!said) return {};
  const id = slideAt(ctx, said);
  if (!id) return null;
  if (!before) return { after: id };
  const at = ctx.outline.slides.findIndex((s) => s.slideId === id);
  if (at <= 0) return { atStart: true };
  return { after: ctx.outline.slides[at - 1]!.slideId };
}

function addSlide(ctx: Ctx, base: Rec, where: { after?: string; atStart?: boolean }): Rec[] {
  const ref = `new-${++ctx.refs}`;
  const ops: Rec[] = [{ op: 'add_slide', ...base, ref, ...(where.after ? { after: where.after } : {}) }];
  if (where.atStart) ops.push({ op: 'move_slide', slideId: ref, to: 'start' });
  ctx.current = ref;
  ctx.touched.unshift(ref);
  return ops;
}

/** The layout change for one slide, carrying its bullets into the new layout when the server's own carry would drop them. */
function relayout(ctx: Ctx, slideId: string, layout: string, reports: ProposeInput['schema']['reports']): Rec[] {
  const slide = slideOf(ctx, slideId);
  const lines = slide?.bullets?.length ? slide.bullets : slide?.rows?.length ? slide.rows
    : slide?.items?.length && !['process', 'cards'].includes(layout) ? slide.items.map((it) => (it.text ? `${it.title}: ${it.text}` : it.title)) : [];
  const fields = fieldsFromBullets(layout, lines, slide);
  const ops: Rec[] = [{ op: 'change_layout', slideId, layout, ...(fields ? { fields } : {}) }];
  const report = reports.find((r) => r.id === 'runs-by-outcome') ?? reports[0];
  if ((layout === 'kpi' || layout === 'chart') && report) ops.push({ op: 'set_chart', slideId, kind: layout === 'kpi' ? 'line' : 'bar', report: { report: report.id } });
  ctx.current = slideId;
  ctx.touched.unshift(slideId);
  return ops;
}

/** Operations for one clause, or null when it is not understood (the caller then tries the single-request proposer). */
function clauseOps(clause: string, ctx: Ctx, input: ProposeInput): Rec[] | null {
  const text = clause.trim().replace(/^(?:please\s+|can you\s+|could you\s+|now\s+|also\s+|and\s+|then\s+)+/i, '').replace(/[.!?]+$/, '');
  const reports = input.schema.reports;
  let m: RegExpExecArray | null;

  // "make slide 3 a comparison of A and B", "compare A and B on this slide"
  if ((m = /^(?:make|turn|change)\s+(.+?)\s+(?:into\s+)?an?\s+comparison\s+(?:of|between)\s+(.+?)\s+(?:and|vs\.?|versus|with)\s+(.+)$/i.exec(text))) {
    const slideId = slideAt(ctx, m[1]);
    if (!slideId) return null;
    const slide = slideOf(ctx, slideId);
    ctx.current = slideId; ctx.touched.unshift(slideId);
    return [
      { op: 'change_layout', slideId, layout: 'comparison', fields: comparisonOf(m[2]!, m[3]!, slide?.bullets ?? []) },
      ...(isRef(slideId) ? [] : [{ op: 'set_title', slideId, title: cap(`${titleCase(m[2]!)} or ${strip(m[3]!)}?`, 120) }]),
    ];
  }
  if ((m = /^(?:add|insert)\s+(?:a\s+)?(?:slide\s+)?compar(?:ison|ing)\s+(?:of\s+|between\s+)?(.+?)\s+(?:and|vs\.?|versus|with)\s+(.+?)(?:\s+(after|before|following)\s+(.+))?$/i.exec(text))) {
    const where = placeAfter(ctx, m[4], m[3]?.toLowerCase() === 'before');
    if (!where) return null;
    return addSlide(ctx, { layout: 'comparison', title: cap(`${titleCase(m[1]!)} or ${strip(m[2]!)}?`, 120), fields: comparisonOf(m[1]!, m[2]!, []) }, where);
  }
  // "turn these bullets into a timeline", "make this a process", "make slide 3 a KPI slide"
  if ((m = /^(?:turn|make|change|convert|switch)\s+(these bullets|the bullets|this slide|this one|this|it|slide\s*\d{1,2}|the\s+[\w -]+?\s+slide|the new one)\s+(?:into|to|in)?\s*(?:an?\s+|the\s+)?([a-z0-9 -]+?)(?:\s+(?:slide|layout))?(?:\s+instead)?$/i.exec(text))) {
    const layout = layoutFrom(m[2]!);
    const slideId = slideAt(ctx, m[1]);
    if (!layout || !slideId) return null;
    return relayout(ctx, slideId, layout, reports);
  }
  // "add a slide on risks after this one", "add a risks slide", "add a slide about next steps before the closing"
  if ((m = /^(?:add|insert)\s+(?:a\s+|an\s+|one\s+)?(?:new\s+)?slide\s+(?:on|about|for|covering|with|listing)\s+(.+?)(?:\s+(after|before|following)\s+(.+))?$/i.exec(text))
    || (m = /^(?:add|insert)\s+(?:a\s+|an\s+)?(?:new\s+)?(?!(?:pie|bar|line|chart|kpi)\b)([a-z ]+?)\s+slide(?:\s+(after|before|following)\s+(.+))?$/i.exec(text))) {
    const where = placeAfter(ctx, m[3], m[2]?.toLowerCase() === 'before');
    if (!where) return null;
    const asLayout = layoutFrom(m[1]!);
    if (asLayout && asLayout !== 'comparison' && asLayout !== 'people') return addSlide(ctx, { layout: asLayout }, where);
    const t = topicSlide(m[1]!);
    return addSlide(ctx, { layout: t.layout, title: t.title, ...(t.fields ? { fields: t.fields } : {}) }, where);
  }
  // "add a Sources slide", "add a thank-you slide at the end"
  if (/^(?:add|insert)\s+(?:a\s+)?(?:closing|thank[- ]you|final)\s+slide/i.test(text)) {
    return addSlide(ctx, { layout: 'closing', title: 'Thank you' }, { after: ctx.outline.slides.at(-1)?.slideId });
  }
  // "tighten the wording", "tighten this slide", "trim the bullets on slide 4", "shorten every slide"
  if ((m = /^(?:tighten|trim|shorten|tidy|cut down|make (?:it|this|the (?:wording|text|copy)) (?:tighter|shorter|crisper))(?:\s+up)?(?:\s+(?:the\s+)?(?:wording|words|copy|text|bullets|language))?(?:\s+(?:on|of|in|across|throughout))?(?:\s+(.+))?$/i.exec(text))) {
    const scope = (m[1] ?? '').trim().toLowerCase().replace(/^(?:up\s+)?/, '');
    const whole = /^(?:the\s+)?(?:deck|whole deck|all slides|every slide|everything|each slide)$/.test(scope) || (!scope && !ctx.current);
    const targets = whole ? ctx.outline.slides : [slideOf(ctx, slideAt(ctx, scope || 'this'))].filter((s): s is Slide => !!s);
    const ops: Rec[] = [];
    for (const s of targets) {
      if (s.locked) continue;
      const t = tighten(s.title, 9);
      if (t !== s.title && t.length >= 3) ops.push({ op: 'set_title', slideId: s.slideId, title: t });
      if (s.bullets?.length && s.bullets.length <= 8) {
        const next = s.bullets.map((b) => tighten(b));
        if (next.some((b, i) => b !== s.bullets![i])) ops.push({ op: 'set_fields', slideId: s.slideId, fields: { bullets: next } });
      }
      if (s.items?.length) {
        const next = s.items.map((it) => ({ ...it, ...(it.text ? { text: tighten(it.text, 12) } : {}) }));
        if (next.some((it, i) => it.text !== s.items![i]!.text)) ops.push({ op: 'set_fields', slideId: s.slideId, fields: { items: next } });
      }
      if (ops.length >= 10) break;
    }
    if (!ops.length) ctx.notes.push(targets.length === 1 ? 'That slide is already tight, so there was nothing to trim.' : 'The wording is already tight, so there was nothing to trim.');
    return ops.slice(0, 10);
  }
  // "rename this slide Risks", "call it Next steps", "title it …"
  if ((m = /^(?:call|name|title)\s+(it|this|this slide|this one|slide\s*\d{1,2}|the new one)\s+(.+)$/i.exec(text))) {
    const slideId = slideAt(ctx, m[1]);
    if (!slideId) return null;
    return [{ op: 'set_title', slideId, title: cap(titleCase(m[2]!), 120) }];
  }
  // "add speaker notes: …", "note on this slide: …"
  if ((m = /^(?:add|set|write)\s+(?:speaker\s+)?notes?\s+(?:to|on|for)?\s*(this slide|it|slide\s*\d{1,2}|this one)?\s*[:—-]\s*(.+)$/i.exec(text))) {
    const slideId = slideAt(ctx, m[1] ?? 'this');
    if (!slideId) return null;
    return [{ op: 'set_notes', slideId, notes: cap(strip(m[2]!), 2000) }];
  }
  // "add a graphic", "put a rocket in the corner of slide 2", "remove the decoration"
  if ((m = /^(?:put|add)\s+(?:a|an|the)\s+([a-z-]+)\s+(?:graphic\s+)?(?:in|on|at)\s+the\s+(corner|background|title)(?:\s+of\s+(slide\s*\d{1,2}|this slide))?$/i.exec(text))) {
    const graphic = m[1]!.toLowerCase();
    if (!input.schema.graphics.includes(graphic)) return null;
    const slideId = slideAt(ctx, m[3] ?? 'this');
    if (!slideId) return null;
    return [{ op: 'set_decoration', slideId, decoration: { graphic, placement: m[2]!.toLowerCase() } }];
  }
  return null;
}

/** Splits an instruction into its edits: "add X after this one, then switch to the editorial style". */
export function splitClauses(text: string): string[] {
  const verbAhead = String.raw`(?=\s*(?:please\s+|also\s+)?${VERB}\b)`;
  return text
    .split(new RegExp(String.raw`\s*;\s*|\.\s+|\n+|,?\s+(?:and\s+)?then\s+|,?\s+and\s+also\s+|,\s+and\s+${verbAhead}|\s+and\s+${verbAhead}|,\s+${verbAhead}`, 'i'))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A handle from an earlier proposal, renamed so it cannot collide with this instruction's own. */
function rehandle(ops: Rec[], from: number): { ops: Rec[]; refs: number } {
  const map = new Map<string, string>();
  let n = from;
  for (const op of ops) if (op['op'] === 'add_slide' && typeof op['ref'] === 'string') map.set(op['ref'], `new-${++n}`);
  const swap = (v: unknown) => (typeof v === 'string' && map.has(v) ? map.get(v) : v);
  return {
    ops: ops.map((op) => ({ ...op, ...(op['ref'] ? { ref: swap(op['ref']) } : {}), ...(op['slideId'] ? { slideId: swap(op['slideId']) } : {}), ...(op['after'] ? { after: swap(op['after']) } : {}) })),
    refs: n,
  };
}

const targetOf = (op: Rec | undefined): string | null => (op ? (typeof op['slideId'] === 'string' ? op['slideId'] : typeof op['ref'] === 'string' ? op['ref'] : null) : null);

export interface MultiProposal { reply: string; operations: Rec[]; understood: boolean }

/**
 * Every clause of the instruction read in order, refined against the waiting proposal.
 * `single` is the original one-request proposer, asked for a clause this reader does not know.
 */
export function multiClauseProposal(
  input: ProposeInput & { previous?: PreviousProposal },
  single: (input: ProposeInput) => { operations: Rec[] },
): MultiProposal {
  const raw = input.instruction.trim();
  const prev = input.previous && Array.isArray(input.previous.operations) ? input.previous.operations.filter((o): o is Rec => !!o && typeof o === 'object').slice(0, 10) : [];
  const renamed = rehandle(prev, 0);
  const ctx: Ctx = { outline: input.outline, current: input.slideId ?? null, refs: renamed.refs, touched: [], notes: [] };
  let base = renamed.ops;
  let mode: 'add' | 'replace' | 'none' = prev.length ? 'add' : 'none';
  let text = raw;
  if (prev.length) {
    const lastTarget = targetOf(base.at(-1));
    // "drop the last one", "skip the second change", "without the style change"
    const drop = /^(?:no[,.]?\s+)?(?:drop|remove|skip|leave out|forget|undo)\s+(?:the\s+)?(last|first|second|third|\d)(?:\s+(?:one|change|edit|step))?$/i.exec(raw.replace(/[.!]+$/, ''));
    if (drop) {
      const words: Record<string, number> = { first: 0, second: 1, third: 2 };
      const at = drop[1]!.toLowerCase() === 'last' ? base.length - 1 : words[drop[1]!.toLowerCase()] ?? Number(drop[1]) - 1;
      const gone = base[at];
      const goneRef = gone?.['op'] === 'add_slide' ? gone['ref'] : null;
      const kept = base.filter((op, i) => i !== at && !(goneRef && (op['slideId'] === goneRef || op['after'] === goneRef)));
      return { reply: kept.length ? `I took that edit out. ${kept.length === 1 ? 'One change is' : `${kept.length} changes are`} left to apply.` : 'That was the only edit, so nothing is left to apply.', operations: kept, understood: true };
    }
    if (/\binstead\b|^(?:no|actually|rather|not that)\b/i.test(raw)) {
      mode = 'replace';
      text = raw.replace(/^(?:no|actually|rather|not that)[,.]?\s*/i, '').replace(/\s*\binstead\b/i, '').trim();
      if (lastTarget) ctx.current = lastTarget;
    } else if (/^(?:also|and|plus)\b/i.test(raw)) {
      if (lastTarget) ctx.current = lastTarget;
    } else if (/^(?:make|turn|call|title|name)\s+(?:it|this one|the new one)\b/i.test(raw) && lastTarget) {
      ctx.current = lastTarget;
    }
  }
  const clauses = splitClauses(text);
  const ops: Rec[] = [];
  let unknown = 0;
  for (const clause of clauses) {
    const own = clauseOps(clause, ctx, input);
    if (own) { ops.push(...own); continue; }
    // The single-request reader, on the slide this instruction is about.
    const one = single({ ...input, instruction: clause, ...(ctx.current && !isRef(ctx.current) ? { slideId: ctx.current } : {}) });
    if (one.operations.length) { ops.push(...one.operations); continue; }
    unknown += 1;
  }
  if (!ops.length && !(mode === 'replace' && base.length)) {
    if (ctx.notes.length && !unknown) return { reply: ctx.notes.join(' '), operations: base, understood: true };
    return { reply: '', operations: base, understood: false };
  }
  if (mode === 'replace') {
    // The new edits take the place of the last edit (and anything else it did to the same slide).
    const lastTarget = targetOf(base.at(-1));
    const lastKind = base.at(-1)?.['op'];
    base = base.filter((op, i) => !(i === base.length - 1 || (lastTarget && targetOf(op) === lastTarget && op['op'] !== 'add_slide' && (op['op'] === lastKind || op['op'] === 'set_chart'))));
    if (lastKind === 'add_slide') base = base.filter((op) => !(lastTarget && targetOf(op) === lastTarget));
    // A replacement for an added slide: the new edit keeps its handle.
    for (const op of ops) if (op['slideId'] && lastKind === 'add_slide' && op['slideId'] === lastTarget) op['slideId'] = lastTarget;
  }
  const all = [...base, ...ops];
  const capped = all.slice(0, 10);
  const n = capped.length;
  const said = (k: number) => (k === 1 ? 'one change' : `${k} changes`);
  const left = all.length > 10 ? ` A proposal holds ten edits at most, so the last ${all.length - 10} wait for the next one.` : '';
  const missed = unknown ? ` I could not read ${unknown === 1 ? 'one part' : `${unknown} parts`} of that; edit those on the slide or say them another way.` : '';
  const noted = ctx.notes.length ? ` ${ctx.notes.join(' ')}` : '';
  const reply0 = mode === 'replace' ? `I swapped the last edit for that: ${said(n)} to apply.${left}${missed}`
    : mode === 'add' ? `I added that to the waiting proposal: ${said(n)} to apply.${left}${missed}`
      : `Here ${n === 1 ? 'is the change' : `are ${said(n)}`}. Apply ${n === 1 ? 'it' : 'them'} to save a new version.${left}${missed}`;
  return { reply: `${reply0}${noted}`, operations: capped, understood: true };
}
