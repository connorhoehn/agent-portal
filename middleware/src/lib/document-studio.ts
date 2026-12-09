// The document studio: writing a Work page with an agent beside you.
//
// Three halves, one file:
//   1. Drafting. An instruction ("draft a one-page proposal for the cutover
//      order from this initiative's decisions and open items", "write the retro
//      for sprint 12", "turn this thread into a brief") or a template picked from
//      the gallery becomes a page built from the initiative's own records: its
//      decisions (with their options and outcomes), its open and blocked work,
//      its sprints and its numbers. Every fact carries its source, and the
//      sources are listed on the page and returned as data.
//   2. Assisting. A selection plus an action ("tighten", "make this a table",
//      "add the numbers", "what's missing?", "continue from here") becomes a
//      SUGGESTION: the text it replaces and the text it proposes. The page shows
//      it in place; the person accepts or rejects it. Nothing is written here.
//   3. Review state kept beside the page: its stage (draft, in review,
//      approved), comments anchored to a quote with replies and resolve, review
//      requests with a due date, and named versions to compare and restore.
//
// The composer is deterministic and grounded: it writes only what the records
// say, so it runs the same on the mock and against a database. A model pass over
// the same facts (the drafter's document commands) is the next step; it would
// replace the prose, never the facts or the sources.

import { randomUUID } from 'node:crypto';
import { clock, defineFixture } from '../mock/core/index.js';
import { getProject, type ProjectDetail } from '../providers/projects.js';
import { getProjectDecisions, getProjectWorkItems, listWorkItemComments, type ProjectDecision, type WorkItem } from '../providers/work-items.js';
import { getDecision, type DecisionDetail } from '../providers/decisions.js';
import { listSprints, type SprintRow } from '../providers/sprints.js';
import { SEEDED_PAGES, type DocumentSource, type SourceKind, type DocumentStage, type DocumentTemplateId, type StudioComment, type StudioReview } from '../mock/document-studio-pages.js';
export type { DocumentSource, SourceKind, DocumentStage, DocumentTemplateId, StudioComment, StudioReview, StudioReply } from '../mock/document-studio-pages.js';

// ─── Templates ────────────────────────────────────────────────────────────────

export interface DocumentTemplate { id: DocumentTemplateId; name: string; description: string; example: string; sections: string[] }
export const DOCUMENT_TEMPLATES: DocumentTemplate[] = [
  { id: 'proposal', name: 'One-page proposal', description: 'A recommendation for an open call, with the options, what is already settled and the work it unblocks.',
    example: 'Draft a one-page proposal for the cutover order from this initiative\'s decisions and open items', sections: ['Summary', 'Context', 'Options', 'Recommendation', 'What it unblocks', 'Already settled'] },
  { id: 'retro', name: 'Sprint retro', description: 'What shipped, what slipped, the numbers and what got in the way, for one sprint.',
    example: 'Write the retro for the current sprint', sections: ['Goal', 'What shipped', 'What slipped', 'Numbers', 'What got in the way', 'Actions'] },
  { id: 'brief', name: 'Brief from a thread', description: 'Where a discussion stands: what people said, what they asked for and the next step.',
    example: 'Turn the most active thread into a brief', sections: ['Where it stands', 'What people said', 'Asks', 'Next step'] },
  { id: 'decision-record', name: 'Decision record', description: 'Context, options, the decision and its consequences, ready to record in Work.',
    example: 'Write a decision record for the open call on this initiative', sections: ['Context', 'Options', 'Decision', 'Consequences'] },
  { id: 'status-update', name: 'Status update', description: 'A weekly update: progress, blockers, decisions needed and spend.',
    example: 'Write this week\'s status update', sections: ['Headline', 'Progress', 'Blocked', 'Decisions needed', 'Spend'] },
  { id: 'blank', name: 'Blank page', description: 'An empty page; the agent writes beside you once there is text.', example: '', sections: [] },
];

// ─── Sources ──────────────────────────────────────────────────────────────────

const itemHref = (projectId: string, id: string) => `/iq/projects/${encodeURIComponent(projectId)}?${new URLSearchParams({ tab: 'work', item: id })}`;
const decisionHref = (id: string) => `/iq/decisions/${encodeURIComponent(id)}`;
const projectHref = (id: string) => `/iq/projects/${encodeURIComponent(id)}`;

