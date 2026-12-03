// Where the footer's Messages overview draws (S-7, audit CM-26): the shell's right
// pane beside the page (HuddleChatSplit's `after`), never a modal. EmbeddedSocial
// owns the open state and the overview's hooks; the split owns the place. The split
// mounts an empty host while the overview is open and hands its element here; the
// overview portals into it.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

interface MessagesPaneSlot {
  open: boolean;
  target: HTMLElement | null;
  setTarget(el: HTMLElement | null): void;
}

const Slot = createContext<MessagesPaneSlot>({ open: false, target: null, setTarget: () => {} });

export function MessagesPaneSlotProvider({ open, children }: { open: boolean; children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ open, target, setTarget }), [open, target]);
  return <Slot.Provider value={value}>{children}</Slot.Provider>;
}

export function useMessagesPaneSlot(): MessagesPaneSlot {
  return useContext(Slot);
}
