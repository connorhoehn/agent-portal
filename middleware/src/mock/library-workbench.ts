// The Agent library workbench's store offline (W-7): per asset, its numbered
// versions with what changed, the draft being edited, sample values for its
// variables, saved examples, the release story and its recent runs.
//
// Seeded so the library tells one believable story: Bug report triage went
// live twelve days ago and has two failed runs waiting to teach its next
// version; the stakeholder email has v3 in a canary at 25%; the incident
// retro summary is a draft nobody has released; the CSRF evaluator has the
// long history an endpoint-tier asset collects.

import { clock, defineFixture } from './core/index.js';
import type { PromptVariable } from '../lib/prompt-contract.js';
import { PAST_BUG_REPORTS, mockDraftAsset } from './library-model.js';

export interface WbVersion {
  version: string;
  template: string;
  variables: PromptVariable[];
  /** What changed, in a sentence a reviewer reads. */
  note: string;
  author: string;
  createdAt: string;
}

export interface WbExample {
  id: string;
  name: string;
  inputs: Record<string, string>;
  /** What a good answer must say (a severity, a phrase). Optional: an example can be inputs only. */
  expected?: string;
  /** Where it came from: an example a person saved, last month's items, a failed run. */
  source: string;
  addedBy: string;
  addedAt: string;
}

export type WbEventKind =
  | 'created' | 'version' | 'draft' | 'eval' | 'signoff' | 'signoff_requested' | 'owner'
  | 'candidate' | 'canary' | 'promoted' | 'rolled_back' | 'duplicated' | 'retired' | 'restored' | 'renamed';

export interface WbEvent {
  id: string;
  at: string;
  by: string;
  kind: WbEventKind;
  version: string | null;
  /** The sentence the story shows. */
  line: string;
}

export interface WbRun {
  id: string;
  at: string;
  /** Who called it: `bot:…`, `pipeline:…`, `runbook:…`, an agent, or the playground. */
  consumer: string;
  version: string;
  inputs: Record<string, string>;
  output: string;
  ok: boolean;
  /** When a reviewer marked it wrong: what it should have said, and why. */
  expected?: string;
  why?: string;
  costUsd: number;
  latencyMs: number;
}

export interface WbRecord {
  assetId: string;
  versions: WbVersion[];
  draft: { template: string; variables: PromptVariable[]; note: string | null; updatedAt: string; updatedBy: string } | null;
  samples: Record<string, string>;
  examples: WbExample[];
  events: WbEvent[];
  runs: WbRun[];
  live: string | null;
  candidate: string | null;
  canary: { version: string; share: number } | null;
  /** Who signed off the newest version (sign-offs belong to a version). */
  signedOffBy: string[];
  signoffRequestedFrom: string[];
}

const ago = (h: number): string => clock.hoursAgo(h);
let seq = 0;
const ev = (h: number, by: string, kind: WbEventKind, version: string | null, line: string): WbEvent =>
  ({ id: `ev-${(seq += 1)}`, at: ago(h), by, kind, version, line });