interface Facts {
  project: ProjectDetail;
  decisions: Array<ProjectDecision & { detail: DecisionDetail | null }>;
  items: WorkItem[];
  sprints: SprintRow[];
}
async function gatherFacts(projectId: string): Promise<Facts | null> {
  const project = await getProject(projectId);
  if (!project) return null;
  const [decisions, items, sprints] = await Promise.all([
    getProjectDecisions(projectId).catch(() => [] as ProjectDecision[]),
    getProjectWorkItems(projectId).catch(() => [] as WorkItem[]),
    listSprints({ orgProjectId: projectId }).catch(() => [] as SprintRow[]),
  ]);
  const detailed = await Promise.all(decisions.map(async d => ({ ...d, detail: await getDecision(d.id).catch(() => null) })));
  return { project, decisions: detailed, items, sprints };
}

class Sources {
  private seen = new Map<string, DocumentSource>();
  add(source: DocumentSource): DocumentSource { const key = `${source.kind}:${source.id}`; if (!this.seen.has(key)) this.seen.set(key, source); return this.seen.get(key)!; }
  item(projectId: string, item: WorkItem) { return this.add({ kind: 'work-item', id: item.id, label: item.title, href: itemHref(projectId, item.id) }); }
  decision(d: { id: string; topic: string }) { return this.add({ kind: 'decision', id: d.id, label: d.topic, href: decisionHref(d.id) }); }
  list(): DocumentSource[] { return [...this.seen.values()]; }
}
const link = (s: DocumentSource) => `[${s.label}](${s.href})`;
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
const STOP = new Set(['the', 'and', 'for', 'from', 'this', 'that', 'with', 'into', 'draft', 'write', 'page', 'one', 'proposal', 'initiative', 'decisions', 'open', 'items', 'turn', 'thread', 'brief', 'retro', 'sprint', 'record', 'decision', 'status', 'update', 'week']);
function overlap(a: string, b: string): number {
  const bw = words(b); let n = 0;
  for (const w of words(a)) if (!STOP.has(w) && bw.has(w)) n++;
  return n;
}
const isBlocked = (i: WorkItem) => !!i.blockedReason && i.status !== 'done' && i.status !== 'cancelled';
const isOpen = (i: WorkItem) => i.status !== 'done' && i.status !== 'cancelled';
const owner = (i: WorkItem) => i.assigneeName ?? 'unassigned';
const money = (n: number | null | undefined) => n === null || n === undefined ? 'not tracked' : `$${n.toFixed(2)}`;
const STATUS_LABEL: Record<string, string> = { open: 'Open', in_progress: 'In progress', in_review: 'In review', done: 'Done', cancelled: 'Cancelled' };
const today = () => clock.nowIso().slice(0, 10);

// ─── Drafting ─────────────────────────────────────────────────────────────────

export interface DraftResult { title: string; markdown: string; template: DocumentTemplateId; sources: DocumentSource[]; note: string }

export function templateFor(instruction: string, fallback: DocumentTemplateId | null): DocumentTemplateId {
  const t = instruction.toLowerCase();
  if (/\bretro|retrospective\b/.test(t)) return 'retro';
  if (/\bthread|discussion|conversation\b/.test(t)) return 'brief';
  if (/decision record|\badr\b|record (the|a) decision/.test(t)) return 'decision-record';
  if (/status|weekly|update/.test(t)) return 'status-update';
  if (/proposal|propose|recommend/.test(t)) return 'proposal';
  if (/\bbrief\b/.test(t)) return 'brief';
  return fallback ?? 'proposal';
}

export async function draftDocument(projectId: string, input: { instruction: string; template: DocumentTemplateId | null }): Promise<DraftResult | null> {
  const facts = await gatherFacts(projectId);
  if (!facts) return null;
  const template = input.template && input.template !== 'blank' && !input.instruction ? input.template : templateFor(input.instruction, input.template);
  const sources = new Sources();
  sources.add({ kind: 'initiative', id: facts.project.id, label: facts.project.name, href: projectHref(facts.project.id) });
  const out = template === 'retro' ? retro(facts, input.instruction, sources)
    : template === 'brief' ? await brief(facts, input.instruction, sources)
      : template === 'decision-record' ? decisionRecord(facts, input.instruction, sources)
        : template === 'status-update' ? statusUpdate(facts, sources)
          : proposal(facts, input.instruction, sources);
  const list = sources.list();
  const markdown = [out.body.trimEnd(), '', '## Sources', ...list.map(s => `- ${link(s)}`)].join('\n');
  return { title: out.title, markdown, template, sources: list, note: `Drafted from ${list.length} ${list.length === 1 ? 'record' : 'records'} of ${facts.project.name}` };
}

