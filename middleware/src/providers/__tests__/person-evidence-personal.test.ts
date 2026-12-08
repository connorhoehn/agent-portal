// P-27: the evidence read behind /api/graph/help and /people/:id/evidence
// refuses performance reviews in SQL, so a corpus loaded before reviews moved
// to their own store cannot hand one to a reader.
jest.mock('../data-api.js', () => ({
  executeStatement: jest.fn(async () => ({ columnMetadata: [], records: [] })),
  beginTransaction: jest.fn(), commitTransaction: jest.fn(), rollbackTransaction: jest.fn(),
}));

import { executeStatement } from '../data-api.js';
import { realAurora } from '../aurora.js';
import { isPersonalDocument } from '../../lib/personal-documents.js';

const exec = executeStatement as unknown as jest.Mock;

it('the evidence SQL excludes perf_review by source and by doc_type', async () => {
  await realAurora.fetchPersonEvidence('p-004');
  const sql = exec.mock.calls[0]![0] as string;
  expect(sql).toMatch(/d\.source NOT IN \('perf_review'\)/);
  expect(sql).toMatch(/COALESCE\(d\.doc_type, ''\) NOT IN \('perf_review'\)/);
});

it('isPersonalDocument recognises a review by kind, title or restricted location', () => {
  const base = { title: 'ADR: Aurora', source: 'adr', sourceUri: 's3://b/synth/internal/adr/a.md' };
  expect(isPersonalDocument(base)).toBe(false);
  expect(isPersonalDocument({ ...base, source: 'perf_review' })).toBe(true);
  expect(isPersonalDocument({ ...base, title: 'Perf Review: Someone — Q1 2026' })).toBe(true);
  expect(isPersonalDocument({ ...base, sourceUri: 's3://b/restricted/perf_review/x.md' })).toBe(true);
});
