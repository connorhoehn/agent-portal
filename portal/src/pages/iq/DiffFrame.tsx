// Line-diff renderer for DiffPage and PromptHistoryPage's compare views: the
// local two-string `lineDiff` result, re-encoded as one unified diff and drawn
// by the library's `DiffViewer`.
import { useMemo } from 'react';
import { DiffViewer } from '@connorhoehn/ui-components/shared';
import { toUnifiedDiff, type DiffLine } from './diffFormat';

export function DiffFrame({ lines, path = 'template' }: { lines: DiffLine[]; path?: string }) {
  const diff = useMemo(() => toUnifiedDiff(lines, path), [lines, path]);
  return <DiffViewer diff={diff} />;
}
