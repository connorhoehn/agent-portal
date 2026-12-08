// Focus stays in the composer after a send (AG-34, ledger CO-8). The library's
// composer disables its editor while a send, an Agent question or a command is
// pending, and the browser then drops focus to <body>; a person who pressed
// Enter has to click back in to type the next line. The wrapper runs every
// submit through `returningFocus`: once it settles, and only if focus was lost
// (nothing else on the page took it, such as a card's Apply button or a
// dialog's field), focus goes back to the editor.

/** True when nothing holds focus: the browser parks it on <body> (or nowhere). */
export function focusWasLost(doc: Pick<Document, 'activeElement' | 'body'> | undefined): boolean {
  if (!doc) return false;
  return !doc.activeElement || doc.activeElement === doc.body;
}

/**
 * Calls `submit`, and after it settles (resolved or rejected) schedules `refocus`,
 * which the caller makes conditional on `focusWasLost`. The result passes through unchanged.
 */
export function returningFocus<A extends unknown[], R>(submit: (...args: A) => R, refocus: () => void): (...args: A) => R {
  return (...args: A) => {
    let result: R;
    try {
      result = submit(...args);
    } catch (error) {
      refocus();
      throw error;
    }
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      (result as unknown as Promise<unknown>).then(refocus, refocus);
    } else {
      refocus();
    }
    return result;
  };
}
