// The Sources slide a built deck ends with (ledger K-1): every record the slides
// cite, once, with the slides that use it, so a reader sees where each fact came
// from without opening the speaker notes. It goes before a closing slide, or last.
// Example and placeholder sources (`example:`) are not listed: they are the
// findings line's job. The slide cites the first source it lists.

import { plainText, type DeckSlide, type DeckSpec } from '@connorhoehn/realtime-modules/deck';

export const SOURCES_SLIDE_ID = 'sources';
const MAX_ROWS = 8;
const MAX_SLIDES = 40;

const label = (src: { title?: string; documentLabel?: string; documentId: string }): string =>
  (src.title || src.documentLabel || src.documentId).replace(/\s+/g, ' ').trim();

/** The spec with its Sources slide rebuilt from what the other slides cite (none when nothing real is cited). */
export function withSourcesSlide(spec: DeckSpec): DeckSpec {
  const slides = spec.slides.filter((s) => s.id !== SOURCES_SLIDE_ID);
  const seen = new Map<string, { src: DeckSlide['sources'][number]; on: number[] }>();
  slides.forEach((slide, i) => {
    for (const src of slide.sources ?? []) {
      if (!src?.documentId || src.documentId.startsWith('example:')) continue;
      const key = `${src.documentId}#${src.anchor ?? ''}`;
      const hit = seen.get(key) ?? { src, on: [] };
      if (!hit.on.includes(i + 1)) hit.on.push(i + 1);
      seen.set(key, hit);
    }
  });
  if (!seen.size || slides.length >= MAX_SLIDES) return { ...spec, slides };
  const rows = [...seen.values()].sort((a, b) => b.on.length - a.on.length || a.on[0]! - b.on[0]!);
  const at = slides.at(-1)?.layout === 'closing' ? slides.length - 1 : slides.length;
  const shift = (n: number) => (n > at ? n + 1 : n);
  const bullet = (r: (typeof rows)[number]) => {
    const on = r.on.map(shift);
    const where = on.length === 1 ? `slide ${on[0]}` : `slides ${on.slice(0, -1).join(', ')} and ${on.at(-1)}`;
    return `${label(r.src).slice(0, 150)} — ${where}`;
  };
  const shown = rows.slice(0, MAX_ROWS);
  const more = rows.length - shown.length;
  const sources: DeckSlide = {
    id: SOURCES_SLIDE_ID,
    layout: 'bullets',
    title: 'Sources',
    eyebrow: `Where the facts on these ${slides.length} slides come from`,
    bullets: shown.map(bullet).map((b, i) => (more > 0 && i === shown.length - 1 ? `${b} (and ${more} more in the notes)` : b).slice(0, 200)),
    notes: rows.map((r) => `${bullet(r)}${r.src.anchor ? ` (${r.src.anchor})` : ''}.`).join('\n').slice(0, 2000),
    sources: [shown[0]!.src],
  } as DeckSlide;
  return { ...spec, slides: [...slides.slice(0, at), sources, ...slides.slice(at)] };
}

/** True when the deck already ends with (or holds) a Sources slide. */
export const hasSourcesSlide = (spec: DeckSpec): boolean => spec.slides.some((s) => s.id === SOURCES_SLIDE_ID || plainText(s.title).toLowerCase() === 'sources');
