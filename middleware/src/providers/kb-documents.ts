// The documents of one knowledge base: list them, finish a mock sync into them,
// delete one, and project them into the tenant's search (ledger W-9; audit
// WB-41, WB-42, WB-44).
//
// Offline, an upload lands in the landing-zone fixture (mock/landing-zone.ts)
// and "Sync now" pushes a STARTING job. Before this module that job never
// moved and nothing turned a landed file into a document, so an upload could
// not be listed or found. Now a mock job settles a few seconds after it
// starts — the first read that sees it does the settling — and every landed
// file under its knowledge base's prefix becomes a `documents` row, with the
// file's text kept for search. On the real path Bedrock runs the job and the
// ingestion pipeline writes `documents`; this module only reads that table
// (and deletes from it when a person deletes the file).
//
// Search: each document is a `knowledge` record with id `kbdoc-<id>`, readable
// by the Knowledge page's audience only (KB_DOCUMENT_ACL in
// lib/search-index/orgiq.ts). The real `documents` table has no text column,
// so online a document is found by its title; the text lives in Bedrock.

import type { SqlParameter } from '@aws-sdk/client-rds-data';
import { config } from '../config.js';
import { exec } from './aurora.js';
import { listKbs, type KbRegistryEntry } from './kb-registry.js';
import { clock } from '../mock/core/clock.js';
import { kbRegistry } from '../mock/kb-registry.js';
import { landingZoneObjects, MOCK_DOCUMENTS_BUCKET as LANDING_BUCKET } from '../mock/landing-zone.js';
import {
  kbDocumentExtraRows,
  kbDocumentRows,
  kbIngestionJobRows,
  SEEDED_DOCUMENTS_KB_SLUG,
} from '../mock/knowledge-base.js';
import { noteSearchWrite, noteSearchWriteSoon } from '../lib/search-index/writes.js';

/** How long a mock sync runs before it reports COMPLETE. */
export const MOCK_SYNC_SETTLE_MS = 3_000;
/** The search id of a knowledge-base document. */
export const kbDocSearchId = (docId: string): string => `kbdoc-${docId}`;
export const KB_DOC_SEARCH_PREFIX = 'kbdoc-';

export interface KbDocument {
  id: string;
  source: string | null;
  sourceUri: string | null;
  title: string | null;
  ingestedAt: string | null;
}

export interface KbDocumentSearchEntry extends KbDocument {
  kbId: string | null;
  kbSlug: string;
  kbName: string | null;
  /** The document's words (offline uploads only; empty otherwise). */
  text: string;
}

const mockDocs = (): boolean => config.mock.aurora;
const str = (v: unknown): string | null => (v == null ? null : String(v));
const s = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });

function slugOfMockDoc(docId: string): string {
  return kbDocumentExtraRows.rows().find((x) => x.docId === docId)?.kbSlug ?? SEEDED_DOCUMENTS_KB_SLUG;
}

/** A refused cloud call said as what happened and what to do — never the SDK's own sentence (W-9). */
export function plainCloudFailure(err: unknown, what: string): string {
  const e = err as { name?: string; message?: string } | undefined;
  const text = `${e?.name ?? ''} ${e?.message ?? ''}`;
  if (/UnrecognizedClient|ExpiredToken|InvalidClientTokenId|CredentialsProvider|security token|credential/i.test(text)) {
    return `Could not read ${what}: the cloud credentials the middleware runs with were refused or have expired. `
      + 'Sign in again with your cloud account (or refresh the role the middleware uses), then restart the middleware and retry.';
  }
  if (/AccessDenied|not authorized/i.test(text)) {
    return `Could not read ${what}: the middleware's cloud role is not allowed to. Ask whoever runs the deployment to grant it read access.`;
  }
  const first = (e?.message ?? '').split('\n')[0]?.trim();
  return `Could not read ${what}${first ? `: ${first.slice(0, 160)}` : '.'}`;
}

// ─── Mock sync ────────────────────────────────────────────────────────────────

