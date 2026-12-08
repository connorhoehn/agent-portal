// The offline audio gate's driver (ledger M-1): the real turn owner (middleware/src/lib/meeting-assistant/turn/turn-owner.ts) fed
// through its own listening side, on the judge's fake clock, with no provider at all.
//
// What it stands in for, and nothing more:
//   * the listening side. Each person's 100 ms frames reach the owner as `frame` events (its mic watch: onsets, barge-in, echo);
//     each clip's words arrive as `words` and its FINAL transcript (the clip's text from lines.json) as a `sentence` at its speech
//     end plus a set transcription lag (`--lag`, default 400 ms: the plan's final-lag p50). The real lag is the owner's paid run.
//   * the tenant, built the way owner-adapter.mts builds a scenario's (`tenantFor`): the gate family gets the scenario tenant (the
//     product's fixed lines) with free answers for anyone who may ask and the floor's usual follow-up window; the interviews family
//     gets the policy REGISTERED for an interview call.
//   * Decide: a scripted model that answers as the gate's step says (offline: it proves the floor and the timing, not a model).
//   * a tone voice: the logged words at 65 ms a character, as loud as speech, first audio at once (no TTS time).
// What it reports: Milo's voice at the time each relay frame plays, the drops the owner emits, the tools Act ran (and who asked),
// and, per spoken line, the words the voice was handed beside the logged row (offline, "heard" is the voice's input: whether the
// relay's audio says those words is the live run's to show).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANDSFREE_FRAME_BYTES, HANDSFREE_FRAME_MS, type Clock } from './gate-clock.mjs';
import type { GatePort, PortEvents, PortOpen } from './gate-player.mjs';
import type { ScenarioSpec, StepSpec } from './gate-spec.mjs';
import { fakeClock, type FakeClock } from '../milo-judge/fake-clock.mts';
import { tenantFor } from '../milo-judge/owner-adapter.mts';
import { scenarioClock } from '../milo-judge/interviews-world.mts';
import type { Scenario } from '../milo-judge/types.mts';
import type { TurnOwner, TurnOwnerDeps, TurnRecord } from '../../middleware/src/lib/meeting-assistant/turn/turn-owner.ts';
import type { ListeningEvents, ListeningSide } from '../../middleware/src/lib/meeting-assistant/turn/listening-types.ts';
import type { MiloTool } from '../../middleware/src/lib/meeting-assistant/turn/types.ts';
import type { TextToolReply, TextToolRequest } from '../../middleware/src/lib/voice/openai-text.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OWNER_MODULE = resolve(here, '../../middleware/src/lib/meeting-assistant/turn/turn-owner.ts');
const FLOOR_MODULE = resolve(here, '../../middleware/src/lib/meeting-assistant/turn/floor.ts');
const LINES = (JSON.parse(readFileSync(resolve(here, 'lines.json'), 'utf8')) as { lines: Record<string, [string, string]> }).lines;

/** The clip's words (lines.json). */
export const clipText = (clip: string): string => LINES[clip]?.[1] ?? '';
/** A clip's length when no recorded clip is given: 400 ms a word, as the judge's owner rig takes a sentence to be. */
export const clipMsOf = (clip: string): number => Math.max(1, clipText(clip).split(/\s+/).filter(Boolean).length) * 400;

/** A voice as loud as speech (so a mic watch hears it); `tag` varies the wave per person. */
export function loudFrame(tag = 1): Buffer {
  const b = Buffer.alloc(HANDSFREE_FRAME_BYTES);
  const period = 8 + 2 * tag;
  for (let i = 0; i < b.length; i += 2) b.writeInt16LE((i / 2) % period < period / 2 ? 3_000 : -3_000, i);
  return b;
}
/** Synthetic clips (loud frames for 400 ms a word) for every clip of the scenarios, when no recorded clips are given. */
export function syntheticClips(scenarios: ScenarioSpec[]): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const sc of scenarios) for (const s of sc.steps) if (s.clip && !out[s.clip]) {
    const frames = Math.round(clipMsOf(s.clip) / HANDSFREE_FRAME_MS); const one = loudFrame(s.speaker === 'cand' ? 2 : 1);
    out[s.clip] = Buffer.concat(Array.from({ length: frames }, () => one));
  }
  return out;
}

