// Ledger CO-7 (audit AG-30, AG-13): a Social deck of a seeded conversation reads as a drafter's work (a headline per
// topic, no "Discussion n", no "Evidence on file"), passes the same quote check a model's narrative must pass, and
// ends on one Sources slide; the mock planner says which part of a goal no step can do.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true } } }));
jest.mock('../../providers/index.js', () => ({ agentcore: { invokeAgent: jest.fn() } }));

import { validateDeckSpec } from '@connorhoehn/realtime-modules/deck';
import { CONVERSATION_DECK_DRAFTS, draftedDeckResult } from '../conversation-deck-drafts.js';
import { socialChannelMessagesFixture } from '../social-channels.js';
import { leftOutOf, mockPlanFor } from '../agent-plans.js';
import { buildConversationDeckFacts, buildConversationDraftInput, citeQuoted } from '../../lib/social-deck/facts.js';
import { mergeDraft } from '../../lib/deck-shared/narrative.js';
import { previewSpec } from '../../lib/deck-shared/service.js';
import type { TranscriptLine } from '../../lib/conversation-summarize.js';

const linesOf = (channel: string): TranscriptLine[] => socialChannelMessagesFixture.rows()
  .filter(m => m.channel === channel)
  .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  .map(m => ({ messageId: m.id, author: String((m.metadata as Record<string, unknown>)?.['displayName'] ?? m.userId), text: m.message, at: m.timestamp }));

describe('authored Social decks', () => {
  for (const [channel, draft] of Object.entries(CONVERSATION_DECK_DRAFTS)) {
    const lines = linesOf(channel);
    it(`${channel}: every span is verbatim in the seeded thread`, () => {
      for (const s of [...draft.overview.spans, ...draft.topics.flatMap(t => t.spans)]) expect([s, lines.some(l => l.text.includes(s))]).toEqual([s, true]);
    });
    it(`${channel}: every narrated slide takes the authored prose, with a headline, and one Sources slide`, () => {
      const name = `#${channel.split(':').pop()}`;
      const facts = buildConversationDeckFacts({ runId: 'run-1', title: `${name} deck`, conversationName: name, lines, pages: [] });
      const merged = mergeDraft(facts, draftedDeckResult(channel, buildConversationDraftInput(facts), facts));
      expect(merged.templated).toEqual([]);
      const spec = citeQuoted(merged.spec, lines, name, merged.cited);
      const valid = validateDeckSpec(spec);
      expect(valid.ok).toBe(true);
      const topics = spec.slides.filter(s => s.id.startsWith('topic-'));
      expect(topics.length).toBeGreaterThan(0);
      for (const slide of topics) expect(String(slide.title)).not.toMatch(/^Discussion \d/);
      const text = JSON.stringify(spec.slides.map(s => [s.title, s.bullets, s.sources.map(x => [x.title, x.documentLabel])]));
      expect(text).not.toMatch(/Evidence on file|social-message:|\d{4}-\d{2}-\d{2}/);
      const preview = previewSpec(spec, 'social');
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      expect(preview.value.slides.filter(s => (s.title ?? '').startsWith('Sources')).map(s => s.title)).toEqual(['Sources']);
      expect(preview.value.warnings).toEqual([]);
    });
  }

  it('a conversation with no authored deck keeps the offline drafter', () => {
    const lines = linesOf('social:ch:moderators');
    const facts = buildConversationDeckFacts({ runId: 'run-1', title: 'Moderators', conversationName: '#moderators', lines, pages: [] });
    const result = draftedDeckResult('social:ch:moderators', buildConversationDraftInput(facts), facts) as { narratives: Array<{ title?: string }> };
    expect(result.narratives.every(n => n.title === undefined)).toBe(true);
  });
});

describe('the mock plan says what it leaves out (AG-13)', () => {
  it('names the part of the goal no step can do', () => {
    expect(leftOutOf('/agent wrap up this thread and assign the runbook review to Simone')).toEqual(['assign the runbook review to Simone']);
    expect(mockPlanFor('wrap up this thread and assign the runbook review to Simone').summary)
      .toMatch(/Not in this plan: “assign the runbook review to Simone”\. No step can do that, so it stays with you\.$/);
  });
  it('leaves a goal it fully covers alone', () => {
    expect(leftOutOf('summarize the risks and decisions')).toEqual([]);
    expect(leftOutOf('Make a deck from the thread')).toEqual([]);
    expect(mockPlanFor('please confirm before drafting the cutover page?').summary).not.toMatch(/Not in this plan/);
  });
});