/**
 * Settle every mock job that has run long enough: it ingests the files landed
 * under its knowledge base's prefix and reports COMPLETE. Called by every read
 * of the job list and by the start guard, so whichever comes first settles it.
 */
export function settleMockIngestionJobs(): void {
  const nowIso = clock.nowIso();
  const now = Date.parse(nowIso);
  for (const job of kbIngestionJobRows.rows()) {
    if (job.status !== 'STARTING' && job.status !== 'IN_PROGRESS') continue;
    if (now - Date.parse(job.startedAt) < MOCK_SYNC_SETTLE_MS) continue;
    const ingested = recordIngestedUploads(job.dataSourceId, nowIso);
    job.status = 'COMPLETE';
    job.finishedAt = nowIso;
    if (ingested.length) noteSearchWriteSoon(...ingested.map((id) => ({ type: 'knowledge', id: kbDocSearchId(id) })));
  }
}

/** Offline: turn each landed file under the data source's knowledge base into a document. Returns the new ids. */
function recordIngestedUploads(dataSourceId: string, at: string): string[] {
  const kb = kbRegistry.rows().find((k) => k.dataSourceId === dataSourceId);
  if (!kb) return [];
  const prefix = kb.s3Prefix.endsWith('/') ? kb.s3Prefix : `${kb.s3Prefix}/`;
  const docs = kbDocumentRows.rows();
  const out: string[] = [];
  for (const o of landingZoneObjects.rows()) {
    if (!o.key.startsWith(prefix) || o.key.endsWith('.keep') || o.key.endsWith('.metadata.json')) continue;
    const sourceUri = `s3://${LANDING_BUCKET}/${o.key}`;
    const existing = docs.find((d) => d.sourceUri === sourceUri);
    const text = o.text ?? '';
    if (existing) {
      // A file uploaded again under the same name: re-indexed, newer text.
      existing.ingestedAt = at;
      const extra = kbDocumentExtraRows.rows().find((x) => x.docId === existing.id);
      if (extra) extra.text = text;
      out.push(existing.id);
      continue;
    }
    const id = `upload-${o.key.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}`;
    docs.push({ id, source: 'upload', sourceUri, title: o.key.slice(o.key.lastIndexOf('/') + 1), ingestedAt: at });
    kbDocumentExtraRows.rows().push({ docId: id, kbSlug: kb.slug, key: o.key, text });
    out.push(id);
  }
  return out;
}

// ─── Reads ────────────────────────────────────────────────────────────────────

/** One knowledge base's documents, newest first, and the true count behind the page. */
export async function listKbDocuments(slug: string, limit: number): Promise<{ documents: KbDocument[]; total: number }> {
  if (mockDocs()) {
    settleMockIngestionJobs();
    const all = kbDocumentRows.rows()
      .filter((d) => slugOfMockDoc(d.id) === slug)
      .slice()
      .sort((a, b) => (b.ingestedAt ?? '').localeCompare(a.ingestedAt ?? ''));
    return { documents: all.slice(0, limit).map((d) => ({ ...d })), total: all.length };
  }
  const [rows, countRows] = await Promise.all([
    exec(
      `SELECT id::text, source, source_uri, title, ingested_at::text
         FROM documents
        WHERE kb_registry_slug = :slug
        ORDER BY ingested_at DESC NULLS LAST
        LIMIT :lim`,
      [s('slug', slug), { name: 'lim', value: { longValue: limit } }],
    ),
    exec(`SELECT count(*)::int AS n FROM documents WHERE kb_registry_slug = :slug`, [s('slug', slug)]),
  ]);
  const documents = rows.map((r) => ({
    id: String(r['id'] ?? ''), source: str(r['source']), sourceUri: str(r['source_uri']),
    title: str(r['title']), ingestedAt: str(r['ingested_at']),
  }));
  const total = countRows[0]?.['n'] != null ? Number(countRows[0]['n']) : documents.length;
  return { documents, total };
}

async function kbBySlug(): Promise<Map<string, KbRegistryEntry>> {
  return new Map((await listKbs().catch(() => [] as KbRegistryEntry[])).map((k) => [k.slug, k]));
}

