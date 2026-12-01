// Why the workspace chooser's Enter was refused, in words the person can act
// on (ledger P-17, audit PA-2). The chooser sits outside Layout, where the
// toast stack is not mounted, so this sentence is shown on the page itself.
// The server's own refusals name a missing grant; anything else is passed on.
export function workspaceRefusal(tenantLabel: string, roleLabel: string, detail: string): string {
  const where = `${tenantLabel} as ${roleLabel}`;
  if (/^no grants? /.test(detail)) {
    return `You could not enter ${where}: you no longer hold that access. Reload this page to see the workspaces you hold now, or ask for it again in Access.`;
  }
  if (/^Unauthenticated\b|session/i.test(detail)) {
    return `You could not enter ${where} because your sign-in has ended. Sign in again to continue.`;
  }
  return `You could not enter ${where}. ${detail.endsWith('.') ? detail : `${detail}.`}`;
}
