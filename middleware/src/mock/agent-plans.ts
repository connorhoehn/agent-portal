// `/agent` mock planner, mock side.
// Under MOCK_AGENTCORE the planner answers from these registered rows instead of
// calling the drafter: the first row whose keyword appears in the goal wins, and
// the last row is the default. Rows hold PLAN TEMPLATES only (step kinds and
// wording, `{goal}` standing for the requester's goal and `{subject}` for what it is about); nothing here is a count or a timestamp. Registered, so POST
// /api/__mock/reset restores them and `empty` shows the single-note default.

import { defineFixture } from './core/fixture.js';

export type MockPlanKind = 'summarize' | 'deck' | 'diagram' | 'doc' | 'draft' | 'note' | 'document:create' | 'meeting:create' | 'approval';
export interface MockPlanStep { kind: MockPlanKind; title: string; instruction: string; acceptance: string; body?: string }
export interface MockPlanRow { id: string; keywords: string[]; summary: string; steps: MockPlanStep[] }

export const agentPlansFixture = defineFixture<MockPlanRow>({
  key: 'agent.plans',
  scenarios: {
    default: () => [
      { id: 'plan-deck', keywords: ['deck', 'slides', 'present'], summary: 'Summarize the thread, then turn it into a deck.', steps: [
        { kind: 'summarize', title: 'Summarize the thread', instruction: '', acceptance: 'The summary quotes the messages it rests on.' },
        { kind: 'deck', title: 'Build a deck from the thread', instruction: '{Subject}', acceptance: 'The deck has a title slide and cites the conversation.' },
      ] },
      { id: 'plan-kickoff', keywords: ['kickoff', 'meeting', 'huddle'], summary: 'Write the kickoff notes as a document, then open a meeting for them.', steps: [
        { kind: 'document:create', title: 'Notes: {Subject}', instruction: '', acceptance: 'The document exists and holds the agenda.',
          body: '# Notes: {Subject}\n\n## Agenda\n\n1. Goals\n2. Owners\n3. Next steps\n' },
        { kind: 'meeting:create', title: 'Meeting: {Subject}', instruction: '', acceptance: 'A meeting is open that the team can join.' },
      ] },
      { id: 'plan-approval', keywords: ['approve', 'approval', 'careful', 'confirm'], summary: 'Summarize the thread, check with you, then draft the page.', steps: [
        { kind: 'summarize', title: 'Summarize the thread', instruction: '', acceptance: 'The summary quotes the messages it rests on.' },
        { kind: 'approval', title: 'Check with you before drafting the page', instruction: 'Shall I draft the page on {subject}?', acceptance: 'You approved or rejected the next step.' },
        { kind: 'doc', title: 'Draft the page', instruction: '{Subject}', acceptance: 'A page draft exists and cites the conversation.' },
      ] },
      { id: 'plan-default', keywords: [], summary: 'Summarize the thread, then draw its flow.', steps: [
        { kind: 'summarize', title: 'Summarize the thread', instruction: '', acceptance: 'The summary quotes the messages it rests on.' },
        { kind: 'diagram', title: 'Draw the flow of the conversation', instruction: '{Subject}', acceptance: 'The diagram has one box per key message and shows their order.' },
      ] },
    ],
    empty: () => [
      { id: 'plan-note', keywords: [], summary: 'Record the goal.', steps: [
        { kind: 'note', title: 'Note the goal', instruction: '', acceptance: 'The goal is written down.' },
      ] },
    ],
  },
});

