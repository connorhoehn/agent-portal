// Asking from the Initiatives list (CO-9, audit AG-9). The list used to hand a
// question to Search, which replaced the list; it now opens the shell's right
// pane beside the table and answers there, filed under one transcript subject
// so a reload reopens the person's last conversation about the program.

import type { InitiativeAgentRequest } from './initiativeAgentRequest.ts';

/** The transcript subject the list files its Agent conversation under; the
 *  server keeps only subjects of the shape `<word>:<id>` (lib/transcript-subject.ts). */
export const INITIATIVES_LIST_SUBJECT = 'initiatives:list';

/**
 * Where a list question goes. The pane mounts on the first question, so that
 * one waits for it (`queue`); after that the mounted pane takes it directly
 * and its answer (accepted, or why not) is the composer's.
 */
export function routeListQuestion(
  request: InitiativeAgentRequest,
  pane: { submit(request: InitiativeAgentRequest): boolean | string } | null,
): { kind: 'queue'; request: InitiativeAgentRequest } | { kind: 'submitted'; accepted: boolean | string } {
  return pane ? { kind: 'submitted', accepted: pane.submit(request) } : { kind: 'queue', request };
}
