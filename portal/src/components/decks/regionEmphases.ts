// Which emphases a slide region's bar offers (ledger K-1). In a style composed
// as `bold` (bold, playful, corporate), realtime-modules draws the cover, the
// section divider, the closing slide and the big quote on a full accent colour
// field; no theme colour holds a gradient's contrast there, so the engine
// would draw a gradient as plain bold. Those slides' text regions leave
// gradient out; every other region keeps the bar's full list.

import type { DeckEmphasis } from '@connorhoehn/realtime-modules/deck';
import { styleComposition, type DeckStyle } from '@connorhoehn/realtime-modules/deck/layout';

/** Layouts the engine lays on its colour field (realtime-modules `field`: cover, divider, closing, quote). */
const COLOUR_FIELD_LAYOUTS: ReadonlySet<string> = new Set(['title', 'section', 'closing', 'big-quote']);
const WITHOUT_GRADIENT: readonly DeckEmphasis[] = ['highlight', 'accent', 'bold', 'underline', 'outline'];

/** The emphases for the text regions of a `layout` slide in `style`; undefined means every emphasis. */
export function regionEmphases(layout: string | undefined, style: DeckStyle): readonly DeckEmphasis[] | undefined {
  return layout && COLOUR_FIELD_LAYOUTS.has(layout) && styleComposition(style) === 'bold' ? WITHOUT_GRADIENT : undefined;
}
