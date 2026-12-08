// Editorial display names for the original library. Match the source title,
// not an ID: a user-authored rename must always win. Full text stays in the
// version and clipboard; these labels are used by navigation and reading chrome.
const TITLES: Readonly<Record<string, string>> = {
  'Bring SSO up on a new origin without breaking the picker': 'SSO setup for a new origin',
  'Cut one tenant over from SAML to Cognito': 'SAML to Cognito migration',
  "Check a tenant's Cognito app client before its cutover": 'Cognito app client check',
  'Smoke-test a tenant after its sign-in moves to Cognito': 'Cutover smoke test',
  'List the tenants still signing in through the SAML shim': 'SAML shim inventory',
  'Retire a signing key without signing anyone out': 'Signing-key rotation',
  'Get an auth-service pull request through the CSRF check': 'CSRF checks for authentication changes',
};

export function runbookDisplayTitle(title: string): string {
  return TITLES[title.trim()] ?? title.trim();
}

/** Reading-only header. Stored markdown and its checksum remain unchanged. */
export function runbookReadingMarkdown(markdown: string): string {
  return markdown.replace(/^# (.+)$/m, (_, title: string) => `# ${runbookDisplayTitle(title)}`);
}

export function briefReadingMarkdown(markdown: string): string {
  return markdown
    .replace(/^# Session brief[^\n]*\n+(?:> Assembled[^\n]*\n+)?/, '# Session brief\n\n')
    .replace(/^(## Your task)\n\*\*(.+?)\*\*([^\n]*)\n/m, (_all, section: string, title: string, meta: string) => `${section}\n\n### ${title}\n\n_${meta.trim()}_\n\n`)
    .replace(/\n(Labels: [^\n]+)/, '\n\n_$1_')
    .replace(/^(## The project)\n\*\*(.+?)\*\* — ([^\n]*)/m, '$1\n\n### $2\n\n_$3_');
}
