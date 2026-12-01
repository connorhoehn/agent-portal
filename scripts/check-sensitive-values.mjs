#!/usr/bin/env node
// Fails when a tracked file outside infra/ holds a value this public repository
// must not carry (ledger P-25):
//   account-id   a 12-digit number that is not one of the cloud vendor's
//                documentation placeholder account ids
//   home-path    a home-directory path (/Users/<name>, /home/<name>)
//   provider-user-id  the AI provider's account user field, unredacted
// infra/ is left out: its ids move with the deploy machine's config (ledger P-9).
//
// It prints file, line and kind only, never the value. True false positives go
// in scripts/sensitive-values-allowlist.txt, one `<path> <kind>` per line.
//
// Run: node scripts/check-sensitive-values.mjs [--root <dir>]
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The cloud vendor's documentation placeholder account ids. */
export const PLACEHOLDER_ACCOUNTS = new Set(['123456789012', '111122223333', '444455556666', '777788889999']);

/** Home directories of generic service users (containers, CI runners), not of a person. */
const GENERIC_HOMES = new Set(['node', 'runner', 'ubuntu', 'ec2-user', 'user', 'app', 'pwuser', 'root', 'linuxbrew', 'vscode', 'coder', 'jovyan', 'sbx_user1051', 'websocket', 'Shared']);

const ACCOUNT_ID = /(?<![0-9A-Za-z])[0-9]{12}(?![0-9A-Za-z])/g;
// The last group of a UUID is 12 hex characters and can be all digits.
const UUID_TAIL = /[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-$/;
// Mock session ids end in a 12-digit counter (sess-mock-<name>-<digits>).
const SESSION_ID_TAIL = /\bsess-[A-Za-z0-9-]*-$/;
// One digit repeated (000000000000) is an obvious filler, never an account.
const REPEATED_DIGIT = /^(\d)\1{11}$/;
const HOME_PATH = /(?<![A-Za-z0-9_])(?:\/Users|\/home)\/([A-Za-z0-9][A-Za-z0-9._-]*)/g;
const PROVIDER_USER_ID = /"user"\s*:\s*"user-(?!\[redacted\]")[^"]*"/;

/** Kinds of sensitive value on one line (no values returned). */
export function findingsInLine(line) {
  const kinds = new Set();
  for (const m of line.matchAll(ACCOUNT_ID)) {
    if (PLACEHOLDER_ACCOUNTS.has(m[0]) || REPEATED_DIGIT.test(m[0])) continue;
    const before = line.slice(Math.max(0, m.index - 80), m.index);
    if (UUID_TAIL.test(before) || SESSION_ID_TAIL.test(before)) continue;
    kinds.add('account-id');
  }
  for (const m of line.matchAll(HOME_PATH)) {
    const name = m[1];
    if (GENERIC_HOMES.has(name)) continue;
    // Placeholders such as /Users/<name>, /home/you or /Users/... are shapes, not paths.
    if (/^(you|me|name|username|USER|example|\.\.\.?)$/i.test(name)) continue;
    kinds.add('home-path');
  }
  if (PROVIDER_USER_ID.test(line)) kinds.add('provider-user-id');
  return [...kinds];
}

export function parseAllowlist(text) {
  const allowed = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [path, kind] = line.split(/\s+/);
    allowed.add(`${path} ${kind ?? '*'}`);
  }
  return allowed;
}

const isAllowed = (allowed, path, kind) => allowed.has(`${path} ${kind}`) || allowed.has(`${path} *`);

export function scan(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter((f) => f && !f.startsWith('infra/'));
  const allowFile = resolve(root, 'scripts/sensitive-values-allowlist.txt');
  const allowed = existsSync(allowFile) ? parseAllowlist(readFileSync(allowFile, 'utf8')) : new Set();
  const problems = [];
  for (const file of files) {
    let buf;
    try { buf = readFileSync(resolve(root, file)); } catch { continue; } // deleted in the working tree
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    const lines = buf.toString('utf8').split('\n');
    lines.forEach((line, i) => {
      for (const kind of findingsInLine(line)) {
        if (!isAllowed(allowed, file, kind)) problems.push({ file, line: i + 1, kind });
      }
    });
  }
  return { files: files.length, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--root');
  const root = i >= 0 ? resolve(process.argv[i + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { files, problems } = scan(root);
  for (const p of problems) console.log(`${p.file}:${p.line}: ${p.kind}`);
  if (problems.length) {
    console.error(`check-sensitive-values: ${problems.length} finding(s) in ${files} tracked files outside infra/. `
      + 'Replace account ids with 123456789012, drop home paths, redact the provider user id; '
      + 'a true false positive goes in scripts/sensitive-values-allowlist.txt as "<path> <kind>".');
    process.exit(1);
  }
  console.log(`check-sensitive-values: ok (${files} tracked files outside infra/)`);
}
