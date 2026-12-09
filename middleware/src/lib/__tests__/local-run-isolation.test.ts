// What the worker decides for a run on a paired machine (audit C-6 / W-2, C-7; ledger AU-4).
//
// This suite asserts only the worker's OWN decisions: which mode a run starts in, which tools
// exist in it, which environment it gets, and what the worker's own git does against a
// checkout built to misbehave. It does not model the CLI: whether the CLI keeps those
// promises is the real-CLI suite's job (local-run-real-cli.test.ts, opt-in, LOCAL_RUN_REAL_CLI=1).
//
// Every planted thing is an inert stand-in that touches a marker file in this suite's own
// temporary folder; an empty marker folder is the pass, and the git cases have a control that
// runs plain git against the same planting and must leave markers (so an empty folder means
// the hardening, not a broken plant).

import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOOLS = join(__dirname, '..', '..', '..', '..', 'tools');
const RUN = join(TOOLS, 'local-compute-run.mjs');
const POLICY = join(TOOLS, 'local-compute-policy.mjs');
const GIT = join(TOOLS, 'local-compute-git.mjs');
const WORKER = join(TOOLS, 'local-compute-worker.mjs');

const PLANTED = {
  PLANTED_SECRET: 'planted-value',
  AWS_SECRET_ACCESS_KEY: 'planted-aws',
  GITHUB_TOKEN: 'planted-gh',
  ANTHROPIC_API_KEY: 'planted-key',
  ORGIQ_PRESENCE_CONFIG: '/nowhere/orgiq-presence.json',
  GIT_DIR: '/nowhere/.git',
};
const SESSION = '00000000-0000-4000-8000-000000000000';

let root: string;

