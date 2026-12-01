// Run: node --test scripts/tests/commit-msg.test.mjs
// Sample values are built at run time so this file passes the sensitive-values check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitMessageProblems } from '../git-hooks/commit-msg.mjs';

const fakeAccount = '98765' + '4321098';
const hook = new URL('../git-hooks/commit-msg', import.meta.url).pathname;
const run = (message) => {
  const file = join(mkdtempSync(join(tmpdir(), 'commit-msg-')), 'MSG');
  writeFileSync(file, message);
  return spawnSync(hook, [file], { encoding: 'utf8' });
};

test('an account id, a home path and a session link are each rejected by kind', () => {
  const msg = ['Subject', '', `deployed to ${fakeAccount}`, `see ${['/Users', 'someone'].join('/')}/x`,
    `${'https://claude.ai/code/'}session_${'abc123'}`].join('\n');
  assert.deepEqual(commitMessageProblems(msg), [
    { line: 3, kind: 'account-id' }, { line: 4, kind: 'home-path' }, { line: 5, kind: 'agent-session-link' },
  ]);
});

test('a clean message, the placeholder id and git comment lines pass', () => {
  assert.deepEqual(commitMessageProblems(`P-25: use 123456789012\n\nbody\n# ${fakeAccount} in a comment\n`), []);
});

test('the hook exits 1 with line and kind but never the value, and 0 on a clean message', () => {
  const bad = run(`Subject\n\naccount ${fakeAccount}\n`);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /line 3: account-id/);
  assert.ok(!bad.stderr.includes(fakeAccount));
  assert.equal(run('Subject\n\nplain body\n').status, 0);
});