function entry(d: KbDocument, slug: string, kbs: Map<string, KbRegistryEntry>, text: string): KbDocumentSearchEntry {
  const kb = kbs.get(slug);
  return { ...d, kbSlug: slug, kbId: kb?.id ?? null, kbName: kb?.name ?? null, text };
}

/** Every document, for a full search build (the newest 500 online). */
export async function listKbDocumentSearchEntries(): Promise<KbDocumentSearchEntry[]> {
  const kbs = await kbBySlug();
  if (mockDocs()) {
    settleMockIngestionJobs();
    return kbDocumentRows.rows().map((d) => {
      const extra = kbDocumentExtraRows.rows().find((x) => x.docId === d.id);
      return entry(d, extra?.kbSlug ?? SEEDED_DOCUMENTS_KB_SLUG, kbs, extra?.text ?? '');
    });
  }
  const rows = await exec(
    `SELECT id::text, source, source_uri, title, ingested_at::text, kb_registry_slug
       FROM documents ORDER BY ingested_at DESC NULLS LAST LIMIT 500`,
    [],
  );
  return rows.map((r) => entry({
    id: String(r['id'] ?? ''), source: str(r['source']), sourceUri: str(r['source_uri']),
    title: str(r['title']), ingestedAt: str(r['ingested_at']),
  }, String(r['kb_registry_slug'] ?? 'default'), kbs, ''));
}

/** One document by id, for an update after a write; null when it is gone. */
export async function getKbDocumentSearchEntry(docId: string): Promise<KbDocumentSearchEntry | null> {
  const kbs = await kbBySlug();
  if (mockDocs()) {
    const d = kbDocumentRows.rows().find((x) => x.id === docId);
    if (!d) return null;
    const extra = kbDocumentExtraRows.rows().find((x) => x.docId === docId);
    return entry(d, extra?.kbSlug ?? SEEDED_DOCUMENTS_KB_SLUG, kbs, extra?.text ?? '');
  }
  const rows = await exec(
    `SELECT id::text, source, source_uri, title, ingested_at::text, kb_registry_slug FROM documents WHERE id = :id`,
    [s('id', docId)],
  );
  const r = rows[0];
  if (!r) return null;
  return entry({
    id: String(r['id'] ?? ''), source: str(r['source']), sourceUri: str(r['source_uri']),
    title: str(r['title']), ingestedAt: str(r['ingested_at']),
  }, String(r['kb_registry_slug'] ?? 'default'), kbs, '');
}

// ─── Delete ───────────────────────────────────────────────────────────────────

/**
 * Forget the document a landed file became: its `documents` row (and, offline,
 * its text). The file itself is removed by `deleteFromLandingZone`; online,
 * the next sync removes its chunks from Bedrock. Search is updated after.
 */
export async function deleteKbDocumentForKey(kb: KbRegistryEntry, bucket: string, key: string): Promise<string[]> {
  const sourceUri = `s3://${bucket}/${key}`;
  let removed: string[];
  if (mockDocs()) {
    const rows = kbDocumentRows.rows();
    removed = rows.filter((d) => d.sourceUri === sourceUri).map((d) => d.id);
    for (const id of removed) {
      rows.splice(rows.findIndex((d) => d.id === id), 1);
      const extras = kbDocumentExtraRows.rows();
      const i = extras.findIndex((x) => x.docId === id);
      if (i >= 0) extras.splice(i, 1);
    }
  } else {
    const rows = await exec(
      `DELETE FROM documents WHERE source_uri = :uri AND kb_registry_slug = :slug RETURNING id::text`,
      [s('uri', sourceUri), s('slug', kb.slug)],
    );
    removed = rows.map((r) => String(r['id'] ?? ''));
  }
  await noteSearchWrite(...removed.map((id) => ({ type: 'knowledge', id: kbDocSearchId(id) })));
  return removed;
}

/** The documents bucket the landing zone writes to (offline: the fixture bucket). */
export function landingBucket(): string {
  return config.mock.aurora ? LANDING_BUCKET : config.foundation.documentsBucket;
}
