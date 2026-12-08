// Sign a session cookie for one member of the mock cast, for the local strict
// profile (lib/strict-local.ts, `npm run dev:mock:strict`). That profile has no
// demo identity and no passwordless picker, so this is how a local caller signs
// in: run it with the SAME SESSION_SIGNING_KEY_DEV the server booted with, and
// send the printed value as the `orgiq.session` cookie.
//
//   AUTH_STRICT_LOCAL=true MOCK_AURORA=true SESSION_SIGNING_KEY_DEV=<key> \
//     npx tsx src/scripts/mint-strict-session.ts u-operator [tenant] [role]
//
// Refuses outside the strict profile, and for anyone not in the mock cast.

import { strictLocalMode, strictLocalProblems } from '../lib/strict-local.js';
import { mintSession, signSession } from '../lib/session.js';
import { getUser } from '../providers/identity.js';

const [userId, tenant, role] = process.argv.slice(2);
if (!strictLocalMode()) {
  const why = strictLocalProblems();
  console.error(`mint-strict-session: only under the strict local profile (AUTH_STRICT_LOCAL=true MOCK_AURORA=true)${why.length ? `: ${why.join('; ')}` : ''}`);
  process.exit(2);
}
if (!process.env['SESSION_SIGNING_KEY_DEV']) {
  console.error('mint-strict-session: set SESSION_SIGNING_KEY_DEV to the key the server booted with');
  process.exit(2);
}
if (!userId) {
  console.error('usage: mint-strict-session.ts <user-id> [tenant] [role]');
  process.exit(2);
}
const user = await getUser(userId);
if (!user) {
  console.error(`mint-strict-session: no user '${userId}' in the mock cast`);
  process.exit(1);
}
const session = mintSession(user, user.grants, { ...(tenant && { tenant }), ...(role && { role }) });
if (!session) {
  console.error(`mint-strict-session: '${userId}' holds no grants`);
  process.exit(1);
}
process.stdout.write(`${await signSession(session)}\n`);
