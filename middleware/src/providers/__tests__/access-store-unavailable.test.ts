/** H-4: the error a user sees when the access tenant has no store names no removed document. */
jest.mock('../../config.js', () => ({ config: { mock: { aurora: false } } }));

import { ACCESS_STORE_UNAVAILABLE, listCatalog } from '../access.js';
import { AppError } from '../../lib/async-handler.js';

describe('access store unavailable', () => {
  it('answers 503 with plain words a user can act on', () => {
    let err: unknown;
    try { listCatalog(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(503);
    expect((err as Error).message).toBe(ACCESS_STORE_UNAVAILABLE);
  });

  it('cites no document, schema file or planning lane', () => {
    expect(ACCESS_STORE_UNAVAILABLE).not.toMatch(/docs\/|\.md\b|\.sql\b|lane [A-Z]/);
    expect(ACCESS_STORE_UNAVAILABLE).toMatch(/administrator/);
  });
});
