// What the drafter writes for the seeded conversations, mock side (ledger CO-7, audit AG-30).
// Under MOCK_AGENTCORE no model runs, and the model-free digests (lib/conversation-summarize.ts digestEnvelope,
// lib/conversation-artifact.ts pageDigest and diagramDigest) can only quote: a summary of three verbatim quotes,
// a page of eight, a diagram ring of clipped messages. For the conversations a demo walks through, these rows
// are what a good drafter would write: prose in the conversation's own voice, decisions and owners by name, and
// a diagram of short steps. Each row's `spans` are verbatim pieces of its seeded messages (mock/social-history.ts),
// so the run's quote check accepts them like any model's envelope; a span the reader cannot see (a `since`
// window, an edited seed) is dropped, and with none left the digest answers as before.
// `{topic}` in a page stands for the requester's topic. Registered, so POST /api/__mock/reset restores them.

import { defineFixture } from './core/fixture.js';

export interface DraftPage { keywords: string[]; summary: string; body: string; spans: string[] }
export interface DraftDiagram { summary: string; steps: string[]; spans: string[] }
export interface ConversationDraftRow {
  /** The conversation's channel, e.g. `social:ch:auth-migration`. */
  channel: string;
  summary: { summary: string; body: string; spans: string[] };
  /** The first page whose keyword appears in the topic wins; the last is the default. */
  pages: DraftPage[];
  diagram: DraftDiagram;
}

const AUTH: ConversationDraftRow = {
  channel: 'social:ch:auth-migration',
  summary: {
    summary: 'Both cutover rehearsals have run: the first was clean, the second failed at the flip on a missing Cognito callback and rolled back with nobody signed out. A runbook fix is waiting on review, and Sienna decides the tenant order after a clean retry.',
    body: [
      '## Where it stands',
      'Customer tenants are moving off the SAML shim to Cognito one at a time, rehearsed first on the two internal tenants. The first rehearsal went through with zero forced logouts and flat login errors. The second failed at the flip: the hosted sign-in page still redirected to the old domain because the tenant origin was missing from its callback list. Nora rolled it back in two minutes.',
      '',
      '## Decided',
      '- A cutover never signs anyone out: the old SAML session stays valid until it expires (Vera).',
      '- The tenant order is a release call, escalated to Sienna; the session hardening carries on meanwhile.',
      '',
      '## Open',
      '- Riskiest first (Nora: the unknowns sit in the custom attribute mappings) or smallest first (Theo: a loud failure on the biggest customer costs more).',
      '',
      '## Next',
      '- Simone reviews Nora\'s runbook edit, which checks the callback and sign-out lists before the flip.',
      '- Retry the second rehearsal; Sienna decides the order once it is clean.',
    ].join('\n'),
    spans: [
      'First rehearsal is through on the cutover runbook: zero forced logouts, login errors flat.',
      'the tenant origin was missing from its Cognito callback list',
      'the order is a release call more than an engineering one',
      'a new step that checks the callback and sign-out lists before the flip',
    ],
  },
  pages: [
    {
      keywords: ['checklist', 'retry', 'runbook', 'cutover'],
      summary: 'A cutover retry checklist built from the two rehearsals: what to check before, during and after the flip, and who watches what.',
      body: [
        '# {topic}',
        '',
        'The second rehearsal failed at the flip because the tenant origin was missing from the Cognito callback list. This checklist is what the retry runs through, so the same miss cannot happen twice.',
        '',
        '## Before the flip',
        '- [ ] The tenant origin is on the Cognito callback list and the sign-out list (the new runbook step, pending Simone\'s review).',
        '- [ ] Search\'s ACS URL points at the BFF, not the shim.',
        '- [ ] Support has the new sign-in screen docs and screenshots.',
        '- [ ] Rachel is on call and watching the login error rate and the 401 rate on the BFF.',
        '',
        '## The flip',
        '- [ ] Flip the tenant; the old SAML session stays valid until its own expiry, so nobody is signed out.',
        '- [ ] Rollback is one DNS flip back while the shim is still warm.',
        '',
        '## Pass or roll back',
        '- [ ] Zero forced logouts and a flat login error rate, or roll back within two minutes.',
        '',
        '## Then',
        'Sienna decides the customer tenant order once the retry is clean.',
      ].join('\n'),
      spans: [
        'the tenant origin was missing from its Cognito callback list',
        'a new step that checks the callback and sign-out lists before the flip',
        'I am on call for both rehearsals and will watch the login error rate and the 401 rate on the BFF during each flip.',
        'it is one DNS flip back',
      ],
    },
    {
      keywords: [],
      summary: 'Where the auth migration stands after two rehearsals, what is decided, and the one call left open.',
      body: [
        '# {topic}',
        '',
        'From the #auth-migration thread: customer tenants move off the legacy SAML shim to Cognito one at a time, each move rehearsed first.',
        '',
        '## Where it stands',
        '- First rehearsal: clean, zero forced logouts, login errors flat.',
        '- Second rehearsal: failed at the flip on a missing callback origin; rolled back in two minutes, nobody signed out.',
        '- The fix is a new runbook step that checks the callback and sign-out lists before the flip, waiting on Simone\'s review.',
        '',
        '## Decided',
        '- Sessions are per tenant, and a cutover never signs anyone out.',
        '- The order of customer tenants is Sienna\'s call, after a clean retry.',
        '',
        '## Open',
        '- Riskiest first or smallest first. Nora argues the unknowns live in the two tenants with custom attribute mappings; Theo argues a failure on the biggest customer costs more than it teaches.',
      ].join('\n'),
      spans: [
        'First rehearsal is through on the cutover runbook: zero forced logouts, login errors flat.',
        'Rolled back in two minutes and nobody was signed out.',
        'Riskiest first.',
        'Smallest first.',
      ],
    },
  ],
  diagram: {
    summary: 'The cutover path so far: rehearse, fix what the rehearsal found, retry, then the order call.',
    steps: [
      'Rehearse on the internal tenants',
      'First rehearsal clean',
      'Second rehearsal fails at the flip',
      'Roll back in two minutes',
      'Runbook adds the callback check',
      'Review, then retry',
      'Sienna decides the tenant order',
    ],
    spans: [
      'rehearse the cutover runbook on our two internal tenants',
      'Second rehearsal failed at the flip',
      'Rolled back in two minutes and nobody was signed out.',
      'Then I decide the order once the retry is clean.',
    ],
  },
};

