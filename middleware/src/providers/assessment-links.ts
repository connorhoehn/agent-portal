// AT-6 (audit AS-31): "Fetch links" collects something. The server fetches a
// submission's linked evidence page, never the browser: the address passes the
// public-web guard the crawlers use (http/https only, ports 80/443, no
// credentials, no private or link-local address), then a bounded fetch (size
// and time). Per link it keeps a title, a short text extract and the fetch
// time, or a plain-words failure. A refused target answers 400 with the
// reason. On the mock store the seeded submission's links are served from
// canned pages (mock/assessment-link-pages.ts), so no network is needed.
// The write passes the round lock like every other submission writer.

import { config } from '../config.js';
import { ValidationError } from '../lib/async-handler.js';
import { assertPublicWebTarget, publicWebFetch, publicWebUrl } from '../lib/public-web-fetch.js';
import { clock } from '../mock/core/index.js';
import * as M from '../mock/assessment.js';
import { CANNED_LINK_PAGES } from '../mock/assessment-link-pages.js';
import * as A from './assessment-aurora.js';
import { assertRoundsOpen } from './assessment.js';

const EXTRACT_CHARS = 600;
const MAX_PAGE_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·' };
const decode = (s: string): string =>
  s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** A page's title and its readable text, cut to a short extract. Plain text passes through. */
export function extractPage(body: string, contentType: string | null, url: string): { title: string; extract: string } {
  const isHtml = !contentType || /html|xml/i.test(contentType);
  if (!isHtml) return { title: url, extract: cut(body.replace(/\s+/g, ' ').trim()) };
  const rawTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(body)?.[1] ?? '';
  const title = decode(rawTitle.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() || url;
  const main = body
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(script|style|noscript|nav|header|footer|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|h[1-6]|li|tr|div|section|table)>/gi, '. ')
    .replace(/<(td|th)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const text = decode(main).replace(/\s+/g, ' ').replace(/\s+\./g, '.').replace(/\.(\s*\.)+/g, '.').replace(/([:.]) \./g, '$1').trim();
  // The title usually opens the body too; don't say it twice.
  const body2 = text.startsWith(title) ? text.slice(title.length).replace(/^[\s.]+/, '') : text;
  return { title, extract: cut(body2) };
}

function cut(text: string): string {
  if (text.length <= EXTRACT_CHARS) return text;
  const slice = text.slice(0, EXTRACT_CHARS - 1);
  const stop = slice.lastIndexOf('. ');
  return stop > EXTRACT_CHARS / 2 ? slice.slice(0, stop + 1) : `${slice.slice(0, slice.lastIndexOf(' '))}…`;
}

/** The guard speaks of crawling; say the same thing about a link. */
function plainRefusal(message: string): string {
  if (/Non-public/i.test(message)) return 'That address is on a private or internal network, so the server will not fetch it.';
  if (/public HTTP\(S\) URL/i.test(message) || /full http/i.test(message)) {
    return 'Only public http:// or https:// pages on the standard ports, with no password in the link, can be fetched.';
  }
  return message;
}

export type LinkFetchResult =
  | { ok: true; link: M.EnvelopeLink }
  | { ok: false; status: 400 | 404; reason: string; link?: M.EnvelopeLink };

async function readEnvelope(teamId: string, envelopeId: string): Promise<M.SubmissionEnvelope | null> {
  return config.mock.aurora ? M.findSubmission(teamId, envelopeId) ?? null : A.fetchSubmission(teamId, envelopeId);
}

async function saveEnvelope(env: M.SubmissionEnvelope): Promise<void> {
  if (!config.mock.aurora) await A.saveSubmissionEnvelope(env);
  // The mock envelope is the object itself, changed in place.
}

/** Fetch `url`'s page: canned on the mock, otherwise through the guard with a size and time limit. */
async function readPage(url: string): Promise<{ title: string; extract: string }> {
  const canned = config.mock.aurora ? CANNED_LINK_PAGES[url] : undefined;
  if (canned !== undefined) return extractPage(canned, 'text/html', url);
  await assertPublicWebTarget(url);
  let response: Response;
  try {
    response = await publicWebFetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'text/html, text/plain;q=0.9' } });
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    const name = (err as Error)?.name;
    throw new Error(name === 'TimeoutError' || name === 'AbortError'
      ? `The page did not answer within ${FETCH_TIMEOUT_MS / 1000} seconds.`
      : 'The page could not be reached.');
  }
  if (!response.ok) throw new Error(`The page answered ${response.status}${response.statusText ? ` (${response.statusText})` : ''}, so there was nothing to collect.`);
  const type = response.headers.get('content-type');
  if (type && !/text\/|html|xml|json/i.test(type)) throw new Error(`The link is a ${type.split(';')[0]} file, not a page; download it and add it to the team's documents instead.`);
  // Read at most MAX_PAGE_BYTES, then stop: a large page is never held in memory whole.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (reader) {
    while (size < MAX_PAGE_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, MAX_PAGE_BYTES));
  return extractPage(text, type, url);
}

/**
 * Fetch one link of a submission and keep what it collected on the link. A
 * refused address answers 400 with the reason, and the reason is kept on the
 * link too; a page that fails is kept as a failure (200, the link says why).
 */
export async function fetchSubmissionLink(teamId: string, envelopeId: string, urlRaw: unknown): Promise<LinkFetchResult> {
  await assertRoundsOpen([teamId]);
  const url = typeof urlRaw === 'string' ? urlRaw.trim() : '';
  if (!url) return { ok: false, status: 400, reason: 'Name the link to fetch (url).' };
  const env = await readEnvelope(teamId, envelopeId);
  if (!env) return { ok: false, status: 404, reason: 'submission not found' };
  const link = (env.links ?? []).find((l) => l.url === url);
  // The address is judged before anything else: a refused target is a 400 with the reason
  // whether or not it is on this submission.
  try { publicWebUrl(url); } catch (err) {
    const reason = plainRefusal((err as Error).message);
    if (link) { link.fetch_error = reason; await saveEnvelope(env); }
    return { ok: false, status: 400, reason, ...(link ? { link } : {}) };
  }
  if (!link) return { ok: false, status: 404, reason: 'That link is not on this submission.' };
  try {
    const page = await readPage(url);
    link.fetched = { title: page.title.slice(0, 200), extract: page.extract, fetched_at: clock.nowIso() };
    link.fetch_error = null;
    link.status = 'fetched';
    await saveEnvelope(env);
    return { ok: true, link };
  } catch (err) {
    link.fetch_error = (err as Error).message || 'The page could not be fetched.';
    await saveEnvelope(env);
    if (err instanceof ValidationError) {
      link.fetch_error = plainRefusal(link.fetch_error);
      await saveEnvelope(env);
      return { ok: false, status: 400, reason: link.fetch_error, link };
    }
    return { ok: true, link };
  }
}
