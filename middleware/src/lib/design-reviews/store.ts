// Where design reviews live (ledger P-23, EH-5), the runbook store's shape.
// One review is one document (its posts and sign-offs ride along), written
// whole with a revision check: a writer that read revision N may only replace
// revision N, so of two concurrent answers or sign-offs exactly one lands and
// the other is told to reload, never silently overwritten.
//
//   fixtures     the mock's `design-reviews` fixture (the default; reset restores it)
//   dynamo       one DynamoDB-wire table (store-dynamo.ts): DynamoDB Local, the
//                managed-nosql-store, or AWS
//   unavailable  off the mock with no table: every read and write answers 503
//                naming DESIGN_REVIEW_TABLE instead of serving the fixtures
//
// Selected once per process (store-init.ts at boot); tests inject with setDesignReviewStore.
import { AppError } from '../async-handler.js';
import { designReviewDocs, type DesignReviewDoc } from '../../mock/design-reviews.js';

export interface StoredDesignReview {
  doc: DesignReviewDoc;
  /** Bumped by every write; a put must name the revision it read. */
  rev: number;
}

export interface DesignReviewStore {
  readonly kind: 'fixtures' | 'dynamo' | 'unavailable';
  list(): Promise<StoredDesignReview[]>;
  get(id: string): Promise<StoredDesignReview | null>;
  /** Replace the review read at `prevRev` (0 = it must not exist yet). Another writer's change since → DesignReviewConflictError. */
  put(doc: DesignReviewDoc, prevRev: number): Promise<void>;
}

export class DesignReviewConflictError extends AppError {
  constructor() {
    super(409, 'Someone else changed this design review while you were saving. Reload it and try again.');
  }
}

/**
 * One design review is one DynamoDB item (store-dynamo.ts), and an item is at most 400 KB. A review whose posts
 * and sign-offs would pass this many bytes (as JSON, which runs a little over DynamoDB's own count) is refused
 * before the write, the same on every store, instead of failing with a raw ValidationException (audit D-8).
 * Splitting the thread into items is the fix; until then this is the limit.
 */
export const DESIGN_REVIEW_MAX_BYTES = 350_000;

export class DesignReviewTooLargeError extends AppError {
  constructor() {
    super(413, 'This design review\'s thread is as long as one review can hold, so this change was not saved. Start a follow-up review that links to this one.');
  }
}

/** Throws DesignReviewTooLargeError when `doc` would not fit in one stored item. */
export function assertDesignReviewFits(doc: DesignReviewDoc): void {
  if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > DESIGN_REVIEW_MAX_BYTES) throw new DesignReviewTooLargeError();
}

export const DESIGN_REVIEW_STORE_UNAVAILABLE =
  'Design reviews have no store on this server yet, so they can\'t be read or saved. An administrator connects one by setting DESIGN_REVIEW_TABLE.';

const clone = <T>(v: T): T => structuredClone(v);

/** The mock's fixture rows as a store. Writes replace the row in the live fixture array, so reset still restores the seed. */
export class FixtureDesignReviewStore implements DesignReviewStore {
  readonly kind = 'fixtures' as const;
  private readonly revs: Map<string, number>;
  constructor(private readonly rows: () => DesignReviewDoc[] = () => designReviewDocs.rows(), revs?: ReadonlyMap<string, number>) {
    this.revs = new Map(revs);
  }

  private rev(id: string): number { return this.revs.get(id) ?? 1; }

  async list(): Promise<StoredDesignReview[]> {
    return this.rows().map((doc) => ({ doc: clone(doc), rev: this.rev(doc.id) }));
  }

  async get(id: string): Promise<StoredDesignReview | null> {
    const doc = this.rows().find((d) => d.id === id);
    return doc ? { doc: clone(doc), rev: this.rev(id) } : null;
  }

  async put(doc: DesignReviewDoc, prevRev: number): Promise<void> {
    const rows = this.rows();
    const i = rows.findIndex((d) => d.id === doc.id);
    const current = i < 0 ? 0 : this.rev(doc.id);
    if (current !== prevRev) throw new DesignReviewConflictError();
    assertDesignReviewFits(doc);
    if (i < 0) rows.push(clone(doc)); else rows[i] = clone(doc);
    this.revs.set(doc.id, current + 1);
  }
}

export function unavailableDesignReviewStore(): DesignReviewStore {
  const fail = async (): Promise<never> => { throw new AppError(503, DESIGN_REVIEW_STORE_UNAVAILABLE); };
  return { kind: 'unavailable', list: fail, get: fail, put: fail };
}

let current: DesignReviewStore | null = null;

export function designReviewStore(): DesignReviewStore { return (current ??= new FixtureDesignReviewStore()); }
export function setDesignReviewStore(next: DesignReviewStore | null): void { current = next; }
