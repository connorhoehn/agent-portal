// The candidate's facts about their interview (ledger C-30, audit CA-6), for the landing, the waiting room and the early page.
// The library's KeyValue stacks each label over its value and, with `wrap`, lets a long time or role run onto a second
// line on a phone instead of being cut with an ellipsis.
import { KeyValue } from '@connorhoehn/ui-components/shared';

export function InterviewFacts({ facts, testId }: { facts: Array<{ label: string; value: string }>; testId: string }) {
  return <KeyValue layout="stack" wrap aria-label="Your interview" data-testid={testId}
    items={facts.map((f) => ({ label: f.label, value: f.value }))} />;
}