const DESIGN: ConversationDraftRow = {
  channel: 'social:ch:design-reviews',
  summary: {
    summary: 'Four reviews moved this fortnight: session token rotation ships with a session epoch at a 120-second window, span-name cardinality gets a transform before span metrics, the rubric editor collapses its criteria, and two contrast and focus fixes landed.',
    body: [
      '## Decided',
      '- Session token rotation: bump a session epoch on every tenant switch; masquerade is exempt. Ship at 120 seconds and only halve it if the SOC 2 control says 60 (Rhea is checking).',
      '- RED dashboards: a transform rewrites span names to the route template before span metrics, with a budget of 5,000 series per service.',
      '- Rubric editor: criteria collapse by default, with the count and lowest score in the header.',
      '- Checkout drawer: the remove-item icon moved to the strong stroke token and now measures 5.2:1.',
      '',
      '## Open',
      '- Onboarding step three skips the team picker and the progress bar has no accessible name; Lena owns the fix.',
      '- Farah is asked for a keyboard pass on the revised rubric editor.',
    ].join('\n'),
    spans: [
      'Proposal: bump a session epoch on every switch and reject older cookies at refresh.',
      'Then I would ship the epoch at 120 seconds now and only pay for 60 if the SOC 2 control actually says 60.',
      'a transform processor rewrites span names to the route template before spanmetrics',
      'collapse them, with the count and the lowest score in the header',
      'it measures 5.2:1 now',
    ],
  },
  pages: [{
    keywords: [],
    summary: 'The open design decisions from #design-reviews and where each one landed.',
    body: [
      '# {topic}',
      '',
      'From #design-reviews, where each post names the decision it needs and one reviewer.',
      '',
      '## Session token rotation on tenant switch',
      'A switch mints a new cookie, but old copies stayed valid for up to 120 seconds. The design bumps a session epoch on every switch and rejects older cookies at refresh; an operator in masquerade does not bump it. It ships at 120 seconds; 60 would double session reads, so it waits on the SOC 2 control wording.',
      '',
      '## RED dashboards from span metrics',
      'Rate, errors and duration per service come from the span metrics connector. The gateway puts channel names in span names, so a transform rewrites them to the route template first, capped at 5,000 series per service.',
      '',
      '## Accessibility',
      '- Onboarding: focus order skips the team picker on step three, and the progress bar has no accessible name (Lena).',
      '- Checkout drawer: fixed, 5.2:1 on the strong stroke token.',
    ].join('\n'),
    spans: [
      'masquerade is exempt in the design',
      'Adding it to the design with a budget of 5,000 series per service.',
      'focus order skips the team picker on step three',
    ],
  }],
  diagram: {
    summary: 'How a design review moves through the channel, using the session rotation review as the example.',
    steps: ['Post the design and the decision needed', 'One reviewer raises the catch', 'Design adds the exemption', 'Agree what ships now', 'Check the control before paying for more'],
    spans: [
      'Post the doc or screenshot, the decision you need and by when, and tag one reviewer, not five.',
      'masquerade is exempt in the design',
      'Rhea is checking the control wording.',
    ],
  },
};

