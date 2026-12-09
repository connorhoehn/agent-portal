// The prompt contract — what a library entry declares about its inputs, and
// how those inputs are rendered into the template.
//
// This module exists because the library previously stored NO type
// information: Prompt Studio guessed a variable's shape from its NAME
// (`reviewer` → a people picker, `summary` → a textarea), and the agent
// runtime never substituted anything at all — `prompt_source.py` handed the
// model a template with `{{…}}` still in it. So a parameterised prompt could
// be tested but never shipped.
//
// The contract fixes both, and carries the security boundary as data:
//
//   Every variable declares a SOURCE, and the source decides how the value
//   reaches the model. A `literal` or `caller` value is trusted enough to sit
//   inline with the instructions. A `retrieved` or `untrusted` value is NOT:
//   it is fenced into a labelled block, and any attempt to close that fence
//   from inside the value is defanged. That is the OWASP rule — never let
//   untrusted text share a channel with the instructions it could rewrite —
//   expressed as a property of the prompt rather than a habit of whoever
//   wrote it.
//
// Pure: no AWS, no Aurora, no React. Rendering and validation are testable in
// isolation, which is the point — this is the code that decides what a model
// is told.

// ─── Types ───────────────────────────────────────────────────────────────────

/** Who invokes this asset. Mirrors the MCP framing: model-driven, user-driven,
 *  or application-driven — the answer decides where it belongs and how much
 *  ceremony its release carries. */
export const PROMPT_KINDS = ['system', 'prompt', 'evaluator'] as const;
export type PromptKind = (typeof PROMPT_KINDS)[number];

/** Blast radius. The tier — not a reviewer's memory — decides the gates. */
export const PROMPT_TIERS = ['sandbox', 'internal', 'endpoint'] as const;
export type PromptTier = (typeof PROMPT_TIERS)[number];

/** Where a value comes from, which is the same question as how much to trust it. */
export const VAR_SOURCES = ['literal', 'caller', 'retrieved', 'untrusted'] as const;
export type VarSource = (typeof VAR_SOURCES)[number];

export const VAR_TYPES = ['text', 'longtext', 'number', 'boolean', 'enum', 'person', 'skill'] as const;
export type VarType = (typeof VAR_TYPES)[number];

export interface PromptVariable {
  name: string;
  type: VarType;
  /** A required variable with no value is a hard render failure, never a
   *  silently empty slot — an empty slot is how a prompt quietly changes
   *  meaning in production. */
  required: boolean;
  source: VarSource;
  default?: string;
  description?: string;
  /** For `enum`: the allowed values. A value outside the list is refused. */
  options?: string[];
}

export interface PromptContract {
  kind: PromptKind;
  tier: PromptTier;
  variables: PromptVariable[];
  /** Guardrail bound to this asset. Required to deploy at the endpoint tier. */
  guardrailId?: string | null;
}

export const EMPTY_CONTRACT: PromptContract = {
  kind: 'prompt', tier: 'sandbox', variables: [], guardrailId: null,
};

/** Sources whose values are fenced rather than inlined. */
const FENCED: ReadonlySet<VarSource> = new Set<VarSource>(['retrieved', 'untrusted']);

export function isFenced(source: VarSource): boolean {
  return FENCED.has(source);
}

// ─── Parsing what a template actually asks for ───────────────────────────────

const VAR_PATTERN = /\{\{\s*([^}\s]+)\s*\}\}/g;

