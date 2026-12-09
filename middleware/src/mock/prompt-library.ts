// The asset library, offline — the catalog `dev:mock` serves, and the
// registered as a fixture so the scenarios can reach it.
//
// WHY THIS FILE EXISTS. `MOCK_ASSETS` was a `LibraryAsset[]` at module scope
// inside providers/prompt-library.ts. It registered no fixture, so
// `GET /api/__mock/state` could not see it and `fixtureRegistry.resetAll()`
// could not move it: `/api/library` and `/api/library/:id` answered the same
// 8,328 bytes in `default`, `empty`, `error`, `large` and `fresh` alike.
// `/iq/library` was therefore the one flagship read on this ladder with no
// auditable empty state and no reachable degraded state — you could not see
// what the page does with nothing, or with a catalog that failed to load,
// without editing the source. Three floor problems, all structural:
//
//   1. NO SCENARIO CONTROL (contract.ts #4). Above.
//   2. IMPORT-TIME TIMESTAMPS (#3). `ago(h)` was
//      `new Date(Date.now() - h * 3_600_000)` evaluated inside an array
//      literal, so `updated 2h ago` meant two hours before the PROCESS
//      BOOTED. A dev server up for a day showed an asset "updated 2h ago"
//      that the corpus had aged 26 hours past.
//
// AGE IS THE CLAIM, NOT THE DAY, so nothing below uses `keepWithinToday`:
// both the table column and the drawer render `updatedAt` through
// `relativeTime`, and no surface buckets an asset by calendar day. Same
// reasoning mock/promotions.ts records for its observation stamps.
//
// IDS AND WIRE STRINGS ARE NOT INVENTED. `kind` is PromptKind and `tier` is
// PromptTier (lib/prompt-contract.ts); `lifecycleStatus` values are the ones
// `observability.prompt_version_meta.lifecycle_status` carries.

import { clock, defineFixture } from './core/index.js';
import { promptEvalRuns } from './prompt-evals.js';
import { mockDraftAsset } from './library-model.js';
import { promptLibrary, mockRenamePrompt, mockSetPromptRetired, type MockPrompt } from './canary-library.js';
// Type-only, so it is erased at compile: providers/prompt-library.ts imports
// the fixture below at run time, and a value import back the other way would
// be a genuine cycle rather than a shared shape. Same pattern as
// mock/promotions.ts.
import type {
  LibraryAsset, LibraryAssetRow,
} from '../providers/prompt-library.js';
import type { PromptContract, PromptKind, PromptTier } from '../lib/prompt-contract.js';
import { EMPTY_CONTRACT } from '../lib/prompt-contract.js';

/** `h` hours before NOW — sampled inside the rows factory, so a reset re-ages. */
const hoursAgo = (h: number): string => clock.hoursAgo(h);

function asset(
  a: Partial<LibraryAssetRow> & Pick<LibraryAssetRow, 'id' | 'name' | 'description' | 'kind'>,
): LibraryAssetRow {
  return {
    tier: 'sandbox', roles: [], tags: [], ownerName: null, version: '1',
    lifecycleStatus: 'published', contract: EMPTY_CONTRACT, evalPassRate: null,
    usedBy: [], updatedAt: hoursAgo(48), template: '', signoffs: 0, designReviewId: null, ...a,
  };
}

function contract(
  kind: PromptKind, tier: PromptTier,
  variables: PromptContract['variables'],
  guardrailId: string | null = null,
): PromptContract {
  return { kind, tier, variables, guardrailId };
}

/**
 * The offline catalog. Deliberately spans every kind, so the facets are
 * exercised offline and the "all kinds of use case for all the different
 * system roles" claim is visible rather than asserted.
 */
