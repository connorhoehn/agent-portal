// Ledger CO-7 (audit AG-30): the mock's summaries, pages and diagrams of the seeded conversations read as a
// drafter's work, and still pass the same quote check a model's envelope must pass.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true } } }));
jest.mock('../../providers/index.js', () => ({ agentcore: { invokeAgent: jest.fn() } }));

import { conversationDraftsFixture, draftedDiagram, draftedPage, draftedSummary } from '../conversation-drafts.js';
import { socialChannelMessagesFixture } from '../social-channels.js';
import { acceptEnvelope, digestEnvelope, leadSentence, type TranscriptLine } from '../../lib/conversation-summarize.js';
import { acceptArtifactEnvelope, pageDigest, diagramDigest } from '../../lib/conversation-artifact.js';

const linesOf = (channel: string): TranscriptLine[] => socialChannelMessagesFixture.rows()
  .filter(m => m.channel === channel)
  .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  .map(m => ({ messageId: m.id, author: String((m.metadata as Record<string, unknown>)?.['displayName'] ?? m.userId), text: m.message.replace(/\s+/g, ' ').trim(), at: m.timestamp }));

describe('authored conversation drafts', () => {
  for (const row of conversationDraftsFixture.rows()) {
    const lines = linesOf(row.channel);
    it(`${row.channel}: every span is verbatim in the seeded thread`, () => {
      const spans = [...row.summary.spans, ...row.pages.flatMap(p => p.spans), ...row.diagram.spans];
      for (const s of spans) expect([s, lines.some(l => l.text.includes(s))]).toEqual([s, true]);
    });
    it(`${row.channel}: summary, page and diagram pass the quote check, with no ids or filler`, () => {
      const summary = acceptEnvelope(draftedSummary(row.channel, lines), lines);
      expect(summary?.sourceSpans.length).toBe(row.summary.spans.length);
      const page = acceptArtifactEnvelope('doc', draftedPage(row.channel, lines, 'Cutover retry checklist', 'Cutover retry checklist'), lines, 'Cutover retry checklist');
      expect(page?.content.startsWith('# Cutover retry checklist')).toBe(true);
      const diagram = acceptArtifactEnvelope('diagram', draftedDiagram(row.channel, lines, 'The flow'), lines, 'The flow');
      expect(diagram?.nodes.length).toBe(row.diagram.steps.length + 1);
      for (const text of [summary!.content, page!.content, ...diagram!.nodes.map(n => n.label)]) {
        expect(text).not.toMatch(/\bu-[a-z]+\b|social:|Nothing is proposed/);
      }
    });
  }

  it('the auth-migration checklist page answers a checklist topic, the overview answers anything else', () => {
    const lines = linesOf('social:ch:auth-migration');
    expect(draftedPage('social:ch:auth-migration', lines, 'Cutover retry checklist', 'Cutover retry checklist')?.content).toMatch(/## Before the flip/);
    expect(draftedPage('social:ch:auth-migration', lines, 'Status for leadership', 'Status for leadership')?.content).toMatch(/## Where it stands/);
  });

  it('a reader who cannot see the quoted messages gets the digest, and an unseeded thread too', () => {
    expect(draftedSummary('social:ch:auth-migration', [])).toBeNull();
    expect(draftedSummary('social:ch:nowhere', linesOf('social:ch:general'))).toBeNull();
  });
});

describe('the model-free digest', () => {
  const lines = linesOf('social:ch:random').length ? linesOf('social:ch:random') : linesOf('social:ch:events');
  it('quotes lead sentences, cut at words, and still passes the quote check', () => {
    expect(acceptEnvelope(digestEnvelope(lines), lines)).not.toBeNull();
    expect(acceptArtifactEnvelope('doc', pageDigest(lines, 'Notes'), lines, 'Notes')?.content).not.toMatch(/Nothing is proposed/);
    const diagram = acceptArtifactEnvelope('diagram', diagramDigest(lines, 'Flow'), lines, 'Flow');
    expect(diagram).not.toBeNull();
    for (const n of diagram!.nodes) expect(n.label).not.toMatch(/: @/);
  });
  it('drops a leading mention and never cuts mid-word', () => {
    expect(leadSentence('@Nora DaSilva yes. Step four checks both.')).toBe('yes.');
    expect(leadSentence('one two three four five six', 12)).toBe('one two');
  });
});

describe('plan steps name the subject, not the whole request', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mockPlanFor, subjectOf } = require('../agent-plans.js') as typeof import('../agent-plans.js');
  it('strips the asking and keeps what it is about', () => {
    expect(subjectOf('please confirm before drafting the cutover page?')).toBe('cutover');
    expect(subjectOf('build a deck on the auth migration status for leadership')).toBe('auth migration status for leadership');
    expect(subjectOf('Make a deck from the thread')).toBe('');
  });
  it('an approval asks a sentence, and a deck with no subject takes the conversation name', () => {
    const plan = mockPlanFor('please confirm before drafting the cutover page?');
    expect(plan.steps.map(s => s.instruction)).toContain('Shall I draft the page on cutover?');
    expect(mockPlanFor('Make a deck from the thread').steps.find(s => s.kind === 'deck')?.instruction).toBe('');
  });
});