/** The variable names a template references, de-duplicated, in first-use order. */
export function templateVariables(template: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of template.matchAll(VAR_PATTERN)) {
    const name = (m[1] ?? '').trim();
    if (name && !seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}

/**
 * Where the contract and the template disagree. Both directions matter:
 * a declared-but-unused variable is dead weight in the UI, while a
 * used-but-undeclared one is an UNTYPED HOLE — at render time it has no
 * source, so nothing can decide whether to fence it.
 */
export function contractDrift(template: string, contract: PromptContract): {
  undeclared: string[];
  unused: string[];
} {
  const used = new Set(templateVariables(template));
  const declared = new Set(contract.variables.map((v) => v.name));
  return {
    undeclared: [...used].filter((n) => !declared.has(n)),
    unused: [...declared].filter((n) => !used.has(n)),
  };
}

// ─── Validation ──────────────────────────────────────────────────────────────

export interface ValidationIssue { name: string; problem: string }

/** Check supplied values against the contract. Returns every problem, not just
 *  the first — a caller fixing a form wants the whole list. */
export function validateValues(
  contract: PromptContract,
  values: Record<string, string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const v of contract.variables) {
    const raw = values[v.name];
    const supplied = raw != null && raw !== '';
    if (!supplied) {
      if (v.default != null) continue;
      if (v.required) issues.push({ name: v.name, problem: 'required, but no value was supplied' });
      continue;
    }
    if (v.type === 'number' && !Number.isFinite(Number(raw))) {
      issues.push({ name: v.name, problem: `expected a number, got "${truncate(raw)}"` });
    }
    if (v.type === 'boolean' && !['true', 'false'].includes(raw.toLowerCase())) {
      issues.push({ name: v.name, problem: `expected true or false, got "${truncate(raw)}"` });
    }
    if (v.type === 'enum') {
      const options = v.options ?? [];
      if (options.length === 0) {
        issues.push({ name: v.name, problem: 'declared as enum but lists no options' });
      } else if (!options.includes(raw)) {
        issues.push({ name: v.name, problem: `"${truncate(raw)}" is not one of: ${options.join(', ')}` });
      }
    }
  }
  return issues;
}

function truncate(s: string, n = 40): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ─── Rendering ───────────────────────────────────────────────────────────────

/**
 * Defang a fence from inside its own value.
 *
 * Without this the whole fence is theatre: a value containing
 * `</untrusted_input>` closes the block early and everything after it reads as
 * instructions again. Closing tags for our own fence tags are neutralised, and
 * so is the `{{…}}` syntax, so an injected value cannot smuggle in a
 * placeholder that a later pass would expand.
 */
