// local-compute-workspace — where one local-compute run works.
//
// Every job gets its own fresh folder under the worker's jobs root, made with
// mkdtemp so no two runs (and no two people's jobs) ever share one:
//
//   <jobsRoot>/job-<id>-XXXXXX/work      a job that names no repository: an empty folder,
//                                        never the directory the worker was started from
//   <jobsRoot>/job-<id>-XXXXXX/<name>    a job's repository, cloned fresh for this job
//
// A checkout is never reused, so a fork and its upstream (same base name) can
// never meet in one folder, and nothing one person's run left behind reaches
// another person's run. Slower than updating a shared clone; correct.
//
// Kept out of local-compute-worker.mjs (which starts its loop on import) so the
// middleware's contract tests can call it in a fresh node.

import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** The folder name a repository URL is cloned into; throws on a name git or a path would misread. */
export function checkoutName(repoUrl) {
  const name = basename(String(repoUrl), '.git');
  if (!name || /^\.+$/.test(name) || name.startsWith('-') || name.includes(sep)) {
    throw new Error(`repo name ${JSON.stringify(name)} is not usable`);
  }
  return name;
}

/**
 * A fresh workspace for one job. `clone(repoUrl, name, jobDir)` puts the repository at
 * `<jobDir>/<name>` (the worker passes git; tests pass a stub).
 * Returns { jobDir, cwd, clonePath }: clonePath is null for a job with no repository.
 */
export function prepareWorkspace({ jobsRoot, jobId, repoUrl = null, clone }) {
  mkdirSync(jobsRoot, { recursive: true });
  const safeId = String(jobId ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'run';
  const jobDir = mkdtempSync(join(jobsRoot, `job-${safeId}-`));
  if (!repoUrl) {
    const cwd = join(jobDir, 'work');
    mkdirSync(cwd);
    return { jobDir, cwd, clonePath: null };
  }
  const name = checkoutName(repoUrl);
  clone(repoUrl, name, jobDir);
  const clonePath = join(jobDir, name);
  if (!existsSync(clonePath)) throw new Error(`clone of ${name} did not produce a checkout`);
  return { jobDir, cwd: clonePath, clonePath };
}

/** Remove a workspace prepareWorkspace made; refuses any path that is not a job folder directly under the jobs root. */
export function removeWorkspace(jobsRoot, jobDir) {
  const root = resolve(jobsRoot);
  const dir = resolve(jobDir);
  if (dirname(dir) !== root || !basename(dir).startsWith('job-')) {
    throw new Error(`refusing to remove ${JSON.stringify(jobDir)}: not a job folder under the jobs root`);
  }
  rmSync(dir, { recursive: true, force: true });
}
