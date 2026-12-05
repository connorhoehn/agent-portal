// AT-8 (audit AS-17): the assessment lead is chosen from the tenant's people,
// not typed. The people are the active tenant's grant holders, the same list
// the shell's presence and direct messages use (`GET /api/people/shared`). A
// lead is stored as a display name, so the picker maps a chosen person to
// their name and finds the current lead by name.

import { useMemo } from 'react';
import type { PersonPickerPerson } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { leadCandidatesFrom } from './leadCandidatesModel';

export interface LeadCandidates {
  people: PersonPickerPerson[];
  loading: boolean;
  /** The picker value for a stored lead name ('' when nobody listed has that name). */
  idFor: (leadName: string) => string;
  /** The stored lead name for a picked person. */
  nameFor: (id: string) => string;
}

export function useLeadCandidates(enabled = true): LeadCandidates {
  const fetched = useFetch<unknown>(enabled ? '/api/people/shared' : null, 120_000, { share: true });
  const people = useMemo(() => leadCandidatesFrom(fetched.data), [fetched.data]);
  return useMemo(() => ({
    people,
    loading: enabled && fetched.isLoading && people.length === 0,
    idFor: (leadName: string) => people.find((p) => p.name === leadName.trim())?.id ?? '',
    nameFor: (id: string) => people.find((p) => p.id === id)?.name ?? '',
  }), [people, enabled, fetched.isLoading]);
}