const LEAD = /^(please|kindly|can you|could you|would you|will you|i need|i want|we need|let's|lets|then|and|first|confirm before|check with me before|ask me before|before you|carefully|careful|approve before)[:,]?\s+/i;
const VERB = /^(make|build|create|draft|drafting|write|writing|prepare|put together|draw|summari[sz]e|turn this into|turn the thread into|plan|set up|open|run|hold)\s+/i;
const ARTICLE = /^(a|an|the|me|us|some)\s+/i;
const NOUN = /\s+(page|deck|slides|diagram|notes|document|doc|meeting|huddle|summary)$/i;

/**
 * What the goal is about, as a short noun phrase: "please confirm before drafting the cutover page?" → "cutover".
 * Templates say `{subject}` (or `{Subject}`, capitalised) so a step reads "Shall I draft the page on cutover?" and
 * never pastes the whole request into a sentence (audit AG-30). Empty when the goal names no subject of its own
 * ("make a deck from the thread"): the step then falls back to the conversation's own name.
 */
export function subjectOf(goal: string): string {
  let s = goal.replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  for (let i = 0; i < 6; i++) {
    const next = s.replace(LEAD, '').replace(VERB, '').replace(ARTICLE, '').replace(/^(deck|page|diagram|summary|notes|document|doc)\s+(on|about|for|of|from)\s+/i, '').replace(/^(on|about|for|of|from)\s+/i, '').replace(ARTICLE, '');
    if (next === s) break;
    s = next;
  }
  s = s.replace(NOUN, '').replace(/\s+(for|from|on|about) (the|this) (thread|conversation|channel)$/i, '').trim();
  if (/^(the |this )?(thread|conversation|channel|chat|it|this|deck|slides|page|diagram|summary|notes|doc|document)?$/i.test(s)) return '';
  const words = (s || goal.trim()).split(' ');
  let out = '';
  for (const w of words) { if ((out ? `${out} ${w}` : w).length > 50) break; out = out ? `${out} ${w}` : w; }
  return out;
}

// What a plan step can do, by the words a goal uses for it. A clause with none of these is work no step kind
// covers (assigning, scheduling, changing a record), and the plan says so rather than dropping it (audit AG-13).
const COVERED = /\b(summar|wrap(?:ping)? up|recap|deck|slides?|present|diagram|draw|flow|map|page|doc|document|write[- ]?up|notes?|meeting|huddle|kickoff|call|approv|confirm|check with|careful|draft|reply|answer|post)/i;
const NOT_AN_ACTION = /^(a|an|the|this|that|its|their|our|my|some|any|all|both|each|every|of|on|in|for|from|with|about|to)\b/i;

/**
 * The parts of `goal` no plan step can do: "/agent wrap up this thread and assign the runbook review to Simone"
 * → ["assign the runbook review to Simone"]. A clause counts when it reads as an action of two words or more,
 * so "summarize the risks and decisions" leaves nothing out.
 */
export function leftOutOf(goal: string): string[] {
  return goal.replace(/^\/agent\s+/i, '').replace(/\s+/g, ' ').trim()
    .split(/\s*(?:[,;]|\band then\b|\bthen\b|\band\b|\balso\b)\s*/i)
    .map(c => c.trim().replace(/[?.!]+$/, ''))
    .filter(c => c.split(' ').length >= 2 && !NOT_AN_ACTION.test(c) && !COVERED.test(c));
}

/** The plan template for `goal` (selector: never a stored number). */
export function mockPlanFor(goal: string): Omit<MockPlanRow, 'id' | 'keywords'> {
  const rows = agentPlansFixture.rows();
  const lower = goal.toLowerCase();
  const row = rows.find(r => r.keywords.some(k => lower.includes(k))) ?? rows[rows.length - 1]!;
  // `{goal}` is the requester's own goal (clipped); `{subject}` is what it is about, `{Subject}` capitalised. Each
  // run names what it creates after the request, so two runs never collide on a room name.
  const clipped = goal.replace(/\s+/g, ' ').trim().slice(0, 50);
  const subject = subjectOf(goal);
  // A goal with no subject of its own leaves a deck's or a diagram's topic empty (it takes the conversation's
  // name); everywhere else the clipped goal stands in.
  const named = (text: string, kind: MockPlanKind): string => {
    if (!subject && text === '{Subject}' && (kind === 'deck' || kind === 'diagram')) return '';
    const about = subject || clipped;
    return text
      .replace(/\{goal\}/g, clipped)
      .replace(/\{subject\}/g, about)
      .replace(/\{Subject\}/g, about.charAt(0).toUpperCase() + about.slice(1));
  };
  const left = leftOutOf(goal).map(c => `“${c.slice(0, 80)}”`);
  const summary = left.length
    ? `${row.summary} Not in this plan: ${left.join(' and ')}. No step can do ${left.length === 1 ? 'that' : 'those'}, so ${left.length === 1 ? 'it stays' : 'they stay'} with you.`
    : row.summary;
  return { summary, steps: structuredClone(row.steps).map(step => ({
    ...step, title: named(step.title, step.kind), instruction: named(step.instruction, step.kind), ...(step.body ? { body: named(step.body, step.kind) } : {}),
  })) };
}
