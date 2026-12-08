// Whether the figures on a page are fixtures (ledger W-11, audit WB-52).
//
// On the mock the observability reads, the agent fleet and the topology come from
// hand-written fixtures that do not move when the app is used. Those pages carry
// the same "Demo data" mark runs carry, never "Live". The server says which of its
// backends are mocked in `/api/health`.

export const DEMO_DATA_LABEL = 'Demo data';

export interface HealthMocks { mocks?: Record<string, boolean> }

/** Fixture-backed: the observability tables (Aurora), the runtime fleet (AgentCore) or the metrics (CloudWatch) are mocked. */
export function isDemoData(health: HealthMocks | null | undefined): boolean {
  const m = health?.mocks;
  if (!m) return false;
  return Boolean(m['aurora'] || m['agentcore'] || m['cloudwatch']);
}
