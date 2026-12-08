// A write to the Access tenant answers only once its rows are in the store
// (ledger P-23). Mounted ahead of the Access routers in index.ts: on a durable
// store (lib/access/tables.ts) a POST/PUT/PATCH/DELETE reply waits for the
// commit of every write made since the request began, and a failed commit
// answers 503 instead of the route's success. On the mock it does nothing.
import type { NextFunction, Request, Response } from 'express';
import { accessWriteSeq, durableAccessTables, settleAccessWrites } from './tables.js';

export const ACCESS_STORE_WRITE_FAILED = 'That change could not be saved to the access store, so nothing changed. Try again in a moment.';

export function settleAccessReply(req: Request, res: Response, next: NextFunction): void {
  if (!durableAccessTables() || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') { next(); return; }
  const since = accessWriteSeq();
  const send = res.send.bind(res);
  let settled = false;
  res.send = ((body?: unknown) => {
    if (settled) return send(body);
    settled = true;
    settleAccessWrites(since).then(
      () => send(body),
      () => { res.status(503).type('application/json'); send(JSON.stringify({ error: ACCESS_STORE_WRITE_FAILED })); },
    );
    return res;
  }) as Response['send'];
  next();
}
