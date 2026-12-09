// local-compute-policy — what a local-compute run may do and which repos it may clone.
//
// Pure functions, kept out of local-compute-worker.mjs (which starts its loop
// on import) so the middleware's contract tests can call them in a fresh node.
// The middleware's repo check (routes/local-compute.ts `normaliseRepo`) reads
// the same LOCAL_ALLOWED_REPO_HOSTS with the same rules.

import { resolve } from 'node:path';

// The repo's own test commands (docs/next-steps.md section 9 item 3, narrowed on 8 December).
// Every one of them runs the REPOSITORY'S code (package.json scripts, jest/vitest config,
// conftest.py) as the operator, so they are allowed only for a repository the operator has
// marked trusted on this machine (`--trust <repo>`, kept in the worker's own config file) and
// only when the run's working directory is the clone this worker made (toolsForRun below).
export const TEST_TOOLS = [
  'Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npx jest:*)', 'Bash(npx vitest:*)', 'Bash(pytest:*)',
  'Bash(yarn test:*)', 'Bash(pnpm test:*)', 'Bash(python -m pytest:*)', 'Bash(python3 -m pytest:*)',
];

// The shell commands a run on an UNTRUSTED repository may use: they read the checkout's git
// state or commit to it and run none of its code. git diff, log and show are exact commands
// (no `:*`), because each takes `--output=<path>`, which writes a file anywhere the operator
// can (audit W-2 (c)); an exact rule admits only the command as written. Claude Code matches
// a rule without `:*` exactly and a rule with `:*` as a prefix, and checks each part of a
// compound command (`a && b`) on its own. `git add` and `git commit` take arguments but no
// output path; writes under .git/ (a planted hook) stay denied by the worker's deny list.
export const SAFE_BASH_TOOLS = [
  'Bash(git status:*)',
  'Bash(git diff)', 'Bash(git diff --stat)', 'Bash(git diff --cached)', 'Bash(git diff --staged)',
  'Bash(git diff HEAD)', 'Bash(git diff --stat HEAD)',
  'Bash(git log --oneline -n 20)', 'Bash(git log -n 5)',
  'Bash(git show HEAD)', 'Bash(git show --stat HEAD)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(ls:*)',
];

// A code change in the checkout: read and search it, edit it, follow the org's skills, look at
// or commit its git state, and (trusted repositories only) run its tests. No general shell.
export const DEFAULT_ALLOWED_TOOLS = [
  'Read', 'Glob', 'Grep', 'Edit', 'Write', 'NotebookEdit', 'TodoWrite', 'Skill',
  ...SAFE_BASH_TOOLS,
  ...TEST_TOOLS,
];

/** LOCAL_ALLOWED_TOOLS (comma list) replaces the default list; unset = DEFAULT_ALLOWED_TOOLS. */
export function allowedToolsFrom(raw) {
  return raw ? raw.split(',').map((t) => t.trim()).filter(Boolean) : [...DEFAULT_ALLOWED_TOOLS];
}

const isShellRule = (t) => t === 'Bash' || t.startsWith('Bash(');
// A git rule whose form could carry --output (a prefix rule on diff/log/show), whatever list it came from.
const OUTPUT_PRONE = /^Bash\(git (?:diff|log|show|format-patch)\b.*:\*\)$/;

/**
 * The tool rules for one run. A shell rule that runs the repository's code (the test
 * commands, and any other Bash rule an operator added through LOCAL_ALLOWED_TOOLS) stays only
 * when the run has a cloned repository, its working directory IS that clone, and the operator
 * trusts that repository on this machine; otherwise only SAFE_BASH_TOOLS survive, so `npm test`
 * is refused (dontAsk) like any other shell. A prefix rule on git diff/log/show is dropped for
 * every run, trusted or not (`--output=<path>`).
 */
export function toolsForRun(allowed, { cwd, clonePath, trusted = false }) {
  const inClone = !!clonePath && !!cwd && resolve(cwd) === resolve(clonePath);
  const mayRunRepoCode = inClone && trusted === true;
  return allowed.filter((t) => {
    if (OUTPUT_PRONE.test(t)) return false;
    if (!isShellRule(t)) return true;
    return SAFE_BASH_TOOLS.includes(t) || mayRunRepoCode;
  });
}

/**
 * The key a repository is trusted under: `https://<host>/<owner>/<name>`, lower case, no
 * `.git`, whether it was named as an https URL, an ssh URL or a bare `owner/name` (GitHub).
 * null for anything normaliseRepoUrl would refuse. GitHub and GitLab paths are case-insensitive,
 * so `Org/Api` and `org/api` are one repository.
 */
export function canonicalRepoKey(raw, hosts = ['github.com']) {
  const url = normaliseRepoUrl(typeof raw === 'string' ? raw.trim() : raw, hosts);
  if (!url) return null;
  const m = /^(?:https:\/\/([^/]+)\/|git@([^:]+):)(.+?)(?:\.git)?$/.exec(url);
  if (!m) return null;
  return `https://${(m[1] ?? m[2]).toLowerCase()}/${m[3].toLowerCase()}`;
}

