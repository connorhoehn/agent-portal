// Established Auth Migration procedures as org-wide skills (R8): the checks the
// team repeats for every tenant it moves off the SAML shim, written down once
// with the helpers that make their mechanical steps one command. Like the
// captured tools beside them (runbook-bundles.ts) each is self-contained —
// SKILL.md + scripts/ + data/ — and every box gets it.
//
//   rb-cutover-smoke          the six checks a tenant passes after its cutover,
//                             in the order that stops at the first real fault
//   rb-cognito-client-check   check a tenant's Cognito app client before the
//                             cutover: callback origin, flows, token lifetime
//
// Files: mock/runbook-bundles/<id>/ (packed by scripts/runbooks/pack-bundles.mjs).
// Every Verify command runs offline against the bundled data
// (mock/__tests__/runbook-bundles.test.ts).
import type { RunbookDoc } from '../lib/runbooks/types.js';

export const CUTOVER_SMOKE_RUNBOOK_ID = 'rb-cutover-smoke';
export const COGNITO_CLIENT_RUNBOOK_ID = 'rb-cognito-client-check';

export const cutoverSmokeDoc: RunbookDoc = {
  title: 'Smoke-test a tenant after its sign-in moves to Cognito',
  summary: 'Run the six cutover checks in order, record each result, and stop at the first failure so the tenant is rolled back before its users notice.',
  use_when: [
    'A tenant has just been cut over from the SAML shim to Cognito',
    'A cutover was rolled back and is about to be retried',
  ],
  not_for: [
    'Planning which tenant goes next (use the tenant cutover runbook)',
    'Load or soak testing the identity provider',
  ],
  triggers: {
    work_item_labels: ['cutover', 'sso', 'saml'], repos: ['orgiq-auth-service'], tools: [],
    keywords: ['cutover', 'smoke', 'tenant', 'sign-in', 'shim', 'cognito', 'rollback'],
  },
  preconditions: [
    'Node 22 or later is on the PATH.',
    'You have a test user in the tenant and a private browser window.',
  ],
  steps: [
    {
      do: "Open this skill's folder so the bundled cutover checks resolve.",
      command: { lang: 'bash', text: 'cd ~/.claude/skills/rb-cutover-smoke' },
      expect: '`ls` to list `scripts` and `data`.',
    },
    {
      do: "Print the tenant's cutover plan: the six checks in order, each with how to run it.",
      command: { lang: 'bash', text: 'node scripts/smoke-plan.mjs --checks data/checks.json' },
      expect: 'six numbered checks, each with a `how:` line, then `summary: 6 checks planned`.',
    },
    {
      do: 'Run each cutover check against the tenant by hand, in that order, and record its result as pass, fail or skip.',
      command: { lang: 'bash', text: "printf '{ \"sign-in\": \"pass\" }\\n' > /tmp/cutover-results.json" },
      expect: 'a JSON object keyed by check id; add each check as you run it.',
      why: 'The order matters: a failed callback makes every later check fail for the same reason.',
    },
    {
      do: "Report the tenant's cutover results with the script.",
      command: { lang: 'bash', text: 'node scripts/smoke-plan.mjs --checks data/checks.json --results /tmp/cutover-results.json' },
      expect: 'each check with its result, then `summary: N of 6 checks passed`; a failure repeats its `how:` line.',
      why: 'The first failure is where to look; roll the tenant back before retrying.',
    },
  ],
  verify: [
    {
      check: 'Report the bundled sample results and compare with the recorded report.',
      command: { lang: 'bash', text: 'node scripts/smoke-plan.mjs --checks data/checks.json --results data/sample-results.json | diff - data/expected-report.txt && echo report-ok' },
    },
  ],
  failure_modes: [
    { symptom: 'The callback lands on the shim origin', cause: 'The app client still lists the old callback URL first', response: 'Run the Cognito app client check, fix the callback list and retry from check 1' },
    { symptom: 'A `legacy_sso` cookie survives sign-out', cause: 'The shim cookie is set on the parent domain and sign-out only clears the tenant host', response: 'Roll the tenant back and attach the cookie name to the logout work item' },
  ],
  rollback: [
    { do: "Point the tenant's sign-in back at the shim with the cutover runbook's rollback step, then delete the results file.", command: { lang: 'bash', text: 'rm -f /tmp/cutover-results.json' } },
  ],
  notes: 'The sample results record the failure the team met on the lumen cutover: sign-out cleared the Cognito session but left the shim cookie, so the old address still signed the user in.',
};

export const cognitoClientDoc: RunbookDoc = {
  title: "Check a tenant's Cognito app client before its cutover",
  summary: "Read the tenant's app client from Cognito and check its callback origin, OAuth flows, token lifetime and revocation before any user is moved.",
  use_when: [
    'A tenant is scheduled for cutover and its app client was created or changed',
    'A cutover smoke test failed on the callback or on sign-out',
  ],
  not_for: [
    'Creating the user pool or the app client (that is infrastructure code and needs review)',
    'Changing the shared token lifetimes for every tenant',
  ],
  triggers: {
    work_item_labels: ['cognito', 'oidc', 'cutover'], repos: ['orgiq-auth-service'], tools: ['aws'],
    keywords: ['cognito', 'app client', 'callback', 'pkce', 'implicit', 'token', 'cutover'],
  },
  preconditions: [
    'Node 22 or later and the AWS CLI are on the PATH, with read access to the user pool.',
    'You know the pool id (`$POOL_ID`), the client id (`$CLIENT_ID`) and the tenant origin (`$ORIGIN`).',
  ],
  steps: [
    {
      do: "Open this skill's folder so the bundled script resolves.",
      command: { lang: 'bash', text: 'cd ~/.claude/skills/rb-cognito-client-check' },
      expect: '`ls` to list `scripts` and `data`.',
    },
    {
      do: "Save the tenant's app client as Cognito reports it.",
      command: { lang: 'bash', text: 'aws cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" > /tmp/app-client.json' },
      expect: 'a JSON file with a `UserPoolClient` object; it holds no secret unless the client has one.',
    },
    {
      do: 'Check the client against what the cutover needs.',
      command: { lang: 'bash', text: 'node scripts/check-app-client.mjs /tmp/app-client.json --origin "$ORIGIN"' },
      expect: 'one `-` line per problem, then `summary: <client>: 0 problem(s)` when it is ready.',
    },
  ],
  verify: [
    {
      check: 'Check the bundled sample client and compare with the recorded findings.',
      command: { lang: 'bash', text: 'node scripts/check-app-client.mjs data/app-client.json --origin https://lumen.example.com | diff - data/expected-findings.txt && echo client-ok' },
    },
  ],
  failure_modes: [
    { symptom: '`AccessDeniedException` from the AWS CLI', cause: 'Your role cannot read the user pool', response: 'Ask the auth service owner for read access; do not borrow a deploy role' },
    { symptom: 'The implicit flow is allowed', cause: 'The client was copied from the shim era', response: 'Change it in the infrastructure code under review, then rerun step 3' },
  ],
  rollback: [
    { do: 'Delete the saved client description.', command: { lang: 'bash', text: 'rm -f /tmp/app-client.json' } },
  ],
  notes: 'The sample is the lumen client as first created: the implicit flow was still allowed, which would have put tokens in the browser. The BFF holds tokens server-side, so the code flow is the only one a tenant needs.',
};
