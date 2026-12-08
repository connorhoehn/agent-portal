// What the drafter writes for a Social `/deck` of a seeded conversation, mock side (ledger CO-7, audit AG-30).
// Under MOCK_AGENTCORE no model runs, and the offline drafter (lib/deck-shared/narrative.ts mockDraftResult) can only
// repeat the template: every topic slide read "Discussion n" with two quotes and an "Evidence on file" line. For the
// conversations a demo opens, these are what a good drafter would write: a headline per topic, and what was said and
// where it landed, by first name. Each topic's `spans` are verbatim pieces of its seeded messages (mock/social-history.ts
// and mock/social-channels.ts), so the merge's quote check (acceptNarrative) takes them like any model's narrative.
// A topic is matched to the slide whose evidence holds most of its spans, so a thread that has grown since the seed
// still gets the right headline on the right stretch; a slide no topic matches keeps the offline drafter's text.
// No digits in the prose: a number must appear in that slide's own evidence, and the overview sees only a sample.

import { mockDraftResult, type DeckNarrative, type DraftDeckInput, type SourceSpan } from '../lib/deck-shared/narrative.js';
import type { DeckFacts } from '../lib/deck-shared/plan.js';

export interface DeckTopicDraft { title: string; bullets: string[]; spans: string[] }
export interface ConversationDeckDraft { overview: { bullets: string[]; spans: string[] }; topics: DeckTopicDraft[] }

const AUTH_MIGRATION: ConversationDeckDraft = {
  overview: {
    bullets: [
      'Customer tenants are moving off the SAML shim to Cognito one at a time, each move rehearsed first on the internal tenants.',
      'One rehearsal ran clean; the other failed at the flip on a missing callback origin and rolled back with nobody signed out.',
      'Sienna decides which tenant goes first once a retry is clean.',
    ],
    spans: [
      'rehearse the cutover runbook on our two internal tenants',
      'Then I decide the order once the retry is clean.',
      'zero forced logouts, login errors flat',
      'Smallest first or riskiest first changes who we warn and when.',
    ],
  },
  topics: [
    {
      title: 'Rehearse first, then one tenant at a time',
      bullets: [
        'Vera set the plan: rehearse the cutover runbook on the internal tenants, then move customers off the SAML shim one by one.',
        'A cutover never signs anyone out: the old SAML session stays valid until it expires.',
        'Theo moves Search off the shim, Mia has the support docs ready, and Rachel watches login and 401 errors during each flip.',
      ],
      spans: [
        'rehearse the cutover runbook on our two internal tenants',
        'a cutover never signs anyone out',
        'I am on call for both rehearsals',
      ],
    },
    {
      title: 'Which tenant goes first is Sienna\'s call',
      bullets: [
        'Nora argued riskiest first, while the shim is still warm; Theo argued smallest first, since a loud failure on the biggest customer costs more.',
        'Vera escalated the order to Sienna as a release call; the session hardening carries on meanwhile.',
        'Sienna wants both rehearsals through before she decides.',
      ],
      spans: [
        'Riskiest first.',
        'Smallest first.',
        'the order is a release call more than an engineering one',
        'I want both rehearsals through first, then I will decide the order.',
      ],
    },
    {
      title: 'The rehearsals: one clean, one rolled back',
      bullets: [
        'The first rehearsal went through with no forced logouts and flat login errors.',
        'The second failed at the flip: the tenant origin was missing from the Cognito callback list. Nora rolled it back and nobody was signed out.',
        'Nora proposed a runbook step that checks the callback and sign-out lists; Simone reviews it before the retry, then Sienna decides the order.',
      ],
      spans: [
        'First rehearsal is through on the cutover runbook: zero forced logouts, login errors flat.',
        'the tenant origin was missing from its Cognito callback list',
        'a new step that checks the callback and sign-out lists before the flip',
        'Then I decide the order once the retry is clean.',
      ],
    },
  ],
};

