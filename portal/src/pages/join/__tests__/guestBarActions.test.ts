// Ledger C-35: at 390 wide the candidate's call bar ran past the right edge, so "How much time is left?", More and Leave
// could not be reached. The two Milo request buttons (and the time left) sat in the bar's `extras`, which never collapse.
// They are now bar actions, each with a place in the collapse order and a form for the More menu, so the bar moves what
// does not fit into More and Leave stays on the row. The door walk (E3-door, the `.narrow` steps) measures the same thing
// at 390 wide in a real browser; this test pins the actions' shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PORTAL = fileURLToPath(new URL('../../../../', import.meta.url));
const OUT = `${PORTAL}node_modules/.cache/join-guest-bar-actions-test`;

type Action = { id: string; priority?: number; fact?: string; menu?: { label: string; disabled?: boolean; onSelect?: () => void } };
type Mod = {
  guestCallBarActions: (o: {
    left: string | null; failed: boolean; onRejoin(): void;
    requests: { ask(r: 'repeat' | 'time'): void; busy: boolean } | null;
    assistant: { node: unknown; fact: string | null } | null;
  }) => Action[];
  GUEST_BAR_PRIORITY: Record<string, number>;
};

async function bundle(): Promise<Mod> {
  const { build } = await import('esbuild');
  mkdirSync(OUT, { recursive: true });
  await build({
    entryPoints: [`${PORTAL}src/pages/join/guestBarActions.tsx`],
    bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', logLevel: 'error',
    outfile: `${OUT}/actions.mjs`,
    plugins: [{
      name: 'bar-test-stubs',
      setup(b) { b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '', loader: 'js' })); },
    }],
  });
  return import(`${OUT}/actions.mjs?${Date.now()}`) as Promise<Mod>;
}

const mod = bundle();
const CHAT_PRIORITY = 60; // HUDDLE_BAR_PRIORITY.chat in the library

test('the two Milo requests are bar actions with a More-menu form, and leave the row before chat', async () => {
  const { guestCallBarActions } = await mod;
  const asked: string[] = [];
  const actions = guestCallBarActions({ left: '12 min left', failed: false, onRejoin: () => {}, requests: { ask: (r) => asked.push(r), busy: false }, assistant: null });
  const repeat = actions.find((a) => a.id === 'guest-milo-repeat');
  const time = actions.find((a) => a.id === 'guest-milo-time');
  assert.ok(repeat && time, 'both requests are actions');
  for (const a of [repeat, time]) {
    assert.ok(a.menu, `${a.id} has a More-menu form`);
    assert.ok(typeof a.priority === 'number' && a.priority < CHAT_PRIORITY, `${a.id} collapses before chat`);
  }
  assert.equal(time.menu?.label, 'How much time is left?');
  assert.equal(repeat.menu?.label, 'Repeat the question');
  time.menu?.onSelect?.();
  repeat.menu?.onSelect?.();
  assert.deepEqual(asked, ['time', 'repeat']);
});

test('every action can leave the row except the hold button, so nothing pushes Leave off the screen', async () => {
  const { guestCallBarActions } = await mod;
  const actions = guestCallBarActions({ left: '3 min left', failed: true, onRejoin: () => {}, requests: { ask: () => {}, busy: true },
    assistant: { node: null, fact: 'Hugo is talking to Milo' } });
  assert.deepEqual(actions.map((a) => a.id).sort(), ['guest-milo-floor', 'guest-milo-repeat', 'guest-milo-time', 'join-room-rejoin', 'join-room-time-left']);
  for (const a of actions) assert.ok(a.menu || a.fact, `${a.id} has a More-menu form or a fact`);
  assert.equal(actions.find((a) => a.id === 'join-room-time-left')?.fact, '3 min left');
  assert.equal(actions.find((a) => a.id === 'guest-milo-time')?.menu?.disabled, true, 'a request in flight is disabled in the menu too');
  // With the hold button the hands-free part has no menu form (a hold cannot be a menu row), so it stays on the row.
  const held = guestCallBarActions({ left: null, failed: false, onRejoin: () => {}, requests: null, assistant: { node: null, fact: null } });
  assert.deepEqual(held.map((a) => a.id), ['guest-milo-floor']);
  assert.equal(held[0].fact, undefined);
});

test('before the candidate is in the call there are no Milo requests', async () => {
  const { guestCallBarActions } = await mod;
  assert.deepEqual(guestCallBarActions({ left: null, failed: false, onRejoin: () => {}, requests: null, assistant: null }), []);
});
