// local-compute-skills — the org's skill library, installed OUTSIDE the checkout for one local run.
//
// Every published runbook is a Claude Code skill in one org-wide, content-addressed library. A
// devbox syncs it into ~/.claude/skills (`lab skills`). A local-compute worker runs on the
// operator's OWN machine, where ~/.claude/skills is their personal skills folder, so it never
// writes there. It also never writes into the cloned checkout: the repository is someone else's
// code, and its own `.claude/` (settings, hooks, skills, MCP approvals) must not load at all.
//
// So the library becomes a session-only plugin in the job's folder, beside the checkout:
//
//   <jobDir>/<name>/                                 the clone; the run's cwd
//   <jobDir>/.claude/.claude-plugin/plugin.json      { name: "orgiq-library" }, written here
//   <jobDir>/.claude/skills/<rb-id>/SKILL.md         (+ scripts/, data/)
//   <jobDir>/.claude/skills/.orgiq-library.json      what this module installed: set sha, skill
//                                                    names, every file's sha
//
// and the run starts as (RUN_ISOLATION_ARGS + pluginArgs):
//
//   claude -p … --setting-sources user --strict-mcp-config --plugin-dir <jobDir>/.claude
//
// `--setting-sources user` drops the project and local sources, which is where a repository's
// `.claude/settings.json` hooks, `.claude/skills` and `.claude/settings.local.json` come from;
// `--plugin-dir` loads a plugin for this session only, whatever the setting sources (skills show
// up as `orgiq-library:<rb-id>`). Both flags are in `claude --help`, and the pair was checked
// against claude 2.1.337 with a repo whose SessionStart and UserPromptSubmit hooks touch a file:
// without the flags both hooks ran and the repo's skill loaded; with them neither ran, the
// repo's skill was absent, and `orgiq-library:rb-…` was listed. The repo's `.mcp.json` server
// (a command that touches a file) was started without the flags and not with them. That check
// does not settle `.mcp.json` for every operator: user settings (the one source that still loads)
// can approve a project's servers (`enableAllProjectMcpServers`), so `--strict-mcp-config` is
// passed too (audit W-2 (b)): only servers named by `--mcp-config` start, and the worker names
// none. The folder is called `.claude` so
// a `Read` of `…/.claude/skills/<rb-id>/SKILL.md` is still recognised as loading that skill
// (local-compute-report.mjs SKILL_FILE). It lives and dies with the job's folder, so two jobs
// running at once never share one.
//
// The rules, the same as the box's plus the ones a shared machine needs:
//   - every file's sha, every path, the per-file and library caps, and the set sha (body and
//     X-Skill-Library-Sha256 header) are verified before anything is written; a mismatch writes
//     nothing and leaves what is there;
//   - names keep the `rb-` prefix the library is namespaced by;
//   - the plugin folder must sit outside the checkout, and none of its levels may be a symlink;
//   - a skill directory this module did not install is never overwritten or removed, and
//     neither is one it installed whose files someone has since changed or added to.
//
// Pure Node, no dependencies; tested offline by middleware/src/lib/__tests__/local-skills-install.test.ts.

import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync, writeSync, constants as FS,
} from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';

export const LIBRARY_FORMAT = 'orgiq-skill-library/1';
export const PLUGIN_NAME = 'orgiq-library';
/** The plugin's folder name inside the job folder (see the header for why it is `.claude`). */
export const PLUGIN_DIR_NAME = '.claude';
/**
 * Every run, with or without the library: the repository's project and local settings never load,
 * and no MCP server starts (not the repository's `.mcp.json`, whatever the operator's user settings
 * approve). The operator's own user settings still do (their login, their model defaults).
 * These close what loads INTO the session; what a run may EXECUTE is the tool list
 * (local-compute-policy.mjs toolsForRun: the repository's scripts only for a trusted repository).
 */
export const RUN_ISOLATION_ARGS = Object.freeze(['--setting-sources', 'user', '--strict-mcp-config']);
export const STATE_FILE = '.orgiq-library.json';
const STAGE_PREFIX = '.orgiq-stage-';
const NAME = /^rb-[a-z0-9][a-z0-9-]{1,60}$/;
const SEG = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
export const FILE_MAX = 32 * 1024;
export const LIB_MAX = 8 * 1024 * 1024;
export const BODY_MAX = 4 * LIB_MAX;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * The library as served → its files grouped per skill, or why it is refused. The same checks,
 * in the same order, as `lab skills` (agents/devbox/lab).
 */
