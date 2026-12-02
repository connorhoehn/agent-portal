// Control characters in deck text (P-24, AU-30; stopgap P-29 retired).
//
// Since realtime-modules 0.158.0 the engine's `validateDeckSpec` strips the C0
// controls (other than tab, line feed and carriage return), DEL and the C1
// range from every string, so the save path (service.ts) no longer strips them
// first: it validates, and the engine does it. Labels are not part of a spec and
// use the engine's `stripControlCharacters` directly.
//
// The export path keeps one walk (render.ts `renderRevisionBytes`): it renders
// a STORED revision without validating it again, and revisions stored before
// the save path stripped (P-24) or before this engine can still hold raw
// controls. Its strings go through the engine's own function.

import { stripControlCharacters } from '@connorhoehn/realtime-modules/deck';

export { stripControlCharacters as stripControlChars };

/** A copy of `value` with every string stripped; anything that is not a string, array or plain object passes through. */
export function stripDeckControlChars<T>(value: T): T {
  if (typeof value === 'string') return stripControlCharacters(value) as T;
  if (Array.isArray(value)) return value.map((v) => stripDeckControlChars(v)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stripDeckControlChars(v);
    return out as T;
  }
  return value;
}
