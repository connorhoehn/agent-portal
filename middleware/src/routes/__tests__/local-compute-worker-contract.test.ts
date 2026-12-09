// Two things `tools/local-compute-worker.mjs` must keep doing, pinned against
// the source because no runner covers `tools/` and both were regressions that
// cost a user their whole first run.
//
// THE BUG. `/register` records capabilities; only `/announce` moves
// `lastSeenAt`, which is the single input to `statusOfNode`. The worker used
// to call `startPresenceLoop(config)` AFTER `waitForAcceptJobs(...)` — a loop
// that does not return until the owner flips "Accepting work" in the portal.
// So a paired-but-not-switched-on machine announced nothing at all and the
// portal read it as `offline`, because from the server's side nothing had
// ever arrived.
//
// That deadlocked the documented first run. PairMachineDialog waits for
// `presence.status === 'connected'` before closing, and it is a MODAL — so it
// covered the row holding the "Accepting work" switch while promising to
// close once the machine reported in, and the worker told the user it would
// pick that switch up on its own. Both sides waited for the other; the one
// control that broke the tie was underneath the dialog.
//
// Being present and accepting work are different facts. A paired, running,
// reachable machine IS connected — it just is not taking jobs.

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { allowedRepoHosts, normaliseRepo } from '../../lib/local-compute-repo.js';

const WORKER = join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-worker.mjs');
const source = readFileSync(WORKER, 'utf8');
// The command line itself is built in tools/local-compute-run.mjs (buildRun), so the isolation
// suite (lib/__tests__/local-run-isolation.test.ts) can start exactly what the worker starts.
const RUN_MODULE = join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-run.mjs');
const runSource = readFileSync(RUN_MODULE, 'utf8');

describe('local-compute-worker.mjs — presence is independent of acceptJobs', () => {
  it('starts the presence loop BEFORE the startup wait-for-accept-jobs', () => {
    // Anchor on the STARTUP call by its message. There is a second
    // `waitForAcceptJobs` inside the claim loop (for the portal switching a
    // machine off mid-run) which sits earlier in the file, and a bare
    // indexOf finds that one — a test that passes while measuring the wrong
    // call is worse than no test.
    const start = source.indexOf('startPresenceLoop(config);');
    const wait = source.indexOf("waitForAcceptJobs(config, 'this machine is paired but not switched on')");
    expect(start).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(-1);
    expect(start).toBeLessThan(wait);
  });

  it('the mid-run pause is inside the loop, where presence is already running', () => {
    // The other `waitForAcceptJobs` call needs no ordering fix — by the time
    // the claim loop runs, the presence interval has been ticking since
    // startup — but if it ever moved above `startPresenceLoop` it would
    // reintroduce the same silence.
    const midRun = source.indexOf("waitForAcceptJobs(config, 'the portal switched this machine off')");
    const start = source.indexOf('startPresenceLoop(config);');
    expect(midRun).toBeGreaterThan(-1);
    // It is lexically earlier (it lives in a function defined above the
    // startup block) but only ever REACHED from `loop(config)`, which runs
    // after startPresenceLoop. Assert the call site it is reached from.
    expect(source.indexOf('await loop(config);')).toBeGreaterThan(start);
  });

  it('starts the presence loop exactly once — a second call would run two intervals', () => {
    const calls = source.match(/^\s*startPresenceLoop\(config\);\s*$/gm) ?? [];
    expect(calls).toHaveLength(1);
  });

  it('waitForAcceptJobs still blocks until the switch flips, so the ordering is what does the work', () => {
    // If this loop ever became non-blocking the ordering above would stop
    // mattering and this file would be pinning nothing. `for (;;)` with an
    // `await` inside is the shape that makes the bug possible.
    const fn = source.slice(source.indexOf('async function waitForAcceptJobs('));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).toMatch(/for \(;;\)/);
    expect(body).toMatch(/await new Promise/);
  });
});

