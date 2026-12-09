// S-13: a page of run reports as one person may read them.
//
// The rule (lib/run-text.ts) is applied BEFORE the page is cut: every report that matches the
// query's filters is read from the store, the ones this person may not read are dropped, and
// only then are the cursor, the page and `next` computed, over what is left. So a filter or a
// text search (`q`) that matches only a report kept from this person answers exactly as one
// that matches nothing, `next` included, and a page is never short because something was
// withheld. A rule that cannot be asked throws (RunTextUnavailableError): the route answers 503
// rather than a short page that looks complete.
import type { ListRunReportsQuery, RunReportStore } from './store.js';
import { pageReports } from './store.js';
import type { RunReport } from './types.js';
import type { Page } from '../runbooks/store.js';
import { readableReports, type RunTextReader } from '../run-text.js';

/** How many reports one store read asks for while gathering the matches. */
const SCAN_PAGE = 200;

export async function readablePage(store: RunReportStore, query: ListRunReportsQuery, reads: RunTextReader): Promise<Page<RunReport>> {
  const { cursor, limit, ...match } = query;
  const all: RunReport[] = [];
  let at: string | undefined;
  do {
    const page = await store.listReports({ ...match, limit: SCAN_PAGE, ...(at ? { cursor: at } : {}) });
    all.push(...page.items);
    at = page.next ?? undefined;
  } while (at);
  return pageReports(await readableReports(all, reads), { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
}
