// The kit editor's answer key for a coding question (row C-8): the interviewers' reference solution and the expected
// values, each an input (the arguments as a list) and the output it must give. The candidate never sees either; Milo's
// test cases keep an expected value only when these agree with it. Server checks: kit.ts.
import { useRef } from 'react';
import { Button, CodeEditor, FormField, IconButton, Inline, Input, Stack, T, TrashIcon } from '@connorhoehn/ui-components/shared';
import { RowKeys } from '../../lib/rowKeys';
import type { KitExpectedValue, KitQuestion } from '../../lib/interviewsKit';

/** The server's cap (kit.ts KIT_LIMITS.expectedValues). */
const MAX_EXPECTED_VALUES = 12;

interface Props { question: KitQuestion; at: string; index: number; problems: ReadonlyMap<string, string>; onChange: (q: KitQuestion) => void }

export function CodingAnswerKeyEditor(props: Props) {
  return (
    <Stack gap="md" data-testid="interviews-kit-coding-answer-key">
      <Stack gap="none">
        <T size="sm" weight="medium">Answer key</T>
        <T size="xs" tone="tertiary">For the interviewers only. Milo checks the test cases he writes into the pad against the expected values.</T>
      </Stack>
      <ReferenceSolution {...props} />
      <ExpectedValues {...props} />
    </Stack>
  );
}

function ReferenceSolution({ question: q, at, problems, onChange }: Props) {
  const set = (code: string) => { const { referenceSolution: _drop, ...rest } = q; onChange(code ? { ...rest, referenceSolution: code } : rest); };
  return (
    <Stack gap="xs" data-testid="interviews-kit-reference-solution">
      <T size="sm" weight="medium">Reference solution</T>
      {!q.referenceSolution && <T size="xs" tone="tertiary">None. The solution you would accept, in any language the pad offers.</T>}
      <CodeEditor value={q.referenceSolution ?? ''} language="plain" minLines={4} maxLines={16} aria-label="Reference solution" onChange={set} />
      {problems.get(`${at}.referenceSolution`) && <T size="xs" tone="danger">{problems.get(`${at}.referenceSolution`)}</T>}
    </Stack>
  );
}

function ExpectedValues({ question: q, at, index, problems, onChange }: Props) {
  const list = q.expectedValues ?? [];
  const rows = useRef(new RowKeys()).current;
  const keys = rows.for(list.length);
  const setList = (next: KitExpectedValue[]) => { const { expectedValues: _drop, ...rest } = q; onChange(next.length ? { ...rest, expectedValues: next } : rest); };
  const put = (j: number, v: KitExpectedValue) => setList(list.map((x, k) => (k === j ? v : x)));
  return (
    <Stack gap="xs" data-testid="interviews-kit-expected-values">
      <Inline justify="between" align="center">
        <T size="sm" weight="medium">Expected values</T>
        <Button size="sm" variant="ghost" disabled={list.length >= MAX_EXPECTED_VALUES} onClick={() => setList([...list, { input: '', output: '' }])}
          data-testid="interviews-kit-add-expected-value">Add expected value</Button>
      </Inline>
      <T size="xs" tone="tertiary">{list.length === 0
        ? 'None yet. An input, written as the list of arguments, and the output it must give: [[2, 7, 11, 15], 9] gives [0, 1].'
        : 'Inputs are the list of arguments; outputs are a value such as [0, 1], 42, "abc" or true.'}</T>
      {problems.get(`${at}.expectedValues`) && <T size="xs" tone="danger">{problems.get(`${at}.expectedValues`)}</T>}
      {list.map((v, j) => (
        <Inline key={keys[j]} gap="xs" wrap={false} align="start" data-testid="interviews-kit-expected-value">
          <FormField label={`Input ${j + 1}`} error={problems.get(`${at}.expectedValues.${j}.input`)} className="flex-1">
            {(w) => <Input {...w} size="sm" value={v.input} onChange={(e) => put(j, { ...v, input: e.target.value })} />}
          </FormField>
          <FormField label={`Output ${j + 1}`} error={problems.get(`${at}.expectedValues.${j}.output`)} className="flex-1">
            {(w) => <Input {...w} size="sm" value={v.output} onChange={(e) => put(j, { ...v, output: e.target.value })} />}
          </FormField>
          <IconButton size="sm" variant="ghost" aria-label={`Remove expected value ${j + 1} of question ${index + 1}`} icon={<TrashIcon size={14} />} className="mt-6"
            onClick={() => { rows.remove(j); setList(list.filter((_, k) => k !== j)); }} />
        </Inline>
      ))}
    </Stack>
  );
}