function triageRecord(): WbRecord {
  const v1 = mockDraftAsset('a prompt that triages incoming bug reports into our three severities, with examples from last month\'s items');
  const runs: WbRun[] = [
    { consumer: 'bot:support-intake', h: 2, i: 2, ok: false, expected: 'S1', why: 'An exposed session token is a security issue; it was triaged S2 and sat in the queue for a day.', out: 'Severity: S2\nWhy: "token" suggests a defect in a protected path, but nothing says anyone is blocked.\nRoute to: Platform security.' },
    { consumer: 'bot:support-intake', h: 5, i: 0, ok: true, out: 'Severity: S1\nWhy: "is down" means people are blocked or data is at risk.\nRoute to: Core services.' },
    { consumer: 'pipeline:intake-triage', h: 9, i: 1, ok: true, out: 'Triage: S2\nWhy: "missing" points to a real defect with a workaround.\nRoute to: Web app.' },
    { consumer: 'bot:support-intake', h: 20, i: 5, ok: false, expected: 'S2', why: 'A paying customer filed it and lost a morning; customer reports should not sit at S3.', out: 'Severity: S3\nWhy: nothing is blocked; it reads as polish.\nRoute to: Mobile.' },
    { consumer: 'pipeline:intake-triage', h: 30, i: 3, ok: true, out: 'Severity: S3\nWhy: a cosmetic or low-reach problem with a workaround.\nRoute to: Web app.' },
    { consumer: 'runbook:weekly-bug-review', h: 50, i: 4, ok: true, out: 'Assessed severity: S2\nWhy: "wrong" points to a real defect with a workaround.\nRoute to: Core services.' },
  ].map((r, n) => {
    const report = r.i === 5
      ? { title: 'Invoice PDF shows yesterday\'s date', report: 'Customer report (Northwind): the invoice PDF prints yesterday\'s date, so their finance team rejects it.' }
      : { title: PAST_BUG_REPORTS[r.i]!.title, report: PAST_BUG_REPORTS[r.i]!.body };
    return { id: `run-triage-${n + 1}`, at: ago(r.h), consumer: r.consumer, version: '1', inputs: report, output: r.out, ok: r.ok,
      ...(r.expected ? { expected: r.expected, why: r.why } : {}), costUsd: 0.00009 + n * 0.000004, latencyMs: 640 + n * 70 };
  });
  return {
    assetId: 'lib-bug-triage',
    versions: [{ version: '1', template: v1.template, variables: v1.variables, note: 'First version, drafted from an instruction: three severities, why, and the team to route to.', author: 'Mia Singh', createdAt: ago(300) }],
    draft: null,
    samples: v1.samples,
    examples: v1.examples.slice(0, 3).map((e, n) => ({ id: `ex-triage-${n + 1}`, name: e.name, inputs: e.inputs, ...(e.expected ? { expected: e.expected } : {}), source: e.source, addedBy: 'Mia Singh', addedAt: ago(300) })),
    events: [
      ev(300, 'Mia Singh', 'created', '1', 'Mia Singh asked for "a prompt that triages incoming bug reports into our three severities"; the agent drafted it with three examples from last month.'),
      ev(296, 'Mia Singh', 'eval', '1', 'Evals ran on v1: 3 of 3 cases passed (simulated).'),
      ev(290, 'Mia Singh', 'candidate', '1', 'v1 became the candidate.'),
      ev(288, 'Mia Singh', 'promoted', '1', 'v1 went live for support intake and the triage pipeline.'),
      ev(20, 'Simone Chang', 'eval', '1', 'A customer\'s invoice report was marked wrong: triaged S3, should have been S2.'),
      ev(2, 'Simone Chang', 'eval', '1', 'An exposed session token was marked wrong: triaged S2, should have been S1.'),
    ],
    runs,
    live: '1', candidate: null, canary: null, signedOffBy: [], signoffRequestedFrom: [],
  };
}

const EMAIL_V1 = 'Write a status email about {{initiative}} for {{audience}}.\n\nBoard state:\n{{board_state}}';
const EMAIL_V2 = 'Write a status email about {{initiative}} for {{audience}}, in a {{tone}} register.\n\nBoard state:\n{{board_state}}';
const EMAIL_V3 = 'Write a status email about {{initiative}} for {{audience}}, in a {{tone}} register.\nKeep it brief: three sentences, then the one ask, if there is one.\n\nBoard state:\n{{board_state}}';

function emailRecord(): WbRecord {
  const vars = (tone: boolean): PromptVariable[] => [
    { name: 'initiative', type: 'text', required: true, source: 'caller', description: 'Initiative the update is about' },
    { name: 'audience', type: 'enum', required: true, source: 'caller', options: ['execs', 'the team', 'a customer'] },
    ...(tone ? [{ name: 'tone', type: 'text' as const, required: false, source: 'literal' as const, default: 'plain and direct' }] : []),
    { name: 'board_state', type: 'longtext', required: true, source: 'retrieved', description: 'Sprint/board rollup pulled at render time — fenced, never inlined' },
  ];
  const runs: WbRun[] = [
    ['portal:studio', 3, '3'], ['portal:studio', 7, '2'], ['bot:friday-status', 26, '2'], ['bot:friday-status', 26, '3'], ['portal:studio', 70, '2'],
  ].map(([consumer, h, version], n) => ({
    id: `run-email-${n + 1}`, at: ago(Number(h)), consumer: String(consumer), version: String(version),
    inputs: { initiative: 'Checkout rewrite', audience: 'execs', board_state: '12 of 18 stories done; payments API slipped a week; load test passed' },
    output: version === '3'
      ? 'Subject: Checkout rewrite: this week\n\nHi execs,\n\nCheckout rewrite moved forward, with one risk worth your attention. 12 of 18 stories done One ask: confirm the revised date by Friday.'
      : 'Subject: Checkout rewrite update\n\nHi execs,\n\nA quick update on Checkout rewrite.\n\n- 12 of 18 stories done\n- payments API slipped a week\n- load test passed\n\nNo decision needed from you this week.\n\nThanks,\nThe Checkout rewrite team',
    ok: true, costUsd: 0.00021 + n * 0.00001, latencyMs: 900 + n * 40,
  }));
  return {
    assetId: 'lib-stakeholder-email',
    versions: [
      { version: '1', template: EMAIL_V1, variables: vars(false), note: 'First version.', author: 'Mia Singh', createdAt: ago(900) },
      { version: '2', template: EMAIL_V2, variables: vars(true), note: 'Adds a tone input, defaulting to plain and direct, after execs found v1 chatty.', author: 'Mia Singh', createdAt: ago(520) },
      { version: '3', template: EMAIL_V3, variables: vars(true), note: 'Keeps it to three sentences and one ask; execs read the first lines only.', author: 'Nora DaSilva', createdAt: ago(60) },
    ],
    draft: null,
    samples: { initiative: 'Checkout rewrite', audience: 'execs', tone: 'plain and direct', board_state: '12 of 18 stories done; payments API slipped a week; load test passed' },
    examples: [
      { id: 'ex-email-1', name: 'Execs, one slip', inputs: { initiative: 'Checkout rewrite', audience: 'execs', board_state: '12 of 18 stories done; payments API slipped a week' }, expected: 'slipped', source: 'saved from the playground', addedBy: 'Mia Singh', addedAt: ago(500) },
      { id: 'ex-email-2', name: 'The team, all green', inputs: { initiative: 'Search relaunch', audience: 'the team', board_state: 'all stories done; launch Thursday' }, source: 'saved from the playground', addedBy: 'Mia Singh', addedAt: ago(500) },
    ],
    events: [
      ev(900, 'Mia Singh', 'created', '1', 'Mia Singh created the stakeholder email in Prompt Studio.'),
      ev(880, 'Mia Singh', 'promoted', '1', 'v1 went live in Studio.'),
      ev(520, 'Mia Singh', 'version', '2', 'v2 saved: adds a tone input after execs found v1 chatty.'),
      ev(515, 'Mia Singh', 'promoted', '2', 'v2 replaced v1.'),
      ev(60, 'Nora DaSilva', 'version', '3', 'v3 saved: three sentences and one ask.'),
      ev(52, 'Nora DaSilva', 'canary', '3', 'v3 started a canary: 25% of calls, the rest stay on v2.'),
    ],
    runs, live: '2', candidate: '3', canary: { version: '3', share: 25 }, signedOffBy: ['Mia Singh'], signoffRequestedFrom: [],
  };
}

