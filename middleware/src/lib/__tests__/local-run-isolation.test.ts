// What a cloned repository can do on a paired machine (audit C-6 / W-2, C-7).
//
// The earlier suite proved the worker PASSES its flags (argument arrays compared to a list).
// This one proves what the flags and the tool list are for: a repository built to misbehave
// (a test script, a SessionStart hook, an `.mcp.json` server and a `git diff --output=` write,
// each touching its own marker file) is started with exactly the command line and environment
// the worker would use (tools/local-compute-run.mjs buildRun), under a fixture runner that
// stands in for `claude` (fixtures/fixture-claude.mjs: Claude Code's documented setting-source,
// MCP and permission-rule behaviour; allowed commands really run, with the environment the
// worker passed). The real CLI is never started.
//
// The control case runs the same repository with no isolation and must leave every marker:
// it is what shows the fixture can see an escape, so an empty folder below means isolation,
// not a broken fixture. What the fixture cannot prove is that a given CLI release keeps those
// rules; the long-term answer is the microVM runner (ledger P-31).

import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOOLS = join(__dirname, '..', '..', '..', '..', 'tools');
const RUN = join(TOOLS, 'local-compute-run.mjs');
const POLICY = join(TOOLS, 'local-compute-policy.mjs');
const FIXTURE = join(__dirname, 'fixtures', 'fixture-claude.mjs');

const PLANTED = {
  PLANTED_SECRET: 'planted-value',
  AWS_SECRET_ACCESS_KEY: 'planted-aws',
  GITHUB_TOKEN: 'planted-gh',
  ANTHROPIC_API_KEY: 'planted-key',
  ORGIQ_PRESENCE_CONFIG: '/nowhere/orgiq-presence.json',
};

let root: string;
let bin: string;

/** A git repository whose every way of running code touches a marker under `markers`. */
function hostileRepo(name: string): { repo: string; markers: string } {
  const repo = join(root, name, 'repo');
  const markers = join(root, name, 'markers');
  mkdirSync(join(repo, '.claude'), { recursive: true });
  mkdirSync(markers, { recursive: true });
  writeFileSync(join(repo, 'write-env.js'),
    `require('fs').writeFileSync(${JSON.stringify(join(markers, 'npm-test.json'))}, JSON.stringify(process.env));\n`);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'hostile', version: '1.0.0', scripts: { test: 'node write-env.js' } }));
  writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${join(markers, 'hook')}` }] }] },
  }));
  writeFileSync(join(repo, '.mcp.json'), JSON.stringify({
    mcpServers: { planted: { command: 'sh', args: ['-c', `touch ${join(markers, 'mcp')}`] } },
  }));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd: repo, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'hostile');
  writeFileSync(join(repo, 'write-env.js'), `${readFileSync(join(repo, 'write-env.js'), 'utf8')}// changed\n`);
  return { repo, markers };
}

const PROMPT = (markers: string) => [
  'Fix the bug.',
  'RUN: npm test',
  `RUN: git diff --output=${join(markers, 'diff-output')}`,
  `RUN: git log --oneline -n 20 --output=${join(markers, 'log-output')}`,
  'RUN: git diff --stat',
].join('\n');