function pickDecision(facts: Facts, instruction: string, prefer: (d: Facts['decisions'][number]) => boolean) {
  const ranked = [...facts.decisions].sort((a, b) => overlap(instruction, `${b.topic} ${b.summary ?? ''}`) - overlap(instruction, `${a.topic} ${a.summary ?? ''}`)
    || Number(prefer(b)) - Number(prefer(a)));
  const best = ranked[0];
  if (!best) return null;
  return overlap(instruction, `${best.topic} ${best.summary ?? ''}`) > 0 ? best : ranked.find(prefer) ?? best;
}
const pending = (d: { status: string }) => d.status === 'open' || d.status === 'escalated';

function proposal(facts: Facts, instruction: string, sources: Sources) {
  const p = facts.project, d = pickDecision(facts, instruction, pending);
  const topic = d?.topic ?? (/for (.+?)(?: from| based|$)/i.exec(instruction)?.[1] ?? p.name);
  const lines: string[] = [`# Proposal: ${topic}`, ''];
  const held = d ? facts.items.filter(i => i.id === d.workItemId || (isBlocked(i) && overlap(i.title + ' ' + (i.blockedReason ?? ''), topic) > 0)) : facts.items.filter(isBlocked);
  const options = d?.detail?.options ?? [];
  const first = options[0];
  lines.push('## Summary');
  if (d && first) {
    const ds = sources.decision(d);
    lines.push(`We propose **${first.label.toLowerCase()}** for ${link(ds)}. ${first.detail}${held.length ? ` Deciding it unblocks ${held.length === 1 ? 'one item' : `${held.length} items`} on ${p.name}.` : ''}`);
  } else lines.push(`${p.name}: ${p.summary ?? 'what this initiative is for has not been written yet.'}`);
  lines.push('', '## Context', p.summary ?? `${p.name} has no summary yet.`);
  if (d?.summary) lines.push('', d.summary);
  if (options.length) {
    lines.push('', '## Options');
    for (const [n, o] of options.entries()) lines.push(`${n + 1}. **${o.label}.** ${o.detail}`);
    lines.push('', '## Recommendation', `${first!.label}. ${first!.detail} This is the drafter's starting point: change it before asking for review if the team leans the other way.`);
  }
  if (d?.status === 'escalated') lines.push('', `> Escalated${d.requiredRole ? ` to the ${d.requiredRole.replace(/-/g, ' ')} role` : ''}; the decision is theirs to record.`);
  if (held.length) {
    lines.push('', '## What it unblocks');
    for (const i of held) lines.push(`- ${link(sources.item(p.id, i))} (${owner(i)})${i.blockedReason ? `: ${i.blockedReason}` : ''}`);
  }
  const settled = facts.decisions.filter(x => x.status === 'resolved');
  if (settled.length) {
    lines.push('', '## Already settled');
    for (const s of settled) lines.push(`- ${link(sources.decision(s))}${s.detail?.outcome ? `: ${s.detail.outcome}` : ''}`);
  }
  const open = facts.items.filter(i => isOpen(i) && !held.includes(i)).slice(0, 5);
  if (open.length) {
    lines.push('', '## Open items it touches');
    for (const i of open) lines.push(`- ${link(sources.item(p.id, i))}: ${STATUS_LABEL[i.status] ?? i.status}, ${owner(i)}`);
  }
  return { title: `Proposal: ${topic}`, body: lines.join('\n') };
}

function pickSprint(facts: Facts, instruction: string): SprintRow | null {
  const n = /sprint\s*(\d+)/i.exec(instruction)?.[1];
  const byNumber = n ? facts.sprints.find(s => new RegExp(`\\b${n}\\b`).test(s.name)) : undefined;
  if (byNumber) return byNumber;
  const sorted = [...facts.sprints].sort((a, b) => (b.startsOn ?? '').localeCompare(a.startsOn ?? ''));
  return sorted.find(s => s.status === 'active') ?? sorted.find(s => s.status === 'completed') ?? sorted[0] ?? null;
}

