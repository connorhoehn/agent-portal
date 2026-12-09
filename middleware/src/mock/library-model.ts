// The Agent library's offline model (W-7 workbench).
//
// No Bedrock call runs on the mock, but a playground that echoes the prompt
// back teaches nobody anything. This stand-in reads the TEMPLATE the way a
// model would read its instructions — which output format it asks for, which
// rules it states — and answers the INPUTS with that. So two versions of one
// prompt answer the same input differently, a rule added to fix a failure
// really does fix it, and an eval run grades something that moved because
// the prompt moved. Deterministic in (template, inputs): the same case always
// scores the same way. Every answer is labelled simulated by the caller.

import type { PromptVariable } from '../lib/prompt-contract.js';

export interface ModelAsk {
  assetName: string;
  description: string;
  template: string;
  inputs: Record<string, string>;
}

export interface ModelAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pick = <T,>(seed: number, xs: readonly T[]): T => xs[(seed >>> 0) % xs.length] as T;
const words = (s: string): number => (s.match(/\S+/g) ?? []).length;

/** The template with its inputs in place, as a model would receive it. */
export function renderTemplate(template: string, inputs: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, name: string) => inputs[name] ?? `[${name}]`);
}

/** Rules the template states as `always include "X"` lines — honoured verbatim. */
function statedInclusions(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/always (?:say|include|mention|name)\s+"([^"]+)"/gi)) out.push(m[1] ?? '');
  return out.filter(Boolean);
}

const genre = (a: ModelAsk): string => {
  const t = `${a.assetName} ${a.description} ${a.template}`.toLowerCase();
  if (/triage|severit/.test(t)) return 'triage';
  if (/csrf/.test(t)) return 'csrf';
  if (/personal data|pii/.test(t)) return 'pii';
  if (/email|status update|stakeholder/.test(t)) return 'email';
  if (/retro|post-?mortem|incident/.test(t)) return 'retro';
  if (/decision|adr|design thread/.test(t)) return 'adr';
  if (/route|routes|sub-agent|supervisor/.test(t)) return 'routing';
  return 'generic';
};

// ── triage: the asset the demo story is about ──────────────────────────────

const S1_WORDS = ['data loss', 'outage', 'is down', 'all users', 'cannot log in', 'corrupt', 'billing double'];
const SECURITY_WORDS = ['xss', 'token', 'credential', 'injection', 'leak', 'exposed', 'permission'];
const S2_WORDS = ['error', 'fails', 'broken', 'crash', 'timeout', 'wrong', 'missing', '500'];

function triage(a: ModelAsk, seed: number): string {
  const report = Object.values(a.inputs).join(' ').toLowerCase();
  const tpl = a.template.toLowerCase();
  const securityRule = /security[^.\n]*always s1|always s1[^.\n]*security/.test(tpl);
  const customerRule = /customer[^.\n]*(?:raise|bump)/.test(tpl);
  const hit = (xs: string[]) => xs.find((w) => report.includes(w));
  let severity = 'S3';
  let reason = pick(seed, ['a cosmetic or low-reach problem with a workaround', 'it affects few people and has a workaround', 'nothing is blocked; it reads as polish']);
  const s1 = hit(S1_WORDS);
  const sec = hit(SECURITY_WORDS);
  const s2 = hit(S2_WORDS);
  if (s1) { severity = 'S1'; reason = `"${s1}" means people are blocked or data is at risk`; }
  else if (sec && securityRule) { severity = 'S1'; reason = `it reports a security problem ("${sec}"), which the rules make S1`; }
  else if (sec) { severity = 'S2'; reason = `"${sec}" suggests a defect in a protected path, but nothing says anyone is blocked`; }
  else if (s2) { severity = 'S2'; reason = `"${s2}" points to a real defect with a workaround`; }
  if (customerRule && /customer|client/.test(report) && severity === 'S3') { severity = 'S2'; reason = 'a customer reported it, which the rules raise to S2'; }
  const team = sec ? 'Platform security' : /pay|invoice|billing/.test(report) ? 'Billing' : /login|sso|auth/.test(report) ? 'Identity' : pick(seed >> 3, ['Web app', 'Core services', 'Mobile']);
  if (/json/.test(tpl)) {
    return JSON.stringify({ severity, reason, route_to: team, confidence: Number((0.62 + (seed % 33) / 100).toFixed(2)) }, null, 2);
  }
  const opener = pick(seed >> 5, ['Severity', 'Triage', 'Assessed severity']);
  return `${opener}: ${severity}\nWhy: ${reason}.\nRoute to: ${team}.`;
}