const ROUND = { minutes: 45, startedAtMs: -15 * 60_000, question: 'Write a function that returns the second largest number in a list.' };
const LONG = 'Once upon a time a young dragon lived in a cave above a busy village, and every evening it watched the cooks below light their fires, '
  + 'stir their pots and laugh together, so one day it flew down, asked the oldest cook to teach it, and learned that a gentle flame makes the best soup.';
const none = { type: 'object' as const, properties: {}, required: [] as string[], additionalProperties: false as const };
const PAD: MiloTool = {
  name: 'pad_write', description: 'Write a note to the shared pad because this person asked Milo to.', kind: 'server', writes: true,
  parameters: { type: 'object', properties: { text: { type: 'string', description: 'What to write, as asked.' } }, required: ['text'], additionalProperties: false },
};
void none;

/** What the scripted Decide answers for a step: the gate's expectation, as a model that got it right would. */
function scriptedReply(step: StepSpec | undefined, sentence: string): TextToolReply {
  const r = (call: TextToolReply['call'], text = ''): TextToolReply => ({ call, text, usage: { input: 0, output: 0 }, ms: 0 });
  const tool = (name: string, args: object = {}): TextToolReply => r({ name, arguments: JSON.stringify(args) });
  if (!step || step.expect === 'silent') return tool('stay_silent');
  if (step.expect === 'tool') return tool('pad_write', { text: sentence });
  if (step.expect === 'fixed') {
    if (/repeat|question again/i.test(sentence)) return tool('repeat_question');
    if (/time|minutes|left/i.test(sentence)) return tool('time_left');
    return tool('cannot_help');
  }
  if (step.clip && /^g0[12]$/.test(step.clip)) return r(null, LONG);
  const first = step.answer?.split('|')[0];
  return r(null, first ? `It is ${first}.` : 'Here is a short answer to that.');
}

export interface OwnerPortOptions {
  /** Speech end to the final transcript (ms). */
  lagMs: number;
  /** Words arrive this long after the part of the clip they belong to (ms). */
  wordsLagMs?: number;
}

/** The fake clock the player runs on with this port: each step waits for everything the owner started to settle. */
export function ownerClock(port: { settle(): Promise<void> }): Clock {
  let t = 0;
  return { now: () => t, sleepUntil: async (ms) => { await port.settle(); t = Math.max(t, ms); } };
}