export function verifyLibrary(lib, headerSha = '') {
  if (!lib || typeof lib !== 'object' || lib.format !== LIBRARY_FORMAT) return { ok: false, why: 'unknown format' };
  if (!Array.isArray(lib.files)) return { ok: false, why: 'no file list' };
  let total = 0;
  const lines = [];
  const bySkill = new Map();
  for (const f of lib.files) {
    const p = typeof f?.path === 'string' ? f.path : '';
    const parts = p.split('/');
    const ok = parts.length >= 2 && NAME.test(parts[0])
      && ((parts.length === 2 && parts[1] === 'SKILL.md')
        || (parts.length >= 3 && (parts[1] === 'scripts' || parts[1] === 'data') && parts.slice(2).every((s) => SEG.test(s))));
    if (!ok) return { ok: false, why: `unsafe path ${JSON.stringify(p)}` };
    if (f.mode !== '644' && f.mode !== '755') return { ok: false, why: `bad mode on ${p}` };
    if (typeof f.content !== 'string') return { ok: false, why: `${p} has no content` };
    const data = Buffer.from(f.content, 'utf8');
    if (data.length > FILE_MAX) return { ok: false, why: `${p} is over ${FILE_MAX} bytes` };
    if (sha256(data) !== f.sha256) return { ok: false, why: `${p} does not match its sha256` };
    total += data.length;
    lines.push(`${p} ${f.mode} ${f.sha256}`);
    if (!bySkill.has(parts[0])) bySkill.set(parts[0], []);
    bySkill.get(parts[0]).push({ rel: parts.slice(1), data, mode: f.mode, sha: f.sha256 });
  }
  if (total > LIB_MAX) return { ok: false, why: 'library over its size cap' };
  // Python's sorted() on str and JS's default sort agree for these ASCII lines.
  const got = sha256(Buffer.from([LIBRARY_FORMAT, ...lines.sort()].join('\n') + '\n', 'utf8'));
  if (got !== lib.sha256 || (headerSha && got !== headerSha)) return { ok: false, why: 'the set does not match its sha256' };
  return { ok: true, sha: got, bySkill };
}

/**
 * `<jobDir>/.claude` (the plugin) and its `skills/`, created if missing. Refused when the job
 * folder is the checkout or inside it, or when any level is a symlink or not a directory.
 */
export function skillsPluginDir(jobDir, checkout = null) {
  const root = realpathSync(jobDir);
  const plugin = join(root, PLUGIN_DIR_NAME);
  if (checkout) {
    // Neither may hold the other: a repository named `.claude` would otherwise BE the plugin.
    const co = realpathSync(checkout);
    if (within(co, plugin) || within(plugin, co)) {
      return { ok: false, why: 'the plugin folder and the checkout overlap; skills are installed only outside the repository' };
    }
  }
  const dir = join(plugin, 'skills');
  for (const at of [plugin, join(plugin, '.claude-plugin'), dir]) {
    const refused = ensureDir(root, at);
    if (refused) return refused;
  }
  const manifest = join(plugin, '.claude-plugin', 'plugin.json');
  if (isLink(manifest)) return { ok: false, why: 'the plugin manifest is a symlink' };
  writeFileSync(manifest, JSON.stringify({ name: PLUGIN_NAME, description: "The org's skill library, for this run only" }, null, 1) + '\n', { mode: 0o644 });
  return { ok: true, root, plugin, dir };
}

