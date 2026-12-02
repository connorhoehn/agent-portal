// The "Demo data" mark for pages whose figures are fixtures (ledger W-11, audit WB-52).
// The same chip runs and runbooks carry; the tooltip says what it means in words.
import { Chip, Tooltip } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../hooks/useFetch';
import { DEMO_DATA_LABEL, DEMO_DATA_SENTENCE, isDemoData, type HealthMocks } from '../lib/demoData';

/** True once `/api/health` says this server reads fixtures. */
export function useDemoData(): boolean {
  const { data } = useFetch<HealthMocks>('/api/health', 60_000, { share: true });
  return isDemoData(data);
}

export function DemoDataMark({ sentence = DEMO_DATA_SENTENCE }: { sentence?: string }) {
  const demo = useDemoData();
  if (!demo) return null;
  return (
    <Tooltip content={sentence}>
      <Chip tone="warning" size="xs" data-testid="demo-data-mark" aria-label={`${DEMO_DATA_LABEL}: ${sentence}`}>{DEMO_DATA_LABEL}</Chip>
    </Tooltip>
  );
}
