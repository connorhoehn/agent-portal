// Which cloud accounts the image scripts may push to. No real account id is
// tracked here (ledger P-25): the dry-run default is the vendor's documentation
// placeholder, a real run always asks `aws sts get-caller-identity`, and the
// deny-list and the expected lab account come from untracked configuration.
//
//   FORBIDDEN_AWS_ACCOUNTS=<id>[,<id>…]   accounts that must never receive this project
//   LAB_AWS_ACCOUNT_ID=<id>               the account a real run is expected to use (a warning otherwise)
//
// Without FORBIDDEN_AWS_ACCOUNTS, the untracked file `.forbidden-accounts.json`
// at the repository root ({"accounts": ["<id>"]}, the shape of
// infra/environments/forbidden-accounts.json) is read. With neither, the
// deny-list check is skipped and the scripts say so.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The cloud vendor's documentation placeholder account id. */
export const PLACEHOLDER_ACCOUNT = '123456789012';
export const FORBIDDEN_ACCOUNTS_ENV = 'FORBIDDEN_AWS_ACCOUNTS';
export const LAB_ACCOUNT_ENV = 'LAB_AWS_ACCOUNT_ID';
export const FORBIDDEN_ACCOUNTS_FILE = resolve(root, '.forbidden-accounts.json');

/** The configured deny-list: { accounts, source } where source is 'env', 'file' or null (none configured). */
export function forbiddenAccounts({ env = process.env, file = FORBIDDEN_ACCOUNTS_FILE } = {}) {
  const raw = env[FORBIDDEN_ACCOUNTS_ENV];
  if (raw && raw.trim()) {
    return { accounts: raw.split(',').map((s) => s.trim()).filter(Boolean), source: 'env' };
  }
  if (file && existsSync(file)) {
    const accounts = JSON.parse(readFileSync(file, 'utf8')).accounts;
    if (!Array.isArray(accounts)) throw new Error(`${file}: expected {"accounts": ["<id>", …]}`);
    return { accounts: accounts.map(String), source: 'file' };
  }
  return { accounts: [], source: null };
}

export const DENY_LIST_SKIPPED =
  `deny-list check skipped: no forbidden accounts configured (set ${FORBIDDEN_ACCOUNTS_ENV} or write .forbidden-accounts.json at the repository root)`;

/** Warns once when no deny-list is configured; returns the accounts to refuse. */
export function loadForbiddenAccounts(options) {
  const { accounts, source } = forbiddenAccounts(options);
  if (!source) console.warn(`⚠️  ${DENY_LIST_SKIPPED}`);
  return accounts;
}

/** The expected lab account from untracked configuration, or null. */
export function expectedLabAccount(env = process.env) {
  const v = env[LAB_ACCOUNT_ENV]?.trim();
  return v || null;
}

/** Warns when the caller's account is not the configured lab account (silent when none is configured). */
export function warnIfNotLab(account, env = process.env) {
  const lab = expectedLabAccount(env);
  if (lab && account !== lab) console.warn(`⚠️  Credentials are for ${account}, not the configured lab account (${LAB_ACCOUNT_ENV}).`);
}
