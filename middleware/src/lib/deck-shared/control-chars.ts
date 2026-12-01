// Control characters in deck text (P-24, AU-30).
//
// The deck engine (realtime-modules deck/DeckSpec) caps text length but keeps
// every character, and its PowerPoint writer escapes only the five markup
// characters, so a C0 control character pasted from a terminal or a PDF lands
// raw in the slide XML and the file is not well formed. Until the engine strips
// them itself, the portal strips them on its side: every string in a spec loses
// its C0 controls (other than tab, line feed and carriage return), DEL and the
// C1 range, which XML 1.0 forbids or discourages.

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function stripControlChars(text: string): string {
  return text.replace(CONTROL, '');
}

/** A copy of `value` with every string stripped; anything that is not a string, array or plain object passes through. */
export function stripDeckControlChars<T>(value: T): T {
  if (typeof value === 'string') return stripControlChars(value) as T;
  if (Array.isArray(value)) return value.map((v) => stripDeckControlChars(v)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stripDeckControlChars(v);
    return out as T;
  }
  return value;
}