export function seedAssets(): LibraryAssetRow[] {
  return [
    // ── system: the agent prompts Bedrock Prompt Management holds ──
    asset({
      id: 'orgiq-supervisor-system-prompt', name: 'Supervisor · system prompt',
      description: 'Routes an org question to the right sub-agent and composes the answer.',
      kind: 'system', tier: 'internal', roles: ['member', 'sme', 'org-leader'],
      tags: ['agent', 'routing'], ownerName: 'Rachel Kowalski', version: '7',
      lifecycleStatus: 'promoted', evalPassRate: 0.94, usedBy: ['orgiq-supervisor'],
      updatedAt: hoursAgo(30),
    }),
    asset({
      id: 'orgiq-search-system-prompt', name: 'Search · system prompt',
      description: 'Finds people, skills and decisions in the org graph and cites them.',
      kind: 'system', tier: 'internal', roles: ['member', 'sme'], tags: ['agent', 'graph'],
      ownerName: 'Rachel Kowalski', version: '4', lifecycleStatus: 'promoted',
      evalPassRate: 0.91, usedBy: ['orgiq-search'], updatedAt: hoursAgo(72),
    }),

    // ── prompt: a person runs it with inputs ──
    asset({
      id: 'lib-stakeholder-email', name: 'Stakeholder update email',
      description: 'Draft an initiative status email from the board state and a tone.',
      kind: 'prompt', tier: 'internal', roles: ['program-owner', 'org-leader', 'sme'],
      tags: ['writing', 'comms'], ownerName: 'Mia Singh', version: '3',
      lifecycleStatus: 'deployed', evalPassRate: 0.88, usedBy: ['portal:studio', 'bot:friday-status'],
      updatedAt: hoursAgo(6), signoffs: 1,
      template: 'Write a status email about {{initiative}} for {{audience}}, in a {{tone}} register.\nKeep it brief: three sentences, then the one ask, if there is one.\n\nBoard state:\n{{board_state}}',
      contract: contract('prompt', 'internal', [
        { name: 'initiative', type: 'text', required: true, source: 'caller',
          description: 'Initiative the update is about' },
        { name: 'audience', type: 'enum', required: true, source: 'caller',
          options: ['execs', 'the team', 'a customer'] },
        { name: 'tone', type: 'text', required: false, source: 'literal', default: 'plain and direct' },
        { name: 'board_state', type: 'longtext', required: true, source: 'retrieved',
          description: 'Sprint/board rollup pulled at render time — fenced, never inlined' },
      ]),
    }),
    asset({
      id: 'lib-adr-summary', name: 'Design decision summary',
      description: 'Turn a design thread into an ADR-shaped decision record.',
      kind: 'prompt', tier: 'internal', roles: ['sme', 'program-owner'],
      tags: ['design', 'writing'], ownerName: 'Nora DaSilva', version: '2',
      lifecycleStatus: 'published', evalPassRate: 0.9, usedBy: ['portal:designs'],
      updatedAt: hoursAgo(20),
      contract: contract('prompt', 'internal', [
        { name: 'thread', type: 'longtext', required: true, source: 'retrieved' },
      ]),
    }),

    // ── W-7 workbench story: a prompt drafted from an instruction, live and learning ──
    (() => {
      const d = mockDraftAsset('a prompt that triages incoming bug reports into our three severities, with examples from last month\'s items');
      return asset({
        id: 'lib-bug-triage', name: d.name, description: d.description, kind: 'prompt', tier: 'internal',
        roles: ['sme', 'program-owner', 'member'], tags: ['support', 'classifier', 'triage'], ownerName: 'Mia Singh',
        version: '1', lifecycleStatus: 'promoted', evalPassRate: 1,
        usedBy: ['bot:support-intake', 'pipeline:intake-triage', 'runbook:weekly-bug-review'], updatedAt: hoursAgo(2),
        template: d.template, contract: contract('prompt', 'internal', d.variables),
      });
    })(),
    (() => {
      const d = mockDraftAsset('a prompt that turns incident notes into a short retro summary');
      return asset({
        id: 'lib-incident-retro', name: 'Incident retro summary', description: 'Turns incident notes into a four-line retro: what happened, impact, why, what changes.',
        kind: 'prompt', tier: 'internal', roles: ['sme'], tags: ['incidents', 'writing'], ownerName: 'Nora DaSilva',
        version: 'DRAFT', lifecycleStatus: 'draft', updatedAt: hoursAgo(26),
        template: d.template, contract: contract('prompt', 'internal', d.variables),
      });
    })(),

    // ── evaluator: a pipeline runs it, no human, abbreviated governance ──
    asset({
      id: 'lib-csrf-check', name: 'CSRF risk evaluator',
      description: 'Given a request change, judge whether it weakens CSRF protection. Returns a verdict + evidence.',
      kind: 'evaluator', tier: 'endpoint', roles: ['sme', 'hr-admin'],
      tags: ['security', 'review', 'classifier'], ownerName: 'Simone Chang', version: '5',
      lifecycleStatus: 'deployed', evalPassRate: 0.96,
      usedBy: ['bot:inference-canary-nightly', 'endpoint:/v1/checks/csrf'], updatedAt: hoursAgo(3),
      signoffs: 2, designReviewId: 'des-auth-rotation',
      template: 'Assess the {{framework}} change below for CSRF weakening.\n\n{{diff}}',
      contract: contract('evaluator', 'endpoint', [
        { name: 'diff', type: 'longtext', required: true, source: 'untrusted',
          description: 'The PR diff — attacker-controllable, always fenced' },
        { name: 'framework', type: 'enum', required: false, source: 'caller',
          options: ['express', 'django', 'rails', 'spring'], default: 'express' },
      ], 'gr-security-1'),
    }),
    asset({
      id: 'lib-pii-scan', name: 'PII leak evaluator',
      description: 'Flag personal data in a document before it reaches the knowledge base.',
      kind: 'evaluator', tier: 'internal', roles: ['hr-admin'], tags: ['security', 'privacy'],
      ownerName: 'Helen Desai', version: '2', lifecycleStatus: 'published', evalPassRate: 0.93,
      usedBy: ['pipeline:ingestion'], updatedAt: hoursAgo(50), signoffs: 1,
      template: 'Flag personal data in the document below.\n\n{{document}}',
      contract: contract('evaluator', 'internal', [
        { name: 'document', type: 'longtext', required: true, source: 'untrusted' },
      ]),
    }),
  ];
}

