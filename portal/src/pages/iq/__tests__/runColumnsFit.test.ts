// Run with:  cd portal && node --test src/pages/iq/__tests__/runColumnsFit.test.ts
// The Runs list keeps its eight columns at 1440 (owner's rule). The run's title is the column that gives way: it takes
// the width the other seven leave and truncates, down to a floor, so a long title, a booked example figure (P-15) or a
// bot run by a person (W-8) cannot push Initiative and Runbooks given out of the table. node cannot run .tsx, so the
// module is bundled with esbuild (packages external) into node_modules/.cache and imported.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const outDir = path.join(root, 'node_modules/.cache/runs-test');
mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, 'runRows.mjs');
buildSync({
  entryPoints: [path.join(root, 'src/pages/iq/runRows.tsx')], outfile, bundle: true, format: 'esm', platform: 'node',
  packages: 'external', jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty' },
});
type Column = { key: string; width?: string; minWidth?: string; render?: (row: unknown, i: number) => unknown };
const { runColumns } = await import(pathToFileURL(outfile).href) as { runColumns: (only?: string[]) => Column[] };

const row = {
  runRef: 'job-1', what: 'A very long work item title that goes on well past the width the table can give it at 1440',
  who: 'auth-dep-watch, run by Vera Okafor', initiativeName: 'Auth Migration', endedAt: new Date().toISOString(),
};
const cell = (key: string) => {
  const col = runColumns().find((c) => c.key === key)!;
  const out = col.render!(row, 0);
  return renderToStaticMarkup(createElement(MemoryRouter, null, isValidElement(out) ? out as ReactElement : createElement('span', null, out as string)));
};

test('the title column takes the remaining width with a floor, and its text has no min-content of its own', () => {
  const what = runColumns().find((c) => c.key === 'what')!;
  assert.equal(what.width, '100%');
  assert.ok(what.minWidth, 'the title column has a floor, so a narrower table still hides columns by priority');
  const html = cell('what');
  assert.match(html, /\bw-0\b/);
  assert.match(html, /\bmin-w-full\b/);
  assert.match(html, /\btruncate\b/);
});

test('who ran it truncates with the full name on hover', () => {
  const html = cell('who');
  assert.match(html, /\btruncate\b/);
  assert.match(html, /title="auth-dep-watch, run by Vera Okafor"/);
});
