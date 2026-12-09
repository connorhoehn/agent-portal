// local-compute-run — the exact `claude` command line and environment of one local run.
//
// Kept out of local-compute-worker.mjs (which starts its loop on import) so the isolation
// suite (middleware src/lib/__tests__/local-run-isolation.test.ts) can start a fixture runner
// with exactly what the worker would start `claude` with, against a repository built to
// misbehave, and look for what got out.

import { resolve } from 'node:path';
import { toolsForRun, runEnv } from './local-compute-policy.mjs';
import { RUN_ISOLATION_ARGS } from './local-compute-skills.mjs';

// Never widened by LOCAL_ALLOWED_TOOLS, and deny wins over allow. A run that
// could write .git/ could plant .git/hooks/pre-commit (or point core.hooksPath
// somewhere) and then `git commit`, which runs the hook: a shell by another
// name. Both the checkout's own .git and any nested one are covered. Only
// Edit(path) rules are matched by Claude Code's file checks, and they cover
// every file-editing tool (Write and NotebookEdit included); the CLI warns
// about and ignores Write(path) / NotebookEdit(path) deny rules.
export const DISALLOWED_TOOLS = Object.freeze(['Edit(./.git/**)', 'Edit(**/.git/**)']);

// ── Restricted mode: every run that is not a trusted repository's ─────────────
//
// A run on a repository the operator has not trusted (and a run with no repository at all) is
// started in the CLI's own restricted mode, so it has no tool that runs a command or code:
//   --restricted              removes Bash, PowerShell and the other code-running tools and
//                             WebFetch, ignores user, project and local settings files, confines
//                             the file tools to the working directory (a symlink that resolves
//                             outside it is refused too), refuses bypassPermissions, and lets
//                             only a person approve writes to settings, git and tool config;
//   --tools                   the set of built-in tools that EXIST in the session (not a
//                             permission list): read, search, edit, write, nothing else;
//   --safe-mode               no CLAUDE.md, skills, plugins, hooks, MCP servers, commands or
//                             agents from anywhere: not the repository's, not the operator's,
//                             and not the org's library (its SKILL.md frontmatter can declare
//                             hooks, which run commands even in restricted mode; checked against
//                             claude 2.1.337), so an untrusted run goes without the org's skills;
//   --strict-mcp-config       no MCP server, whatever any config approves;
//   --disable-slash-commands  no skills or commands.
// The worker does the run's git for it afterwards (local-compute-git.mjs). `--settings` still
// applies in this mode, which is how loopback mode points the run at its server.
export const RESTRICTED_TOOLS = Object.freeze(['Read', 'Glob', 'Grep', 'Edit', 'Write']);
/** The mode flags; the debrief turn adds them to its own (narrower) --tools. */
export const RESTRICTED_MODE_FLAGS = Object.freeze(['--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands']);
export const RESTRICTED_ARGS = Object.freeze([...RESTRICTED_MODE_FLAGS, '--tools', RESTRICTED_TOOLS.join(',')]);
/** The flags the installed CLI must document before the worker starts a restricted run. */
export const RESTRICTED_FLAGS = Object.freeze(['--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--tools']);

/** Whether `claude --help` output documents every flag a restricted run needs. */
export function cliSupportsRestricted(helpText) {
  const text = String(helpText ?? '');
  return RESTRICTED_FLAGS.every((f) => new RegExp(`(^|\\s)${f.replace(/[-]/g, '\\-')}(\\s|,|$)`, 'm').test(text));
}

/** A run is restricted unless it has a clone, runs inside it, and the operator trusts that repository. */
export function isRestrictedRun({ cwd, clonePath = null, trusted = false }) {
  const inClone = !!clonePath && !!cwd && resolve(cwd) === resolve(clonePath);
  return !(inClone && trusted === true);
}

/**
 * The work turn's `claude` invocation: argv and env. `allowed` is the machine's list
 * (LOCAL_ALLOWED_TOOLS or the default) and applies to a TRUSTED repository's run only; every
 * other run is restricted (above) and gets RESTRICTED_TOOLS whatever the list says, and no
 * `extraArgs` (the org's skills plugin). `env` is the worker's own environment, which runEnv
 * reduces to its allowlist.
 */
export function buildRun({
  prompt, sessionId, model = null, allowed, cwd, clonePath = null, trusted = false,
  settingsOverride = null, systemNote = null, extraArgs = [], env = process.env,
}) {
  const restricted = isRestrictedRun({ cwd, clonePath, trusted });
  const tools = restricted ? [...RESTRICTED_TOOLS] : toolsForRun(allowed, { cwd, clonePath, trusted });
  const args = [
    '-p', prompt,
    '--session-id', sessionId,
    '--output-format', 'stream-json',
    '--verbose',
    ...(model ? ['--model', model] : []),
    ...(restricted ? RESTRICTED_ARGS : []),
    '--allowedTools', tools.join(','),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    '--permission-mode', 'dontAsk',
    ...(settingsOverride ? ['--settings', settingsOverride] : []),
    // R8: only when the skills install and the frozen brief disagree, plus the trust note.
    ...(systemNote ? ['--append-system-prompt', systemNote] : []),
    // A trusted run: the cloned repository's own .claude/ (settings, hooks, skills) never loads
    // and no MCP server starts; the org's skills come in as a plugin from outside the checkout.
    ...(restricted ? [] : [...RUN_ISOLATION_ARGS, ...extraArgs]),
  ];
  return { args, tools, restricted, env: runEnv(env) };
}
