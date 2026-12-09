// local-compute-git — every git command the worker itself runs against a job's checkout.
//
// A run on a repository the operator has not trusted has no shell (local-compute-run.mjs), so it
// cannot run git; the worker stages and commits its file changes for it afterwards. That git
// must run nothing the repository supplies, so every call here:
//   - names the checkout's own git dir and work tree (GIT_DIR, GIT_WORK_TREE): git never
//     searches for a repository, so a nested repository planted in the tree (a `.git` folder,
//     or a bare layout of HEAD, config, objects/, refs/) is never the one it reads;
//   - reads no global or system config (GIT_CONFIG_GLOBAL=/dev/null, GIT_CONFIG_NOSYSTEM=1), so
//     neither the operator's filters nor their hooks path apply to someone else's tree;
//   - turns off hooks (core.hooksPath=/dev/null, commit --no-verify), fsmonitor, external diff
//     and textconv, the pager, signing, submodule recursion and automatic gc;
//   - refuses to commit when the checkout's .git/config is not byte for byte what the clone
//     wrote (the run cannot write under .git/, but nothing here relies on that alone);
//   - passes the commit message on stdin, as data.
// Filters (`.gitattributes` naming `filter=x`) need a `filter.x.*` definition in config; with
// the clone's own config the only config read, none is defined, so none runs.
//
// The clone itself (cloneArgs) keeps the operator's global and system config, because that is
// where their credential helper and URL rewrites for private repositories live; it turns off
// hooks, fsmonitor and submodule recursion, and LFS smudging (GIT_LFS_SKIP_SMUDGE), which would
// otherwise fetch from an endpoint the repository names.
//
// Pure Node, no dependencies; tested by middleware/src/lib/__tests__/local-run-isolation.test.ts.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `-c` pairs on every worker git call against a checkout. */
export const HARDENED_GIT_CONFIG = Object.freeze([
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.untrackedCache=false',
  'core.pager=cat',
  'core.editor=true',
  'core.attributesFile=/dev/null',
  'core.excludesFile=/dev/null',
  'commit.gpgSign=false',
  'tag.gpgSign=false',
  'submodule.recurse=false',
  'safe.bareRepository=explicit',
  'gc.auto=0',
  'maintenance.auto=false',
]);

const cfgArgs = (pairs) => pairs.flatMap((p) => ['-c', p]);

/** The environment of a worker git call against `checkout`: no inherited GIT_*, no global or system config. */
export function hardenedGitEnv(checkout, env = process.env) {
  const out = {};
  for (const k of ['PATH', 'LANG', 'TMPDIR', 'TZ']) if (typeof env[k] === 'string') out[k] = env[k];
  return {
    ...out,
    GIT_DIR: join(checkout, '.git'),
    GIT_WORK_TREE: checkout,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_LFS_SKIP_SMUDGE: '1',
    // HOME is not the operator's: nothing under it (a ~/.gitconfig, XDG git config) is read.
    HOME: '/nonexistent',
    XDG_CONFIG_HOME: '/nonexistent',
  };
}

/** argv for one hardened git call (after the `git` binary). */
export function hardenedGitArgs(args) {
  return [...cfgArgs(HARDENED_GIT_CONFIG), ...args];
}

/** argv and environment for the clone (see the header for what it keeps). */
export function cloneCommand(repoUrl, name, env = process.env) {
  return {
    args: [
      ...cfgArgs(['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'submodule.recurse=false', 'protocol.ext.allow=never']),
      'clone', '--no-recurse-submodules', '--', repoUrl, name,
    ],
    env: { ...env, GIT_LFS_SKIP_SMUDGE: '1' },
  };
}

/** The sha256 of the checkout's .git/config, taken right after the clone. */
export function gitConfigFingerprint(checkout) {
  try { return createHash('sha256').update(readFileSync(join(checkout, '.git', 'config'))).digest('hex'); } catch { return null; }
}

/** The operator's commit identity, read from their global config outside any repository (null when unset). */
export function operatorIdentity({ cwd, env = process.env, run = execFileSync } = {}) {
  const get = (key) => {
    try { return String(run('git', ['config', '--global', '--get', key], { cwd, env: { ...env, GIT_DIR: '/nonexistent' }, stdio: ['ignore', 'pipe', 'ignore'] })).trim() || null; } catch { return null; }
  };
  return { name: get('user.name'), email: get('user.email') };
}

/**
 * Stage and commit everything an untrusted run changed in `checkout`, as the worker. Returns
 * `{ committed, sha, files, why }`. `fingerprint` is gitConfigFingerprint() from right after
 * the clone. Never throws.
 */
export function commitRunChanges({ checkout, message, fingerprint, identity = {}, env = process.env, run = execFileSync }) {
  const git = (args, input) => String(run('git', hardenedGitArgs(args), {
    cwd: checkout, env: hardenedGitEnv(checkout, env), input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  }));
  try {
    if (!fingerprint || gitConfigFingerprint(checkout) !== fingerprint) {
      return { committed: false, sha: null, files: [], why: 'the checkout\'s .git/config changed during the run, so the worker did not commit' };
    }
    git(['add', '--all', '--', '.']);
    const files = git(['diff', '--cached', '--name-only', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all']).split('\0').filter(Boolean);
    if (!files.length) return { committed: false, sha: null, files: [], why: 'the run changed no files' };
    const who = [
      ...(identity.name ? ['-c', `user.name=${identity.name}`] : ['-c', 'user.name=Local compute worker']),
      ...(identity.email ? ['-c', `user.email=${identity.email}`] : ['-c', 'user.email=local-compute@localhost']),
    ];
    git([...who, 'commit', '--no-verify', '--no-gpg-sign', '--quiet', '-F', '-'], String(message || 'Changes from a local compute run'));
    const sha = git(['rev-parse', '--verify', 'HEAD']).trim();
    return { committed: true, sha, files, why: null };
  } catch (err) {
    return { committed: false, sha: null, files: [], why: `git failed: ${String(err?.stderr ?? err?.message ?? err).split('\n')[0].slice(0, 200)}` };
  }
}
