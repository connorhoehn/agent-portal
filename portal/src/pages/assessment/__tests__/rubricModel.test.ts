// AT-7 (audit AS-14): a read-only rubric page — every dimension, its levels and their criteria in one place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rubricDimensions, rubricSelection } from '../rubricModel.ts';

const level = (n: number) => ({ level: n, name: `L${n}`, description: `d${n}`, key_characteristics: [], level_up_criteria: [`c${n}`], evidence_examples: [] });
const dim = (id: string, title: string) => ({ id, title, definition: `${title} def`, na_description: '', rubric_levels: [level(2), level(1)] });

test('dimensions come in rubric order with levels ascending and the standard each is measured against', () => {
  const rows = rubricDimensions([dim('10', 'Runtime'), dim('2', 'Pipeline'), dim('1', 'CI')]);
  assert.deepEqual(rows.map((r) => r.id), ['1', '2', '10']);
  assert.deepEqual(rows[0]!.levels.map((l) => l.level), [1, 2]);
  assert.match(rows[0]!.standard?.clause ?? '', /CI on every push/);
  assert.equal(rubricDimensions([dim('7', 'No standard')])[0]!.standard, null);
});

test('the page opens the named dimension, else the first: never a placeholder while the rubric has rows', () => {
  const rows = rubricDimensions([dim('1', 'CI'), dim('2', 'Pipeline')]);
  assert.equal(rubricSelection(rows, '2')?.id, '2');
  assert.equal(rubricSelection(rows, null)?.id, '1');
  assert.equal(rubricSelection(rows, 'nope')?.id, '1');
  assert.equal(rubricSelection([], null), null);
});

test('the rubric is a page of the Assessment rail, the palette and the voice catalogue', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../../../App.tsx'), /path="rubric"/);
  assert.match(read('../../../components/shell/Layout.tsx'), /path: '\/assessment\/rubric'/);
  assert.match(read('../../../components/shell/portalCommands.ts'), /path: '\/assessment\/rubric'.*pageId: 'rubric'/);
  assert.match(read('../../../lib/voice/catalogue.ts'), /id: 'rubric', tenants: \['assessment'\]/);
});
