// The candidate profile's composer (ledger CO-8, audit AG-16): every role that opens the profile gets the
// tenant's table/record composer. Interviews has no answer route (lib/tenantAnswer.ts), so it runs the
// page's own phrases only: show one of the profile's tabs, or refresh. Nothing typed here changes the candidate.

export type ProfileTab = 'rounds' | 'resume' | 'recordings' | 'activity';

const TAB_PHRASES: ReadonlyArray<readonly [string, ProfileTab, string]> = [
  ['show rounds', 'rounds', 'Rounds'],
  ['show résumé', 'resume', 'Résumé'],
  ['show resume', 'resume', 'Résumé'],
  ['show recordings', 'recordings', 'Recordings'],
  ['show activity', 'activity', 'Activity'],
];

/** The phrases this reader's profile takes: Activity only when the role reads history, consents or deletions. */
export function profileCommandPhrases(readsActivity: boolean): string[] {
  return TAB_PHRASES.filter(([, tab]) => readsActivity || tab !== 'activity').map(([phrase]) => phrase);
}

/** The tab a phrase shows, with its label; null for a phrase this reader's profile does not take. */
export function profileTabFor(phrase: string, readsActivity: boolean): { tab: ProfileTab; label: string } | null {
  const hit = TAB_PHRASES.find(([p]) => p === phrase.trim().toLowerCase());
  if (!hit || (hit[1] === 'activity' && !readsActivity)) return null;
  return { tab: hit[1], label: hit[2] };
}

/** What the composer's help says the commands touch. */
export function profileScopeNote(manages: boolean): string {
  return manages
    ? 'Show opens one of the profile\'s tabs; refresh reloads the profile. Removing the résumé is asked here and never done by a typed command.'
    : 'Show opens one of the profile\'s tabs; refresh reloads the profile. Nothing typed here changes the candidate.';
}