const INCIDENTS: ConversationDraftRow = {
  channel: 'social:ch:incidents',
  summary: {
    summary: 'Three incidents this fortnight, all mitigated: a gateway reconnect storm fixed with a second vCPU, collector gateways killed by an unbounded queue, and a late billing export from a too-short visibility timeout. Two decisions and three postmortem actions are open.',
    body: [
      '## Gateway reconnect storm (Sev 2)',
      'The single gateway task hit 100% CPU at about 900 sockets; missed heartbeats caused reconnects that re-subscribed presence everywhere. Theo raised it to two vCPU and it was mitigated 36 minutes after the first page. Sienna wants the capacity call written down as a decision before the next release train.',
      '',
      '## Collector gateways OOM-killed (Sev 3)',
      'An unbounded exporter queue grew to the 2 GiB limit under a 40k spans-a-second burst; six minutes of traces were lost, no alert missed. The fix puts the memory limiter first and bounds the queue.',
      '',
      '## Billing export late (Sev 3)',
      'Exports for the largest tenants outran the 30-minute visibility timeout and ran two or three times. All 23 delayed exports are delivered.',
      '',
      '## Actions',
      '- Add a reconnect-storm scenario to the load test (Vera).',
      '- Alarm on the oldest message age and any receive count above one; dead-letter after three receives (Rachel).',
    ].join('\n'),
    spans: [
      'Mitigated 36 minutes after the first page.',
      'That is a decision, not a ticket.',
      'Fix in review: memory_limiter first in the pipeline and a bounded queue.',
      '23 delayed tenant exports delivered',
      'Postmortem action: add a reconnect-storm scenario to the load test.',
    ],
  },
  pages: [{
    keywords: [],
    summary: 'The fortnight\'s incidents with cause, fix and the actions still open.',
    body: [
      '# {topic}',
      '',
      '| Incident | Cause | Fix | Open |',
      '| --- | --- | --- | --- |',
      '| Gateway reconnect storm, Sev 2 | One vCPU saturated at about 900 sockets; reconnects re-subscribed presence | Two vCPU, mitigated in 36 minutes | The capacity decision; a reconnect-storm load test |',
      '| Collector gateways OOM-killed, Sev 3 | Unbounded exporter queue under a 40k spans-a-second burst | Memory limiter first, bounded queue | Review the fix |',
      '| Billing export late, Sev 3 | 30-minute visibility timeout, 70-minute exports | Rolled out; backfill reran every large export | Alarms on message age and receive count; a dead-letter queue |',
      '',
      'Sienna asked for the gateway capacity call as a decision: raise the CPU for good, accept a smaller profile, or lift the single-gateway safeguard.',
    ].join('\n'),
    spans: [
      'raise the CPU for good, accept a smaller profile, or lift the single-gateway safeguard',
      'the exporter\'s sending queue was unbounded',
      'the billing-export queue\'s visibility timeout is 30 minutes',
    ],
  }],
  diagram: {
    summary: 'How the gateway reconnect storm fed itself, and where it was broken.',
    steps: ['Gateway CPU pinned at 100%', 'Heartbeats miss their deadline', 'Clients reconnect', 'Every reconnect re-subscribes presence', 'Raise the task to two vCPU', 'Reconnect rate flat'],
    spans: [
      'Heartbeats miss their deadline, clients reconnect, and every reconnect re-subscribes presence on every channel, which makes it worse.',
      'Raised the task to two vCPU and redeployed.',
    ],
  },
};