const DESIGN_REVIEWS: ConversationDeckDraft = {
  overview: {
    bullets: [
      'Design reviews of session rotation, the rubric editor, span-metric dashboards and the moderation queue.',
      'Accessibility findings came back with measured contrast, and each got an owner.',
      'The one open call is the session replay window, waiting on the compliance wording.',
    ],
    spans: [
      'Post the doc or screenshot, the decision you need and by when',
      'Revised rubric editor is up.',
      'First pass at the moderation queue redesign is up',
      'Keyboard path works end to end.',
      'Accessibility pass on the onboarding flow',
    ],
  },
  topics: [
    {
      title: 'Session rotation on tenant switch',
      bullets: [
        'Lena set the channel\'s rule: post the decision you need and by when, and tag one reviewer.',
        'The design bumps a session epoch on every tenant switch and rejects older cookies at refresh.',
        'Masquerade is exempt, so an operator never signs the real user out.',
        'Theo would ship the current window now and pay for a shorter one only if the control requires it; Rhea is checking the wording.',
      ],
      spans: [
        'Post the doc or screenshot, the decision you need and by when',
        'bump a session epoch on every switch and reject older cookies at refresh',
        'masquerade is exempt in the design',
        'Rhea is checking the control wording.',
      ],
    },
    {
      title: 'Rubric editor and span-metric dashboards',
      bullets: [
        'The rubric criteria collapse by default, with a count and the lowest score in the header.',
        'Nora\'s draft RED dashboards come from the spanmetrics connector, with no per-service code.',
        'Theo flagged channel names in gateway span names as a cardinality risk.',
      ],
      spans: [
        'collapse them, with the count and the lowest score in the header',
        'RED dashboards from span metrics: draft is up.',
        'That is a cardinality bomb.',
      ],
    },
    {
      title: 'Cardinality fixed, accessibility logged',
      bullets: [
        'A transform processor rewrites span names to the route template before the connector, with a series budget per service.',
        'Farah found the onboarding flow skips the team picker and its progress bar has no name; Lena owns the fix.',
        'The checkout drawer\'s remove icon was under the contrast rule, so it moves to the strong stroke token.',
      ],
      spans: [
        'a transform processor rewrites span names to the route template before spanmetrics',
        'focus order skips the team picker on step three',
        'so it needs the strong stroke token',
      ],
    },
    {
      title: 'Moderation queue and the revised rubric editor',
      bullets: [
        'Jonas moved the drawer icon to the strong token and it now passes.',
        'Lena\'s moderation queue redesign is up for comments; its keyboard path works, but the selected-row focus ring needs the strong ring token.',
        'Asha asked Farah for a keyboard pass on the revised rubric editor.',
      ],
      spans: [
        'Revised rubric editor is up.',
        'First pass at the moderation queue redesign is up',
        'Bumped it to the strong token',
        'so it needs the strong ring token',
      ],
    },
  ],
};

const INCIDENTS: ConversationDeckDraft = {
  overview: {
    bullets: [
      'Three incidents: a gateway reconnect storm, collector gateways killed for memory, and a stuck billing export.',
      'Each was mitigated the same day, and each left a postmortem action.',
      'Open: Sienna wants the gateway capacity call written down before the next release train.',
    ],
    spans: [
      'open with severity, symptom, start time and who is commanding',
      'the realtime gateway is dropping websocket connections',
      'That is a decision, not a ticket.',
      'alarm on the age of the oldest message',
      'two collector gateways were OOM-killed',
      'the nightly billing export is late',
    ],
  },
  topics: [
    {
      title: 'Gateway reconnect storm',
      bullets: [
        'The realtime gateway dropped websocket connections: its single task was out of CPU, and every reconnect made it worse.',
        'Theo raised the task\'s CPU and the reconnect rate went flat; Rachel commanded.',
        'Sienna wants the capacity call decided before the next release train: more CPU, a smaller profile, or a second gateway.',
      ],
      spans: [
        'the realtime gateway is dropping websocket connections',
        'Raised the task to two vCPU and redeployed.',
        'That is a decision, not a ticket.',
      ],
    },
    {
      title: 'Collector gateways ran out of memory',
      bullets: [
        'The load test never exercised a reconnect storm; adding one is a postmortem action.',
        'Two collector gateways were killed for memory under a span burst; traces were lost briefly, but no alert was missed.',
        'The fix bounds the exporter queue and puts the memory limiter first, and storage cost goes slightly down.',
      ],
      spans: [
        'add a reconnect-storm scenario to the load test',
        'two collector gateways were OOM-killed',
        'memory_limiter first in the pipeline and a bounded queue',
        'slightly down',
      ],
    },
    {
      title: 'The billing export that never finished',
      bullets: [
        'The queue timeout was shorter than the largest exports, so a second worker restarted them and nobody got a finished file.',
        'The timeout is raised and extended while an export runs, with duplicate-run protection; every delayed export is delivered.',
        'Mia asked why nothing alerted. The answer is now an action: alarm on message age and repeat receives, with a dead-letter queue.',
      ],
      spans: [
        'a second worker starts the same export',
        'Exports caught up',
        'why did nothing alert while the same export ran three times?',
        'alarm on the age of the oldest message',
      ],
    },
  ],
};