function retroRecord(): WbRecord {
  const d = mockDraftAsset('a prompt that turns incident notes into a short retro summary');
  return {
    assetId: 'lib-incident-retro',
    versions: [],
    draft: { template: d.template, variables: d.variables, note: null, updatedAt: ago(26), updatedBy: 'Nora DaSilva' },
    samples: d.samples, examples: [], runs: [],
    events: [ev(28, 'Nora DaSilva', 'created', null, 'Nora DaSilva asked for "a prompt that turns incident notes into a short retro summary"; the agent drafted it.')],
    live: null, candidate: null, canary: null, signedOffBy: [], signoffRequestedFrom: [],
  };
}

function csrfRecord(): WbRecord {
  const runs: WbRun[] = Array.from({ length: 5 }, (_, n) => ({
    id: `run-csrf-${n + 1}`, at: ago(4 + n * 11), consumer: n % 2 ? 'endpoint:/v1/checks/csrf' : 'bot:inference-canary-nightly', version: '5',
    inputs: { framework: 'express', diff: n === 1 ? "app.use(csrf.disable())" : 'router.get(\'/health\', ok)' },
    output: n === 1 ? '{"verdict":"UNSAFE","evidence":"found \\"csrf.disable\\" — weakens CSRF protection"}' : '{"verdict":"SAFE","evidence":"no CSRF-relevant changes detected"}',
    ok: true, costUsd: 0.00011, latencyMs: 520 + n * 30,
  }));
  return {
    assetId: 'lib-csrf-check', versions: [], draft: null,
    samples: { framework: 'express', diff: "-  app.use(csrfProtection)\n+  // app.use(csrfProtection)" },
    examples: [], runs,
    events: [
      ev(2000, 'Simone Chang', 'created', '1', 'Simone Chang wrote the CSRF evaluator for the security review pipeline.'),
      ev(1400, 'Simone Chang', 'promoted', '3', 'v3 went live at the endpoint tier after two sign-offs.'),
      ev(400, 'Simone Chang', 'rolled_back', '3', 'v4 flagged harmless SameSite changes as unsafe; rolled back to v3 in one step.'),
      ev(90, 'Helen Desai', 'signoff', '5', 'Helen Desai signed off v5.'),
      ev(88, 'Rachel Kowalski', 'signoff', '5', 'Rachel Kowalski signed off v5.'),
      ev(80, 'Simone Chang', 'promoted', '5', 'v5 went live at the endpoint tier.'),
    ],
    live: '5', candidate: null, canary: null, signedOffBy: ['Helen Desai', 'Rachel Kowalski'], signoffRequestedFrom: [],
  };
}

export const libraryWorkbench = defineFixture<WbRecord>({
  key: 'library-workbench',
  scenarios: {
    default: () => { seq = 0; return [triageRecord(), emailRecord(), retroRecord(), csrfRecord()]; },
    empty: () => [],
  },
});
