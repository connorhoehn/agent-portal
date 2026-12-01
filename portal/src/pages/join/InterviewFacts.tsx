// The candidate's facts about their interview (ledger C-30, audit CA-6), for the landing, the waiting room and the early page.
// The library's KeyValue stacks each label over its value, but its value is one line cut with an ellipsis at any width
// (the library gap U-4: KeyValue needs a wrap option). Until it has one, each value is the library's text with white-space
// set back to normal, so a long time or role wraps onto a second line on a phone instead of being cut.
import type { ReactNode } from 'react';
import { KeyValue, T } from '@connorhoehn/ui-components/shared';

const full = (text: ReactNode) => <T size="sm" className="whitespace-normal break-words">{text}</T>;

export function InterviewFacts({ facts, testId }: { facts: Array<{ label: string; value: string }>; testId: string }) {
  return <KeyValue layout="stack" aria-label="Your interview" data-testid={testId}
    items={facts.map((f) => ({ label: f.label, value: full(f.value) }))} />;
}
