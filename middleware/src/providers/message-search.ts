// Work's search over chat messages (ledger S-5, audit CM-11): the messages of
// the conversations the reader may already read, under Social's read authority.
//
// Messages are not copied into Work's projection. Each search asks Social's own
// index (lib/search-index/social.ts) as the reader, through the one Social
// permission path (lib/social-authority.ts: the actor's CURRENT grants, ViewSocial),
// and keeps only what Social's `visible` rule shows them: public channels, the
// private channels they are an active member of, and their own DMs. A reader with
// no Social grant has no messages to search, which is not a partial read.
import { AppError } from '../lib/async-handler.js';
import type { PrincipalRef } from '../lib/authz.js';
import type { Session } from '../lib/session.js';
import { currentSocialActionSession } from '../lib/social-authority.js';
import { searchTenant, tenantContext, type TenantSearchRow } from '../lib/search-index/tenant-query.js';
import { partitionFor } from '../lib/search-index/registry.js';
import { projectSocialRecord, socialSpec } from '../lib/search-index/social.js';
import type { SearchDoc } from '../lib/search-index/types.js';
import type { RecordingSearchRecord } from './recording-search.js';

/** Social's search answers at most this many rows; a full window makes the message count a floor. */
export const MESSAGE_WINDOW = 50;
export const MESSAGES_UNAVAILABLE = 'Messages unavailable';
export const MESSAGES_WINDOWED = `Messages: the first ${MESSAGE_WINDOW} matches were read`;

/** Whether the session holds any Social grant at all: without one there is nothing to search. */
export function messagesAreASource(principal: PrincipalRef): boolean {
  return ((principal as Partial<Session>).grants?.['social']?.length ?? 0) > 0;
}

/** Social's links, moved to the Communication section the reader is standing in. */
export function workHref(socialHref: string): string {
  const m = /^\/social\/(channels|dms)\/(.+)$/.exec(socialHref);
  return m ? `/iq/communication/${m[1]}/${m[2]}` : '/iq/communication';
}

/** The reader's current Social session, or null when their grants no longer allow reading Social (not a failure). */
async function readerSession(principal: PrincipalRef): Promise<Session | null> {
  try { return await currentSocialActionSession(principal as Session, 'ViewSocial'); } catch (err) {
    if (err instanceof AppError && (err.status === 401 || err.status === 403)) return null;
    throw err;
  }
}

function messageRecord(row: Pick<TenantSearchRow, 'id' | 'title' | 'href'> & { subtitle?: string; description?: string; updatedAt?: string }): RecordingSearchRecord {
  return {
    type: 'message', id: row.id, title: row.title, href: workHref(row.href),
    ...(row.subtitle ? { subtitle: row.subtitle } : {}),
    ...(row.description ? { description: row.description, searchText: row.description } : {}),
    ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
  };
}

/** The messages matching `q` that the reader may read in Social. An empty query lists none. */
export async function listMessageSearchRecords(principal: PrincipalRef, q: string): Promise<{ records: RecordingSearchRecord[]; partial: string[] }> {
  if (!q.trim() || !messagesAreASource(principal)) return { records: [], partial: [] };
  const session = await readerSession(principal);
  if (!session) return { records: [], partial: [] };
  const found = await searchTenant('social', session, { q, limit: MESSAGE_WINDOW, type: 'message' });
  const partial = found.total > found.results.length ? [MESSAGES_WINDOWED] : [];
  return { records: found.results.filter(r => r.type === 'message').map(messageRecord), partial };
}

/** One message by its Social id (`<channel>|<message id>`), only when the reader may read its conversation. */
export async function resolveMessageSearchRecord(principal: PrincipalRef, id: string): Promise<RecordingSearchRecord | null> {
  if (!messagesAreASource(principal)) return null;
  const session = await readerSession(principal);
  if (!session) return null;
  const doc: SearchDoc | null = await projectSocialRecord(partitionFor('social'), 'message', id);
  if (!doc || (socialSpec.visible && !socialSpec.visible(doc, await tenantContext('social', session, socialSpec)))) return null;
  const str = (k: string) => (typeof doc.record[k] === 'string' && doc.record[k] ? doc.record[k] as string : undefined);
  return messageRecord({ id: doc.id, title: doc.title, href: str('href') ?? '', subtitle: str('subtitle'), description: str('description'), updatedAt: doc.updatedAt ?? undefined });
}