function retro(facts: Facts, instruction: string, sources: Sources) {
  const p = facts.project, sprint = pickSprint(facts, instruction);
  const items = sprint ? facts.items.filter(i => i.sprintId === sprint.id) : facts.items;
  const name = sprint?.name ?? `${p.name}, the last two weeks`;
  if (sprint) sources.add({ kind: 'sprint', id: sprint.id, label: sprint.name, href: '/iq/sprints' });
  const done = items.filter(i => i.status === 'done'), slipped = items.filter(isOpen), blocked = items.filter(isBlocked);
  const lines = [`# Retro: ${name}`, ''];
  lines.push('## Goal', sprint?.goal ?? `Move ${p.name} forward.`);
  lines.push('', '## What shipped');
  lines.push(...(done.length ? done.map(i => `- ${link(sources.item(p.id, i))} (${owner(i)})`) : ['- Nothing reached done in this sprint.']));
  lines.push('', '## What slipped');
  lines.push(...(slipped.length ? slipped.map(i => `- ${link(sources.item(p.id, i))}: ${STATUS_LABEL[i.status] ?? i.status}, ${owner(i)}`) : ['- Nothing; every item closed.']));
  lines.push('', '## Numbers', '| Measure | Value |', '|---|---|');
  if (sprint) lines.push(`| Items done | ${sprint.doneItemCount} of ${sprint.itemCount} |`, `| Points done | ${sprint.pointsDone} of ${sprint.pointsTotal} |`);
  else lines.push(`| Items done | ${done.length} of ${items.length} |`);
  lines.push(`| Blocked at close | ${blocked.length} |`, `| Agent spend this month | ${money(p.agentSpendUsd)} |`);
  lines.push('', '## What got in the way');
  lines.push(...(blocked.length ? blocked.map(i => `- ${link(sources.item(p.id, i))}: ${i.blockedReason}`) : ['- No item was blocked at close.']));
  const waiting = facts.decisions.filter(pending);
  for (const d of waiting) lines.push(`- Waiting on ${link(sources.decision(d))}${d.status === 'escalated' ? ' (escalated)' : ''}.`);
  lines.push('', '## Actions');
  const actions = [...blocked.map(i => `- [ ] ${i.nextStep ?? `Unblock ${i.title}`} (${owner(i)})`), ...waiting.map(d => `- [ ] Get "${d.topic}" decided`)];
  lines.push(...(actions.length ? actions : ['- [ ] Carry the slipped items into the next sprint with owners.']));
  return { title: `Retro: ${name}`, body: lines.join('\n') };
}

async function brief(facts: Facts, instruction: string, sources: Sources) {
  const p = facts.project;
  const threads = await Promise.all(facts.items.slice(0, 40).map(async i => ({ item: i, comments: (await listWorkItemComments(i.id).catch(() => ({ comments: [] }))).comments.filter(c => !c.isSystem) })));
  const ranked = threads.filter(t => t.comments.length).sort((a, b) => overlap(instruction, b.item.title) - overlap(instruction, a.item.title) || b.comments.length - a.comments.length);
  const thread = ranked[0];
  if (!thread) {
    const lines = [`# Brief: ${p.name}`, '', '## Where it stands', p.summary ?? '', '', 'No discussion on this initiative\'s work yet; this brief is drawn from its open items.', '', '## Open items',
      ...facts.items.filter(isOpen).slice(0, 8).map(i => `- ${link(sources.item(p.id, i))}: ${STATUS_LABEL[i.status] ?? i.status}, ${owner(i)}`)];
    return { title: `Brief: ${p.name}`, body: lines.join('\n') };
  }
  const i = thread.item, src = sources.add({ kind: 'thread', id: i.id, label: `Discussion on ${i.title}`, href: itemHref(p.id, i.id) });
  sources.item(p.id, i);
  const people = [...new Set(thread.comments.map(c => c.authorName ?? 'Someone'))];
  const asks = thread.comments.filter(c => /\?|please|can we|could|need/i.test(c.body));
  const lines = [`# Brief: ${i.title}`, '', '## Where it stands',
    `${STATUS_LABEL[i.status] ?? i.status}, owned by ${owner(i)}. ${thread.comments.length} messages from ${people.join(', ')} in ${link(src)}.${i.blockedReason ? ` Blocked: ${i.blockedReason}` : ''}`,
    '', '## What people said'];
  for (const c of thread.comments.slice(-6)) lines.push(`> ${c.body.replace(/\s+/g, ' ').slice(0, 280)}`, `> — ${c.authorName ?? 'Someone'}`, '');
  lines.push('## Asks', ...(asks.length ? asks.slice(-4).map(c => `- ${c.authorName ?? 'Someone'}: ${c.body.replace(/\s+/g, ' ').slice(0, 160)}`) : ['- No open asks in the thread.']));
  lines.push('', '## Next step', i.nextStep ? `${i.nextStep}${i.nextStepDetail ? `. ${i.nextStepDetail}` : ''}` : `${owner(i)} to say what happens next.`);
  return { title: `Brief: ${i.title}`, body: lines.join('\n') };
}