/**
 * The catalog.
 *
 * `default` — the six-asset demo corpus above.
 * `empty`   — nothing published. Declared explicitly: an undeclared scenario
 *             falls back to `default`, and "the library is empty" is the one
 *             state a six-asset seed can never show. It is also the world
 *             that proves the facets render from an empty catalog rather
 *             than throwing.
 * `error`   — the catalog is unreadable. Throwing here is the POINT: live,
 *             `loadAllAssets` merges Bedrock Prompt Management with Aurora's
 *             `prompt_version_meta`, and this is how an auditor reaches the
 *             page's failed-load state over HTTP
 *             (`POST /api/__mock/scenario {"scenario":"error","fixture":"library-assets"}`)
 *             instead of revoking an IAM grant. Note the live path degrades
 *             each source independently and only both-down produces an empty
 *             catalog — so the mock's throw is louder than any single live
 *             failure, which is the honest direction to err in a fixture.
 */
export const libraryAssets = defineFixture<LibraryAssetRow>({
  key: 'library-assets',
  scenarios: {
    default: seedAssets,
    empty: () => [],
    error: () => {
      throw new Error('library catalog unavailable: Bedrock ListPrompts and prompt_version_meta both failed');
    },
  },
});

/** The newest eval run for an asset version, or null when it has never been
 *  run. The runs are the rows; the rate on the asset is read from them. */
function latestRunRate(assetId: string, version: string): number | null | undefined {
  let latest: { ranAt: string; passRate: number | null } | undefined;
  for (const run of promptEvalRuns.rows()) {
    if (run.assetId !== assetId || run.version !== version) continue;
    if (!latest || run.ranAt > latest.ranAt) latest = run;
  }
  return latest ? latest.passRate : undefined;
}

/** The same inference the live merge makes (providers/prompt-library.ts): an
 *  `orgiq-<agent>-system-prompt` is that agent's system prompt. Offline the
 *  seeded Studio ids are `mock-<agent>-system-prompt`; the id is read, not the
 *  name, so a renamed system prompt stays one. */
const SYSTEM_PROMPT_RE = /^(?:orgiq|mock)-(.+)-system-prompt$/;

/** "graph-builder" → "Graph Builder · system prompt": the label the governed rows use. */
const systemLabel = (agent: string): string =>
  `${agent.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')} · system prompt`;

/**
 * W-7: a Prompt Studio prompt as a library asset — what the live merge does
 * with a Bedrock prompt that has no governance row (assetFromBedrock with no
 * meta). Its template is the DRAFT's, its version the newest published one.
 */
