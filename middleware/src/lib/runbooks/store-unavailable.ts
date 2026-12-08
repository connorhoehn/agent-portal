// Off the mock plane with no runbook table configured (ledger P-23): every read
// and write answers 503 instead of quietly serving the mock's fixtures, whose
// writes a restart would lose. The background callers (brief freeze, run-report
// record, search index) already treat a store failure as "none", so a run still
// runs; only the Runbooks and Run reports pages say the store is missing.
import { AppError } from '../async-handler.js';
import type { RunbookStore } from './store.js';
import type { RunReportStore } from '../run-reports/store.js';

export const RUNBOOK_STORE_UNAVAILABLE =
  'Runbooks and run reports have no store on this server yet, so they can\'t be read or saved. An administrator connects one by setting RUNBOOK_TABLE.';

function unavailable<T extends object>(): T {
  return new Proxy({ kind: 'unavailable' } as unknown as T, {
    get(target, prop) {
      if (prop === 'kind') return 'unavailable';
      if (typeof prop !== 'string' || prop === 'then') return undefined; // never a thenable
      return async () => { throw new AppError(503, RUNBOOK_STORE_UNAVAILABLE); };
    },
  });
}

export const unavailableRunbookStore = (): RunbookStore => unavailable<RunbookStore>();
export const unavailableRunReportStore = (): RunReportStore => unavailable<RunReportStore>();