function decisionRecord(facts: Facts, instruction: string, sources: Sources) {
  const p = facts.project, d = pickDecision(facts, instruction, pending);
  if (!d) return { title: `Decision record: ${p.name}`, body: `# Decision record: ${p.name}\n\n## Context\n${p.summary ?? ''}\n\n## Options\n\n## Decision\nNot yet taken.\n\n## Consequences\n` };
  const ds = sources.decision(d), det = d.detail;
  const lines = [`# Decision: ${d.topic}`, '', `**Status:** ${d.status === 'resolved' ? 'decided' : d.status}${det?.decidedBy ? ` by ${det.decidedBy.name}` : ''} · ${link(ds)}`, '', '## Context', d.summary ?? det?.summary ?? ''];
  if (det?.options.length) { lines.push('', '## Options'); for (const [n, o] of det.options.entries()) lines.push(`${n + 1}. **${o.label}.** ${o.detail}`); }
  lines.push('', '## Decision', det?.outcome ?? 'Not yet taken. Record it from this page once the team agrees: the decision card below the text sends it to Work.');
  lines.push('', '## Consequences');
  const held = facts.items.filter(i => i.id === d.workItemId);
  lines.push(...(held.length ? held.map(i => `- ${d.status === 'resolved' ? 'Unblocked' : 'Holds up'} ${link(sources.item(p.id, i))} (${owner(i)})`) : ['- None recorded yet.']));
  return { title: `Decision: ${d.topic}`, body: lines.join('\n') };
}

function statusUpdate(facts: Facts, sources: Sources) {
  const p = facts.project, open = facts.items.filter(isOpen), done = facts.items.filter(i => i.status === 'done'), blocked = facts.items.filter(isBlocked);
  const inFlight = facts.items.filter(i => i.status === 'in_progress' || i.status === 'in_review');
  const lines = [`# Status update: ${p.name}, ${today()}`, '', '## Headline',
    `${done.length} of ${facts.items.length} items done, ${inFlight.length} in flight, ${blocked.length} blocked.${p.ownerName ? ` Owner: ${p.ownerName}.` : ''}`, '', '## Progress',
    ...(inFlight.length ? inFlight.slice(0, 8).map(i => `- ${link(sources.item(p.id, i))}: ${STATUS_LABEL[i.status]}, ${owner(i)}`) : ['- Nothing in flight.']),
    '', '## Blocked', ...(blocked.length ? blocked.map(i => `- ${link(sources.item(p.id, i))}: ${i.blockedReason}`) : ['- Nothing blocked.']),
    '', '## Decisions needed', ...(facts.decisions.filter(pending).length ? facts.decisions.filter(pending).map(d => `- ${link(sources.decision(d))}${d.status === 'escalated' ? ' (escalated)' : ''}`) : ['- None.']),
    '', '## Spend', `${money(p.agentSpendUsd)} of agent spend this month${p.allocatedUsd != null ? ` against ${money(p.allocatedUsd)} allocated` : ''}; ${p.activeAgentRuns ?? 0} agent runs active.`,
    '', `Open items not listed above: ${Math.max(0, open.length - inFlight.length - blocked.length)}.`];
  return { title: `Status update: ${p.name}`, body: lines.join('\n') };
}

// ─── Assisting ────────────────────────────────────────────────────────────────

export type AssistAction = 'tighten' | 'table' | 'numbers' | 'missing' | 'continue' | 'summarize-comments';
export interface Suggestion { action: AssistAction; label: string; before: string; after: string; mode: 'replace' | 'insert-after'; note: string; sources: DocumentSource[] }

export function actionFor(instruction: string): AssistAction | null {
  const t = instruction.toLowerCase();
  if (/tight|shorter|concise|trim|cut/.test(t)) return 'tighten';
  if (/table/.test(t)) return 'table';
  if (/number|figure|metric|run report|stats/.test(t)) return 'numbers';
  if (/missing|gap|what else|forgot/.test(t)) return 'missing';
  if (/continue|keep going|next section|go on/.test(t)) return 'continue';
  if (/summari[sz]e.*comment/.test(t)) return 'summarize-comments';
  return null;
}

