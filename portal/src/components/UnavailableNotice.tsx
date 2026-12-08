// One way to say "this did not load".
//
// 41 of the 66 portal files that fetch never read the error from their
// request, so a failed load renders as zeros and empty lists — which reads
// exactly like a healthy, idle system. Fixing that file by file produced four
// slightly different wordings in an afternoon, so this is the shared shape:
// what failed, why it probably failed, and the way to retry.
//
// The `source` prop matters more than it looks. "Could not load" tells someone
// nothing they can act on; "Cost history lives in Aurora" tells them to go
// look at the database rather than at the cost page.
//
// TWO WAYS TO BE BLIND, ONE TREATMENT. There is a second failure that looks
// identical from the reader's seat: the request SUCCEEDS and the server hands
// back a well-formed empty answer it does not itself believe, marked
// `degraded: true` with the first line of the query error. `useFetch` unwraps
// that into `degraded` (see lib/degraded.ts) and it renders here, in the same
// block, because to a person "we could not fetch it" and "we fetched a number
// we could not compute" are one fact: this page is not a reading of the world.
// What must NOT share a treatment is the honest empty — a page with no notice
// and its ordinary empty state is saying "there is genuinely nothing here",
// and that distinction is the entire point of the marker.

import { Card, Button, ErrorState, Inline, PageSection, T } from '@connorhoehn/ui-components/shared';

export { isNotFoundError } from './notFound';

interface Props {
  /**
   * The error text. Either `useFetch`'s transport `error` or its `degraded`
   * line. Specific diagnostics are retained; a generic HTTP 500 gets a plain
   * retry message.
   */
  error: string;
  /** What could not be loaded, as a noun phrase: "the cost history". */
  what: string;
  /**
   * Where the data comes from, so the reader knows where to look — a CLAUSE,
   * because it is joined as "<source>, so this is unknown rather than
   * empty.": "Cost history lives in Aurora", not "Cost history".
   */
  source?: string;
  onRetry?: () => void;
  className?: string;
  'data-testid'?: string;
}

export function UnavailableNotice({
  error, what, source, onRetry, className, 'data-testid': testId,
}: Props) {
  const message = /internal server error/i.test(error) ? 'The service could not complete this request. Try again' : error;
  return (
    <Card
      padding="md"
      className={`border-danger/40 ${className ?? ''}`}
      data-testid={testId ?? 'unavailable-notice'}
      role="alert"
    >
      <T as="div" size="sm" weight="semibold" tone="danger">Could not load {what}</T>
      <T as="div" size="xs" tone="secondary" className="mt-1 leading-snug">
        {/* Server error lines sometimes end in a period of their own
            ("…request is invalid."), and appending ours produced "invalid.. Score
            history lives in Aurora". Trim one before joining.

            An ELLIPSIS is different and must survive: lib/upstream.ts's
            `reasonLine` ends a truncated database error with "…" to say there
            was more, and stripping that would turn a cut-off sentence back
            into one that looks complete. So trim a period, keep the ellipsis,
            and drop our own separator period when one is already there —
            otherwise the banner reads "alarms: could not…. Alarms and
            incidents are computed from…". */}
        {message.replace(/\.\s*$/, '')}
        {source
          ? `${/…\s*$/.test(message) ? ' ' : '. '}${source}, so this is unknown rather than empty.`
          : /…\s*$/.test(message) ? '' : '.'}
      </T>
      {onRetry && (
        <Inline gap="sm" className="mt-3">
          <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
        </Inline>
      )}
    </Card>
  );
}

/**
 * The not-found answer for a record addressed by id: what was not found and
 * the way back to its list — the shape initiative detail settled on (an h1
 * naming the kind of record, then "Initiative not found" + "← Back to
 * Initiatives"). `heading` is that h1, so the page keeps exactly one.
 */
export function RecordNotFound({ heading, title, body, backLabel, onBack, size }: {
  heading: string;
  /** `md` where the page already has its own h1 (a record inside a list page): the heading is then an h2, so the page keeps exactly one h1. */
  size?: 'lg' | 'md' | 'sm';
  title: string;
  body: string;
  backLabel: string;
  onBack: () => void;
}) {
  return (
    <PageSection title={heading} size={size} data-testid="record-not-found">
      <ErrorState
        title={title}
        body={body}
        action={<Button variant="secondary" size="sm" onClick={onBack}>← {backLabel}</Button>}
      />
    </PageSection>
  );
}

/**
 * Render a number that might be unknown.
 *
 * An em dash, not a zero. The whole point is that "0 errors" and "we could not
 * find out how many errors" must not look the same.
 */
export function orUnknown(value: number | string | null | undefined, failed: boolean): string {
  if (failed) return '—';
  if (value === null || value === undefined) return '—';
  return typeof value === 'number' ? value.toLocaleString() : value;
}