const GENERAL: ConversationDraftRow = {
  channel: 'social:ch:general',
  summary: {
    summary: 'The community call moves to Thursdays at 3pm, the auth service freezes Thursday noon ahead of Friday\'s release train, and the Auth Migration\'s sign-in work is live with tenant moves waiting on the order decision.',
    body: [
      '## This week',
      '- Community call: Thursdays at 3pm; recordings and transcripts land under Recordings within the hour.',
      '- Release train leaves Friday; the auth service is frozen from Thursday noon. Changes need a rollback step and a ping to Sienna.',
      '- OTel office hours on Wednesday: bring a StatsD service and move it to OTLP live.',
      '',
      '## Worth knowing',
      '- Auth Migration: sign-in with code and PKCE and key-rotation handling are live; nobody is signed out when their tenant moves.',
      '- The billing export backfill reruns every large export from the last seven days automatically.',
      '- Farah takes two accessibility reviews a week this autumn.',
    ].join('\n'),
    spans: [
      'the community call moves to Thursdays at 3pm for the autumn',
      'The auth service is frozen from Thursday noon',
      'nobody gets signed out when their tenant moves',
      'I can take two component reviews a week',
    ],
  },
  pages: [{
    keywords: [],
    summary: 'The notices from #general that still apply.',
    body: [
      '# {topic}',
      '',
      '## Dates',
      '- Community call: Thursdays, 3pm.',
      '- Auth service freeze: Thursday noon; release train: Friday.',
      '- OTel office hours: Wednesday, 11 to 12, Town hall room.',
      '',
      '## Where to ask',
      '- Release trains and freezes here; anything on fire in #incidents; cutover work in #auth-migration.',
      '- Accessibility reviews: post the Storybook link and the states to check for Farah.',
    ].join('\n'),
    spans: [
      'the release train leaves Friday',
      'OTel office hours on Wednesday, 11 to 12 in the Town hall room.',
      'Post the Storybook link and the states you want checked.',
    ],
  }],
  diagram: {
    summary: 'Getting a change onto Friday\'s release train.',
    steps: ['Change ready with a rollback step', 'Ping Sienna before Thursday noon', 'Auth service freezes', 'Release train leaves Friday'],
    spans: ['ping me by then with the change and its rollback step'],
  },
};

export const conversationDraftsFixture = defineFixture<ConversationDraftRow>({
  key: 'agent.conversation-drafts',
  scenarios: {
    default: () => [AUTH, DESIGN, INCIDENTS, GENERAL],
    empty: () => [],
  },
});

interface Line { text: string }
type Envelope<F> = { summary: string; content: string; format: F; source_spans: string[] };

const rowFor = (channel: string | null | undefined): ConversationDraftRow | null =>
  (channel ? conversationDraftsFixture.rows().find(r => r.channel === channel) : undefined) ?? null;

/** The spans this reader can see; null when none are left (the digest answers instead). */
function visible(spans: readonly string[], lines: readonly Line[]): string[] | null {
  const kept = spans.filter(s => lines.some(l => l.text.includes(s)));
  return kept.length ? kept : null;
}

/** The authored summary of a seeded conversation, or null. */
export function draftedSummary(channel: string | null | undefined, lines: readonly Line[]): Envelope<'markdown'> | null {
  const row = rowFor(channel);
  const spans = row && visible(row.summary.spans, lines);
  return row && spans ? { summary: row.summary.summary, content: row.summary.body, format: 'markdown', source_spans: spans } : null;
}

/** The authored page for `topic` in a seeded conversation, or null. */
export function draftedPage(channel: string | null | undefined, lines: readonly Line[], title: string, topic: string): Envelope<'markdown'> | null {
  const row = rowFor(channel);
  if (!row || row.pages.length === 0) return null;
  const lower = `${topic} ${title}`.toLowerCase();
  const page = row.pages.find(p => p.keywords.some(k => lower.includes(k))) ?? row.pages[row.pages.length - 1]!;
  const spans = visible(page.spans, lines);
  const named = title.trim() || topic.trim() || 'Notes';
  return spans ? { summary: page.summary, content: page.body.replace(/\{topic\}/g, named), format: 'markdown', source_spans: spans } : null;
}

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The authored diagram of a seeded conversation as plain mxGraph, the topic in the middle, or null. */
export function draftedDiagram(channel: string | null | undefined, lines: readonly Line[], title: string): Envelope<'drawio'> | null {
  const row = rowFor(channel);
  const spans = row && visible(row.diagram.spans, lines);
  if (!row || !spans) return null;
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>',
    `<mxCell id="topic" value="${xml(title.trim() || 'Conversation')}" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="40" y="20" width="200" height="50" as="geometry"/></mxCell>`];
  row.diagram.steps.forEach((label, i) => {
    cells.push(`<mxCell id="s${i + 1}" value="${xml(label)}" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="40" y="${110 + i * 90}" width="260" height="50" as="geometry"/></mxCell>`);
    cells.push(`<mxCell id="e${i + 1}" edge="1" parent="1" source="${i === 0 ? 'topic' : `s${i}`}" target="s${i + 1}"><mxGeometry relative="1" as="geometry"/></mxCell>`);
  });
  return { summary: row.diagram.summary, content: `<mxGraphModel><root>${cells.join('')}</root></mxGraphModel>`, format: 'drawio', source_spans: spans };
}
