// The turn owner's own share of Milo's reply gap, measured offline (ledger M-4). Usage (from middleware/):
//   npm run milo-judge:latency [-- --set dev|holdout|both] [--json out.json]
// Every scenario of the corpus runs through the real turn owner (floor, Decide, Act, Speak) on the fake clock, with the scripted
// Decide (no model call: it answers at once, as the truth says) and the adapter's tone voice (audio starts as soon as Speak hands
// it a line). So what is left of the gap is the turn owner's own waiting: the quiet wait after a finished sentence (QUIET_AFTER_MS),
// the onset and two-lane waits, and the hold. A live turn adds the transcription's end-of-sentence time before the final, the
// Decide call and the voice's first audio; none of those is measured here, and nothing here spends anything.
// The gap of one reply: from the final of the last sentence heard before its audio began to that audio's first frame.
// The hold-out set prints totals only, as the judge does.
import { writeFileSync } from 'node:fs';
import { fakeClock } from './fake-clock.mts';
import { ownerPresent, ownerRig } from './owner-adapter.mts';
import { loadCorpus, type CorpusName } from './runner.mts';
import type { Scenario } from './types.mts';

process.env.MILO_JUDGE_OWNER_MODEL = 'scripted';

const args = process.argv.slice(2);
const opt = (n: string, d = ''): string => { const i = args.indexOf(n); return i >= 0 ? (args[i + 1] ?? d) : d; };

export interface Gap { scenario: string; gapMs: number }

/** Each reply's gap in one scenario's outcome: audio start minus the latest sentence final at or before it. */
export function gapsOf(s: Scenario, audioStartsMs: readonly number[]): Gap[] {
  const finals = s.events.filter((e) => e.kind === 'sentence').map((e) => e.atMs).sort((a, b) => a - b);
  const out: Gap[] = [];
  for (const a of audioStartsMs) {
    const last = finals.filter((f) => f <= a).at(-1);
    if (last !== undefined) out.push({ scenario: s.id, gapMs: a - last });
  }
  return out;
}

export function quantile(xs: readonly number[], q: number): number {
  if (!xs.length) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

async function main(): Promise<number> {
  if (!ownerPresent()) { console.log('no turn owner module: nothing to measure'); return 2; }
  const set = opt('--set', 'dev');
  const sets: CorpusName[] = set === 'both' ? ['dev', 'holdout'] : [set as CorpusName];
  const report: Record<string, unknown> = { measuredAt: new Date().toISOString(), decide: 'scripted', voice: 'tone' };
  for (const name of sets) {
    const rig = ownerRig(() => fakeClock());
    const gaps: Gap[] = [];
    for (const s of loadCorpus(name)) {
      const o = await rig(s);
      gaps.push(...gapsOf(s, o.audioStartsMs ?? []));
    }
    const ms = gaps.map((g) => g.gapMs);
    const sum = { replies: ms.length, p50Ms: quantile(ms, 0.5), p90Ms: quantile(ms, 0.9), minMs: Math.min(...ms), maxMs: Math.max(...ms) };
    console.log(`${name}: ${sum.replies} replies; owner's own gap p50 ${sum.p50Ms} ms, p90 ${sum.p90Ms} ms, min ${sum.minMs}, max ${sum.maxMs}`);
    if (name === 'dev') {
      const buckets = new Map<number, number>();
      for (const m of ms) buckets.set(Math.floor(m / 500) * 500, (buckets.get(Math.floor(m / 500) * 500) ?? 0) + 1);
      console.log(`  by 500 ms: ${[...buckets].sort((a, b) => a[0] - b[0]).map(([b, n]) => `${b}-${b + 499}: ${n}`).join(', ')}`);
    }
    report[name] = name === 'dev' ? { ...sum, gaps } : sum;
  }
  if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify(report, null, 1));
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((c) => process.exit(c), (e: Error) => { console.error('FAILED', e.message); process.exit(2); });