export function defang(value: string): string {
  return value
    .replace(/<\s*\/\s*(untrusted_input|retrieved_content)\s*>/gi, '[/$1]')
    .replace(/\{\{/g, '{ {');
}

/** The fence a source renders into. */
function fenceTag(source: VarSource): string {
  return source === 'untrusted' ? 'untrusted_input' : 'retrieved_content';
}

export interface RenderResult {
  ok: boolean;
  text: string;
  issues: ValidationIssue[];
  /** Variables that were fenced — the trust boundary, reported so a caller
   *  (and a trace) can see it was applied. */
  fenced: string[];
}

/**
 * Render a template against its contract.
 *
 * Trusted values (`literal`, `caller`) substitute inline. Untrusted and
 * retrieved values are replaced by a labelled fence carrying the defanged
 * text, so the model can still read the content while the instruction channel
 * stays ours. A variable the template uses but the contract does not declare
 * is treated as untrusted — the safe default when nothing said otherwise.
 */
export function renderPrompt(
  template: string,
  contract: PromptContract,
  values: Record<string, string>,
): RenderResult {
  const issues = validateValues(contract, values);
  if (issues.length > 0) return { ok: false, text: template, issues, fenced: [] };

  const byName = new Map(contract.variables.map((v) => [v.name, v]));
  const fenced: string[] = [];

  const text = template.replace(VAR_PATTERN, (_match, rawName: string) => {
    const name = String(rawName).trim();
    const spec = byName.get(name);
    const value = values[name] ?? spec?.default ?? '';
    // Undeclared → untrusted. Nothing vouched for it, so it does not get to
    // sit next to the instructions.
    const source: VarSource = spec?.source ?? 'untrusted';
    if (!isFenced(source)) return value;
    fenced.push(name);
    const tag = fenceTag(source);
    return `<${tag} name="${name}">\n${defang(value)}\n</${tag}>`;
  });

  return { ok: true, text, issues: [], fenced };
}

/**
 * Prepare values for a renderer that does its OWN substitution — notably
 * Bedrock, which expands `{{…}}` server-side when a prompt ARN is the model.
 *
 * We cannot let that path off the hook: the fence has to be applied to the
 * VALUE before it leaves us, because after it reaches Bedrock the template is
 * no longer ours to wrap. Same trust rules as renderPrompt, applied one level
 * down — trusted values pass through, fenced ones arrive pre-wrapped and
 * pre-defanged.
 */
export function prepareValues(
  contract: PromptContract,
  values: Record<string, string>,
): { ok: boolean; values: Record<string, string>; issues: ValidationIssue[]; fenced: string[] } {
  const issues = validateValues(contract, values);
  if (issues.length > 0) return { ok: false, values, issues, fenced: [] };

  const byName = new Map(contract.variables.map((v) => [v.name, v]));
  const out: Record<string, string> = {};
  const fenced: string[] = [];

  // Union of what was supplied and what the contract declares, so a declared
  // default still reaches the renderer.
  const names = new Set([...Object.keys(values), ...byName.keys()]);
  for (const name of names) {
    const spec = byName.get(name);
    const value = values[name] ?? spec?.default ?? '';
    const source: VarSource = spec?.source ?? 'untrusted';
    if (!isFenced(source)) { out[name] = value; continue; }
    fenced.push(name);
    const tag = fenceTag(source);
    out[name] = `<${tag} name="${name}">\n${defang(value)}\n</${tag}>`;
  }
  return { ok: true, values: out, issues: [], fenced };
}

// ─── Release gating ──────────────────────────────────────────────────────────

/** Where a server's eval runner gets its outputs: the real model, the mock's deterministic simulator, or nowhere (no runner on this server). */
export type EvalSource = 'model' | 'simulated' | 'none';

/**
 * Where ONE recorded pass rate came from, stored on its own row (ledger AU-3):
 * `model` only from the eval runner's model path (providers/prompt-evals.ts),
 * `simulated` from the mock's simulator, `manual` for anything typed through
 * PUT /meta. A rate with no source (written before the column existed) counts
 * as manual: nothing vouches for it.
 */
export type EvalRateSource = 'model' | 'simulated' | 'manual';

/** What a release stood on: a model eval, or (development only) a simulated one. */
export type ReleaseBasis = 'model' | 'simulated';

/** One row of the release checklist; `id` is the machine-readable name a 409 lists. */
export interface ReleaseCheck {
  id: 'version_exists' | 'contract_complete' | 'owner' | 'eval_recorded' | 'eval_source' | 'eval_bar' | 'guardrail' | 'signoffs';
  label: string;
  met: boolean;
  detail?: string;
}

export interface ReleaseDecision {
  ok: boolean;
  /** Every check this tier requires, met or not, in the order the page lists them. */
  checks: ReleaseCheck[];
  /** The checks that refuse the release (empty when ok). */
  unmet: ReleaseCheck[];
  /** The first unmet check's sentence, for a one-line refusal. */
  reason?: string;
  /** What the release stands on when ok: a model eval, or a simulated one allowed in development. */
  basis: ReleaseBasis | null;
}

/** The eval pass-rate bar. */
export const RELEASE_EVAL_BAR = 0.8;

/**
 * The release gate (ledger AU-3): the one decision every write that moves a
 * prompt version toward traffic asks, and the one the library page's
 * checklist shows, so the page can never say ready for a version the write
 * refuses, or the reverse.
 *
 * The ceremony scales with blast radius: every tier needs the version to exist
 * and a recorded eval at the bar; an internal asset also needs a complete
 * contract and an owner; an endpoint asset, reachable from outside, also needs
 * a bound guardrail and two sign-offs.
 *
 * The eval counts only when its own row says it came from the model. A
 * simulated rate grades the eval machinery, not the prompt; it is accepted
 * only when the server runs in development (`devMode`, the one
 * INSECURE_DEV_MODE switch), and the release is then recorded as standing on
 * a simulated eval. A manual rate and a missing rate refuse everywhere.
 */
export function decideRelease(input: {
  contract: PromptContract;
  /** The version's template, or null when the version does not exist. */
  template: string | null;
  version: string;
  hasOwner: boolean;
  signoffs: number;
  evalPassRate: number | null;
  evalRateSource: EvalRateSource | null;
  devMode: boolean;
}): ReleaseDecision {
  const { contract, template, version } = input;
  const checks: ReleaseCheck[] = [];
  const exists = version !== 'DRAFT' && template !== null && template.trim() !== '';
  checks.push({
    id: 'version_exists', label: 'Published version', met: exists,
    ...(exists ? {} : {
      detail: version === 'DRAFT' ? 'the draft is the working copy and is never released; publish a version first'
        : template === null ? `version ${version} does not exist; publish it first` : `version ${version} has an empty template`,
    }),
  });
  if (contract.tier !== 'sandbox') {
    const drift = contractDrift(template ?? '', contract);
    checks.push({
      id: 'contract_complete', label: 'Contract complete', met: drift.undeclared.length === 0,
      ...(drift.undeclared.length > 0 ? { detail: `undeclared variables would render as untrusted: ${drift.undeclared.join(', ')}` } : {}),
    });
    checks.push({
      id: 'owner', label: 'Owner', met: input.hasOwner,
      ...(input.hasOwner ? {} : { detail: 'no owner: an internal or endpoint asset needs someone accountable' }),
    });
  }
  const rate = input.evalPassRate;
  const source: EvalRateSource | null = rate == null ? null : (input.evalRateSource ?? 'manual');
  const pct = rate == null ? '' : `${Math.round(rate * 100)}%`;
  checks.push({
    id: 'eval_recorded', label: 'Eval recorded', met: rate != null,
    ...(rate == null ? { detail: 'no eval rate is recorded for this version; run its eval set first' } : {}),
  });
  if (rate != null) {
    const sourceOk = source === 'model' || (source === 'simulated' && input.devMode);
    checks.push({
      id: 'eval_source', label: 'Eval from the model', met: sourceOk,
      detail: source === 'model' ? 'a run of the model'
        : source === 'simulated'
          ? (input.devMode ? 'simulated outputs, accepted only in development; the release is recorded as on a simulated eval'
            : 'the rate comes from simulated outputs, not the model, so it cannot release this version')
          : 'the rate was typed in, not produced by an eval run, so it cannot release this version',
    });
    checks.push({
      id: 'eval_bar', label: `Eval pass rate ≥ ${Math.round(RELEASE_EVAL_BAR * 100)}%`, met: rate >= RELEASE_EVAL_BAR,
      detail: rate >= RELEASE_EVAL_BAR ? pct : `eval pass rate ${pct} is below the ${Math.round(RELEASE_EVAL_BAR * 100)}% bar`,
    });
  }
  if (contract.tier === 'endpoint') {
    checks.push({
      id: 'guardrail', label: 'Guardrail bound', met: Boolean(contract.guardrailId),
      ...(contract.guardrailId ? {} : { detail: 'endpoint tier needs a bound guardrail' }),
    });
    checks.push({
      id: 'signoffs', label: '2 sign-offs', met: input.signoffs >= 2,
      detail: input.signoffs >= 2 ? `${input.signoffs} recorded` : `endpoint tier needs 2 sign-offs, has ${input.signoffs}`,
    });
  }
  const unmet = checks.filter((c) => !c.met);
  if (unmet.length > 0) return { ok: false, checks, unmet, reason: unmet[0]?.detail ?? unmet[0]?.label, basis: null };
  return { ok: true, checks, unmet, basis: source === 'model' ? 'model' : 'simulated' };
}
