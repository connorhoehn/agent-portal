// The charge line under an agent's answer (P-15, AG-15): nothing when the answer was free.
import { T } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { chargeUrl, chargeWords, type AnswerChargeBody } from './chargeWords';

export function AnswerCharge({ runId }: { runId: string | null | undefined }) {
  const feed = useFetch<AnswerChargeBody>(runId ? chargeUrl(runId) : null, 0);
  const words = chargeWords(feed.data);
  if (!words) return null;
  return <T size="xs" tone="tertiary" title="Booked to your spend for this answer" data-testid="answer-charge">{words}</T>;
}
