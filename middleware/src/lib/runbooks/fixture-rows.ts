// The mock's runbook table rows (runbooks, versions, proposals, applications,
// briefs and run reports) as one copy: what an empty durable table is seeded
// with (store-init.ts) and what the store contract compares against
// (test-support/runbook-store-contract.ts).
import { fixtureRunbookSources } from '../../mock/runbooks.js';
import { fixtureRunReportSources } from '../../mock/run-reports.js';
import type { RunbookTableRows } from './store-table.js';

export function fixtureTableRows(): RunbookTableRows {
  const s = fixtureRunbookSources;
  return structuredClone({
    runbooks: s.runbooks(), versions: s.versions(), proposals: s.proposals(), applications: s.applications(), briefs: s.briefs(),
    reports: fixtureRunReportSources.reports(),
  });
}
