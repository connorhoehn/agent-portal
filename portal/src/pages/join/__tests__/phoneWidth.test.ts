// Ledger C-30 (audit CA-6): on a phone the candidate's "When" and "Role" were cut off with an ellipsis, on the landing
// and in the waiting room, and the step strip and the device-check heading were cut too. The facts now stack each label
// over its value (the value has the card's whole width), the strip wraps onto a second row instead of scrolling, and the
// heading wraps. Rendered with react-dom/server from an esbuild bundle, the way ConsentStep.test.ts renders its step;
// the door walk measures the same thing at 390 wide in a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PORTAL = fileURLToPath(new URL('../../../../', import.meta.url));
const OUT = `${PORTAL}node_modules/.cache/join-phone-width-test`;

type Mod = { waiting: () => string; frame: () => string };

async function bundle(): Promise<Mod> {
  const { build } = await import('esbuild');
  mkdirSync(OUT, { recursive: true });
  await build({
    stdin: {
      contents: `import { renderToStaticMarkup } from 'react-dom/server'; import { createElement } from 'react';
        import { WaitingStep } from './src/pages/join/WaitingStep.tsx';
        import { GuestStepFrame } from './src/pages/join/GuestFrame.tsx';
        const none = () => {};
        export const waiting = () => renderToStaticMarkup(createElement(WaitingStep, { meeting: null, when: 'Wednesday, December 2 at 9:00 AM EST',
          minutes: 45, onAdmitted: none, onChangeAnswers: none, onAnswersNeeded: none, onHeld: none, onLinkDead: none }));
        export const frame = () => renderToStaticMarkup(createElement(GuestStepFrame, { title: 'Check your camera and microphone', step: 'devices', role: 'Engineering Manager' }, 'body'));`,
      resolveDir: PORTAL, loader: 'tsx',
    },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', logLevel: 'error',
    outfile: `${OUT}/phone.mjs`,
    plugins: [{
      name: 'phone-test-stubs',
      setup(b) { b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '', loader: 'js' })); },
    }],
  });
  return import(`${OUT}/phone.mjs?${Date.now()}`) as Promise<Mod>;
}

const mod = bundle();

test('the waiting room stacks each label over its value, so "When" has the card\'s width', async () => {
  const html = (await mod).waiting();
  const facts = html.match(/<dl[^>]*data-testid="join-waiting-when"[^>]*>/)?.[0] ?? '';
  assert.match(facts, /data-layout="stack"/);
});

test('the step strip wraps instead of scrolling, and the heading wraps instead of truncating', async () => {
  const html = (await mod).frame();
  const strip = html.match(/<ol[^>]*>|<[a-z]+[^>]*data-testid="join-steps"[^>]*>/g)?.join(' ') ?? '';
  assert.match(strip, /flex-wrap/);
  const heading = html.match(/<h1[^>]*>/)?.[0] ?? '';
  assert.ok(heading, 'a heading is drawn');
  assert.doesNotMatch(heading, /\btruncate\b/);
});