const GENERAL: ConversationDeckDraft = {
  overview: {
    bullets: [
      'The notices the org reads: the community call, office hours, the release freeze and the auth migration.',
      'New people are pointed to the right channel; reviews and runbooks are announced here.',
      'The billing export fix needs nothing from customers: it reruns on its own.',
    ],
    spans: [
      'Welcome to the community workspace.',
      'are you on the community call tomorrow?',
      'the community call moves to Thursdays',
      'the release train leaves Friday',
      'Auth Migration update',
      'Accessibility review queue is open for the autumn',
    ],
  },
  topics: [
    {
      title: 'Welcome, and the call moves to Thursdays',
      bullets: [
        'Mira opened the workspace: channels for talking in the open, direct messages for the rest.',
        'Mira moved the community call to Thursday afternoons for the autumn; recordings and transcripts land under Recordings.',
        'Asha, new from the assessment side, was pointed to this channel for releases, #incidents for outages and #auth-migration for the cutover.',
      ],
      spans: [
        'Welcome to the community workspace.',
        'the community call moves to Thursdays',
        'the recording and the transcript land under Recordings within the hour',
        'this one for release trains and freezes',
      ],
    },
    {
      title: 'Office hours, a review, the release freeze',
      bullets: [
        'Nora runs OpenTelemetry office hours: bring a StatsD service and leave with it on OTLP. Rachel is bringing the billing worker.',
        'The session token rotation review is open in #design-reviews; the question is the replay window.',
        'The release train leaves Friday and the auth service freezes the day before; Mia has two Mobile changes, both behind a flag.',
      ],
      spans: [
        'OTel office hours on Wednesday',
        'bringing the billing worker',
        'Design review for session token rotation on tenant switch is open',
        'the release train leaves Friday',
        'Both roll back with a feature flag.',
      ],
    },
    {
      title: 'Auth migration update and a new runbook',
      bullets: [
        'Vera: the BFF sign-in and key-rotation handling are live; customers leave the SAML shim one at a time once the order is set.',
        'Rachel: nobody is signed out when their tenant moves.',
        'Nora added a runbook for pinning a knowledge base\'s search type, covering both call sites; Farah opened the accessibility review queue.',
      ],
      spans: [
        'Auth Migration update',
        'And nobody gets signed out when their tenant moves.',
        'New in the runbook library',
        'Accessibility review queue is open for the autumn',
      ],
    },
    {
      title: 'The billing export fix and Thursday\'s call',
      bullets: [
        'Customers with a partial billing export need do nothing: it reruns automatically, and the backfill caught every affected export.',
        'Theo takes a slot on Thursday\'s call for the billing export postmortem, and asked Farah to check the checkout drawer\'s contrast fix.',
      ],
      spans: [
        'are you on the community call tomorrow?',
        'no, it reruns automatically',
        'I would like ten minutes on the billing export postmortem',
        'added you to the Community team',
      ],
    },
  ],
};

