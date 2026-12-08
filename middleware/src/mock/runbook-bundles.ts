// The seeded runbooks that carry tools (R8): two Auth Migration procedures a
// run built mid-session and would otherwise lose when the workspace is wiped,
// plus the established procedures in runbook-bundles-established.ts (the
// cutover smoke test, the Cognito app client check). Each is self-contained
// (procedure + scripts/ + data/) and ships to every box as a Claude Code skill
// (lib/runbooks/library.ts).
//
//   rb-jwks-rotation   before retiring a signing key, show which key ids live
//                      tokens still carry; replays a recorded sample offline
//   rb-saml-tenants    tally sign-ins per tenant and list who is still on the
//                      SAML shim; replays a recorded log sample offline
//
// The files are real and run: mock/runbook-bundles/<id>/ (packed into
// runbook-bundles.generated.ts). Each Verify command runs offline against the
// bundled data, and mock/__tests__/runbook-bundles.test.ts runs it.
import type { RunbookDoc, RunbookFile } from '../lib/runbooks/types.js';
import { filesOf } from '../lib/runbooks/files.js';
import { BUNDLE_FILES } from './runbook-bundles.generated.js';
import { CUTOVER_SMOKE_RUNBOOK_ID, COGNITO_CLIENT_RUNBOOK_ID, cutoverSmokeDoc, cognitoClientDoc } from './runbook-bundles-established.js';

export { CUTOVER_SMOKE_RUNBOOK_ID, COGNITO_CLIENT_RUNBOOK_ID } from './runbook-bundles-established.js';

export const JWKS_RUNBOOK_ID = 'rb-jwks-rotation';
export const SAML_TENANTS_RUNBOOK_ID = 'rb-saml-tenants';

export const jwksRotationDoc: RunbookDoc = {
  title: 'Retire a signing key without signing anyone out',
  summary: 'Before a key rotation retires the old signing key, count the live tokens that still carry it and check the published key set holds every key id in use.',
  use_when: [
    'A signing-key rotation is due and the old key is about to leave the key set',
    'Users report being signed out right after a rotation',
  ],
  not_for: [
    'Generating or storing the new key (that is the key management procedure and needs two people)',
    'Rotating client secrets',
  ],
  triggers: {
    work_item_labels: ['jwt', 'jwks', 'oidc'], repos: ['orgiq-auth-service'], tools: [],
    keywords: ['jwks', 'signing key', 'kid', 'rotation', 'token', 'sign out'],
  },
  preconditions: [
    'Node 22 or later is on the PATH.',
    'You know the published key set address (`$JWKS_URL`) and can read the last hour of the auth service access log (`$ACCESS_LOG`).',
  ],
  steps: [
    {
      do: "Open this skill's folder so the bundled script and data resolve.",
      command: { lang: 'bash', text: 'cd ~/.claude/skills/rb-jwks-rotation' },
      expect: '`ls` to list `scripts` and `data`.',
    },
    {
      do: 'Measure which key ids live tokens carry in the last hour of the access log.',
      command: { lang: 'bash', text: "jq -s 'group_by(.kid) | map({ kid: .[0].kid, count: length })' \"$ACCESS_LOG\" > /tmp/live-kids.json" },
      expect: 'a JSON list of `{ kid, count }`, one entry per key id.',
    },
    {
      do: 'Compare them with the published key set, naming the key you mean to retire.',
      command: { lang: 'bash', text: 'node scripts/jwks-overlap.mjs --jwks "$JWKS_URL" --tokens /tmp/live-kids.json --retire "$OLD_KID"' },
      expect: 'one line per key id, then a summary with the number of tokens retiring it would sign out.',
      why: 'Tokens last up to an hour, so a key is safe to retire only when no live token carries it.',
    },
    {
      do: 'Retire the old key only when the summary says it would sign out 0 tokens.',
      command: { lang: 'text', text: 'summary: 2 published, 0 unpublished kid(s) in use; retiring auth-2026-09 now would sign out 0 token(s)' },
      expect: 'the summary line above before you remove the key.',
      why: 'If it would sign anyone out, wait one token lifetime and repeat steps 2 and 3.',
    },
  ],
  verify: [
    {
      check: 'Replay the bundled sample and compare its summary with the recorded one.',
      command: { lang: 'bash', text: 'node scripts/jwks-overlap.mjs --jwks data/jwks.json --tokens data/live-kids.json --retire auth-2026-09 | tail -1 | diff - data/expected-summary.txt && echo overlap-ok' },
    },
  ],
  failure_modes: [
    { symptom: 'A key id reads `NOT PUBLISHED`', cause: 'The key was removed before its tokens expired', response: 'Put the key back in the set at once; those tokens fail verification until it is' },
    { symptom: 'The script exits 2', cause: 'A flag is missing', response: 'Pass both --jwks and --tokens' },
  ],
  rollback: [
    { do: 'Delete the key id counts the procedure saved.', command: { lang: 'bash', text: 'rm -f /tmp/live-kids.json' } },
  ],
  notes: 'The bundled sample is the September key on the day of the December rotation: 412 live tokens still carried it, so retiring it then would have signed those users out. An hour later the count was 0.',
};

