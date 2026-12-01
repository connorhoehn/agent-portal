// commit-msg hook (ledger P-25, audit HY-6): this repository is public, so a
// commit message must not carry a cloud account id, a home-directory path or
// an agent session link. Enable it once per clone:
//
//   git config core.hooksPath scripts/git-hooks
//
// It prints the line number and kind, never the value. Comment lines (#) that
// git strips are ignored.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { findingsInLine } = await import(pathToFileURL(resolve(here, '../check-sensitive-values.mjs')).href);

/** An agent session link: claude.ai/code/session_… (and the same on other hosts of that product). */
const SESSION_LINK = /\bclaude\.(?:ai|com)\/code\/session[_/][A-Za-z0-9]/i;

export function commitMessageProblems(message) {
  const problems = [];
  message.split('\n').forEach((line, i) => {
    if (line.startsWith('#')) return;
    const kinds = findingsInLine(line).filter((k) => k !== 'provider-user-id');
    if (SESSION_LINK.test(line)) kinds.push('agent-session-link');
    for (const kind of kinds) problems.push({ line: i + 1, kind });
  });
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('usage: commit-msg <message-file>'); process.exit(2); }
  const problems = commitMessageProblems(readFileSync(file, 'utf8'));
  if (problems.length) {
    for (const p of problems) console.error(`commit message line ${p.line}: ${p.kind}`);
    console.error('Rejected: this repository is public. Say what kind of value it was instead '
      + '(use 123456789012 if an example account id is needed), and drop home paths and session links.');
    process.exit(1);
  }
}