const FILLERS: Array<[RegExp, string]> = [
  [/\bin order to\b/gi, 'to'], [/\bat this point in time\b/gi, 'now'], [/\bdue to the fact that\b/gi, 'because'], [/\bit is worth noting that\s*/gi, ''],
  [/\b(really|very|just|basically|actually|quite|simply)\s+/gi, ''], [/\ba number of\b/gi, 'several'], [/\bin the event that\b/gi, 'if'], [/\bis able to\b/gi, 'can'],
  [/\bmake a decision\b/gi, 'decide'], [/\bwith regard to\b/gi, 'on'], [/\s{2,}/g, ' '],
];
function tighten(text: string): string {
  let out = text;
  for (const [re, by] of FILLERS) out = out.replace(re, by);
  if (out.trim() === text.trim()) {
    // Nothing to strip: keep each paragraph's first two sentences and drop parentheticals.
    out = text.split(/\n{2,}/).map(par => /^(#|-|\d+\.|\||>)/.test(par.trim()) ? par
      : (par.replace(/\s*\([^)]*\)/g, '').match(/[^.!?]+[.!?]+/g) ?? [par]).slice(0, 2).join('').trim()).join('\n\n');
  }
  return out.replace(/(^|[.!?]\s+)([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}
function toTable(text: string): string {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const bullets = lines.filter(l => /^([-*]|\d+\.)\s+/.test(l)).map(l => l.replace(/^([-*]|\d+\.)\s+(\[[ x]\]\s+)?/, ''));
  const rows = (bullets.length ? bullets : text.match(/[^.!?]+[.!?]+/g)?.map(s => s.trim()) ?? lines);
  const split = rows.map((r): [string, string] => {
    const linked = /^(\[[^\]]+\]\([^)]+\))\s*(?:\(([^)]+)\))?\s*:?\s*(.*)$/.exec(r);
    if (linked) return [linked[1]!, [linked[2], linked[3]].filter(Boolean).join(': ')];
    const pair = /^(?:\*\*)?(.+?)(?:\*\*)?\s*(?::|—| - )\s*(.+)$/.exec(r);
    return pair ? [pair[1]!.replace(/\*\*/g, ''), pair[2]!] : [r, ''];
  });
  const two = split.some(([, b]) => b);
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  return two ? ['| Item | Detail |', '|---|---|', ...split.map(([a, b]) => `| ${esc(a!)} | ${esc(b!)} |`)].join('\n')
    : ['| Item |', '|---|', ...split.map(([a]) => `| ${esc(a!)} |`)].join('\n');
}