function email(a: ModelAsk, seed: number): string {
  const initiative = a.inputs['initiative'] ?? 'the initiative';
  const audience = a.inputs['audience'] ?? 'the team';
  const board = (a.inputs['board_state'] ?? '').trim();
  const lines = board.split(/\n|;/).map((l) => l.trim()).filter(Boolean).slice(0, 3);
  const brief = /three sentences|brief|short/.test(a.template.toLowerCase());
  const greeting = pick(seed, [`Hi ${audience},`, `Hello ${audience},`, `${audience.charAt(0).toUpperCase()}${audience.slice(1)},`]);
  const lead = pick(seed >> 2, [
    `${initiative} is on track this week.`, `A quick update on ${initiative}.`, `${initiative} moved forward, with one risk worth your attention.`,
  ]);
  const body = lines.length ? lines.map((l) => `- ${l}`).join('\n') : '- Work continues on the current sprint.';
  const ask = pick(seed >> 4, ['No decision needed from you this week.', 'One ask: confirm the revised date by Friday.', 'I will flag it early if the risk grows.']);
  if (brief) return `Subject: ${initiative}: this week\n\n${greeting}\n\n${lead} ${lines[0] ?? ''} ${ask}`.trim();
  return `Subject: ${initiative} update\n\n${greeting}\n\n${lead}\n\n${body}\n\n${ask}\n\nThanks,\nThe ${initiative} team`;
}

function retro(a: ModelAsk, seed: number): string {
  const notes = Object.values(a.inputs).join(' ').trim() || 'the incident notes';
  const first = notes.split(/[.\n]/).map((s) => s.trim()).filter(Boolean);
  return [
    `What happened: ${first[0] ?? notes}.`,
    `Impact: ${pick(seed, ['about forty minutes of failed requests for some users', 'a slow checkout for one region', 'stale dashboards for the morning'])}.`,
    `Why: ${first[1] ?? 'a change shipped without a staged rollout'}.`,
    `What we will change: ${pick(seed >> 2, ['stage the rollout behind a flag', 'add an alert on the error budget', 'write the runbook step that was missing'])}.`,
  ].join('\n');
}

function adr(a: ModelAsk, seed: number): string {
  const thread = Object.values(a.inputs).join(' ').trim();
  const topic = thread.split(/[.\n]/)[0]?.trim() || 'the proposal';
  return `Context: ${topic}.\nDecision: ${pick(seed, ['adopt the proposal as written', 'adopt it for new services only', 'defer until the load test lands'])}.\nConsequences: ${pick(seed >> 1, ['one more service to run', 'a migration for two teams', 'nothing changes for callers'])}.`;
}

function csrf(a: ModelAsk): string {
  const diff = a.inputs['diff'] ?? Object.values(a.inputs).join('\n');
  const hit = ['csrf.disable', 'skip_csrf', 'SameSite=None', '@csrf_exempt', 'verify_csrf_token(False'].find((m) => diff.includes(m));
  return hit
    ? JSON.stringify({ verdict: 'UNSAFE', evidence: `found "${hit}" — weakens CSRF protection` })
    : JSON.stringify({ verdict: 'SAFE', evidence: 'no CSRF-relevant changes detected' });
}

function pii(a: ModelAsk): string {
  const doc = Object.values(a.inputs).join('\n');
  const found = [
    ...(doc.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).map((v) => `email address ${v}`),
    ...(doc.match(/\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/g) ?? []).map((v) => `phone number ${v}`),
  ];
  return found.length ? `Personal data found:\n${found.map((f) => `- ${f}`).join('\n')}` : 'No personal data found.';
}

function routing(a: ModelAsk, seed: number): string {
  const q = Object.values(a.inputs).join(' ').toLowerCase();
  const agent = /who|person|expert|skill/.test(q) ? 'search' : /risk|late|slip/.test(q) ? 'risk' : /sprint|board/.test(q) ? 'delivery' : 'search';
  return `Route to: ${agent}\nBecause: ${pick(seed, ['the question asks for people and their skills', 'it needs the org graph, not a document', 'the answer lives in the current sprint data'])}.`;
}

function generic(a: ModelAsk, seed: number): string {
  const text = Object.values(a.inputs).filter((v) => v.trim()).join('. ') || a.description;
  const clauses = text.split(/[.;\n]+/).map((c) => c.trim()).filter((c) => c.length > 3).slice(0, 5);
  const tpl = a.template.toLowerCase();
  if (/next step|action|owner|follow.?up/.test(tpl)) {
    return ['Next steps:', ...clauses.map((c) => {
      const owner = /\b([A-Z][a-z]+)\s+(?:will|to|should|owns)\b/.exec(c)?.[1];
      return `- ${owner ? `${owner}: ` : 'Owner to confirm: '}${c.replace(/^([A-Z][a-z]+)\s+will\s+/, '')}`;
    })].join('\n');
  }
  if (/summar|retro|recap/.test(tpl)) {
    return [`Summary: ${clauses[0] ?? text}.`, ...(clauses.length > 1 ? ['Key points:', ...clauses.slice(1).map((c) => `- ${c}`)] : [])].join('\n');
  }
  const lead = pick(seed, ['Here is what stands out', 'In short', 'The main points']);
  return [`${lead}:`, ...clauses.map((c) => `- ${c}`), pick(seed >> 2, ['Open question: who owns the next step?', 'Unsure: whether this is the whole picture.', ''])].filter(Boolean).join('\n');
}