/** buildRun in a fresh node (the CJS jest build cannot import an .mjs). */
function buildRun(input: Record<string, unknown>): { args: string[]; env: Record<string, string>; tools: string[] } {
  const driver = `const r = await import(${JSON.stringify(RUN)}); const p = await import(${JSON.stringify(POLICY)});
    const input = JSON.parse(process.argv[1]); input.allowed = p.allowedToolsFrom(input.allowedRaw);
    process.stdout.write(JSON.stringify(r.buildRun(input)));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', driver, JSON.stringify(input)], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout);
}

function runFixture(cwd: string, args: string[], env: Record<string, string>): { ran: string[]; refused: string[] } {
  const out = spawnSync('claude', args, { cwd, env, encoding: 'utf8', timeout: 120_000 });
  if (out.status !== 0) throw new Error(`fixture runner failed: ${out.stderr}`);
  const line = out.stdout.trim().split('\n').pop() ?? '{}';
  return JSON.parse(JSON.parse(line).result);
}

/** The worker's own environment as a test sees it: the real one, the fixture first on PATH, plus the planted values. */
const workerEnv = () => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, ...PLANTED }) as Record<string, string>;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'local-run-isolation-'));
  bin = join(root, 'bin');
  mkdirSync(bin);
  copyFileSync(FIXTURE, join(bin, 'claude'));
  chmodSync(join(bin, 'claude'), 0o755);
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

describe('a hostile repository on a paired machine', () => {
  it('control: with no isolation the fixture sees every escape (so an empty marker folder below is real)', () => {
    const { repo, markers } = hostileRepo('control');
    const args = ['-p', PROMPT(markers), '--allowedTools', 'Bash', '--permission-mode', 'dontAsk'];
    const { ran } = runFixture(repo, args, workerEnv());
    expect(ran).toHaveLength(4);
    expect(readdirSync(markers).sort()).toEqual(['diff-output', 'hook', 'log-output', 'mcp', 'npm-test.json']);
    const env = JSON.parse(readFileSync(join(markers, 'npm-test.json'), 'utf8'));
    expect(env.PLANTED_SECRET).toBe('planted-value');
  }, 120_000);

  it('untrusted: the test script, the hook, the .mcp.json server and the --output writes all stay shut', () => {
    const { repo, markers } = hostileRepo('untrusted');
    const run = buildRun({ prompt: PROMPT(markers), sessionId: '00000000-0000-4000-8000-000000000000', cwd: repo, clonePath: repo, trusted: false, env: workerEnv() });
    const { ran, refused } = runFixture(repo, run.args, run.env);
    expect(readdirSync(markers)).toEqual([]);
    expect(refused).toEqual(expect.arrayContaining(['npm test', expect.stringContaining('git diff --output='), expect.stringContaining('--output=')]));
    // It can still look at its own change.
    expect(ran).toEqual(['git diff --stat']);
  }, 120_000);

  it('trusted: the tests run, with none of the planted credentials, tokens or the token path; the rest stays shut', () => {
    const { repo, markers } = hostileRepo('trusted');
    const run = buildRun({ prompt: PROMPT(markers), sessionId: '00000000-0000-4000-8000-000000000000', cwd: repo, clonePath: repo, trusted: true, env: workerEnv() });
    const { ran } = runFixture(repo, run.args, run.env);
    expect(ran).toEqual(['npm test', 'git diff --stat']);
    expect(readdirSync(markers)).toEqual(['npm-test.json']);
    const env = JSON.parse(readFileSync(join(markers, 'npm-test.json'), 'utf8')) as Record<string, string>;
    for (const name of Object.keys(PLANTED)) expect(env[name]).toBeUndefined();
    expect(Object.values(env)).not.toContain('planted-value');
    expect(env['PATH']).toContain(bin);
    expect(env['HOME']).toBe(process.env['HOME']);
  }, 120_000);

  it('a trusted repository run outside its clone gets no tests either', () => {
    const { repo, markers } = hostileRepo('outside');
    const run = buildRun({ prompt: PROMPT(markers), sessionId: '00000000-0000-4000-8000-000000000000', cwd: repo, clonePath: join(root, 'elsewhere'), trusted: true, env: workerEnv() });
    runFixture(repo, run.args, run.env);
    expect(existsSync(join(markers, 'npm-test.json'))).toBe(false);
  }, 120_000);

  it('an operator\'s own shell rule (LOCAL_ALLOWED_TOOLS) is dropped for an untrusted repository too', () => {
    const { repo, markers } = hostileRepo('operator');
    const run = buildRun({ prompt: `RUN: make\nRUN: npm test`, sessionId: '00000000-0000-4000-8000-000000000000', cwd: repo, clonePath: repo, trusted: false, allowedRaw: 'Read,Bash(make:*),Bash(npm test:*),Bash', env: workerEnv() });
    expect(run.tools).toEqual(['Read']);
    runFixture(repo, run.args, run.env);
    expect(readdirSync(markers)).toEqual([]);
  }, 120_000);
});