/** The operator's trusted list as canonical keys (bad entries dropped, duplicates removed). */
export function trustedRepoKeys(list, hosts = ['github.com']) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const key = canonicalRepoKey(raw, hosts);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** Whether the operator trusts this repository on this machine. */
export function isTrustedRepo(repoUrl, list, hosts = ['github.com']) {
  const key = canonicalRepoKey(repoUrl, hosts);
  return !!key && trustedRepoKeys(list, hosts).includes(key);
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * github.com plus LOCAL_ALLOWED_REPO_HOSTS (comma list of bare host names,
 * e.g. `github.example.com,gitlab.com`) for GitHub Enterprise or GitLab.
 * Entries that are not a plain host name (a scheme, a path, a port, a user)
 * are dropped and returned as `ignored`, never half-used.
 */
export function allowedRepoHosts(raw) {
  const hosts = ['github.com'];
  const ignored = [];
  for (const entry of String(raw ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)) {
    if (!HOST_RE.test(entry)) { ignored.push(entry); continue; }
    if (!hosts.includes(entry)) hosts.push(entry);
  }
  return { hosts, ignored };
}

const FULL_NAME_RE = /^[\w.-]+\/[\w.-]+$/;

/**
 * A clonable repo URL on an allowed host, or null: `https://<host>/owner/name[.git]`
 * or `git@<host>:owner/name[.git]`, the prefix deciding the host and nothing
 * else in the string doing so. A bare `owner/name` is GitHub's https URL.
 * owner/name is held to the GitHub token provider's pattern, and no segment
 * may be all dots or start with a dash (git would read it as an option).
 */
export function normaliseRepoUrl(raw, hosts = ['github.com']) {
  if (typeof raw !== 'string' || !raw) return null;
  const prefixes = hosts.flatMap((h) => [`https://${h}/`, `git@${h}:`]);
  const prefix = prefixes.find((p) => raw.startsWith(p)) ?? '';
  const full = raw.slice(prefix.length).replace(/\.git$/, '');
  if (!FULL_NAME_RE.test(full) || full.split('/').some((seg) => /^\.+$/.test(seg) || seg.startsWith('-'))) return null;
  return prefix ? raw : `https://github.com/${raw}`;
}

// ── The run's environment ─────────────────────────────────────────────────────
//
// `claude` and everything it starts (its Bash tool, so a trusted repository's test scripts)
// get THIS environment, not the worker's. The worker's own environment can hold cloud
// credentials (AWS_*, GOOGLE_*, AZURE_*), tokens (GITHUB_TOKEN, NPM_TOKEN, an API key), and
// ORGIQ_PRESENCE_CONFIG, the path of this worker's node token; none of them is a thing a
// repository's scripts need, so none is passed. What is passed, and why:
//   PATH                         find node, npm, python, git and claude itself
//   HOME, USER, LOGNAME, SHELL   claude finds its login and settings under HOME; npm, pip and
//                                git read their per-user config there; the Bash tool needs a shell
//   TMPDIR, TMP, TEMP            where the tools write scratch files
//   LANG, LC_*, TZ, TERM         text encoding, time zone and terminal type, so output parses
//   XDG_CONFIG_HOME, XDG_CACHE_HOME, XDG_DATA_HOME, CLAUDE_CONFIG_DIR
//                                where claude and the tools keep config and caches, when the
//                                operator moved them
//   NODE_EXTRA_CA_CERTS, SSL_CERT_FILE, SSL_CERT_DIR, REQUESTS_CA_BUNDLE
//                                a corporate CA, without which no HTTPS call (claude's own) works
//   HTTP(S)_PROXY, NO_PROXY      the same network route the operator's terminal uses
// Not passed: ANTHROPIC_API_KEY and other auth variables. In anthropic mode `claude` signs in
// with this machine's login (`claude` then /login), never a key in the environment, because a
// key there would reach the repository's scripts too; loopback mode passes its placeholder key
// through --settings. HOME is still the operator's, so the files under it (~/.aws, ~/.ssh, the
// node token file) are readable by a trusted repository's scripts: only real isolation closes
// that (docs/microvm-runner-design.md; ledger P-31).
export const RUN_ENV_NAMES = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'TZ', 'TERM',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'CLAUDE_CONFIG_DIR',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
]);

/** The environment a run's `claude` (and so its subprocesses) starts with: RUN_ENV_NAMES and LC_* only. */
export function runEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string') continue;
    if (RUN_ENV_NAMES.includes(k) || /^LC_[A-Z]+$/.test(k)) out[k] = v;
  }
  return out;
}

// Server-supplied names printed in this terminal (the pairing question): no control or
// direction-changing characters, and a bounded length, so a name cannot disguise which
// repository a number selects.
export function printable(name, max = 80) {
  const clean = String(name ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