const OBSERVABILITY: ConversationDeckDraft = {
  overview: {
    bullets: [
      'The sprint brings span metrics behind an allow-list, the collector memory fix and the first services off StatsD.',
      'The memory fix held under a replayed burst; one error-span check is left before it closes.',
    ],
    spans: ['Sprint 11 is live', 'Burst replay passed on the fixed config', 'keep route labels templated', 'Nine services still push StatsD'],
  },
  topics: [
    {
      title: 'Span metrics, the memory fix, off StatsD',
      bullets: [
        'Span metrics start for checkout and search behind an allow-list, with route labels kept as templates.',
        'Eli\'s collector fix puts the memory limiter first and bounds the sending queue.',
        'Billing and notifications leave StatsD first, since neither pages on a StatsD metric.',
      ],
      spans: ['span metrics for checkout and search behind an allow-list', 'memory_limiter first in the pipeline', 'Billing and notifications go first', 'keep route labels templated'],
    },
    {
      title: 'The fix held; one check left',
      bullets: [
        'The rollout stops if active series pass the agreed ceiling.',
        'The burst replay passed with no memory kills; Eli checks that every error span was kept before closing it.',
        'Next: a dependency map for grouping duplicate alerts, with batch jobs declared by their owners.',
      ],
      spans: ['the rollout stops if active series pass', 'Burst replay passed on the fixed config', 'the batch jobs have to be declared by their owners'],
    },
  ],
};

const LLM_PLATFORM: ConversationDeckDraft = {
  overview: {
    bullets: [
      'The sprint goal: a canary judge scores every sampled answer, and golden sets gate merges.',
      'The judge model is still open; Nina decides once both candidates have run the final rubric weights.',
    ],
    spans: ['the canary judge scores every sampled answer', 'I will decide the judge model once both candidates have run the final rubric weights'],
  },
  topics: [
    {
      title: 'Choosing the canary judge',
      bullets: [
        'Nova Pro agreed with human labels more often in the pilot; Nova Lite costs far less per judged answer.',
        'Caleb: halving the sample rate funds Nova Pro at the current spend.',
        'Golden sets are versioned with their prompt, and a drop in any rubric dimension fails the merge. Katya is fixing the prompt cache stampede.',
      ],
      spans: ['Nova Pro agrees with human labels', 'halving the sample rate', 'Golden sets are versioned with their prompt now.', 'Jitter plus stale-while-revalidate is the fix.'],
    },
  ],
};

const EVENTS: ConversationDeckDraft = {
  overview: {
    bullets: [
      'The quarterly community call is booked, with talks lined up from assessment, onboarding and the auth team.',
      'Call notes get a template: decisions first, then actions with an owner and a date.',
    ],
    spans: ['Quarterly community call is booked', 'decisions first, then actions with an owner and a date', 'could you share your screen for the agenda walkthrough?'],
  },
  topics: [
    {
      title: 'The community call agenda',
      bullets: [
        'Asha presents how assessors and moderators can share a calibration set.',
        'Jonas has a lunch-and-learn on what a mature CI pipeline looks like, from two anonymised client pipelines.',
      ],
      spans: ['how assessors and moderators can share a calibration set', 'Lunch-and-learn proposal'],
    },
    {
      title: 'Talks lined up, and notes for the call',
      bullets: [
        'Sana gives a lightning talk on onboarding feedback, right after Asha.',
        'Tech talks follow: Flink checkpoint recovery, then Nora on how the auth team rehearses a tenant cutover.',
        'Farah volunteered to take call notes and will post a template.',
      ],
      spans: ['Can I run a lightning talk on onboarding feedback?', 'how the auth team rehearses a tenant cutover', 'I volunteered for call notes.'],
    },
    {
      title: 'A notes template with decisions first',
      bullets: [
        'Jonas asked for a decisions section, the part people look for later.',
        'Farah\'s template leads with decisions, then actions with an owner and a date, then the discussion.',
      ],
      spans: ['Please include a decisions section', 'decisions first, then actions with an owner and a date'],
    },
  ],
};

