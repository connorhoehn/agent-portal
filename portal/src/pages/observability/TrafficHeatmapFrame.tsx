// Hour-of-week traffic heatmap — 7 rows (Mon..Sun) x 24 columns (0..23).
//
// No heatmap composite in ui-components. Each row is an `Inline` with a fixed
// 40px label ahead of 24 equal flex cells (at least 20px each), fed
// pre-bucketed cell classes from `trafficFormat.ts` (so no runtime `style=` is
// needed for the color scale).
import { plural } from '../../lib/plural';
import { Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { heatmapBucketClass } from './trafficFormat';

const ROW_CLASS = 'gap-0.5';
const CELL_CLASS = 'min-w-[20px] flex-1 basis-0';
const DOW_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LEGEND_STOPS = [0.1, 0.3, 0.5, 0.75, 0.95];

function HeatmapCell({
  count,
  max,
  title,
  ariaLabel,
  className = CELL_CLASS,
}: {
  className?: string;
  count: number;
  max: number;
  title?: string;
  ariaLabel?: string;
}) {
  return (
    <T
      as="div"
      className={`${className} h-[22px] rounded-sm border border-border cursor-default ${heatmapBucketClass(count, max)}`}
      title={title}
      aria-label={ariaLabel}
    />
  );
}

export function TrafficHeatmapFrame({ grid, max }: { grid: number[][]; max: number }) {
  return (
    <Stack gap="xs" className="overflow-x-auto">
      <Inline gap="none" align="center" wrap={false} className={ROW_CLASS}>
        <T className="w-10 shrink-0" />
        {Array.from({ length: 24 }).map((_, h) => (
          <T key={h} as="div" size="xs" tone="tertiary" className={`${CELL_CLASS} justify-center`}>
            {h % 3 === 0 ? h : ''}
          </T>
        ))}
      </Inline>
      {grid.map((row, rIdx) => (
        <Inline key={rIdx} gap="none" align="center" wrap={false} className={ROW_CLASS}>
          <T size="xs" weight="semibold" tone="secondary" className="w-10 shrink-0">{DOW_LABELS[rIdx]}</T>
          {row.map((count, h) => (
            <HeatmapCell
              key={h}
              count={count}
              max={max}
              title={`${DOW_LABELS[rIdx]} ${String(h).padStart(2, '0')}:00 — ${plural(count, 'invocation')}`}
              ariaLabel={`${DOW_LABELS[rIdx]} ${h}:00, ${plural(count, 'invocation')}`}
            />
          ))}
        </Inline>
      ))}
      <Inline gap="xs" align="center" className="mt-2 ml-[42px]">
        <T size="xs" tone="tertiary" tabular>0</T>
        {LEGEND_STOPS.map((t) => (
          <HeatmapCell key={t} count={Math.ceil(t * max)} max={max} className="w-5" />
        ))}
        <T size="xs" tone="tertiary" tabular>{max.toLocaleString()}</T>
      </Inline>
    </Stack>
  );
}
