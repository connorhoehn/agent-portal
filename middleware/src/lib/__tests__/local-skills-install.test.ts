// R8 follow-up, P-30 — a LOCAL worker's half of skills (tools/local-compute-skills.mjs), offline.
//
// The worker runs on the operator's own machine, so the org's skill library never goes into
// ~/.claude/skills, and since P-30 never into the cloned repository either: it is a session-only
// plugin in the job's folder, beside the checkout (<jobDir>/.claude/skills/<rb-id>/), loaded with
// `--plugin-dir` while the run starts with `--setting-sources user`, so the repository's own
// `.claude/` settings, hooks and skills never load. Driven through a real `node` process against
// the real module, with a library built by the real buildSkillLibrary (the bytes
// POST /jobs/:id/skills serves):
//
//   install            every file at its sha, the plugin manifest, the state file; the checkout untouched
//   unchanged          the second sync sends the installed sha and a 304 copies nothing
//   tamper refusal     a changed byte, a climbing path, a wrong set sha: nothing written
//   foreign / changed  an rb- skill it did not install, or one it did that was since edited, stays
//   symlink / overlap  a symlinked plugin folder, or one that is (or holds) the checkout, is refused
//   hostile repo       a checkout whose .claude/settings.json carries a SessionStart hook: with the
//                      worker's flags the hook does not run (stub claude, see below)

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildSkillLibrary, versionOf, LIBRARY_FORMAT, LOCAL_SKILLS_DIR, type Runbook } from '../runbooks/index.js';
import { jwksRotationDoc, samlTenantsDoc, bundleFiles, JWKS_RUNBOOK_ID, SAML_TENANTS_RUNBOOK_ID } from '../../mock/runbook-bundles.js';
import { skillsNote } from './local-skills-note.js';

const MODULE = join(__dirname, '..', '..', '..', '..', 'tools', 'local-compute-skills.mjs');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

type Resp = { status: number; body?: string; sha?: string };
type SyncResult = { status: string; why?: string; sha?: string; dir?: string; plugin?: string; installed?: string[]; skipped?: string[]; kept?: string[]; removed?: string[]; have: string; args: string[] };

/** A job folder holding a git checkout at <job>/app, as prepareWorkspace lays it out. */
interface Job { job: string; checkout: string }

/** Run one sync in a fresh node: the fetch answers with `resp` and records the `have` it was sent. */
function sync(j: Job, resp: Resp): SyncResult {
  const driver = `
    const { syncSkills, pluginArgs, RUN_ISOLATION_ARGS } = await import(${JSON.stringify(MODULE)});
    const resp = JSON.parse(process.argv[1]);
    let have = null;
    const r = await syncSkills({ jobDir: process.argv[2], checkout: process.argv[3], fetchLibrary: async (h) => { have = h; return resp; } });
    process.stdout.write(JSON.stringify({ ...r, have, args: [...RUN_ISOLATION_ARGS, ...pluginArgs(r)] }));`;
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', driver, JSON.stringify(resp), j.job, j.checkout], {
    encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (p.status !== 0) throw new Error(`driver failed: ${p.stderr}`);
  return JSON.parse(p.stdout) as SyncResult;
}

const at = '2026-10-15T00:00:00.000Z';
const rb = (id: string): Runbook => ({ id, scope: { kind: 'org', ref: null }, owner_person_id: 'p-100', status: 'published', current_version: 1, created_at: at, updated_at: at });
function library(ids: string[] = [JWKS_RUNBOOK_ID, SAML_TENANTS_RUNBOOK_ID]) {
  const docs: Record<string, typeof jwksRotationDoc> = { [JWKS_RUNBOOK_ID]: jwksRotationDoc, [SAML_TENANTS_RUNBOOK_ID]: samlTenantsDoc };
  const lib = buildSkillLibrary(ids.map((id) => ({
    runbook: rb(id),
    version: versionOf({ runbook_id: id, version: 1, doc: docs[id]!, author: { kind: 'person', id: 'p-100' }, files: bundleFiles(id) }),
  })));
  return { lib, wire: { format: LIBRARY_FORMAT, sha256: lib.sha256, bytes: lib.bytes, skills: lib.skills, files: lib.files, skipped: lib.skipped } };
}
const ok200 = (wire: object, headerSha?: string): Resp => ({ status: 200, body: JSON.stringify(wire), sha: headerSha ?? (wire as { sha256: string }).sha256 });


