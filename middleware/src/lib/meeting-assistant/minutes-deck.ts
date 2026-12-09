// A meeting's minutes as the shared drafter's source (ledger A-6, K-1): "Make a deck from this meeting" reads the minutes into the
// SourceDigest shape (lib/deck-shared/source-deck.ts) — the summary, the decision in the words it was recorded in, what each person
// owes and by when, the open questions, who was there — and draftSourceDeck lays it out for the audience.
import type { DeckSource } from '@connorhoehn/realtime-modules/deck';
import type { SourceDigest } from '../deck-shared/source-deck.js';
import { summaryParts } from './minutes.js';
import type { MinutesRecord } from './types.js';

export function meetingDigest(m: MinutesRecord, names: ReadonlyMap<string, string>): SourceDigest {
  const record: DeckSource = { documentId: `meeting:${m.callId}`, title: m.callName };
  const { lead, points } = summaryParts(m.summary);
  const date = new Date(m.endedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const who = m.attendees.map((id) => names.get(id) ?? 'Someone');
  const actions = m.actionItems.filter((a) => !a.done);
  const questions = m.openQuestions ?? [];
  const owes = (a: MinutesRecord['actionItems'][number]) => [a.ownerName ?? 'Nobody named yet', a.due ? `by ${a.due}` : null].filter(Boolean).join(', ');
  return {
    kind: 'meeting', title: m.callName, record, subtitle: `Meeting · ${date}`,
    summary: [lead, ...points].filter(Boolean).slice(0, 6),
    figures: [
      { value: String(m.decisions.length), label: m.decisions.length === 1 ? 'decision' : 'decisions', src: record },
      { value: String(actions.length), label: actions.length === 1 ? 'open action' : 'open actions', src: record },
      { value: String(questions.length), label: questions.length === 1 ? 'open question' : 'open questions', src: record },
    ],
    figuresTitle: 'What the meeting settled',
    ...(m.decisions.length ? { decision: { text: m.decisions[0]!, by: who.join(', '), title: 'What we decided', src: record } } : {}),
    ...(m.decisions.length > 1 ? { quotes: m.decisions.slice(1, 3).map((text) => ({ text, by: 'Decided in the meeting', src: record })) } : {}),
    ...(actions.length >= 3 ? { steps: actions.slice(0, 5).map((a) => ({ title: a.text, text: owes(a) })), stepsTitle: 'Who does what' } : {}),
    ...(questions.length ? { risks: questions.slice(0, 4).map((q) => ({ title: 'Open question', text: q })), risksTitle: 'Still open', risksSrc: record } : {}),
    people: who.map((name) => ({ name, role: 'In the meeting' })), peopleTitle: 'Who was there',
    table: { title: 'Action items', header: ['Action', 'Owner', 'Due'], rows: m.actionItems.map((a) => [a.text, a.ownerName ?? '—', a.due ?? '—']), src: record },
    nextSteps: actions.slice(0, 4).map((a) => `${a.text} (${owes(a)})`),
    ...(who[0] ? { contact: who[0] } : {}),
  };
}