// docs/next-steps.md section 8, package 6. The worker cloned with
// `execSync(\`git clone ${repoUrl} ${name}\`)`, so a job's `repo` was a shell
// command line, and ran `claude -p --dangerously-skip-permissions`, so a
// prompt could do anything the operator's account can. Neither may come back.
describe('local-compute-worker.mjs — no shell, no blanket permissions', () => {
  it('clones through execFileSync with an argument array and an option terminator', () => {
    expect(source).not.toMatch(/execSync\(\s*`git clone/);
    // The argument array is local-compute-git.mjs cloneCommand: `clone --no-recurse-submodules -- <url> <name>`.
    expect(source).toContain("const { args, env } = cloneCommand(repoUrl, name, process.env);");
    expect(source).toContain("execFileSync('git', args, { cwd: jobDir, stdio: 'ignore', env });");
    expect(readFileSync(join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-git.mjs'), 'utf8')).toContain("'clone', '--no-recurse-submodules', '--', repoUrl, name,");
  });

  it('runs no git command through a shell at all', () => {
    expect(source).not.toMatch(/\bexecSync\(/);
  });

  it('never passes --dangerously-skip-permissions; it passes an explicit allowlist and denies the rest', () => {
    expect(source).not.toContain("'--dangerously-skip-permissions'");
    expect(runSource).not.toContain("'--dangerously-skip-permissions'");
    expect(runSource).toContain("'--allowedTools', tools.join(',')");
    expect(runSource).toContain("'--permission-mode', 'dontAsk'");
    expect(source).toContain("buildRun({");
  });

  it('refuses a repo on a host it does not allow before it reaches git', () => {
    expect(source).toMatch(/function ensureRepo\(rawRepo, jobId\) \{[\s\S]*?normaliseRepoUrl\(rawRepo, REPO_HOSTS\.hosts\) : null;\s*if \(rawRepo && !repoUrl\) \{\s*throw/);
  });
});

// Review follow-up: Write/Edit plus `Bash(git commit:*)` let a run write
// .git/hooks/pre-commit and then commit, which runs the hook: a shell by
// another name. Writes under .git/ are denied outright.
describe('local-compute-worker.mjs — nothing writes under .git/', () => {
  it('denies writes under .git/ and passes the deny list to claude', () => {
    // Edit(path) deny rules cover every file-editing tool (Write and
    // NotebookEdit too); Claude Code ignores Write(path) deny rules.
    expect(runSource).toContain("export const DISALLOWED_TOOLS = Object.freeze(['Edit(./.git/**)', 'Edit(**/.git/**)']);");
    expect(runSource).toContain("'--disallowedTools', DISALLOWED_TOOLS.join(',')");
  });

  it('says in its header that the test commands run only inside the cloned repo', () => {
    const header = source.slice(0, source.indexOf('import '));
    expect(header).toMatch(/A repository you TRUST on this machine, run inside the clone this\s+\/\/\s+worker made for it/);
    expect(header).toMatch(/Every other run \(an untrusted repository, or no repository\): the CLI's\s+\/\/\s+restricted mode/);
    expect(header).toContain('--trust');
    expect(header).toContain('LOCAL_ALLOWED_TOOLS');
    expect(header).toContain('LOCAL_ALLOWED_REPO_HOSTS');
  });
});

// docs/next-steps.md section 9 item 3: the default allowlist runs the repo's
// tests, but only with the cloned repo as the working directory. The policy
// lives in tools/local-compute-policy.mjs, evaluated here in a fresh node
// (the CJS jest build cannot import an .mjs).
const POLICY = join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-policy.mjs');
function policy<T>(expr: string, env: Record<string, string> = {}): T {
  const driver = `const p = await import(${JSON.stringify(POLICY)}); process.stdout.write(JSON.stringify(${expr}));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', driver], { encoding: 'utf8', env: { ...process.env, ...env } });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout) as T;
}
const TESTS = ['Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npx jest:*)', 'Bash(npx vitest:*)', 'Bash(pytest:*)'];
const SAFE_GIT = /^Bash\((git (status|add|commit):\*|git (diff|log|show)( [^:]*)?|ls:\*)\)$/;

describe('local-compute-worker.mjs — the repo\'s tests, for a trusted repository inside its clone only', () => {
  it('the default allowlist carries the test commands and still no general shell', () => {
    const defaults = policy<string[]>('p.allowedToolsFrom(undefined)');
    expect(defaults).toEqual(expect.arrayContaining(TESTS));
    const testRules = policy<string[]>('p.TEST_TOOLS');
    expect(defaults.filter((t) => t.startsWith('Bash') && !testRules.includes(t) && !SAFE_GIT.test(t))).toEqual([]);
    expect(defaults).not.toContain('Bash');
  });

  it('git diff, log and show are exact commands, so no --output=<path> can ride on them (audit W-2 (c))', () => {
    const defaults = policy<string[]>('p.allowedToolsFrom(undefined)');
    expect(defaults.filter((t) => /^Bash\(git (diff|log|show)\b.*:\*\)$/.test(t))).toEqual([]);
    // An operator's prefix rule on them is dropped even for a trusted run.
    expect(policy<string[]>(`p.toolsForRun(['Read', 'Bash(git diff:*)', 'Bash(git log:*)'], { cwd: '/w/a', clonePath: '/w/a', trusted: true })`)).toEqual(['Read']);
  });

  it('a repository is trusted by its canonical URL, however it is written', () => {
    expect(policy<string>(`p.canonicalRepoKey('git@github.com:Org/Api.git')`)).toBe('https://github.com/org/api');
    expect(policy<boolean>(`p.isTrustedRepo('https://github.com/org/api.git', ['org/API'])`)).toBe(true);
    expect(policy<boolean>(`p.isTrustedRepo('https://github.com/org/api2', ['org/api'])`)).toBe(false);
    expect(policy<string | null>(`p.canonicalRepoKey('https://evil.example/org/api')`)).toBeNull();
  });

  it('only a trusted repository, inside its clone, keeps them; untrusted, no clone or outside it, they are removed', () => {
    const inClone = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom(), { cwd: '/w/repos/api/', clonePath: '/w/repos/api', trusted: true })`);
    expect(inClone).toEqual(expect.arrayContaining(TESTS));
    const untrusted = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom(), { cwd: '/w/repos/api', clonePath: '/w/repos/api' })`);
    for (const t of TESTS) expect(untrusted).not.toContain(t);
    const noClone = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom(), { cwd: '/home/op', clonePath: null })`);
    for (const t of TESTS) expect(noClone).not.toContain(t);
    expect(noClone).toEqual(expect.arrayContaining(['Read', 'Edit', 'Bash(git commit:*)']));
    const elsewhere = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom(), { cwd: '/w/repos', clonePath: '/w/repos/api', trusted: true })`);
    for (const t of TESTS) expect(elsewhere).not.toContain(t);
    // An operator's own list loses them too when there is no clone, and so does any other shell
    // rule of theirs (`make` runs the repository's Makefile just as `npm test` runs its scripts).
    const operator = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom('Read, Bash(npm test:*) ,Bash(make:*)'), { cwd: '/home/op', clonePath: null })`);
    expect(operator).toEqual(['Read']);
    const trustedOperator = policy<string[]>(`p.toolsForRun(p.allowedToolsFrom('Read,Bash(make:*)'), { cwd: '/w/a', clonePath: '/w/a', trusted: true })`);
    expect(trustedOperator).toEqual(['Read', 'Bash(make:*)']);
  });

  it('runTask passes the per-run list, and a job with no repo has no clone', () => {
    expect(runSource).toContain('const tools = restricted ? [...RESTRICTED_TOOLS] : toolsForRun(allowed, { cwd, clonePath, trusted });');
    expect(runSource).toContain("'--allowedTools', tools.join(',')");
    expect(source).toContain('allowed: ALLOWED_TOOLS, cwd, clonePath, trusted,');
    expect(source).toContain('const trusted = Boolean(clonePath) && isTrustedRepo(repoUrl, trustedRepos(), REPO_HOSTS.hosts);');
    // The folders themselves: local-compute-workspace.mjs, pinned by behaviour below.
    expect(readFileSync(WORKSPACE, 'utf8')).toContain('return { jobDir, cwd, clonePath: null };');
    expect(readFileSync(WORKSPACE, 'utf8')).toContain('return { jobDir, cwd: clonePath, clonePath };');
    expect(source).toContain('await runTask(config, job.id, cwd, prompt, systemNote, clonePath, extraArgs, trusted)');
  });

  it('writes under .git/ stay denied whatever the allowlist', () => {
    expect(runSource).toContain("'--disallowedTools', DISALLOWED_TOOLS.join(',')");
  });

  it('an untrusted repository\'s change lands for review, never as done, and its report says why', () => {
    expect(source).toContain("needsReview || (clonePath && !trusted) ? 'awaiting_review' : 'done'");
    expect(source).toContain("testsNotRun: clonePath && restricted ? 'untrusted' : null,");
  });

  it('the run starts with the scrubbed environment, never the worker\'s own', () => {
    expect(runSource).toContain('env: runEnv(env)');
    expect(source.match(/spawn\('claude', args, \{[^}]*env: (childEnv|runEnv\(process\.env\))/g)).toHaveLength(2);
    const env = policy<Record<string, string>>(`p.runEnv({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', ORGIQ_PRESENCE_CONFIG: '/t', CLAUDECODE: '1' })`);
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', LC_ALL: 'C' });
  });
});

describe('LOCAL_ALLOWED_REPO_HOSTS — the worker and the middleware give one answer', () => {
  const INPUTS = [
    'acme/api', 'https://github.com/acme/api', 'git@github.com:acme/api.git',
    'https://gitlab.com/acme/api.git', 'git@gitlab.com:acme/api', 'https://github.example.com/acme/api',
    'https://evil.example/acme/api', 'https://gitlab.com.evil.example/acme/api', 'https://gitlab.com/acme/api/extra',
    'https://gitlab.com/../etc', 'https://gitlab.com/-x/api', 'http://gitlab.com/acme/api', 'https://bad.example/x/acme/api',
  ];
  it.each([
    ['unset', ''],
    ['GitLab and a GitHub Enterprise host, plus junk that is ignored', ' GitLab.com,github.example.com, https://bad.example/x ,a b,'],
  ])('%s', (_label, raw) => {
    const env = { LOCAL_ALLOWED_REPO_HOSTS: raw };
    const worker = policy<{ hosts: string[]; out: (string | null)[] }>(
      `(() => { const h = p.allowedRepoHosts(process.env.LOCAL_ALLOWED_REPO_HOSTS); return { hosts: h.hosts, out: ${JSON.stringify(INPUTS)}.map((r) => p.normaliseRepoUrl(r, h.hosts)) }; })()`, env);
    const hosts = allowedRepoHosts(raw);
    expect(worker.hosts).toEqual(hosts);
    expect(worker.out).toEqual(INPUTS.map((r) => normaliseRepo(r, hosts)));
    expect(hosts[0]).toBe('github.com');
    if (raw) {
      expect(hosts).toEqual(['github.com', 'gitlab.com', 'github.example.com']);
      expect(normaliseRepo('https://gitlab.com/acme/api.git', hosts)).toBe('https://gitlab.com/acme/api.git');
    } else {
      expect(normaliseRepo('https://gitlab.com/acme/api.git', hosts)).toBeNull();
    }
    expect(normaliseRepo('https://evil.example/acme/api', hosts)).toBeNull();
  });
});

// Ledger P-19 (audit AU-24): a run works only in a folder made for it. A job
// with no repository gets a fresh empty folder under the worker's jobs root,
// never the directory the worker was started from; a repository is cloned
// fresh per job, never shared by name with another job.
const WORKSPACE = join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-workspace.mjs');
function workspace<T>(body: string): T {
  const driver = `const w = await import(${JSON.stringify(WORKSPACE)}); const fs = await import('node:fs'); const path = await import('node:path'); const os = await import('node:os');
    const out = await (async () => { ${body} })(); process.stdout.write(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', driver], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as T;
}

describe('local-compute-worker.mjs — each run in its own folder', () => {
  it('never runs a job in the directory the worker was started from', () => {
    expect(source).not.toMatch(/cwd:\s*process\.cwd\(\)/);
    expect(source).toMatch(/function ensureRepo\(rawRepo, jobId\) \{[\s\S]*?prepareWorkspace\(\{ jobsRoot: JOBS_ROOT, jobId/);
  });

  it('clones into the job\'s own folder and removes that folder when the run ends', () => {
    expect(source).toContain("execFileSync('git', args, { cwd: jobDir, stdio: 'ignore', env });");
    expect(source).not.toContain("['pull', '--ff-only']");
    expect(source).toMatch(/finally \{\s*if \(workspaceDir\) removeWorkspace\(JOBS_ROOT, workspaceDir\)/);
  });

  it('gives a job with no repository a fresh empty folder, a new one each time, inside the jobs root', () => {
    const r = workspace<{ a: string; b: string; root: string; aEmpty: boolean; clone: null; cwd: string }>(`
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p19-'));
      const a = w.prepareWorkspace({ jobsRoot: path.join(root, 'jobs'), jobId: 'job-1' });
      const b = w.prepareWorkspace({ jobsRoot: path.join(root, 'jobs'), jobId: 'job-1' });
      const out = { a: a.jobDir, b: b.jobDir, root: path.join(root, 'jobs'), aEmpty: fs.readdirSync(a.cwd).length === 0, clone: a.clonePath, cwd: a.cwd };
      fs.rmSync(root, { recursive: true });
      return out;`);
    expect(r.a).not.toBe(r.b);
    expect(r.a.startsWith(r.root)).toBe(true);
    expect(r.cwd.startsWith(r.a)).toBe(true);
    expect(r.aEmpty).toBe(true);
    expect(r.clone).toBeNull();
  });

  it('a fork and its upstream, or two people\'s jobs on one repository, never share a checkout', () => {
    const r = workspace<{ fork: string; upstream: string; removed: boolean; refused: string }>(`
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p19-'));
      const jobsRoot = path.join(root, 'jobs');
      const clone = (_url, name, dir) => fs.mkdirSync(path.join(dir, name));
      const fork = w.prepareWorkspace({ jobsRoot, jobId: 'job-a', repoUrl: 'https://github.com/someone/api.git', clone });
      const upstream = w.prepareWorkspace({ jobsRoot, jobId: 'job-b', repoUrl: 'https://github.com/acme/api.git', clone });
      w.removeWorkspace(jobsRoot, fork.jobDir);
      let refused = '';
      try { w.removeWorkspace(jobsRoot, root); } catch (e) { refused = e.message; }
      const out = { fork: fork.clonePath, upstream: upstream.clonePath, removed: !fs.existsSync(fork.jobDir), refused };
      fs.rmSync(root, { recursive: true });
      return out;`);
    expect(r.fork).not.toBe(r.upstream);
    expect(r.fork.endsWith('api')).toBe(true);
    expect(r.removed).toBe(true);
    expect(r.refused).toMatch(/not a job folder/);
  });
});

// P-30: a cloned repository's own .claude/ (settings, hooks, skills) must never load. Every
// `claude -p` the worker starts, the work turn and the debrief that resumes it in the same
// checkout, carries `--setting-sources user`; the org's skills come in as a plugin installed
// beside the checkout (tools/local-compute-skills.mjs; behaviour tested in
// lib/__tests__/local-skills-install.test.ts with a hostile fixture repo).
describe('local-compute-worker.mjs — the repository\'s own Claude settings never load', () => {
  const runTask = source.slice(source.indexOf('function runTask('), source.indexOf('const inferenceLabel'));
  const debrief = source.slice(source.indexOf('async function runDebrief('), source.indexOf("spawn('claude', args, { cwd: workdir"));

  it('starts the work turn with the repo settings off and the library as a --plugin-dir', () => {
    // A trusted run only; every other run is restricted and gets neither (local-run-isolation.test.ts).
    expect(runSource).toContain('...(restricted ? [] : [...RUN_ISOLATION_ARGS, ...extraArgs]),');
    expect(runTask).toContain('buildRun({');
    expect(source).toContain('extraArgs: pluginArgs(r)');
  });

  it('starts the debrief with the repo settings off too', () => {
    expect(debrief).toContain('[...base, ...(restricted ? RESTRICTED_MODE_FLAGS : RUN_ISOLATION_ARGS)]');
  });

  it('installs the library beside the checkout, never into it', () => {
    expect(source).toContain('syncSkills({ jobDir, checkout: cwd,');
    expect(source).not.toContain('syncProjectSkills');
  });
});