export const samlTenantsDoc: RunbookDoc = {
  title: 'List the tenants still signing in through the SAML shim',
  summary: "Tally the auth service's sign-in log per tenant and identity provider, and name the tenants that still sign in through the legacy SAML shim.",
  use_when: [
    'You need the list of tenants left to cut over before the shim can be deleted',
    'A tenant reads as cut over but its users still reach the shim',
  ],
  not_for: [
    'Cutting a tenant over (use the tenant cutover runbook)',
    'Reading individual users\' sign-ins',
  ],
  triggers: {
    work_item_labels: ['saml', 'sso', 'cutover'], repos: ['orgiq-auth-service'], tools: [],
    keywords: ['saml', 'shim', 'tenant', 'sign-in', 'inventory', 'cutover', 'legacy sso'],
  },
  preconditions: [
    'Node 22 or later is on the PATH.',
    'You can read the auth service sign-in log as JSON lines (`$SIGNIN_LOG`).',
  ],
  steps: [
    {
      do: "Open this skill's folder so the bundled script and sample resolve.",
      command: { lang: 'bash', text: 'cd ~/.claude/skills/rb-saml-tenants' },
      expect: '`ls` to list `scripts` and `data`.',
    },
    {
      do: 'Keep only the tenant and the identity provider of each sign-in in the last seven days.',
      command: { lang: 'bash', text: "jq -c '{ tenant, idp }' \"$SIGNIN_LOG\" > /tmp/signins.jsonl" },
      expect: 'one `{ "tenant": ..., "idp": ... }` line per sign-in.',
    },
    {
      do: 'Run the tally per tenant.',
      command: { lang: 'bash', text: 'node scripts/signin-tally.mjs /tmp/signins.jsonl' },
      expect: 'one line per tenant, `cut over` or `still on the shim`, then a summary naming the tenants left.',
    },
  ],
  verify: [
    {
      check: 'Tally the bundled sample and compare the output with the recorded one.',
      command: { lang: 'bash', text: 'node scripts/signin-tally.mjs data/signins.jsonl | diff - data/expected-output.txt && echo tally-ok' },
    },
  ],
  failure_modes: [
    { symptom: '`usage: signin-tally.mjs <signins.jsonl>`', cause: 'Step 3 ran without the file from step 2', response: 'Redo step 2, then step 3' },
    { symptom: 'A tenant reads cut over but its users still see the shim page', cause: 'The shim logs a kind of sign-in the script does not count as the shim', response: 'Read the distinct idp values with `jq -r .idp /tmp/signins.jsonl | sort -u` and propose the fix as an edit' },
  ],
  rollback: [
    { do: 'Delete the trimmed sign-in log.', command: { lang: 'bash', text: 'rm -f /tmp/signins.jsonl' } },
  ],
  notes: 'The sign-in log holds user ids; step 2 keeps only the tenant and the provider, and the bundled sample holds nothing else.',
};

/**
 * The one open proposal that carries files in the default world: a run sent to
 * finish the shim inventory found meridian still reaching the shim through
 * IdP-initiated sign-ins, which the shim logs as `saml-idp` and the script
 * counted as Cognito. Its files are real too
 * (mock/runbook-bundles/rb-saml-tenants@prop-saml-idp-initiated/), and its
 * Verify runs offline in the bundle test.
 */
export const SAML_IDP_PROPOSAL = {
  id: 'prop-saml-idp-initiated',
  bundle: `${SAML_TENANTS_RUNBOOK_ID}@prop-saml-idp-initiated`,
  run_ref: 'job-saml-inventory',
  dispatched_by: 'p-011',
  rationale: 'Eli Garcia sent a run to find out why meridian read as cut over while its users still reached the shim. Since its November release the shim logs IdP-initiated sign-ins as `saml-idp`, and the script counted anything but `saml` as Cognito. This counts every `saml-` provider as the shim and re-records the sample with two such sign-ins.',
  doc: {
    ...samlTenantsDoc,
    steps: samlTenantsDoc.steps.map((st, i) => (i === 2
      ? { ...st, expect: 'one line per tenant, `cut over` or `still on the shim` (IdP-initiated sign-ins count as the shim), then a summary naming the tenants left.' }
      : st)),
    failure_modes: [
      ...samlTenantsDoc.failure_modes,
      { symptom: 'A tenant with only IdP-initiated sign-ins reads cut over', cause: 'An older copy of the script that predates `saml-idp`', response: 'Sync the skill library and rerun step 3' },
    ],
  } as RunbookDoc,
} as const;

export function bundleFiles(id: string): RunbookFile[] {
  const raw = BUNDLE_FILES[id];
  if (!raw) throw new Error(`no packed bundle for ${id}`);
  return filesOf(raw);
}

export const SEEDED_BUNDLES: ReadonlyArray<{ id: string; doc: RunbookDoc }> = [
  { id: JWKS_RUNBOOK_ID, doc: jwksRotationDoc },
  { id: SAML_TENANTS_RUNBOOK_ID, doc: samlTenantsDoc },
  // Established procedures with their helpers (runbook-bundles-established.ts).
  { id: CUTOVER_SMOKE_RUNBOOK_ID, doc: cutoverSmokeDoc },
  { id: COGNITO_CLIENT_RUNBOOK_ID, doc: cognitoClientDoc },
];
