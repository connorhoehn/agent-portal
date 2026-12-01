// The candidate's call bar controls as HuddleBar actions (ledger C-35). Each has a place in the bar's collapse order and a
// form for its More menu (a row to press, or a fact to read), so at phone width the bar moves what does not fit into More
// and its own Leave stays on the row. Before, the Milo requests and the time left sat in `extras`, which never collapse, and
// at 390 wide they pushed "How much time is left?", More and Leave past the right edge.
import type { ReactNode } from 'react';
import { Button, T } from '@connorhoehn/ui-components/shared';
import type { HuddleBarAction } from '@connorhoehn/ui-components/video';
import { timeLeftTone } from '../../lib/interviewsRoom';

/**
 * Higher stays on the row longer. The bar's own chat is 60 (HUDDLE_BAR_PRIORITY), so the Milo requests leave before it; the
 * time left outlasts them (it answers the same question without a press), and Rejoin, after a failed call, outlasts all.
 */
export const GUEST_BAR_PRIORITY = { rejoin: 90, timeLeft: 55, milo: 50, repeat: 30, time: 25 } as const;

export type GuestMiloRequest = 'repeat' | 'time';

const REQUEST_LABEL: Record<GuestMiloRequest, string> = { repeat: 'Repeat the question', time: 'How much time is left?' };

export function guestCallBarActions(o: {
  /** The time left, as callTimeLabel words; null before the candidate is in the call. */
  left: string | null;
  failed: boolean;
  onRejoin(): void;
  /** The two fixed requests to Milo (decision 10); null until the candidate is in the call. */
  requests: { ask(request: GuestMiloRequest): void; busy: boolean } | null;
  /** The hands-free part (who has Milo's ear, the hold button). `fact` null: it holds the hold button, so it stays on the row. */
  assistant: { node: ReactNode; fact: string | null } | null;
}): HuddleBarAction[] {
  const request = (r: GuestMiloRequest): HuddleBarAction => ({
    id: `guest-milo-${r}`, priority: GUEST_BAR_PRIORITY[r],
    node: <Button variant="secondary" size="sm" disabled={o.requests?.busy} onClick={() => o.requests?.ask(r)} data-testid={`guest-milo-${r}`}>{REQUEST_LABEL[r]}</Button>,
    menu: { label: REQUEST_LABEL[r], description: 'Milo answers under the call', disabled: o.requests?.busy, onSelect: () => o.requests?.ask(r) },
  });
  return [
    ...(o.left ? [{ id: 'join-room-time-left', priority: GUEST_BAR_PRIORITY.timeLeft, fact: o.left,
      node: <T size="xs" weight="medium" tone={timeLeftTone(o.left)} className="whitespace-nowrap" data-testid="join-room-time-left">{o.left}</T> }] : []),
    ...(o.failed ? [{ id: 'join-room-rejoin', priority: GUEST_BAR_PRIORITY.rejoin,
      node: <Button variant="secondary" size="sm" onClick={o.onRejoin} data-testid="join-room-rejoin">Rejoin</Button>,
      menu: { label: 'Rejoin', onSelect: o.onRejoin } }] : []),
    ...(o.requests ? [request('repeat'), request('time')] : []),
    ...(o.assistant ? [{ id: 'guest-milo-floor', priority: GUEST_BAR_PRIORITY.milo, node: o.assistant.node,
      ...(o.assistant.fact ? { fact: o.assistant.fact } : {}) }] : []),
  ];
}
