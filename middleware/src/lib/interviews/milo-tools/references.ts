// The hidden references behind Milo's test cases (docs/interviews-tenant-plan.md, "Milo's interview tools", `pad_add_tests`).
// Pure. Never shown to anyone and never in a model's context.
//
// An expected value goes into the pad only when the question's reference agrees with it; a case it disagrees with is dropped,
// and a question with no reference gets inputs only. A reference is a check, not an answer generator: `agrees(args, expected)`
// is true when `expected` is a right answer for `args` under the question's own rules (Two Sum: a pair of distinct indices
// whose numbers add up to the target, in an input that has exactly one such pair), false when it is not, and null when the
// arguments are not an input the question allows. Specifically requested out-of-domain cases can instead use the
// separately disclosed `assumption` contract; they are never described as reference-verified.
//
// Why not the run harness: a reference that runs in a sandbox would cost a container run per request and seconds of wait, and
// the mock runner (the walks, the film) prints what it is told instead of running anything. These checks are bounded arithmetic
// over arguments the parser has already bounded (parse.ts), so they run in-process.

export interface QuestionReference {
  agrees(args: readonly unknown[], expected: unknown): boolean | null;
  /**
   * True for a reference that knows only some inputs (the kit's expected values): its null means "not one of mine", so the
   * case is kept as an input with no expected value, instead of being dropped as an input the question does not allow.
   */
  partial?: boolean;
  /** A documented extension for a specifically requested out-of-domain case. Never reference-verified. */
  assumption?(args: readonly unknown[]): { expected: unknown; note: string } | null;
}

const ints = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => Number.isSafeInteger(x));

const TWO_SUM: QuestionReference = {
  assumption(args) {
    const [nums, target] = args;
    if (args.length !== 2 || !ints(nums) || !Number.isSafeInteger(target)) return null;
    for (let i = 0; i < nums.length; i += 1) for (let j = i + 1; j < nums.length; j += 1) {
      if (nums[i]! + nums[j]! === target) return null;
    }
    return { expected: [], note: 'Assumes [] when there is no pair (outside the question\'s one-answer promise).' };
  },
  agrees(args, expected) {
    const [nums, target] = args;
    if (args.length !== 2 || !ints(nums) || !Number.isSafeInteger(target) || nums.length < 2) return null;
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < nums.length; i += 1) for (let j = i + 1; j < nums.length; j += 1) if (nums[i]! + nums[j]! === target) pairs.push([i, j]);
    // The question promises exactly one answer: an input with none or several is not one of its inputs.
    if (pairs.length !== 1) return null;
    if (!ints(expected) || expected.length !== 2) return false;
    const [a, b] = [...expected].sort((x, y) => x - y);
    return a === pairs[0]![0] && b === pairs[0]![1];
  },
};

/** By kit question id. */
const REFERENCES: Readonly<Record<string, QuestionReference>> = { 'q-be-twosum': TWO_SUM };

export function referenceFor(questionId: string): QuestionReference | null {
  return REFERENCES[questionId] ?? null;
}

/** Same JSON value (object keys in any order). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object); const kb = Object.keys(b as object);
    return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

/**
 * The kit's expected values as a reference (row C-8): a case whose arguments are one of the listed inputs agrees only with
 * that input's output; any other input is not the table's (null), and `partial` keeps it as an input. An entry that is not
 * JSON (the kit editor refuses one, an older kit might hold one) is skipped.
 */
export function expectedValuesReference(values: ReadonlyArray<{ input: string; output: string }>): QuestionReference | null {
  const table = values.flatMap((v) => {
    try {
      const args: unknown = JSON.parse(v.input);
      return Array.isArray(args) ? [{ args, output: JSON.parse(v.output) as unknown }] : [];
    } catch { return []; }
  });
  if (!table.length) return null;
  return {
    partial: true,
    agrees(args, expected) {
      const row = table.find((t) => sameValue(t.args, args));
      return row ? sameValue(row.output, expected) : null;
    },
  };
}

/**
 * The question's reference: the built-in check by id when there is one (it knows every input), with the kit's expected values
 * consulted first, since the kit's editors wrote them for this question; else the kit's expected values alone; else none.
 */
export function questionReference(q: { id: string; expectedValues?: ReadonlyArray<{ input: string; output: string }> }): QuestionReference | null {
  const built = referenceFor(q.id);
  const kit = q.expectedValues?.length ? expectedValuesReference(q.expectedValues) : null;
  if (!kit) return built;
  if (!built) return kit;
  return { ...built, partial: false, agrees: (args, expected) => kit.agrees(args, expected) ?? built.agrees(args, expected) };
}
