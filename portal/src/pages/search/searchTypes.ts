import type { RecordResultItem } from '@connorhoehn/ui-components';
export type SearchRecordType = 'person' | 'initiative' | 'work' | 'decision' | 'knowledge' | 'asset' | 'recording' | 'run' | 'proposal' | 'bot' | 'message';
export interface SearchRef { type: SearchRecordType; id: string }
export interface SearchRecord extends SearchRef {
  title: string;
  description?: string;
  href: string;
  status?: string;
  subtitle?: string;
  /** Authorized directory portrait; absence uses the shared avatar's initials. */
  avatarUrl?: string;
  sourceRefs?: SearchRef[];
  /** Why the record matched ("Title match", "Matched through initiative membership"…). */
  matchReason?: string;
  /** The query terms the record matched, for marking in the row. */
  highlights?: string[];
  updatedAt?: string;
}
/** The record graph draws every search type but bots and chat messages, which have no graph node kind. */
export type GraphRecordType = Exclude<SearchRecordType, 'bot' | 'message'>;
export type GraphSearchRecord = SearchRecord & { type: GraphRecordType };
export const isGraphRecord = (record: SearchRecord): record is GraphSearchRecord => record.type !== 'bot' && record.type !== 'message';
export const isGraphType = (type: string | null): type is GraphRecordType => !!type && type !== 'bot' && type !== 'message' && (SEARCH_TYPES as string[]).includes(type);
export interface SearchEdge { id: string; source: string; target: string; label: string }
export interface SearchResponse {
  query: string;
  results: SearchRecord[];
  counts: Record<SearchRecordType | 'all', number>;
  total: number;
  /** The server read a bounded window of some source, or a source failed: `total` and `counts` are floors. */
  totalIsLowerBound?: boolean;
  /** The `counts` keys that are floors (the types a partial source feeds, and `all`); absent from an older server. */
  lowerBoundCounts?: Array<SearchRecordType | 'all'>;
  partial?: string[];
  related?: SearchRecord[];
  edges?: SearchEdge[];
}
export type SearchTab = 'results' | 'answer' | 'connections';
export type SearchSort = 'relevance' | 'recent';
export const SEARCH_TYPES: SearchRecordType[] = ['person', 'initiative', 'work', 'decision', 'knowledge', 'recording', 'asset', 'run', 'proposal', 'bot', 'message'];
export const SEARCH_LABELS: Record<SearchRecordType | 'all', string> = {
  all: 'All results', person: 'People', initiative: 'Initiatives', work: 'Work', decision: 'Decisions', knowledge: 'Documents', asset: 'Agent library', recording: 'Recordings', run: 'Runs', proposal: 'Runbook proposals', bot: 'Bots', message: 'Messages',
};
/**
 * The rows the library's result lists take. Its `RecordResultType` has no `message` yet (S-5; reported as a library
 * gap): a message row draws the generic record mark, which the library already falls back to for a type it does not
 * know. Every other type passes through unchanged.
 */
export const asResultRecords = <T extends SearchRecord>(records: T[]): Array<T & RecordResultItem> => records as Array<T & RecordResultItem>;
export const recordKey = (record: SearchRef) => `${record.type}:${record.id}`;
export function parseRecordKeys(value: string | null): SearchRef[] {
  return (value ?? '').split(',').flatMap(key => {
    const colon = key.indexOf(':');
    const type = key.slice(0, colon) as SearchRecordType;
    const id = key.slice(colon + 1);
    return colon > 0 && SEARCH_TYPES.includes(type) && id ? [{ type, id }] : [];
  }).slice(0, 30);
}