/** Is `p` the folder `dir` or anywhere under it? */
function within(dir, p) {
  const rel = relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** null when `at` is (now) a real directory, else the refusal. */
function ensureDir(root, at) {
  if (existsSync(at) || isLink(at)) {
    const st = lstatSync(at);
    if (st.isSymbolicLink()) return { ok: false, why: `${relative(root, at)} is a symlink; skills are installed only into a real directory` };
    if (!st.isDirectory()) return { ok: false, why: `${relative(root, at)} is not a directory` };
    return null;
  }
  mkdirSync(at, { mode: 0o755 });
  return null;
}

function isLink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Every regular file under `dir`, as "<name>/<rel>" → sha; null when it holds a link or anything else odd. */
function filesUnder(skillsDir, name) {
  const out = {};
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const a = join(abs, e.name);
      const r = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) return false;
      if (e.isDirectory()) { if (!walk(a, r)) return false; continue; }
      if (!e.isFile()) return false;
      out[r] = sha256(readFileSync(a));
    }
    return true;
  };
  return walk(join(skillsDir, name), name) ? out : null;
}

/** What a previous install left: { sha, skills, files } — or null when absent, unreadable or not to be trusted. */
export function readState(skillsDir) {
  const p = join(skillsDir, STATE_FILE);
  if (!existsSync(p) || isLink(p)) return null;
  try {
    const s = JSON.parse(readFileSync(p, 'utf8'));
    if (typeof s.sha256 !== 'string' || !Array.isArray(s.skills) || typeof s.files !== 'object' || !s.files) return null;
    return { sha: s.sha256, skills: s.skills.filter((n) => typeof n === 'string' && NAME.test(n)), files: s.files };
  } catch { return null; }
}

/** Is `name` still exactly what this module installed (no file added, changed or turned into a link)? */
function untouched(skillsDir, name, state) {
  const p = join(skillsDir, name);
  if (isLink(p) || !lstatSync(p).isDirectory()) return false;
  const now = filesUnder(skillsDir, name);
  if (!now) return false;
  return Object.entries(now).every(([rel, sha]) => state.files[rel] === sha);
}

function writeExclusive(dest, data, mode) {
  mkdirSync(dirname(dest), { recursive: true });
  const fd = openSync(dest, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW ?? 0), parseInt(mode, 8));
  try { writeSync(fd, data); } finally { closeSync(fd); }
}

/**
 * Install a verified library into `skillsDir`. Never overwrites or removes a directory it did
 * not install, or one it installed that has since been changed.
 */