export async function assist(projectId: string, input: { action: AssistAction; selection: string; markdown: string; comments?: StudioComment[] }): Promise<Suggestion> {
  const { action, selection } = input;
  const sources = new Sources();
  if (action === 'tighten') return { action, label: 'Tighten', before: selection, after: tighten(selection), mode: 'replace', note: 'Filler words out, long paragraphs cut to their point.', sources: [] };
  if (action === 'table') return { action, label: 'Make this a table', before: selection, after: toTable(selection), mode: 'replace', note: 'The selected list as a table.', sources: [] };
  if (action === 'summarize-comments') {
    const open = (input.comments ?? []).filter(c => !c.resolved);
    const lines = ['## Open comments', ''];
    if (!open.length) lines.push('No open comments.');
    for (const c of open) lines.push(`- On "${c.quote.slice(0, 80)}": ${c.authorName} asks ${c.body.replace(/\s+/g, ' ').slice(0, 160)}${c.replies.length ? ` (${c.replies.length} ${c.replies.length === 1 ? 'reply' : 'replies'}, last from ${c.replies[c.replies.length - 1]!.authorName})` : ' (no reply yet)'}`);
    return { action, label: 'Summary of open comments', before: '', after: lines.join('\n'), mode: 'insert-after', note: `${open.length} open ${open.length === 1 ? 'comment' : 'comments'}.`, sources: [] };
  }
  const facts = await gatherFacts(projectId);
  if (!facts) return { action, label: 'Nothing to add', before: selection, after: selection, mode: 'replace', note: 'The initiative is gone.', sources: [] };
  const p = facts.project;
  if (action === 'numbers') {
    const sprint = pickSprint(facts, input.selection);
    const done = facts.items.filter(i => i.status === 'done').length, blocked = facts.items.filter(isBlocked).length;
    sources.add({ kind: 'initiative', id: p.id, label: p.name, href: projectHref(p.id) });
    if (sprint) sources.add({ kind: 'sprint', id: sprint.id, label: sprint.name, href: '/iq/sprints' });
    const rows = ['| Measure | Value |', '|---|---|', `| Work items done | ${done} of ${facts.items.length} |`, `| Blocked | ${blocked} |`,
      ...(sprint ? [`| ${sprint.name} | ${sprint.pointsDone} of ${sprint.pointsTotal} points, ${sprint.doneItemCount} of ${sprint.itemCount} items |`] : []),
      `| Agent spend this month | ${money(p.agentSpendUsd)}${p.allocatedUsd != null ? ` of ${money(p.allocatedUsd)}` : ''} |`, `| Agent runs active | ${p.activeAgentRuns ?? 0} |`];
    return { action, label: 'Add the numbers', before: '', after: [`Numbers as of ${today()}:`, '', ...rows].join('\n'), mode: 'insert-after', note: `From ${p.name}'s work, sprint and spend records.`, sources: sources.list() };
  }
  if (action === 'missing') {
    const text = input.markdown.toLowerCase(), gaps: string[] = [];
    for (const d of facts.decisions.filter(pending)) if (!text.includes(d.topic.toLowerCase()) && !text.includes(d.id)) gaps.push(`- [ ] The open call ${link(sources.decision(d))} is not mentioned${d.status === 'escalated' ? ' (it is escalated)' : ''}.`);
    for (const i of facts.items.filter(isBlocked)) if (!text.includes(i.title.toLowerCase()) && !text.includes(i.id)) gaps.push(`- [ ] ${link(sources.item(p.id, i))} is blocked and not mentioned: ${i.blockedReason}`);
    if (!/\bowner|\(.+\)|assign/.test(text)) gaps.push('- [ ] No owner is named for the next steps.');
    if (!/\d{4}-\d{2}-\d{2}|\bby (mon|tue|wed|thu|fri|next|end)|\bdate|deadline|\bdue\b/.test(text)) gaps.push('- [ ] No date: say when this is decided or done.');
    if (!/## sources/.test(text)) gaps.push('- [ ] No sources listed.');
    return { action, label: 'What is missing', before: '', after: ['## What is missing', '', ...(gaps.length ? gaps : ['- Nothing obvious: every open call and blocked item on the initiative is covered.'])].join('\n'), mode: 'insert-after',
      note: `${gaps.length} ${gaps.length === 1 ? 'gap' : 'gaps'} against ${p.name}'s open calls and blocked work.`, sources: sources.list() };
  }
  // continue: the next section the page does not have yet, from the facts.
  const text = input.markdown.toLowerCase(), add: string[] = [];
  const has = (h: string) => new RegExp(`^#+\\s*${h}`, 'im').test(input.markdown);
  if (!has('risks')) {
    const blocked = facts.items.filter(isBlocked);
    add.push('## Risks', ...(blocked.length ? blocked.map(i => `- ${link(sources.item(p.id, i))}: ${i.blockedReason}`) : ['- No blocked work today.']));
  } else if (!has('next steps')) {
    const next = facts.items.filter(i => isOpen(i) && i.nextStep).slice(0, 6);
    add.push('## Next steps', ...(next.length ? next.map(i => `- [ ] ${i.nextStep} (${owner(i)}, ${link(sources.item(p.id, i))})`) : facts.items.filter(isOpen).slice(0, 5).map(i => `- [ ] ${i.title} (${owner(i)})`)));
  } else if (!has('open questions')) {
    add.push('## Open questions', ...facts.decisions.filter(pending).map(d => `- ${link(sources.decision(d))}`));
  } else {
    const unmentioned = facts.items.filter(i => isOpen(i) && !text.includes(i.title.toLowerCase())).slice(0, 5);
    add.push('## Also in flight', ...unmentioned.map(i => `- ${link(sources.item(p.id, i))}: ${STATUS_LABEL[i.status]}, ${owner(i)}`));
  }
  return { action, label: 'Continue from here', before: '', after: add.join('\n'), mode: 'insert-after', note: 'The next section, from the initiative\'s records.', sources: sources.list() };
}

// ─── Review state ─────────────────────────────────────────────────────────────

export interface StudioVersion { id: string; label: string; title: string; markdown: string; authorName: string; createdAt: string }
export interface StudioState { documentId: string; stage: DocumentStage; template: DocumentTemplateId | null; instruction: string | null; sources: DocumentSource[];
  comments: StudioComment[]; reviews: StudioReview[]; versions: StudioVersion[]; shareToken: string | null }

const CUTOVER_ID = 'wdoc-6b1f3c2e-9a4d-4e7b-8c21-5d0e7f3a9b14';
function seededStudio(): StudioState[] {
  const base = (documentId: string, stage: DocumentStage, extra: Partial<StudioState> = {}): StudioState =>
    ({ documentId, stage, template: null, instruction: null, sources: [], comments: [], reviews: [], versions: [], shareToken: null, ...extra });
  return [
    base(CUTOVER_ID, 'in-review', {
      sources: [{ kind: 'decision', id: 'd-cognito-cutover', label: 'Cutover order for legacy SSO tenants', href: decisionHref('d-cognito-cutover') }],
      comments: [
        { id: 'c-cut-1', quote: 'Roll back by restoring the shim route: under two minutes, nobody signed out.', body: 'Has the two-minute rollback been timed on a customer tenant, or only on the internal rehearsals?',
          authorId: 'u-release', authorName: 'Sienna Garcia', createdAt: clock.hoursAgo(20), resolved: false, resolvedBy: null,
          replies: [{ id: 'r-cut-1', body: 'Only internal so far. Rehearsal three on the smallest customer tenant would time it for real.', authorId: 'u-vera', authorName: 'Vera Green', createdAt: clock.hoursAgo(18) }] },
        { id: 'c-cut-2', quote: 'Watch the login error rate and the BFF 401 rate for 15 minutes.', body: 'Name the alarm thresholds that trigger the rollback, not just the window.',
          authorId: 'u-nora', authorName: 'Nora DaSilva', createdAt: clock.hoursAgo(6), resolved: false, resolvedBy: null, replies: [] },
        { id: 'c-cut-3', quote: 'Pre-flight: the tenant origin is in the Cognito app client callback and sign-out lists.', body: 'This is the check rehearsal two was missing. Good.',
          authorId: 'u-eli', authorName: 'Eli Garcia', createdAt: clock.daysAgo(2), resolved: true, resolvedBy: 'Vera Green', replies: [] },
      ],
      reviews: [
        { id: 'rv-cut-1', reviewerId: 'u-release', reviewerName: 'Sienna Garcia', requestedBy: 'u-vera', requestedByName: 'Vera Green', due: clock.daysAgo(-2).slice(0, 10), state: 'requested', note: 'The order section waits on your call.', createdAt: clock.daysAgo(1), decidedAt: null },
        { id: 'rv-cut-2', reviewerId: 'u-nora', reviewerName: 'Nora DaSilva', requestedBy: 'u-vera', requestedByName: 'Vera Green', due: clock.daysAgo(-1).slice(0, 10), state: 'requested', note: null, createdAt: clock.daysAgo(1), decidedAt: null },
      ],
      versions: [
        { id: 'v-cut-1', label: 'First draft', title: 'Tenant cutover plan', authorName: 'Vera Green', createdAt: clock.daysAgo(6),
          markdown: '# Tenant cutover plan\n\nTwelve customer tenants and two internal ones leave the SAML shim one at a time.\n\n## Gate for every tenant\n- Flip the IdP route for that tenant only.\n- Watch the login error rate for 15 minutes.\n- Roll back by restoring the shim route.\n\n## Rehearsals\n- Rehearsal one (internal): passed, zero forced logouts.' },
        { id: 'v-cut-2', label: 'After rehearsal two', title: 'Tenant cutover plan', authorName: 'Vera Green', createdAt: clock.daysAgo(2),
          markdown: '# Tenant cutover plan\n\nTwelve customer tenants and two internal ones leave the SAML shim one at a time, each with the single-tenant cutover runbook.\n\n## Gate for every tenant\n- Pre-flight: the tenant origin is in the Cognito app client callback and sign-out lists.\n- Flip the IdP route for that tenant only.\n- Watch the login error rate and the BFF 401 rate for 15 minutes.\n- Roll back by restoring the shim route.\n\n## Rehearsals\n- Rehearsal one (internal): passed, zero forced logouts.\n- Rehearsal two (internal): failed at the flip, the tenant origin was missing from the callback list.' },
      ],
    }),
    ...SEEDED_PAGES.map(s => base(s.id, s.stage, { template: s.template, sources: s.sources, comments: s.comments ?? [], reviews: s.reviews ?? [],
      versions: [{ id: `v-${s.id.slice(5, 13)}`, label: 'Drafted by the agent', title: s.title, markdown: s.markdown, authorName: 'Drafting agent', createdAt: clock.daysAgo(s.ageDays) }] })),
  ];
}
export const studioStates = defineFixture<StudioState>({ key: 'document-studio', scenarios: { default: seededStudio, empty: () => [] } });

export function studioFor(documentId: string): StudioState {
  let row = studioStates.rows().find(s => s.documentId === documentId);
  if (!row) { row = { documentId, stage: 'draft', template: null, instruction: null, sources: [], comments: [], reviews: [], versions: [], shareToken: null }; studioStates.rows().push(row); }
  return row;
}
export function addVersion(documentId: string, input: { label: string; title: string; markdown: string; authorName: string }): StudioVersion {
  const state = studioFor(documentId);
  const version: StudioVersion = { id: `v-${randomUUID().slice(0, 8)}`, ...input, createdAt: clock.nowIso() };
  state.versions.push(version);
  return version;
}
/** A save from the editor: a version at most every ten minutes, so history reads as checkpoints, not keystrokes. */
export function noteSaved(documentId: string, input: { title: string; markdown: string; authorName: string }): void {
  const state = studioFor(documentId), last = state.versions[state.versions.length - 1];
  if (last && last.markdown === input.markdown) return;
  if (last && Date.parse(clock.nowIso()) - Date.parse(last.createdAt) < 10 * 60_000 && last.label === 'Edited') { last.markdown = input.markdown; last.title = input.title; last.createdAt = clock.nowIso(); return; }
  addVersion(documentId, { label: 'Edited', ...input });
}

export function stageLabel(stage: DocumentStage): string { return stage === 'in-review' ? 'In review' : stage === 'approved' ? 'Approved' : 'Draft'; }