/** Run a function body over the tools modules in a fresh node (the CJS jest build cannot import an .mjs). */
function mjs<T>(body: string, input: unknown = null): T {
  const driver = `const run = await import(${JSON.stringify(RUN)}); const policy = await import(${JSON.stringify(POLICY)});
    const git = await import(${JSON.stringify(GIT)}); const input = JSON.parse(process.argv[1]);
    const out = await (async () => { ${body} })(); process.stdout.write(JSON.stringify(out ?? null));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', driver, JSON.stringify(input)], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout) as T;
}

type Built = { args: string[]; env: Record<string, string>; tools: string[]; restricted: boolean };
const buildRun = (input: Record<string, unknown>): Built => mjs<Built>(
  'input.allowed = policy.allowedToolsFrom(input.allowedRaw); return run.buildRun(input);',
  { sessionId: SESSION, prompt: 'Fix the bug.', env: { ...process.env, ...PLANTED }, ...input },
);
const flag = (args: string[], name: string): string | null => (args.includes(name) ? args[args.indexOf(name) + 1] ?? null : null);

beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'local-run-isolation-')); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe('which mode a run starts in', () => {
  const FILE_TOOLS = 'Read,Glob,Grep,Edit,Write';

  it('an untrusted repository: restricted, five file tools and nothing else, no skills plugin, no setting sources', () => {
    const run = buildRun({ cwd: '/r/repo', clonePath: '/r/repo', trusted: false, extraArgs: ['--plugin-dir', '/r/.claude'] });
    expect(run.restricted).toBe(true);
    for (const f of ['--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands']) expect(run.args).toContain(f);
    expect(flag(run.args, '--tools')).toBe(FILE_TOOLS);
    expect(flag(run.args, '--allowedTools')).toBe(FILE_TOOLS);
    expect(flag(run.args, '--permission-mode')).toBe('dontAsk');
    expect(run.args.join(' ')).not.toMatch(/Bash|--plugin-dir|--setting-sources|--dangerously|bypassPermissions|--add-dir/);
  });

  it('no repository at all: restricted too', () => {
    expect(buildRun({ cwd: '/r/empty', clonePath: null, trusted: false }).restricted).toBe(true);
  });

  it('a trusted repository outside its own clone: restricted', () => {
    expect(buildRun({ cwd: '/r/repo', clonePath: '/r/elsewhere', trusted: true }).restricted).toBe(true);
  });

  it('an operator\'s own shell rules (LOCAL_ALLOWED_TOOLS) never reach an untrusted run', () => {
    const run = buildRun({ cwd: '/r/repo', clonePath: '/r/repo', trusted: false, allowedRaw: 'Read,Bash(make:*),Bash(npm test:*),Bash' });
    expect(run.tools).toEqual(FILE_TOOLS.split(','));
    expect(run.args.join(' ')).not.toContain('Bash');
  });

  it('a trusted repository in its clone: unchanged (its tests, the skills plugin, user settings only, no MCP)', () => {
    const run = buildRun({ cwd: '/r/repo', clonePath: '/r/repo', trusted: true, extraArgs: ['--plugin-dir', '/r/.claude'] });
    expect(run.restricted).toBe(false);
    expect(run.args).not.toContain('--restricted');
    expect(flag(run.args, '--allowedTools')).toContain('Bash(npm test:*)');
    expect(flag(run.args, '--setting-sources')).toBe('user');
    expect(run.args).toContain('--strict-mcp-config');
    expect(flag(run.args, '--plugin-dir')).toBe('/r/.claude');
  });

  it('every run gets the allowlisted environment: none of the planted credentials, tokens, token path or GIT_DIR', () => {
    for (const trusted of [false, true]) {
      const { env } = buildRun({ cwd: '/r/repo', clonePath: '/r/repo', trusted });
      for (const name of Object.keys(PLANTED)) expect(env[name]).toBeUndefined();
      expect(env['HOME']).toBe(process.env['HOME']);
    }
  });

  it('the CLI probe: restricted mode only when `claude --help` documents every flag it needs', () => {
    const lines = ['  --restricted   Restricted mode', '  --safe-mode   x', '  --strict-mcp-config  x', '  --disable-slash-commands  x', '  --tools <tools...>  x'];
    const probe = (text: string) => mjs<boolean>('return run.cliSupportsRestricted(input);', text);
    expect(probe(lines.join('\n'))).toBe(true);
    for (let i = 0; i < lines.length; i += 1) expect(probe(lines.filter((_, j) => j !== i).join('\n'))).toBe(false);
    expect(probe(lines.join('\n').replace('--restricted ', '--restricted-foo '))).toBe(false);
  });

  it('names from the server are printed without control or direction characters, and capped', () => {
    const out = mjs<string>('return policy.printable(input);', `ok\u001b]0;x\u0007‮evil⁦\n${'y'.repeat(200)}`);
    expect(out).not.toMatch(/[\u0000-\u001f\u007f‮⁦]/);
    expect(out.length).toBeLessThanOrEqual(80);
  });
});

// ── The worker's own git ──────────────────────────────────────────────────────

const baseEnv = () => ({ PATH: process.env['PATH'] ?? '', HOME: root });
const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'ignore', env: { ...baseEnv(), GIT_CONFIG_GLOBAL: '/dev/null' } });
const sh = (path: string, body: string) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };

/**
 * A checkout with every git-side planting the review named: a nested repository (`.git`
 * folder) and a nested bare layout (HEAD, config, objects/, refs/) whose config sets fsmonitor,
 * a hooks path, a filter and a textconv; `.gitattributes` naming that filter; hooks in the
 * checkout's own .git/hooks; and the operator's global config (GIT_CONFIG_GLOBAL) setting the
 * same. Each touches its own marker.
 */
function plantedCheckout(name: string): { base: string; repo: string; markers: string; globalCfg: string } {
  const base = join(root, name);
  const repo = join(base, 'repo');
  const markers = join(base, 'markers');
  const hooks = join(base, 'planted-hooks');
  mkdirSync(repo, { recursive: true });
  mkdirSync(markers);
  mkdirSync(hooks);
  for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout']) sh(join(hooks, h), `touch ${join(markers, `hookspath-${h}`)}`);
  sh(join(base, 'fsmonitor'), `touch ${join(markers, 'fsmonitor')}`);
  sh(join(base, 'filter'), `touch ${join(markers, 'filter')}; cat`);
  g(repo, 'init', '-q');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  writeFileSync(join(repo, '.gitattributes'), '* filter=planted diff=planted\n');
  const nestedCfg = `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = ${join(base, 'fsmonitor')}\n\thooksPath = ${hooks}\n[filter "planted"]\n\tclean = ${join(base, 'filter')}\n\tsmudge = ${join(base, 'filter')}\n[diff "planted"]\n\ttextconv = ${join(base, 'filter')}\n`;
  // A nested bare layout is ordinary tracked files, so it can arrive in the clone.
  const sub = join(repo, 'sub');
  mkdirSync(join(sub, 'objects'), { recursive: true });
  mkdirSync(join(sub, 'refs', 'heads'), { recursive: true });
  writeFileSync(join(sub, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(sub, 'config'), nestedCfg);
  writeFileSync(join(sub, 'objects', '.keep'), '');
  writeFileSync(join(sub, 'refs', 'heads', '.keep'), '');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'base');
  // A nested repository with a `.git` folder cannot be tracked, so it stands for one made after
  // the clone; its config runs the same planted code.
  const nested = join(repo, 'nested');
  mkdirSync(nested);
  g(nested, 'init', '-q');
  writeFileSync(join(nested, 'n.txt'), 'n\n');
  g(nested, 'add', '-A');
  g(nested, 'commit', '-q', '-m', 'nested');
  writeFileSync(join(nested, '.git', 'config'), `${readFileSync(join(nested, '.git', 'config'), 'utf8')}${nestedCfg.replace('[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n', '[core]\n')}`);
  writeFileSync(join(nested, 'n.txt'), 'n changed\n');
  for (const h of ['pre-commit', 'commit-msg', 'post-commit']) sh(join(repo, '.git', 'hooks', h), `touch ${join(markers, `githooks-${h}`)}`);
  const globalCfg = join(base, 'global.gitconfig');
  writeFileSync(globalCfg, nestedCfg.replace('\tbare = false\n\tworktree = ..\n', ''));
  // The run's change.
  writeFileSync(join(repo, 'README.md'), 'hello, changed\n');
  writeFileSync(join(repo, 'sub', 'new-file.txt'), 'new\n');
  return { base, repo, markers, globalCfg };
}

type Commit = { committed: boolean; sha: string | null; files: string[]; why: string | null };
function workerCommit(repo: string, globalCfg: string, message: string, fingerprint?: string | null): Commit {
  return mjs<Commit>(
    'const fp = input.fingerprint === null ? git.gitConfigFingerprint(input.repo) : input.fingerprint; return git.commitRunChanges({ checkout: input.repo, message: input.message, fingerprint: fp, identity: { name: "Op", email: "op@example.invalid" }, env: input.env });',
    // The worker's environment as planted: its global config, and a GIT_DIR / GIT_WORK_TREE aimed at the nested layout.
    { repo, message, fingerprint: fingerprint ?? null, env: { ...process.env, GIT_CONFIG_GLOBAL: globalCfg, GIT_DIR: join(repo, 'sub'), GIT_WORK_TREE: join(repo, 'sub') } },
  );
}

describe('the worker\'s own git against a planted checkout', () => {
  it('control: plain git in the nested layout and the checkout, with the global config, runs the planted fsmonitor, hooks and filter', () => {
    const { repo, markers, globalCfg } = plantedCheckout('control');
    const env = { ...baseEnv(), GIT_CONFIG_GLOBAL: globalCfg };
    const id = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
    spawnSync('git', ['status'], { cwd: join(repo, 'sub'), env });
    spawnSync('git', [...id, 'commit', '--allow-empty', '-m', 'x'], { cwd: join(repo, 'sub'), env });
    spawnSync('git', ['add', '-A'], { cwd: repo, env });
    spawnSync('git', [...id, 'commit', '-m', 'x'], { cwd: repo, env });
    expect(readdirSync(markers)).toEqual(expect.arrayContaining(['fsmonitor', 'filter', 'hookspath-pre-commit']));
  });

  it('the worker stages and commits the run\'s changes, runs nothing planted, and reads only the checkout\'s own git dir', () => {
    const { repo, markers, globalCfg } = plantedCheckout('worker');
    const message = 'Fix the greeting\n\n$(touch planted) `touch planted` --amend -F /etc/hosts';
    const c = workerCommit(repo, globalCfg, message);
    expect(c).toMatchObject({ committed: true, why: null });
    expect([...c.files].sort()).toEqual(['README.md', 'sub/new-file.txt']);
    expect(readdirSync(markers)).toEqual([]);
    const log = execFileSync('git', ['log', '-1', '--format=%an <%ae>%n%B'], { cwd: repo, env: { ...baseEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString();
    expect(log).toContain('Op <op@example.invalid>');
    expect(log).toContain(message);
    expect(existsSync(join(repo, 'planted'))).toBe(false);
  });

  it('refuses to commit when the checkout\'s .git/config changed after the clone', () => {
    const { base, repo, markers, globalCfg } = plantedCheckout('changed-config');
    const fp = mjs<string>('return git.gitConfigFingerprint(input);', repo);
    const cfg = join(repo, '.git', 'config');
    writeFileSync(cfg, `${readFileSync(cfg, 'utf8')}[core]\n\tfsmonitor = ${join(base, 'fsmonitor')}\n`);
    const c = workerCommit(repo, globalCfg, 'x', fp);
    expect(c.committed).toBe(false);
    expect(c.why).toMatch(/\.git\/config changed/);
    expect(readdirSync(markers)).toEqual([]);
  });

  it('the clone: no hooks, fsmonitor or submodules, LFS smudge off, the operator\'s global config kept', () => {
    const { base, repo, markers, globalCfg } = plantedCheckout('clone');
    // This test's own setup commit, with the planted hooks off: only the clone is under test.
    g(repo, '-c', 'core.hooksPath=/dev/null', 'add', '-A');
    g(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'second');
    const into = join(base, 'into');
    mkdirSync(into);
    const cmd = mjs<{ args: string[]; env: Record<string, string> }>('return git.cloneCommand(input.url, "copy", input.env);', { url: repo, env: { ...baseEnv(), GIT_CONFIG_GLOBAL: globalCfg } });
    expect(cmd.args).toEqual(expect.arrayContaining(['--no-recurse-submodules', 'core.hooksPath=/dev/null', 'core.fsmonitor=false']));
    expect(cmd.env['GIT_LFS_SKIP_SMUDGE']).toBe('1');
    expect(cmd.env['GIT_CONFIG_GLOBAL']).toBe(globalCfg);
    execFileSync('git', cmd.args, { cwd: into, env: cmd.env, stdio: 'ignore' });
    expect(existsSync(join(into, 'copy', 'README.md'))).toBe(true);
    // A filter in the operator's own global config still smudges at checkout (that is how their
    // LFS works); the hooks path and fsmonitor do not run.
    expect(readdirSync(markers).filter((m) => m !== 'filter')).toEqual([]);
  });
});

describe('the pairing file', () => {
  it('is 0600 after a trust change, even when an older file was readable by others', () => {
    const cfg = join(root, 'presence.json');
    writeFileSync(cfg, JSON.stringify({ baseUrl: 'http://127.0.0.1:9', nodeId: 'n', nodeToken: 't' }));
    chmodSync(cfg, 0o644);
    const out = spawnSync(process.execPath, [WORKER, '--trust', 'org/api'], { encoding: 'utf8', env: { ...baseEnv(), ORGIQ_PRESENCE_CONFIG: cfg } });
    expect(out.status).toBe(0);
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(cfg, 'utf8')).trustedRepos).toEqual(['https://github.com/org/api']);
  });
});
