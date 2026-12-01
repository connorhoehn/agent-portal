// Where a Social link lands inside a conversation (S-1, CM-13): a bell item's
// href carries `?message=<id>`, and the conversation scrolls to that message
// and marks it. Anything that does not look like a message id is ignored.

const MESSAGE_ID = /^[A-Za-z0-9_.:|-]{1,200}$/;

/** The message a conversation URL asks to land on, or null. */
export function messageLanding(params: Pick<URLSearchParams, 'get'>): string | null {
  const id = params.get('message')?.trim() ?? '';
  return MESSAGE_ID.test(id) ? id : null;
}

/** What the conversation says when the message it was sent to is gone. */
export const LANDING_GONE = 'That message is no longer in this conversation. It may have been deleted.';

/** How long the landed-on message stays marked. */
export const LANDING_MARK_MS = 6_000;