const RANDOM: ConversationDeckDraft = {
  overview: {
    bullets: [
      'Off-topic by design: keyboards, a weekend run, lunch spots and a Friday playlist.',
      'Nora graphs her sourdough starter, and Rachel asks who gets paged.',
    ],
    spans: ['Rule one of #random: no work talk.', 'graph my sourdough starter', 'The keyboard arrived.', 'Friday playlist thread.'],
  },
  topics: [
    {
      title: 'Keyboards and a weekend run',
      bullets: ['Jonas found the clicky keyboard from his first job and may have bought it.', 'Asha and Vera are running the weekend race past the old office.'],
      spans: ['Found the exact mechanical keyboard from my first job', 'Anyone running the 10k on Saturday?'],
    },
    {
      title: 'Lunch, sourdough and a playlist',
      bullets: ['Mia recommends the dumpling place on the corner.', 'Nora wired a sensor to graph her sourdough starter; Rachel asked about its SLO.', 'Theo opened a Friday playlist thread.'],
      spans: ['The dumpling place on the corner.', 'graph my sourdough starter', 'Friday playlist thread.'],
    },
    {
      title: 'The playlist, and the keyboard arrives',
      bullets: ['Sana and Farah added songs without defending them.', 'Jonas\'s keyboard arrived. It is loud, and he regrets nothing.'],
      spans: ['my defense rests', 'The keyboard arrived.'],
    },
  ],
};

/** By channel. Read-only; a deck is built fresh each time, so nothing here needs a reset. */
export const CONVERSATION_DECK_DRAFTS: Readonly<Record<string, ConversationDeckDraft>> = {
  'social:ch:auth-migration': AUTH_MIGRATION,
  'social:ch:design-reviews': DESIGN_REVIEWS,
  'social:ch:incidents': INCIDENTS,
  'social:ch:general': GENERAL,
  'social:ch:observability': OBSERVABILITY,
  'social:ch:llm-platform': LLM_PLATFORM,
  'social:ch:events': EVENTS,
  'social:ch:random': RANDOM,
};

type Slide = DraftDeckInput['slides'][number];

/** The spans found verbatim in this slide's evidence, each cited to the excerpt that holds it. */
function cite(spans: readonly string[], slide: Slide): SourceSpan[] {
  return spans.flatMap((text) => {
    const hit = slide.evidence.find((e) => e.excerpt.includes(text));
    return hit ? [{ evidenceId: hit.id, text }] : [];
  });
}

/**
 * The offline drafter's result for a Social deck: the authored narrative where
 * a slide's evidence holds its spans, the generic offline narrative elsewhere.
 */
export function draftedDeckResult(channel: string | null | undefined, input: DraftDeckInput, facts: DeckFacts): Record<string, unknown> {
  const generic = mockDraftResult(input, facts) as { narratives: DeckNarrative[]; summary: string } & Record<string, unknown>;
  const deck = channel ? CONVERSATION_DECK_DRAFTS[channel] : undefined;
  if (!deck) return generic;
  const used = new Set<number>();
  let authored = 0;
  const narratives = generic.narratives.map((fallback) => {
    const slide = input.slides.find((s) => s.slideId === fallback.slideId);
    if (!slide) return fallback;
    if (slide.kind === 'conversation-overview') {
      const spans = cite(deck.overview.spans, slide);
      if (!spans.length) return fallback;
      authored += 1;
      return { slideId: slide.slideId, bullets: deck.overview.bullets, notes: 'What the conversation was about and where it landed, from the cited messages.', source_spans: spans };
    }
    if (slide.kind !== 'conversation-topic') return fallback;
    let best = -1;
    let bestSpans: SourceSpan[] = [];
    deck.topics.forEach((topic, i) => {
      if (used.has(i)) return;
      const spans = cite(topic.spans, slide);
      if (spans.length > bestSpans.length) { best = i; bestSpans = spans; }
    });
    if (best < 0) return fallback;
    used.add(best);
    authored += 1;
    const topic = deck.topics[best]!;
    return { slideId: slide.slideId, title: topic.title, bullets: topic.bullets, notes: 'What was said on this topic, from the cited messages.', source_spans: bestSpans };
  });
  return { ...generic, narratives, summary: `Drafted narrative for ${authored} of ${input.slides.length} slides from the conversation (offline drafter).` };
}
