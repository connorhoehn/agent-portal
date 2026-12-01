/**
 * A page subject an agent transcript may be filed under (CO-4): `kind:id`,
 * bounded, e.g. `initiative:p-auth-migration`. A label for finding the asker's
 * own last conversation about a page, never a grant: reads stay actor-scoped.
 * Its own module so routes can parse it while tests mock the memory provider.
 */
export function parseTranscriptSubject(raw: unknown): string | null {
  return typeof raw === 'string' && /^[a-z][a-z-]{0,31}:[A-Za-z0-9._:-]{1,128}$/.test(raw) ? raw : null;
}
