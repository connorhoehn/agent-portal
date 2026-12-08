// The room pane's "Reference solution" tab (row C-8), for the lead and the panel of a pad round whose coding questions carry one:
// each question's reference solution, read-only, and its expected values (an input and the value it returns). Written in the kit
// editor (CodingAnswerKeyEditor). The room sends `answerKey` to seats only, so the candidate never receives any of it; Milo's
// tools never say or write it either (the server's answer-key check).
import { CodeBlock, DetailSection, KeyValue, Stack, T } from '@connorhoehn/ui-components/shared';
import { solutionQuestions } from '../../../lib/interviewsAnswerKey';
import type { RoomView } from '../../../lib/interviewsRoom';
import { questionTitle } from '../board/InterviewBoard';

/** `inset`: the page's side inset while the shell's gutter is folded (the room draws it). */
export function ReferenceSolutionTab({ room, inset = '' }: { room: RoomView; inset?: string }) {
  const questions = solutionQuestions(room.questions);
  return <Stack gap="lg" className={`min-h-0 flex-1 overflow-y-auto py-4 ${inset}`} data-testid="interview-room-tab-solution">
    {questions.map((q, i) => {
      const solution = q.answerKey.referenceSolution?.trim();
      const values = q.answerKey.expectedValues ?? [];
      return <Stack key={q.id} gap="md" data-testid="interview-solution-question" data-question={q.id}>
        <DetailSection variant="heading" as="h2" first={i === 0} title={questionTitle(q) || 'This question'}
          hint="Only the interviewers see this. Milo never says it or writes it on the pad.">
          {solution
            ? <CodeBlock code={solution} language="text" showLineNumbers ariaLabel="Reference solution" data-testid="interview-solution-code" />
            : <T size="sm" tone="tertiary">No reference solution written.</T>}
        </DetailSection>
        {values.length > 0 && <DetailSection variant="heading" as="h3" title="Expected values" hint="Each input, and the value the question says it returns." data-testid="interview-solution-values">
          <KeyValue items={values.map((v) => ({ label: v.input, value: v.output, mono: true, wrap: true }))} labelWidth="w-48" aria-label="Expected values" />
        </DetailSection>}
      </Stack>;
    })}
  </Stack>;
}