export function ownerPort(opts: OwnerPortOptions): GatePort & { settle(): Promise<void>; run<T>(fn: () => Promise<T>): Promise<T>; heard: Array<{ logged: string; heard: string }> } {
  const clock: FakeClock = fakeClock();
  const listeners = new Map<string, Set<(e: never) => void>>();
  const emit = <K extends keyof ListeningEvents>(type: K, e: ListeningEvents[K]): void => { for (const fn of [...(listeners.get(type) ?? [])]) (fn as (x: ListeningEvents[K]) => void)(e); };
  const listening: ListeningSide = {
    placed: (userId, pcm, atMs) => emit('frame', { userId, pcm, atMs }),
    open: async () => {},
    closeLane: () => {},
    preRoll: () => [],
    tick: () => {},
    on: (type, fn) => { const set = listeners.get(type) ?? new Set(); set.add(fn as (e: never) => void); listeners.set(type, set); return () => { set.delete(fn as (e: never) => void); }; },
    close: async () => {},
  };

  let ev: PortEvents | null = null; let opened: PortOpen | null = null; let sc: ScenarioSpec | null = null;
  let owner: TurnOwner | null = null; let tenant: Awaited<ReturnType<typeof tenantFor>> | null = null;
  let uid = (id: string): string => id; const idOf = new Map<string, string>();
  let lastTick = 0; let loop = false; let pump: Promise<void> = Promise.resolve(); let seq = 0;
  const errors: string[] = [];
  const timed: Array<{ at: number; run: () => void }> = [];
  const frames: Array<{ who: string; pcm: Buffer; at: number }> = [];
  /** His relay playout: each pushed frame plays in the next free 100 ms slot (as the owner's own playUntil counts). */
  let playUntil = -Infinity; let slots: Array<{ start: number; kind: 'model' | 'fixed'; pcm: Buffer }> = []; let lineKind: 'model' | 'fixed' = 'model';
  const answers = new Set<string>();
  const heard: Array<{ logged: string; heard: string }> = [];
  const said: string[] = [];
  /** The step each clip is in, by its speaker (for the scripted Decide). */
  let byText = new Map<string, StepSpec>();
  let speaking = '';

  const settleAll = async (): Promise<void> => { for (let n = 0; n < 12; n += 1) await new Promise<void>((r) => setImmediate(r)); };

  const port = {
    seams: ['interviews-family'] as readonly string[],
    heard,
    run<T>(fn: () => Promise<T>): Promise<T> { return scenarioClock.run(clock, fn); },
    settle(): Promise<void> { return pump; },
    async open(input: PortOpen, e: PortEvents) {
      opened = input; ev = e;
      const { gateScenarios } = await import('./gate-spec.mjs');
      sc = gateScenarios().find((x) => x.id === input.scenario) ?? null;
      byText = new Map((sc?.steps ?? []).flatMap((s) => (s.clip ? [[`${s.speaker}:${clipText(s.clip)}`, s] as const] : [])));
      const judge: Scenario = {
        id: `gate-${input.scenario}`, layer: 'floor', tags: [], ...(input.family === 'interviews' ? {} : { tenant: 'gate' }),
        people: [{ id: 'hugo', name: 'Hugo', role: 'lead' }, { id: 'cand', name: 'Sam', role: 'candidate' }],
        round: ROUND, events: [], expect: [],
      };
      tenant = await tenantFor(judge, clock);
      uid = tenant.uid; for (const p of judge.people) idOf.set(tenant.uid(p.id), p.id);
      const base = tenant.policy;
      const { FOLLOW_UP_MS } = await import(FLOOR_MODULE) as { FOLLOW_UP_MS: number };
      // The gate family: general questions answered freely by anyone who may ask, the pad for them too, and the floor's usual window.
      const policy = input.family === 'interviews' ? base : {
        ...base,
        answersFreely: (_c: unknown, role: string) => role !== 'candidate' || input.candidateMayAsk,
        toolsFor: async (c: Parameters<typeof base.toolsFor>[0], p: Parameters<typeof base.toolsFor>[1]) => {
          const tools = await base.toolsFor(c, p);
          return p.role === 'candidate' && input.candidateMayAsk && !tools.some((t) => t.name === 'pad_write') ? [...tools, PAD] : tools;
        },
        followUpMs: FOLLOW_UP_MS,
      };
      const mod = await import(OWNER_MODULE) as { TurnOwner: new (deps: TurnOwnerDeps) => TurnOwner };
      owner = new mod.TurnOwner({
        call: tenant.call, policy, listening,
        ...(process.env.GATE_OWNER_TRACE ? { trace: (event: string, data: Record<string, unknown>) => console.log(`  ${clock.rel()} ${event} ${JSON.stringify(data)}`) } : {}),
        clock: { nowMs: () => clock.rel(), setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (h) => clock.clearTimeout(h as number) },
        ...(Number(process.env.MILO_JUDGE_QUIET_AFTER_MS) > 0 ? { quietAfterMs: Number(process.env.MILO_JUDGE_QUIET_AFTER_MS) } : {}),
        relay: {
          push: (pcm) => { playUntil = Math.max(clock.rel(), playUntil) + HANDSFREE_FRAME_MS; slots.push({ start: playUntil - HANDSFREE_FRAME_MS, kind: lineKind, pcm }); },
          clear: () => { const now = clock.rel(); slots = slots.filter((s) => s.start < now); playUntil = Math.min(playUntil, Math.max(now, slots.reduce((a, s) => Math.max(a, s.start + HANDSFREE_FRAME_MS), -Infinity))); },
        },
        voice: {
          id: 'tone', sampleRate: 24_000,
          async speak(text, o) {
            o.onInput(text);
            said.push(text);
            lineKind = answers.has(text) ? 'model' : 'fixed';
            ev?.text(text, clock.rel());
            const n = Math.max(1, Math.round((text.length * 65) / 100));
            // The room mic transcribes his line too (an echo lane), at its end plus the lag.
            if (loop) { const at = clock.rel() + n * HANDSFREE_FRAME_MS + opts.lagMs; const id = `room${++seq}`; timed.push({ at, run: () => { speaking = 'room'; emit('sentence', { userId: 'room', sentenceId: id, text, startMs: at - opts.lagMs - n * HANDSFREE_FRAME_MS, endMs: at - opts.lagMs, named: /\bmilo\b/i.test(text) }); } }); }
            for (let i = 0; i < n; i += 1) o.onAudio(loudFrame(3));
            return { firstAudioMs: 0, ms: 0, bytes: n * HANDSFREE_FRAME_BYTES };
          },
        },
        decide: {
          ...(tenant.modelReads ? { modelReads: tenant.modelReads } : {}),
          request: async (req: TextToolRequest) => {
            const sentence = /Sentence: "(.*)"$/s.exec(req.input)?.[1] ?? '';
            // A merged request holds more than one clip's words: the step is the one its last words are.
            const step = [...byText.entries()].find(([k]) => k.startsWith(`${speaking}:`) && sentence.endsWith(k.slice(speaking.length + 1)))?.[1]
              ?? [...byText.values()].find((s) => s.clip !== null && sentence.endsWith(clipText(s.clip)));
            if (speaking && !sc?.speakers.includes(speaking)) ev?.trigger(speaking, clock.rel());
            const reply = scriptedReply(step, sentence);
            if (reply.text) answers.add(reply.text);
            return reply;
          },
        },
        ...(tenant.act ? { act: tenant.act } : {}),
        onTurn: (t: TurnRecord) => {
          const who = idOf.get(t.sentence.who) ?? t.sentence.who;
          if (t.result.tool === 'pad_write' && !t.result.skipped && t.result.line === null) ev?.tool(t.result.tool, who, clock.rel());
          if (t.result.line !== null && t.said) heard.push({ logged: t.result.line, heard: said.findLast((x) => x === t.result.line) ?? said.at(-1) ?? '' });
        },
      });
      owner.on('drop', (d) => ev?.drop?.(d.reason, d.atMs));
    },
    hold(speaker: string, on: boolean) {
      pump = pump.then(async () => { if (on) await owner!.holdPress(uid(speaker)); else owner!.holdRelease(uid(speaker)); await settleAll(); });
    },
    begin(_i: number, step: StepSpec, clipMs: number) {
      if (!step.clip) return;
      const start = lastTick; const end = start + clipMs; const text = clipText(step.clip); const who = uid(step.speaker); const id = `g${++seq}`;
      const words = text.split(/\s+/).filter(Boolean); const lag = opts.wordsLagMs ?? opts.lagMs;
      words.forEach((w, k) => timed.push({ at: start + Math.round(((k + 1) / words.length) * clipMs) + lag, run: () => { speaking = step.speaker; owner?.words({ userId: who, sentenceId: id, delta: (k ? ' ' : '') + w, atMs: clock.rel() }); } }));
      timed.push({ at: end + opts.lagMs, run: () => {
        speaking = step.speaker;
        emit('sentence', { userId: who, sentenceId: id, text, startMs: start, endMs: end, named: /\bmilo\b/i.test(text) });
        ev?.sentence?.(step.speaker, clock.rel());
      } });
    },
    frame(speaker: string, pcm: Buffer, atMs: number) { frames.push({ who: uid(speaker), pcm, at: atMs }); },
    tick(t: number) {
      const batch = frames.splice(0); const prev = lastTick; lastTick = t;
      pump = pump.then(async () => {
        try {
          // Everything due before this tick, in order, then this tick's frames.
          for (;;) {
            timed.sort((a, b) => a.at - b.at);
            const due = timed[0];
            if (!due || due.at > t) break;
            timed.shift();
            await clock.advanceTo(Math.max(clock.rel(), due.at));
            due.run();
            await settleAll();
          }
          await clock.advanceTo(t);
          for (const f of batch) owner?.sink.placed(f.who, f.pcm, f.at);
          // The room mic: his own playout carried back (echo), from the loopback step on.
          const playing = slots.filter((s) => s.start >= prev && s.start < t);
          if (loop) for (const s of playing) owner?.sink.placed('room', s.pcm, s.start + HANDSFREE_FRAME_MS);
          await settleAll();
          for (const s of slots.filter((x) => x.start >= prev && x.start < t)) ev?.voice(s.start, s.kind);
          slots = slots.filter((s) => s.start >= t);
        } catch (e) { errors.push((e as Error).message); }
      });
    },
    loopback(on: boolean) {
      loop = on;
    },
    async close() {
      await pump;
      // The room mic's transcript of his own lines (an echo lane), each at its line's end plus the lag.
      await owner?.close(); tenant?.close();
      return { billedLiveSeconds: 0, txSeconds: 0, errors };
    },
  };
  void opened;
  return port;
}