/** Answer one input with one template, as the model would (simulated). */
export function mockModelAnswer(a: ModelAsk): ModelAnswer {
  const seed = hash(`${a.template}\u0000${JSON.stringify(a.inputs)}`);
  const g = genre(a);
  let text = g === 'triage' ? triage(a, seed) : g === 'email' ? email(a, seed) : g === 'retro' ? retro(a, seed)
    : g === 'adr' ? adr(a, seed) : g === 'csrf' ? csrf(a) : g === 'pii' ? pii(a) : g === 'routing' ? routing(a, seed) : generic(a, seed);
  const must = statedInclusions(a.template).filter((s) => !text.includes(s));
  if (must.length) text += `\n${must.map((s) => `Note: ${s}`).join('\n')}`;
  const inputTokens = Math.round(words(renderTemplate(a.template, a.inputs)) * 1.35) + 40;
  const outputTokens = Math.round(words(text) * 1.35) + 4;
  // Nova Lite list price per 1k tokens, in and out.
  const costUsd = Number(((inputTokens * 0.00006 + outputTokens * 0.00024) / 1000).toFixed(6));
  return { text, inputTokens, outputTokens, latencyMs: 380 + (seed % 900), costUsd };
}

// ── Drafting from an instruction ───────────────────────────────────────────

export interface DraftProposal {
  name: string;
  description: string;
  kind: 'prompt' | 'evaluator' | 'system';
  template: string;
  variables: PromptVariable[];
  samples: Record<string, string>;
  examples: Array<{ name: string; inputs: Record<string, string>; expected?: string; source: string }>;
  /** What the agent did, in one line. */
  line: string;
}

