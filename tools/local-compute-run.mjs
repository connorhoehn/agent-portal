// local-compute-run — the exact `claude` command line and environment of one local run.
//
// Kept out of local-compute-worker.mjs (which starts its loop on import) so the isolation
// suite (middleware src/lib/__tests__/local-run-isolation.test.ts) can start a fixture runner
// with exactly what the worker would start `claude` with, against a repository built to
// misbehave, and look for what got out.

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

/**
 * The work turn's `claude` invocation: argv and env. `allowed` is the machine's list
 * (LOCAL_ALLOWED_TOOLS or the default); toolsForRun narrows it for this run's directory and
 * trust. `env` is the worker's own environment, which runEnv reduces to its allowlist.
 */
export function buildRun({
  prompt, sessionId, model = null, allowed, cwd, clonePath = null, trusted = false,
  settingsOverride = null, systemNote = null, extraArgs = [], env = process.env,
}) {
  const tools = toolsForRun(allowed, { cwd, clonePath, trusted });
  const args = [
    '-p', prompt,
    '--session-id', sessionId,
    '--output-format', 'stream-json',
    '--verbose',
    ...(model ? ['--model', model] : []),
    '--allowedTools', tools.join(','),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    '--permission-mode', 'dontAsk',
    ...(settingsOverride ? ['--settings', settingsOverride] : []),
    // R8: only when the skills install and the frozen brief disagree, plus the untrusted note.
    ...(systemNote ? ['--append-system-prompt', systemNote] : []),
    // P-30 and W-2: the cloned repository's own .claude/ (settings, hooks, skills) never loads
    // and no MCP server starts; the org's skills come in as a plugin from outside the checkout.
    ...RUN_ISOLATION_ARGS,
    ...extraArgs,
  ];
  return { args, tools, env: runEnv(env) };
}
