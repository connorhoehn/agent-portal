// The "Demo data" mark for pages whose figures are fixtures (ledger W-11, audit WB-52).
// The library's mark (the same chip runs and runbooks carry); this wrapper only asks
// `/api/health` whether this server reads fixtures.
import { DemoDataMark as LibraryDemoDataMark } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../hooks/useFetch';
import { isDemoData, type HealthMocks } from '../lib/demoData';

/** True once `/api/health` says this server reads fixtures. */
export function useDemoData(): boolean {
  const { data } = useFetch<HealthMocks>('/api/health', 60_000, { share: true });
  return isDemoData(data);
}

export function DemoDataMark({ sentence }: { sentence?: string }) {
  const demo = useDemoData();
  return <LibraryDemoDataMark show={demo} {...(sentence ? { sentence } : {})} data-testid="demo-data-mark" />;
}
