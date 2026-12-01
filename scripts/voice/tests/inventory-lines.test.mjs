// Run: node --test scripts/voice/tests/*.test.mjs
// Ledger CI-2: the inventory check keys a route on its method, path and handler file. A route that moves down its file
// (every line number shifted) needs no recapture; a route whose path changed still fails the check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../inventory.mjs', import.meta.url));
const onDisk = readFileSync(fileURLToPath(new URL('../../../docs/voice-tool-inventory.json', import.meta.url)), 'utf8');
const check = (text) => {
  const file = join(mkdtempSync(join(tmpdir(), 'voice-inv-')), 'inventory.json');
  writeFileSync(file, text);
  return spawnSync(process.execPath, [script, '--check'], { env: { ...process.env, INVENTORY_CHECK_AGAINST: file }, encoding: 'utf8' });
};

test('the committed inventory passes the check', () => {
  assert.equal(check(onDisk).status, 0);
});

test('every route moved down a line: no recapture needed', () => {
  const moved = onDisk.replace(/(\.(?:tsx?|mjs|js)):(\d+)/g, (_, ext, n) => `${ext}:${Number(n) + 1}`);
  assert.notEqual(moved, onDisk);
  const r = check(moved);
  assert.equal(r.status, 0, r.stderr);
});

test('a route whose path changed still fails the check', () => {
  const renamed = onDisk.replace('"path":"/api/assessment/configuration"', '"path":"/api/assessment/configuration-renamed"');
  assert.notEqual(renamed, onDisk);
  const r = check(renamed);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is stale/);
});
