// Personal documents — performance reviews — are not part of the shared corpus.
// The data generator (schema/synth/load.py, load_restricted) writes them under
// the bucket's restricted/ prefix, which no knowledge-base data source covers,
// and their person signal into `review_mentions`, which only the scoring job
// reads. A cluster loaded before that move still holds them in `documents`, so
// every reader of the corpus also refuses them by kind: the evidence SQL
// (providers/aurora.ts) and the help and evidence routes (routes/graph.ts).

/** `documents.source` / `documents.doc_type` values that are personal. */
export const PERSONAL_DOC_KINDS: readonly string[] = ['perf_review'];

interface DocLike {
  title: string;
  source: string;
  sourceUri?: string | null;
}

export function isPersonalDocument(doc: DocLike): boolean {
  if (PERSONAL_DOC_KINDS.includes(doc.source)) return true;
  if (/^perf(ormance)? review\b/i.test(doc.title.trim())) return true;
  const uri = doc.sourceUri ?? '';
  return /^s3:\/\/[^/]+\/restricted\//.test(uri);
}

/** SQL fragment that keeps personal kinds out of a `documents d` read. */
export const SHAREABLE_DOCUMENTS_SQL =
  `d.source NOT IN (${PERSONAL_DOC_KINDS.map((k) => `'${k}'`).join(', ')})` +
  ` AND COALESCE(d.doc_type, '') NOT IN (${PERSONAL_DOC_KINDS.map((k) => `'${k}'`).join(', ')})`;