function assetFromStudio(p: MockPrompt): LibraryAsset {
  const draftVersion = p.versions.find((v) => v.version === 'DRAFT') ?? p.versions[0];
  const published = p.versions.filter((v) => v.version !== 'DRAFT');
  const system = SYSTEM_PROMPT_RE.exec(p.id);
  const kind: PromptKind = system ? 'system' : 'prompt';
  // A seeded prompt still under its Bedrock name reads as the governed rows do; a name a person gave it is kept.
  const name = system && SYSTEM_PROMPT_RE.test(p.name) ? systemLabel(system[1] ?? '') : p.name;
  return {
    id: p.id, name, description: p.description, kind, tier: 'sandbox',
    roles: [], tags: [], ownerName: null,
    version: published[0]?.version ?? 'DRAFT',
    lifecycleStatus: p.retired ? 'retired' : published.length ? 'published' : 'draft',
    contract: { ...EMPTY_CONTRACT, kind, tier: 'sandbox' },
    evalPassRate: null,
    usedBy: system ? [`orgiq-${system[1]}`] : [],
    updatedAt: draftVersion?.updatedAt ?? clock.nowIso(),
    template: draftVersion?.variant.templateText ?? '',
    signoffs: 0, designReviewId: null,
  };
}

/**
 * The catalog offline: the governed assets above, then every Prompt Studio
 * prompt they do not already describe (one list, as the live merge is one
 * list over Bedrock). A Studio prompt is the same asset as a governed row when
 * its id or its Bedrock name is that row's id.
 */
export function mockLibraryAssets(): LibraryAsset[] {
  const governed = libraryAssets.rows().map((row) => {
    // Health & usage, Release readiness and the Evals panel used to disagree
    // on one asset's pass rate — the asset carried a seeded literal while the
    // panel read the latest run. The run corpus is the source; the seeded
    // figure stands only for an asset that has never been run.
    const fromRuns = latestRunRate(row.id, row.version);
    const evalPassRate = fromRuns === undefined ? row.evalPassRate : fromRuns;
    return { ...row, evalPassRate };
  });
  const known = new Set(governed.map((a) => a.id));
  const describedAlready = (p: MockPrompt): boolean => {
    const system = SYSTEM_PROMPT_RE.exec(p.id);
    return known.has(p.id) || known.has(p.name) || (!!system && known.has(`orgiq-${system[1]}-system-prompt`));
  };
  const studio = promptLibrary.rows().filter((p) => !describedAlready(p)).map(assetFromStudio);
  return [...governed, ...studio];
}

/** Rename an asset in whichever store holds it. False when neither does. */
export function mockRenameAsset(id: string, name: string): boolean {
  const row = libraryAssets.rows().find((a) => a.id === id);
  if (row) { row.name = name; row.updatedAt = clock.nowIso(); return true; }
  return mockRenamePrompt(id, name) != null;
}

/** The status a governed row had before it was retired. Keyed by the row, so a
 *  fixture reset (new rows) forgets it along with the retirement. */
const statusBeforeRetire = new WeakMap<LibraryAssetRow, string>();

/**
 * Retire or restore an asset. A governed row is restored to the status it had
 * (`published` when that is unknown); a Studio prompt carries the mark itself.
 * False when neither store holds the id.
 */
export function mockSetAssetRetired(id: string, retired: boolean): boolean {
  const row = libraryAssets.rows().find((a) => a.id === id);
  if (row) {
    if (retired && row.lifecycleStatus !== 'retired') statusBeforeRetire.set(row, row.lifecycleStatus);
    row.lifecycleStatus = retired ? 'retired' : statusBeforeRetire.get(row) ?? 'published';
    row.updatedAt = clock.nowIso();
    return true;
  }
  return mockSetPromptRetired(id, retired) != null;
}

/**
 * W-7 workbench: the governed row for an asset, made from its Prompt Studio
 * prompt the first time the workbench writes to it (the row then describes
 * the prompt, as a governance row does live). Null when no store holds it.
 */
export function mockGovernedRow(id: string): LibraryAssetRow | null {
  const rows = libraryAssets.rows();
  const hit = rows.find((a) => a.id === id);
  if (hit) return hit;
  const studio = mockLibraryAssets().find((a) => a.id === id);
  if (!studio) return null;
  const row: LibraryAssetRow = { ...studio, contract: { ...studio.contract, variables: [...studio.contract.variables] } };
  rows.push(row);
  return row;
}

/** W-7 workbench: a new asset (drafted from an instruction, or a duplicate). */
export function mockAddGovernedRow(row: LibraryAssetRow): void {
  libraryAssets.rows().push(row);
}
