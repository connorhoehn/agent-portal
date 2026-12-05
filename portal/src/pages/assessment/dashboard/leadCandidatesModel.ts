// The assessment-lead picker's people, as data (AT-8, audit AS-17); see leadCandidates.ts.

import type { PersonPickerPerson } from '@connorhoehn/ui-components/shared';
import { readSharedPeople } from '../../../components/shell/tenantDirectModel.ts';

/** The tenant directory as picker rows: you first, tagged "You", then everyone else by name. */
export function leadCandidatesFrom(value: unknown): PersonPickerPerson[] {
  const shared = readSharedPeople(value);
  if (!shared) return [];
  const others = [...shared.people].sort((a, b) => a.displayName.localeCompare(b.displayName));
  return [
    { id: shared.me.userId, name: shared.me.displayName, tag: 'You', ...(shared.me.avatarUrl ? { avatarUrl: shared.me.avatarUrl } : {}) },
    ...others.map((p) => ({ id: p.userId, name: p.displayName, ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) })),
  ];
}
