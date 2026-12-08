// Where gradient emphasis can show (ledger K-1). The engine resolves each run's
// look at layout time and, when no colour of the theme holds its contrast over
// what is behind the text (a full-colour cover in the bold style), draws a
// gradient run as plain bold instead. These probes lay the slide out and read
// that decision back, so the operations route can refuse a gradient that would
// not show and the drafter's outline can say where not to offer one.

import { plainText, type DeckSpec } from '@connorhoehn/realtime-modules/deck';
import type { DeckThemeSpec, SceneElement } from '@connorhoehn/realtime-modules/deck/layout';
import { layoutSpec } from './render.js';

/** The paths in `elements` whose gradient runs fell back to bold. */
function fallenBack(elements: readonly SceneElement[]): Set<string> {
  const out = new Set<string>();
  for (const el of elements) {
    if (el.kind !== 'text') continue;
    for (const p of el.paragraphs) {
      const path = p.bind?.path ?? el.bind?.path;
      if (path && p.runs?.some((r) => r.emphasis === 'gradient' && !r.color)) out.add(path);
    }
  }
  return out;
}

/** True when a gradient set on `path` (`title`, `bullets[0]`) of `slideId` in `spec` draws as plain bold. */
export function gradientFallsBack(spec: DeckSpec, slideId: string, path: string, theme: DeckThemeSpec): boolean {
  // The whole deck: a slide's look can depend on where it stands (the cover).
  const scene = layoutSpec(spec, theme).scenes.find((s) => s.id === slideId);
  return !!scene && fallenBack(scene.elements).has(path);
}

/** The slides whose title cannot show a gradient: the whole title marked, laid out once for the deck. */
export function titlesWithoutGradient(spec: DeckSpec, theme: DeckThemeSpec): Set<string> {
  const probe: DeckSpec = {
    ...spec,
    slides: spec.slides.map((s) => (plainText(s.title).trim() ? { ...s, title: [{ text: plainText(s.title), emphasis: 'gradient' as const }] } : s)),
  };
  const out = new Set<string>();
  for (const scene of layoutSpec(probe, theme).scenes) if (fallenBack(scene.elements).has('title')) out.add(scene.id);
  return out;
}