/** Last month's bug reports, as the issue tracker would hand them over. */
export const PAST_BUG_REPORTS: Array<{ title: string; body: string; severity: string }> = [
  { title: 'Checkout is down for EU customers', body: 'Checkout is down for all users in the EU region since 09:10; orders fail with a 502.', severity: 'S1' },
  { title: 'Export to CSV drops the last row', body: 'The CSV export is missing the last row of every report. Workaround: export twice.', severity: 'S2' },
  { title: 'Session token visible in page URL', body: 'After SSO the session token is exposed in the URL and ends up in browser history.', severity: 'S1' },
  { title: 'Tooltip overlaps the save button', body: 'On narrow screens the help tooltip covers the save button until you scroll.', severity: 'S3' },
  { title: 'Weekly digest sends at the wrong hour', body: 'The weekly digest arrives at 3am local time instead of 9am; the content is right.', severity: 'S3' },
];

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function mockDraftAsset(instruction: string): DraftProposal {
  const text = instruction.trim();
  const lower = text.toLowerCase();
  const kind: DraftProposal['kind'] = /evaluat|judge|grade|check whether|classif/.test(lower) && !/triage/.test(lower) ? 'evaluator'
    : /system prompt|agent that/.test(lower) ? 'system' : 'prompt';
  const wantsExamples = /example|last month|past|history/.test(lower);
  if (/triage|severit|bug report/.test(lower)) {
    const levels = /three|3/.test(lower) ? ['S1', 'S2', 'S3'] : ['S1', 'S2', 'S3'];
    return {
      name: 'Bug report triage', kind: 'prompt',
      description: `Sorts an incoming bug report into ${levels.join(', ')} and says why and which team should take it.`,
      template: [
        'You triage incoming bug reports for the product team.',
        '',
        `Give each report one severity:`,
        '- S1: people are blocked, data is at risk, or the product is down.',
        '- S2: a real defect with a workaround.',
        '- S3: cosmetic, low reach, or polish.',
        '',
        'Answer with the severity, one sentence on why, and the team to route it to.',
        '',
        'Report title: {{title}}',
        'Report:',
        '{{report}}',
      ].join('\n'),
      variables: [
        { name: 'title', type: 'text', required: true, source: 'caller', description: 'The report\'s title as filed' },
        { name: 'report', type: 'longtext', required: true, source: 'untrusted', description: 'The report body, written by whoever filed it — fenced' },
      ],
      samples: { title: PAST_BUG_REPORTS[1]!.title, report: PAST_BUG_REPORTS[1]!.body },
      examples: wantsExamples ? PAST_BUG_REPORTS.map((r) => ({ name: r.title, inputs: { title: r.title, report: r.body }, expected: r.severity, source: 'last month\'s reports' })) : [],
      line: `Drafted "Bug report triage" with ${levels.length} severities, 2 inputs${wantsExamples ? ` and ${PAST_BUG_REPORTS.length} examples from last month's reports` : ''}`,
    };
  }
  const goal = text.replace(/^(?:please\s+)?(?:create|make|write|draft|new|add)?\s*(?:an?\s+)?(?:prompt|evaluator|system prompt|asset)?\s*(?:that|to|which|for)?\s*/i, '').trim() || text;
  // "turns a sales call transcript into next steps" → name "Sales call transcript to next steps", instruction "You turn …".
  const verbMatch = /^(\w+?)(?:es|s)?\s+(.*)$/.exec(goal);
  const base = verbMatch && /s$/.test(goal.split(/\s+/)[0] ?? '') ? (goal.split(/\s+/)[0] ?? '').replace(/(ss)$/, '$1').replace(/([^s])s$/, '$1').replace(/izes$/, 'ize') : null;
  const rest = goal.split(/\s+/).slice(1).join(' ');
  const obj = rest.replace(/^(?:an?|the|our)\s+/i, '');
  const into = /^(.*?)\s+(?:into|to|as)\s+(.*)$/.exec(obj);
  const name = titleCase(base
    ? (into ? `${into[1]} to ${into[2]!.split(/\s+/).slice(0, 3).join(' ')}` : /summari/.test(base) ? `${obj.split(/\s+/).slice(0, 4).join(' ')} summary` : `${base} ${obj.split(/\s+/).slice(0, 5).join(' ')}`)
    : goal.split(/[,.;]| with | from /)[0]!.split(/\s+/).slice(0, 5).join(' ')).replace(/\s+(?:with|and|for|of|from|in|by)$/i, '');
  const sentence = base ? `${base} ${rest}` : goal;
  const isNotes = /notes|transcript|thread|meeting|retro|incident/.test(lower);
  const varName = isNotes ? 'notes' : 'input';
  return {
    name, kind,
    description: `${titleCase(goal)}.`,
    template: [`You ${sentence}.`, '', 'Be concrete and short. Say what you are unsure of.', '', `Input:`, `{{${varName}}}`].join('\n'),
    variables: [{ name: varName, type: 'longtext', required: true, source: 'untrusted', description: isNotes ? 'The notes to work from' : 'What the person hands over' }],
    samples: { [varName]: isNotes ? 'The deploy at 14:02 doubled error rates. Rolled back at 14:40. The canary stage was skipped.' : 'Our onboarding checklist has grown to forty steps and new hires skip half of them.' },
    examples: [],
    line: `Drafted "${name}" (${kind}) with one input, ${varName}`,
  };
}

// ── Improving from failures ────────────────────────────────────────────────

export interface FailureNote { inputs: Record<string, string>; expected: string; got: string }

/** The next version's template: the current one plus a rule per kind of failure. */
export function mockImproveTemplate(template: string, failures: FailureNote[]): { template: string; note: string } {
  const rules: string[] = [];
  const lower = template.toLowerCase();
  for (const f of failures) {
    const input = Object.values(f.inputs).join(' ').toLowerCase();
    if (f.expected === 'S1' && SECURITY_WORDS.some((w) => input.includes(w)) && !/security[^.\n]*always s1/.test(lower)) {
      rules.push('- A report of a security problem (an exposed token or credential, XSS, injection, a permission leak) is always S1.');
    } else if (/customer|client/.test(input) && f.expected === 'S2' && !/customer[^.\n]*raise/.test(lower)) {
      rules.push('- A report filed by a customer is raised to at least S2.');
    } else if (f.expected && !/^S[123]$/.test(f.expected)) {
      rules.push(`- When the input is about "${Object.values(f.inputs)[0]?.slice(0, 40) ?? 'this'}", always include "${f.expected}".`);
    }
  }
  const unique = [...new Set(rules)];
  if (!unique.length) return { template, note: 'No rule could be drawn from these failures; the template is unchanged.' };
  const marker = /\n\nAnswer with|\n\nInput:|\n\nReport title:/;
  const at = template.search(marker);
  const block = `\n\nRules learned from recent failures:\n${unique.join('\n')}`;
  const next = at >= 0 ? `${template.slice(0, at)}${block}${template.slice(at)}` : `${template}${block}`;
  return { template: next, note: `Adds ${unique.length} rule${unique.length === 1 ? '' : 's'} learned from ${failures.length} failed case${failures.length === 1 ? '' : 's'}: ${unique.map((r) => r.replace(/^- /, '').replace(/\.$/, '')).join('; ')}.` };
}
