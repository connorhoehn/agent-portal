// The rubric page's model (AT-7, audit AS-14): the dimensions the tenant grades against, each with its levels
// and the enterprise standard clause it encodes. The rubric is one for every team; the page reads it from a
// team's detail (each dimension carries `rubric_levels`), so no new endpoint is needed.
// Explicit .ts extensions: covered by a plain `node --test` unit test.
import { standardFor, type DimensionStandard } from './dimensionStandards.ts';
import type { RubricLevel } from './types.ts';

export interface RubricDimension {
  id: string;
  title: string;
  definition: string;
  naDescription: string;
  levels: RubricLevel[];
  standard: DimensionStandard | null;
}

type Source = { id: string; title: string; definition: string; na_description: string; rubric_levels: readonly RubricLevel[] };

const order = (id: string) => (Number.isFinite(Number(id)) ? Number(id) : Number.MAX_SAFE_INTEGER);

export function rubricDimensions(dimensions: readonly Source[]): RubricDimension[] {
  return [...dimensions]
    .sort((a, b) => order(a.id) - order(b.id) || a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id, title: d.title, definition: d.definition, naDescription: d.na_description,
      levels: [...d.rubric_levels].sort((a, b) => a.level - b.level),
      standard: standardFor(d.id),
    }));
}

/** The dimension named in the URL, else the first. */
export function rubricSelection(rows: readonly RubricDimension[], id: string | null): RubricDimension | null {
  return rows.find((r) => r.id === id) ?? rows[0] ?? null;
}
