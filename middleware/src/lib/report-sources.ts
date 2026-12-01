// The sources a spend reader sees (ledger P-13, audit AU-7). Shared by the
// spend report, the budget summary and the footer's budget line, so the three
// agree. Imports nothing with side effects: routes read it directly.

import { ADMIN_ROLE } from './grant-rule.js';
import type { SpendSource } from '../providers/spend-ledger.js';

/**
 * Which sources a Work reader sees. The `interviews` source is an opening's
 * money in another tenant (lib/interviews/spend.ts): every Work total (the
 * spend report, the budget summary, the footer) leaves it out; only the
 * cross-tenant admin reads every source.
 */
export type ReportSources = 'work' | 'all';
export const NOT_WORK_SOURCES: readonly SpendSource[] = ['interviews'];
/** `AND source NOT IN (…)` for a Work read, nothing for the admin's. `alias` prefixes the column. */
export function sourcesSql(sources: ReportSources, alias = ''): string {
  return sources === 'all' ? '' : `AND ${alias ? `${alias}.` : ''}source NOT IN (${NOT_WORK_SOURCES.map((x) => `'${x}'`).join(', ')})`;
}
/** The reader's sources: the cross-tenant admin reads every one, everyone else Work's. */
export const sourcesForRole = (role: string | null | undefined): ReportSources => (role === ADMIN_ROLE ? 'all' : 'work');
export const inSources = (sources: ReportSources, source: string): boolean => sources === 'all' || !(NOT_WORK_SOURCES as readonly string[]).includes(source);
