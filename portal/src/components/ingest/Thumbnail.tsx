import React, { useState } from 'react';
import { Inline } from '@connorhoehn/ui-components/shared';

/**
 * Lazily renders a screenshot from
 *   GET /api/ingest/crawl/:crawlId/page/:idx/screenshot
 *
 * Falls back to a placeholder when the page hasn't yet uploaded its PNG, or
 * when the network request fails.
 */
export function Thumbnail({
  crawlId,
  pageIdx,
  hasScreenshot,
  onClick,
}: {
  crawlId: string;
  pageIdx: number;
  hasScreenshot: boolean;
  onClick?: () => void;
}) {
  const [errored, setErrored] = useState(false);
  // One size, 140px wide with a 16:10 placeholder (the actual image sets its
  // own ratio, at least that tall): its only caller is the active-runs strip.
  const frameClass = [
    'rounded border border-border bg-surface-raised overflow-hidden shrink-0 relative',
    onClick ? 'cursor-pointer' : 'cursor-default',
  ].join(' ');

  if (!hasScreenshot || errored) {
    return (
      <Inline
        gap="none"
        justify="center"
        className={`${frameClass} h-[88px] w-[140px] items-center text-text-tertiary text-xs`}
        onClick={onClick}
      >
        {errored ? 'image unavailable' : 'pending…'}
      </Inline>
    );
  }

  return (
    <img
      src={`/api/ingest/crawl/${encodeURIComponent(crawlId)}/page/${pageIdx}/screenshot`}
      alt={`Page ${pageIdx} screenshot`}
      onClick={onClick}
      onError={() => setErrored(true)}
      className={`${frameClass} block h-auto min-h-[88px] w-[140px]`}
    />
  );
}