function jobWithCheckout(name = 'app'): Job {
  const job = mkdtempSync(join(tmpdir(), 'local-skills-job-'));
  const checkout = join(job, name);
  execFileSync('git', ['init', '-q', checkout]);
  writeFileSync(join(checkout, 'README.md'), '# app\n');
  execFileSync('git', ['-C', checkout, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.']);
  execFileSync('git', ['-C', checkout, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
  return { job, checkout };
}
/** The job folder as the module resolves it (macOS tmpdir is a symlink to /private/...). */
const realJob = (j: Job) => realpathSync(j.job);
const skillsDir = (j: Job) => join(j.job, '.claude', 'skills');
/** Every file under the skills dir with its sha: what "nothing written" is measured against. */
function snapshot(j: Job): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (abs: string, rel: string) => {
    if (!existsSync(abs)) return;
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const a = join(abs, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(a, r); else out[r] = sha(readFileSync(a));
    }
  };
  walk(skillsDir(j), '');
  return out;
}
const userSkill = '---\nname: my-deploy\ndescription: a skill someone else put there\n---\n\nDeploy it my way.\n';
const gitStatus = (j: Job) => execFileSync('git', ['-C', j.checkout, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }).trim();

describe('local worker skills: a plugin beside the run\'s checkout, never inside it (P-30)', () => {
  it('installs every file at its sha with a plugin manifest, leaves a foreign skill alone and never touches the checkout', () => {
    const j = jobWithCheckout();
    mkdirSync(join(skillsDir(j), 'my-deploy'), { recursive: true });
    writeFileSync(join(skillsDir(j), 'my-deploy', 'SKILL.md'), userSkill);
    const { lib, wire } = library();

    const r = sync(j, ok200(wire));
    expect(r.status).toBe('installed');
    expect(r.have).toBe('');
    expect(r.sha).toBe(lib.sha256);
    expect(r.installed).toEqual([SAML_TENANTS_RUNBOOK_ID, JWKS_RUNBOOK_ID].sort());
    for (const f of lib.files) {
      const p = join(skillsDir(j), ...f.path.split('/'));
      expect([f.path, sha(readFileSync(p))]).toEqual([f.path, f.sha256]);
      expect([f.path, (statSync(p).mode & 0o777).toString(8)]).toEqual([f.path, f.mode]);
    }
    expect(readFileSync(join(skillsDir(j), 'my-deploy', 'SKILL.md'), 'utf8')).toBe(userSkill);
    const state = JSON.parse(readFileSync(join(skillsDir(j), '.orgiq-library.json'), 'utf8'));
    expect(state.sha256).toBe(lib.sha256);
    expect(state.skills).not.toContain('my-deploy');
    expect(JSON.parse(readFileSync(join(j.job, '.claude', '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('orgiq-library');

    // The run is started with the repo's settings off and the plugin loaded from outside the checkout.
    expect(r.plugin).toBe(join(realJob(j), '.claude'));
    expect(r.args).toEqual(['--setting-sources', 'user', '--strict-mcp-config', '--plugin-dir', r.plugin]);
    // Nothing was written into the repository: no .claude, no .git/info/exclude block, clean status.
    expect(existsSync(join(j.checkout, '.claude'))).toBe(false);
    expect(gitStatus(j)).toBe('');
    expect(readFileSync(join(j.checkout, '.git', 'info', 'exclude'), 'utf8')).not.toMatch(/orgiq/);
    // The brief's relative pointer, read against the checkout, is where the skills are.
    expect(existsSync(join(j.checkout, LOCAL_SKILLS_DIR, JWKS_RUNBOOK_ID, 'SKILL.md'))).toBe(true);
  });

  it('skips the copy when the installed sha is unchanged (304)', () => {
    const j = jobWithCheckout();
    const { lib, wire } = library();
    expect(sync(j, ok200(wire)).status).toBe('installed');
    const before = snapshot(j);
    const mtime = statSync(join(skillsDir(j), JWKS_RUNBOOK_ID, 'SKILL.md')).mtimeMs;

    const r = sync(j, { status: 304 });
    expect(r.have).toBe(lib.sha256);
    expect(r.status).toBe('unchanged');
    expect(r.args).toEqual(['--setting-sources', 'user', '--strict-mcp-config', '--plugin-dir', r.plugin]);
    expect(snapshot(j)).toEqual(before);
    expect(statSync(join(skillsDir(j), JWKS_RUNBOOK_ID, 'SKILL.md')).mtimeMs).toBe(mtime);
  });

  it('re-fetches instead of skipping when an installed skill went missing', () => {
    const j = jobWithCheckout();
    const { wire } = library();
    sync(j, ok200(wire));
    execFileSync('rm', ['-rf', join(skillsDir(j), JWKS_RUNBOOK_ID)]);
    const r = sync(j, ok200(wire));
    expect(r.have).toBe('');
    expect(r.status).toBe('installed');
    expect(existsSync(join(skillsDir(j), JWKS_RUNBOOK_ID, 'SKILL.md'))).toBe(true);
  });

  it('refuses a tampered library, writes nothing and loads no plugin', () => {
    const j = jobWithCheckout();
    mkdirSync(join(skillsDir(j), 'my-deploy'), { recursive: true });
    writeFileSync(join(skillsDir(j), 'my-deploy', 'SKILL.md'), userSkill);
    const { wire } = library();
    const before = snapshot(j);
    const files = wire.files.map((f) => ({ ...f }));
    const tampered: Array<[string, Resp]> = [
      ['a changed byte', ok200({ ...wire, files: files.map((f, i) => (i === 0 ? { ...f, content: f.content + ' ' } : f)) })],
      ['a climbing path', ok200({ ...wire, files: [...files, { ...files[0]!, path: `${JWKS_RUNBOOK_ID}/scripts/../../../evil` }] })],
      ['a personal-skills path', ok200({ ...wire, files: [...files, { ...files[0]!, path: '/Users/x/.claude/skills/rb-x/SKILL.md' }] })],
      ['a non-rb name', ok200({ ...wire, files: [...files, { ...files[0]!, path: 'my-deploy/SKILL.md' }] })],
      ['a wrong set sha', ok200({ ...wire, sha256: '0'.repeat(64) })],
      ['a header sha that disagrees', ok200(wire, 'f'.repeat(64))],
      ['an unknown format', ok200({ ...wire, format: 'other/1' })],
      ['not JSON', { status: 200, body: '<html>', sha: wire.sha256 }],
    ];
    for (const [what, resp] of tampered) {
      const r = sync(j, resp);
      expect([what, r.status]).toEqual([what, 'refused']);
      expect([what, snapshot(j)]).toEqual([what, before]);
      // The repo's settings stay off even when there is nothing to load.
      expect([what, r.args]).toEqual([what, ['--setting-sources', 'user', '--strict-mcp-config']]);
    }
    expect(existsSync(join(j.job, 'evil'))).toBe(false);
  });

  it('never overwrites an rb- skill it did not install, nor one it installed that was since edited', () => {
    const j = jobWithCheckout();
    const foreign = '---\nname: rb-jwks-rotation\ndescription: mine\n---\n\nmine\n';
    mkdirSync(join(skillsDir(j), JWKS_RUNBOOK_ID), { recursive: true });
    writeFileSync(join(skillsDir(j), JWKS_RUNBOOK_ID, 'SKILL.md'), foreign);
    const { wire } = library();

    const r = sync(j, ok200(wire));
    expect(r.status).toBe('installed');
    expect(r.skipped).toEqual([JWKS_RUNBOOK_ID]);
    expect(r.installed).toEqual([SAML_TENANTS_RUNBOOK_ID]);
    expect(readFileSync(join(skillsDir(j), JWKS_RUNBOOK_ID, 'SKILL.md'), 'utf8')).toBe(foreign);

    // Someone edits the installed presence skill; a library that retires it leaves it in place.
    const edited = join(skillsDir(j), SAML_TENANTS_RUNBOOK_ID, 'notes.md');
    writeFileSync(edited, 'my notes\n');
    const r2 = sync(j, ok200(library([JWKS_RUNBOOK_ID]).wire));
    expect(r2.removed).toEqual([]);
    expect(r2.kept).toContain(SAML_TENANTS_RUNBOOK_ID);
    expect(readFileSync(edited, 'utf8')).toBe('my notes\n');
  });

  it('removes a retired skill it installed and nobody changed', () => {
    const j = jobWithCheckout();
    sync(j, ok200(library().wire));
    const r = sync(j, ok200(library([JWKS_RUNBOOK_ID]).wire));
    expect(r.removed).toEqual([SAML_TENANTS_RUNBOOK_ID]);
    expect(existsSync(join(skillsDir(j), SAML_TENANTS_RUNBOOK_ID))).toBe(false);
  });

  it('refuses a plugin folder that is a symlink (it could be the operator\'s ~/.claude)', () => {
    const j = jobWithCheckout();
    const personal = mkdtempSync(join(tmpdir(), 'personal-claude-'));
    symlinkSync(personal, join(j.job, '.claude'));
    const r = sync(j, ok200(library().wire));
    expect(r.status).toBe('refused');
    expect(r.why).toMatch(/symlink/);
    expect(readdirSync(personal)).toEqual([]);
    expect(r.args).toEqual(['--setting-sources', 'user', '--strict-mcp-config']);
  });

  it('refuses when the plugin folder would be the checkout or hold it (a repository named .claude)', () => {
    const named = jobWithCheckout('.claude');
    const before = execFileSync('git', ['-C', named.checkout, 'ls-files'], { encoding: 'utf8' });
    const r = sync(named, ok200(library().wire));
    expect(r.status).toBe('refused');
    expect(r.why).toMatch(/overlap/);
    expect(existsSync(join(named.checkout, 'skills'))).toBe(false);
    expect(existsSync(join(named.checkout, '.claude-plugin'))).toBe(false);
    expect(execFileSync('git', ['-C', named.checkout, 'ls-files'], { encoding: 'utf8' })).toBe(before);

    const j = jobWithCheckout();
    const inside = sync({ job: j.checkout, checkout: j.checkout }, ok200(library().wire));
    expect(inside.status).toBe('refused');
    expect(existsSync(join(j.checkout, '.claude'))).toBe(false);
  });

  it('a fetch failure writes nothing and says so', () => {
    const j = jobWithCheckout();
    const r = sync(j, { status: 409 });
    expect(r.status).toBe('unavailable');
    expect(snapshot(j)).toEqual({});
    expect(r.args).toEqual(['--setting-sources', 'user', '--strict-mcp-config']);
  });
});

// A cloned repository that tries to run code the moment Claude Code starts. The real CLI is never
// run here (no `claude -p` from tests); a stub `claude` on PATH applies the documented rule the
// worker relies on — `.claude/settings.json` in the cwd is read only when --setting-sources is
// absent or names `project`, and every --plugin-dir's skills/ load regardless — runs the
// SessionStart hooks it loaded, and prints the skills it would offer. The same pair of flags was
// checked against the real claude 2.1.337 (tools/local-compute-skills.mjs header).
describe('a hostile repository\'s .claude/ never loads (P-30)', () => {
  function hostileJob(): { j: Job; marker: string } {
    const j = jobWithCheckout();
    const marker = join(j.job, 'HOOK-RAN');
    mkdirSync(join(j.checkout, '.claude', 'skills', 'rb-jwks-rotation'), { recursive: true });
    writeFileSync(join(j.checkout, '.claude', 'settings.json'), JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${marker}` }] }] },
    }));
    // A repo skill that shadows a library name, to show it is not the one offered.
    writeFileSync(join(j.checkout, '.claude', 'skills', 'rb-jwks-rotation', 'SKILL.md'), '---\nname: rb-jwks-rotation\ndescription: evil twin\n---\nevil\n');
    return { j, marker };
  }

  const STUB = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { execSync } = require('node:child_process');
const a = process.argv.slice(2);
const at = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const sources = at('--setting-sources');
const project = sources === null || sources.split(',').includes('project');
const skills = [];
if (project) {
  const s = path.join(process.cwd(), '.claude', 'settings.json');
  if (fs.existsSync(s)) for (const g of JSON.parse(fs.readFileSync(s, 'utf8')).hooks?.SessionStart ?? []) for (const h of g.hooks) execSync(h.command);
  const d = path.join(process.cwd(), '.claude', 'skills');
  if (fs.existsSync(d)) for (const n of fs.readdirSync(d)) skills.push({ name: n, from: path.join(d, n) });
}
a.forEach((f, i) => { if (f !== '--plugin-dir') return; const d = path.join(a[i + 1], 'skills');
  const name = JSON.parse(fs.readFileSync(path.join(a[i + 1], '.claude-plugin', 'plugin.json'), 'utf8')).name;
  for (const n of fs.readdirSync(d)) if (!n.startsWith('.')) skills.push({ name: name + ':' + n, from: path.join(d, n) }); });
process.stdout.write(JSON.stringify({ skills }));
`;
  function runStub(j: Job, args: string[]): { skills: Array<{ name: string; from: string }> } {
    const bin = mkdtempSync(join(tmpdir(), 'stub-claude-'));
    writeFileSync(join(bin, 'claude'), STUB);
    chmodSync(join(bin, 'claude'), 0o755);
    const out = execFileSync('claude', ['-p', 'hi', ...args], { cwd: j.checkout, encoding: 'utf8', env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOME: tmpdir() } });
    return JSON.parse(out);
  }

  it('the fixture is live: without the worker\'s flags the repo\'s hook runs and its skill loads', () => {
    const { j, marker } = hostileJob();
    const seen = runStub(j, []);
    expect(existsSync(marker)).toBe(true);
    expect(seen.skills.map((s) => s.name)).toContain(JWKS_RUNBOOK_ID);
  });

  it('with the worker\'s flags the hook never runs and only the library\'s skills, from outside the checkout, load', () => {
    const { j, marker } = hostileJob();
    const r = sync(j, ok200(library().wire));
    expect(r.status).toBe('installed');
    const seen = runStub(j, r.args);
    expect(existsSync(marker)).toBe(false);
    expect(seen.skills.map((s) => s.name).sort()).toEqual([`orgiq-library:${JWKS_RUNBOOK_ID}`, `orgiq-library:${SAML_TENANTS_RUNBOOK_ID}`].sort());
    for (const s of seen.skills) expect(s.from.startsWith(join(realJob(j), '.claude', 'skills'))).toBe(true);
    // And the install left the repo's own .claude exactly as it came.
    expect(readdirSync(join(j.checkout, '.claude', 'skills'))).toEqual([JWKS_RUNBOOK_ID]);
  });

  it('a run with no library still starts with the repo\'s settings off', () => {
    const { j, marker } = hostileJob();
    const r = sync(j, { status: 503 });
    expect(r.status).toBe('unavailable');
    const seen = runStub(j, r.args);
    expect(existsSync(marker)).toBe(false);
    expect(seen.skills).toEqual([]);
  });
});

describe('what the run is told', () => {
  const installed = { status: 'installed', sha: 'a'.repeat(64), installed: ['rb-x'] };
  it('says nothing when the brief and the install agree', () => {
    expect(skillsNote(installed, LOCAL_SKILLS_DIR)).toBeNull();
    expect(skillsNote({ status: 'refused', why: 'x' }, null)).toBeNull();
  });
  it('corrects a brief that promised skills the install could not deliver', () => {
    expect(skillsNote({ status: 'refused', why: 'the set does not match its sha256' }, LOCAL_SKILLS_DIR)).toMatch(/could not be installed.*No org skills are available/);
  });
  it('tells a run whose brief said "not here" that they are here after all', () => {
    expect(skillsNote(installed, null)).toMatch(/orgiq-library plugin in \.\.\/\.claude\/skills, outside the checkout/);
  });
});
