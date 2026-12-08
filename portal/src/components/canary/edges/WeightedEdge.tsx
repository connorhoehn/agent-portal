// Canary WeightedEdge — stroke width scales with the percentage of traffic
// that the router is sending down this edge, and the dashed pattern flows
// while there's any nonzero weight.

import { memo } from 'react';
import {
  BaseEdge,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { WeightedEdgeData } from '../types.js';

// React Flow's Edge<T> requires T to satisfy Record<string, unknown>; the
// sibling-owned interface doesn't satisfy that by default, so we widen.
export type WeightedEdgeType = Edge<WeightedEdgeData & Record<string, unknown>, 'weighted'>;

// The dashflow keyframes and `.canary-weighted-edge--animated` live in
// `src/animations.css`. They used to be injected into document.head at
// module scope, which meant importing this file mutated the document before
// anything rendered.

const LABEL_PADDING: [number, number] = [6, 1];
const LABEL_TEXT = { fill: 'var(--color-text-secondary)', fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } as const;
const LABEL_BG = { fill: 'var(--color-surface)', stroke: 'var(--color-border)' } as const;

function WeightedEdgeImpl({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  style,
}: EdgeProps<WeightedEdgeType>) {
  const weight = Math.max(0, Math.min(100, data?.weight ?? 0));
  const strokeWidth = 2 + 0.08 * weight;
  const isAnimated = weight > 0;

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });

  return (
    <>
      <BaseEdge
        path={edgePath}
        markerEnd={markerEnd}
        // The weight label is React Flow's own SVG edge label, placed from
        // getBezierPath's midpoint, so no runtime transform is needed.
        label={`${Math.round(weight)}%`}
        labelX={labelX}
        labelY={labelY - 18}
        labelShowBg
        labelBgPadding={LABEL_PADDING}
        labelBgBorderRadius={10}
        labelStyle={LABEL_TEXT}
        labelBgStyle={LABEL_BG}
        className={isAnimated ? 'canary-weighted-edge canary-weighted-edge--animated' : 'canary-weighted-edge'}
        // Data-driven geometry (traffic weight -> stroke width), not presentation:
        // see the `@xyflow/react` edge helpers row in docs/ui-components-queue.md.
        style={{
          strokeWidth,
          ...style,
        }}
      />
    </>
  );
}

export const WeightedEdge = memo(WeightedEdgeImpl);