export function installLibrary(skillsDir, verified, prev) {
  const prevNames = new Set(prev?.skills ?? []);
  const ours = (name) => prev && prevNames.has(name) && untouched(skillsDir, name, prev);
  const target = (name) => join(skillsDir, name);
  const exists = (p) => existsSync(p) || isLink(p);

  const installed = [];
  const skipped = [];   // a skill of that name is there and is not ours
  const kept = [];      // ours, but someone changed it since: left alone
  const removed = [];
  const files = {};

  const stage = mkdtempSync(join(skillsDir, STAGE_PREFIX));
  try {
    for (const name of [...verified.bySkill.keys()].sort()) {
      const t = target(name);
      if (exists(t) && !ours(name)) {
        (prevNames.has(name) ? kept : skipped).push(name);
        continue;
      }
      const root = join(stage, name);
      for (const f of verified.bySkill.get(name)) {
        writeExclusive(join(root, ...f.rel), f.data, f.mode);
        files[`${name}/${f.rel.join('/')}`] = f.sha;
      }
      if (exists(t)) rmSync(t, { recursive: true, force: true });
      renameSync(root, t);
      installed.push(name);
    }
    for (const name of [...prevNames].sort()) {
      if (verified.bySkill.has(name)) continue;
      const t = target(name);
      if (!exists(t)) continue;
      if (ours(name)) { rmSync(t, { recursive: true, force: true }); removed.push(name); } else kept.push(name);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  const statePath = join(skillsDir, STATE_FILE);
  writeFileSync(`${statePath}.tmp`, JSON.stringify({ sha256: verified.sha, skills: installed, files }, null, 1));
  renameSync(`${statePath}.tmp`, statePath);
  return { installed, skipped, kept, removed };
}

/**
 * One run's sync into `<jobDir>/.claude` (never into `checkout`, the clone the run works in).
 * `fetchLibrary(have)` asks the BFF for the library (have = the sha already installed, '' for
 * none) and returns { status, body, sha } — body the raw JSON text, sha the
 * X-Skill-Library-Sha256 header. Never throws; the result says what happened:
 *
 *   installed | unchanged       the skills are in `dir`; `plugin` is what --plugin-dir names
 *   refused | unavailable       nothing was written; what was there stays (`why`)
 */
export async function syncSkills({ jobDir, checkout = null, fetchLibrary }) {
  let prep;
  try { prep = skillsPluginDir(jobDir, checkout); } catch (err) { return { status: 'refused', why: err.message, dir: null, plugin: null }; }
  if (!prep.ok) return { status: 'refused', why: prep.why, dir: null, plugin: null };
  const { dir, plugin } = prep;
  const prev = readState(dir);
  // Skip only when every skill the last install put there is still there, as installed.
  const intact = prev && prev.skills.every((n) => existsSync(join(dir, n)) && untouched(dir, n, prev));
  const have = intact ? prev.sha : '';
  let r;
  try { r = await fetchLibrary(have); } catch (err) { return { status: 'unavailable', why: err.message, dir, plugin }; }
  if (r.status === 304 && have) {
    return { status: 'unchanged', sha: have, dir, plugin, installed: prev.skills, skipped: [], kept: [], removed: [] };
  }
  if (r.status !== 200) return { status: 'unavailable', why: `HTTP ${r.status}`, dir, plugin };
  if (typeof r.body !== 'string' || Buffer.byteLength(r.body) > BODY_MAX) return { status: 'refused', why: 'response too large', dir, plugin };
  let lib;
  try { lib = JSON.parse(r.body); } catch { return { status: 'refused', why: 'response is not JSON', dir, plugin }; }
  const v = verifyLibrary(lib, r.sha ?? '');
  if (!v.ok) return { status: 'refused', why: v.why, dir, plugin };
  try {
    const out = installLibrary(dir, v, prev);
    return { status: 'installed', sha: v.sha, dir, plugin, ...out };
  } catch (err) {
    return { status: 'refused', why: `install failed: ${err.message}`, dir, plugin };
  }
}

/** The flags that load the installed library: `--plugin-dir <plugin>`, or none when nothing is installed. */
export function pluginArgs(r) {
  const ok = r && (r.status === 'installed' || r.status === 'unchanged') && r.plugin && r.installed?.length > 0;
  return ok ? ['--plugin-dir', r.plugin] : [];
}

/** One line for the worker's log. */
export function describeSync(r) {
  if (r.status === 'refused') return `skills: REFUSED the org's library (${r.why}); nothing written`;
  if (r.status === 'unavailable') return `skills: could not fetch the org's library (${r.why}); nothing written`;
  const head = r.status === 'unchanged'
    ? `skills: library ${r.sha.slice(0, 12)} unchanged, ${r.installed.length} skill(s) in ${r.dir}`
    : `skills: installed the org's library ${r.sha.slice(0, 12)}: ${r.installed.length} skill(s) in ${r.dir}`;
  const tail = [
    r.removed?.length ? `${r.removed.length} retired removed` : '',
    r.skipped?.length ? `skipped ${r.skipped.join(', ')} (a skill of that name is already there and is not the library's)` : '',
    r.kept?.length ? `left ${r.kept.join(', ')} alone (changed since it was installed)` : '',
  ].filter(Boolean);
  return tail.length ? `${head}; ${tail.join('; ')}` : head;
}

/**
 * What the run is told when the install and the frozen brief disagree, or null when they agree.
 * `briefDir` is the brief's skill_library.dir (null: the brief said "not installed here").
 */
export function skillsNote(r, briefDir) {
  const ok = r && (r.status === 'installed' || r.status === 'unchanged');
  if (briefDir && !ok) {
    return `Correction from the worker: the session brief says the org's skills are installed in ${briefDir}, but they could not be installed for this run (${r?.why ?? 'no checkout to install into'}). No org skills are available; do not look for them.`;
  }
  if (!briefDir && ok && r.installed.length > 0) {
    return `Note from the worker: the org's skills (library ${r.sha.slice(0, 12)}, ${r.installed.length} skill${r.installed.length === 1 ? '' : 's'}) are installed for this run as the ${PLUGIN_NAME} plugin in ../${PLUGIN_DIR_NAME}/skills, outside the checkout; Claude Code loads one (as ${PLUGIN_NAME}:<name>) when its description fits the task.`;
  }
  return null;
}
