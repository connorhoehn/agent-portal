# Authority, isolation and money at the API

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

Who can read and do what at the API whatever the UI hides: sessions, tenants, roles, other people's objects, money, guest links, and what the server fetches or runs. Scripted with one cookie jar per person against a local mock server.

This area was walked in 3 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Authority (who can read and do what at the API)

### Summary
The server is the gate nearly everywhere this lane looked. A scripted matrix of the routes in `docs/voice-tool-inventory.json` against 20 signed-in people (every role of every tenant) found no route that serves another tenant's data and no write that a lower role could make. The realtime gateway refused every channel outside the caller's tenant and every direct message the caller is not in. Eight items the earlier security run records as fixed are still fixed, and four of its clean checks are still clean. The gaps found are narrower: one Work role reads the people directory of all six tenants, the no-session behaviour cannot be exercised on a local machine, and identity administration cannot be completed on the mock. This lane ran out of budget before money, the routes that fetch or run things, guest links and same-role object ownership: those are not covered and are the real remaining risk.

### Top gaps
1. AU-1 A Work hr-admin reads every tenant's people directory: names, email addresses and role grants of people with no Work grant.
2. AU-2 The no-session path cannot be run locally: without the dev flag the server will not boot, and with it every cookie-less caller is a demo identity holding every Work and Assessment role.
3. AU-3 Identity administration cannot be finished on the mock: grant edits and user creation answer 503.
4. AU-4 The approval-decision route looks the approval up before it checks authority, and has no tenant gate.
5. AU-5 Several routes validate parameters before they check authority.

### Findings

#### AU-1: A Work hr-admin reads the people directory of all six tenants
- Severity: major
- Kind: trust
- Where: `GET /api/identity/users`, role hr-admin in Work; `middleware/src/routes/identity.ts:53-56` and `:110-121`
- Evidence: OBSERVED, twice, from fresh sign-ins before and after a server restart. Signed in as the mock's hr-admin, who holds a grant in Work only, the list returned all 38 people. 17 of them hold no Work grant at all, and every row carried the email address and the full grant set for every tenant. The other tenants' user admins are scoped correctly: the Assessment program lead saw 4 people, Pipelines admin 5, Access admin 6, Social admin 27. Writes are scoped correctly for hr-admin (a grant in another tenant was refused with 403).
- Why: `scopedToOwnTenant` returns "no scope" for `hr-admin` as well as for the cross-tenant `admin` (`identity.ts:54`); the comment above it shows this is deliberate. The write path uses a different helper (`offendingTenant`) that exempts only `admin`. The read rule contradicts the rule that tenants are separate products.
- Fix: drop the `hr-admin` exemption in `scopedToOwnTenant`, so hr-admin sees people with a Work grant and only their Work grants; keep the unfiltered list for `admin`. Add the case to the identity route tests. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### AU-2: The no-session path cannot be exercised on a local machine
- Severity: major
- Kind: tests
- Where: `middleware/src/lib/session.ts:452-462` (`demoModeEnabled`), the runtime-profile boot check, the mounts in `middleware/src/index.ts`
- Evidence: OBSERVED. (a) With the mock stores on and `INSECURE_DEV_MODE` removed, the server refuses to start ("POLICY_STORE_ID unset and INSECURE_DEV_MODE is not set: every authorization check would deny"); seen on two separate starts. (b) With the flag on, the only way to run locally, a request with no cookie is the demo identity: `GET /api/session/me` with no cookie answered a signed-in "Demo User" holding every Work and Assessment role including admin, and 165 of the 528 GET routes swept answered 200 with no cookie. Both are deliberate and safe on a loopback bind. READ: 65 of the 121 mounts in `middleware/src/index.ts` carry no gate on the mount line and rely on per-route helpers (for example `socialSubject`, `deckWriteAuthority` and `readableDeck` in `middleware/src/routes/social-deck.ts`). A scripted scan could not classify them. By file name the only fail-closed test found was `middleware/src/lib/__tests__/fail-closed-startup.test.ts`; it was not read, and a route-level anonymous test may exist under another name.
- Why: the demo identity and the local Cedar decision hang on the same flag, so no local configuration decides from the seeds while an anonymous caller stays anonymous.
- Fix: a local strict profile (the dev flag still supplies the seed-based decision and the signing key; a second switch turns the demo identity off), and a matrix test that walks the route inventory with no cookie and expects 401 outside a short named list (health, auth config, the two guest doors, the service plane). Size M. Repo: middleware
- Ledger: new

#### AU-3: Identity administration cannot be completed on the mock
- Severity: major
- Kind: mock-only
- Where: `PUT /api/identity/users/:id/grants`, `POST /api/identity/users`; `middleware/src/routes/identity.ts:135-248` (`auroraMissing`)
- Evidence: OBSERVED, twice, as the Assessment program lead. A grant change for a colleague in the same tenant answered 503 "Aurora not configured — cannot set grants"; creating a user answered 503 "… cannot provision users". The check is not role-specific. The guards that run before the store is touched answer correctly: changing your own grants 403, a grant in another tenant 403, relinking a person outside your tenant 403.
- Why: the read side (`listUsers`, `getUser`) has an in-memory cast for the mock; the write side requires the SQL store, so the handler stops at `auroraMissing`.
- Fix: back `setGrants` and `createUser` with the same in-memory cast under the mock flags, so the user-admin pages work in a demo and the deeper rules (`canGrantAll`, `canEditGrantsOf`) can be walked locally. Size M. Repo: middleware
- Ledger: new (not found by keyword in `docs/ledger.md`)
- Fixed: 1 December, `7b0545d03`. Owner, role, grant and user writes work on the mock; archive, restore and reset are for leads, archive replaces delete, and a reset keeps history, records itself and saves the previous result.

#### AU-4: The approval-decision route answers "not found" before it checks authority
- Severity: minor
- Kind: trust
- Where: `POST /api/observability/approvals/:id/decision`, any signed-in person in any tenant; `middleware/src/routes/approvals.ts:470-536`
- Evidence: OBSERVED, twice. A Social participant with no Work grant got 404 "Approval not found" for an id that does not exist and 403 "Forbidden, action ApproveTransaction" for a seeded pending approval, so the two answers tell an outsider which ids exist. The decision itself was refused for all twelve people tried, across all six tenants; only org-leader holds the action.
- Why: the sibling reads at `approvals.ts:395` and `:402` carry `requireTenant('orgiq')`; the decision route has no tenant gate and runs body validation and the lookup before the Cedar check at `:512`.
- Fix: add `requireTenant('orgiq')` to the route and run the Cedar check before the lookup, or answer 404 for both. Ids are random, so the exposure is small. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-5: Parameter validation runs before the authority check on a handful of routes
- Severity: polish
- Kind: consistency
- Where: `GET|POST /api/assessment/knowledge/doc/proposals` and its `/:proposalId`, `/decision` and `/revision` routes; `GET|PUT|DELETE /api/social/bindings`; `GET /api/social/dms/page-reference`; `POST /api/sdlc/policy-proposals/:id/decide`
- Evidence: OBSERVED in two separate sweeps. People with no grant in the route's tenant (17 of the 20 for the Assessment and Social routes) got 400 with a message naming the missing parameter instead of 403. With valid parameters the Social routes refused correctly (403). The Assessment proposal routes were not driven past the parameter check, so no data exposure was shown there.
- Why: these handlers check the query or body first and resolve the caller afterwards; almost every other route refuses first.
- Fix: move the tenant or grant check to the top of each handler, or onto the mount. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

### Already known
- P-9: the 12-digit cloud account id that P-9 tracks in `infra/` files is also inside bucket names in two mock fixtures, `middleware/src/mock/knowledge-base.ts` and `middleware/src/mock/responses.ts`, and is served by `/api/ingest/stats` and `/api/ingest/storage` to org-leader and hr-admin. P-9's file list does not include them.
- P-5, P-11, P-12, M-5 (money): not re-examined; this lane did not reach the money check.

### Coverage
| Page or flow | Roles walked | Depth (walked / read only / not covered) | Notes |
|---|---|---|---|
| Every GET route in the inventory (528 swept; mock and dev planes excluded) | 20 people (every role of every tenant), the cross-tenant admin, and a cookie-less caller | walked (script, 11,616 requests) | No cross-tenant read. 54 routes answered a role the inventory does not list as a holder. Those read in source are deliberate rules: `readForRolesElseAction` for org-leader and hr-admin on knowledge-base and ingest admin (`middleware/src/index.ts:346,448`), tenant-level reads of environments, SDLC policies and capabilities, identity reads for holders of ManageUsers, and people who also hold a Social grant. The devbox-profile read rule was not read. |
| Every write route, sent by people who should be refused | same 20 | walked (script, 6,020 requests, empty bodies) | All refused except the validation-first routes in AU-4 and AU-5. The only writes that succeeded were Social channel join and leave by people who also hold a Social grant, which is allowed. |
| By-id reads of objects missing from the caller's own list | lowest role of each tenant | walked (script over 101 collections) | One hit, by design: a Work member reads the org-wide skill library through a run reference (`middleware/src/routes/session-briefs.ts:150`; the member holds the action). |
| Realtime gateway `/ws`: join, history, presence subscribe, send | Social participant and moderator, Access requester, Candidates interviewer, Work hr-admin | walked | 11 channels each (other tenants' lobbies, a Work initiative, a Social channel, three direct messages). Everything outside the caller's tenant and every direct message the caller is not in was refused; own-tenant channels worked. |
| Session: masquerade, switching to a role or tenant not held | Work member, Social participant | walked | All 403. |
| Identity administration | Assessment program lead, Work hr-admin | walked | Self-grant, cross-tenant grant and cross-tenant person relink refused. See AU-1 and AU-3. |
| Development switches at boot | n/a | walked | Production with the demo flag refuses to start. Production with mock stores and no dev flag refuses. The demo flag without the dev flag refuses. The built-in signing key is only reachable under the dev flag (`middleware/src/lib/session.ts:264-275`, read). |
| Session cookie, headers, cross-site writes, login brake | n/a | walked | Cookie is `HttpOnly; SameSite=Lax`, 12 hours; no `Secure` on plain HTTP locally, and the production branch (`cookieSecure`) was not examined. API answers carry `nosniff`, frame deny, a `default-src 'none'` policy and a referrer policy, and no `x-powered-by`. A write with a foreign `Origin` or `Origin: null` and a valid cookie got 403. The login brake is 120 a minute under the dev flag and 15 otherwise (`middleware/src/routes/session.ts:51-56`). |
| Earlier findings recorded as fixed, and earlier clean checks | n/a | walked and read | Still fixed (8): a tenant admin granting itself admin; relinking any user's person record; lab reads open to other tenants; the demo flag alone opening an admin identity; the built-in signing key outside dev mode (read, plus the boot refusal); upsert overwriting an existing user (read: now a 409); channel authority on the gateway; security headers. Still clean (4): masquerade, the origin allowlist, cross-tenant grant writes, the picker outside demo mode (read). |
| No session, every route | n/a | read only | See AU-2. |

### Not covered
- Money (check 6): whether agent work can start unpaid or over budget, whether holds are released on every error path, and whether the budget endpoints, spend-by-bot and the hold ledger agree. Not started. This is the largest hole in this lane.
- What the server fetches or runs (check 7): two places start a process on the host and were only located, not reviewed: `middleware/src/mock/runbooks-tools-demo.ts:190` (the mock skills-demo director runs a shipped verify command through a shell, started from the mock scenario plane) and `middleware/src/lib/interviews/runs/docker-executor.ts` (candidate code runs). URL-fetching routes, user-influenced file paths, user text rendered into HTML or SVG, local compute, runbooks and pipelines were not examined.
- Guest tokens: candidate invite links (`/api/interview-invite`, 22 routes including the guest realtime token and candidate runs), upload drop links (`/api/drop`) and join links were not exercised. In the only configuration that runs locally a guest without a staff cookie falls back to the demo identity (AU-2), so this needs the strict profile first.
- Other people's objects within one tenant and role (check 4): only the list-versus-read comparison ran. Not tried: one member against another's saved searches, notes, drafts, voice sessions, chat-command runs, decks, recordings and local-compute jobs; one interviewer against another's candidates; chat messages and pins read by channel name over HTTP.
- Earlier fixes not re-checked: local-compute job targeting, shell injection through a job's repo field, the ingest upload prefix allowlist, legacy service-auth headers.
- Writes by roles that are allowed, and whether each then checks the object: left to the existing `initiative-scope-matrix.test.ts`.
- The service and dev planes: `/internal/*` (39 routes), `/api/__mock/*` writes and `/api/dev/*`. `GET /api/__mock/state` answers any signed-in person from any tenant while mock flags are on; its write gate was not exercised.
- Remaining development switches: a dev-mode server on a non-loopback bind, the `Secure` cookie flag and limiter values in production, cross-site protection beyond the origin check.
- Cloud-backed stores: row-level tenant scoping in SQL and the managed policy store. Everything above is the mock.
- Event streams were opened and closed, not read.

## Authority, part 2 (money and guest links)

### Summary
The spend brakes work where they are wired: a refusal is plain, says no work was started, and leaves no hold. Holds were given back on every exit walked, including the timeout. No other tenant's role can read or change any money route. The serious gap is underneath: in the default read mode an initiative's "spent" and its brake count bot runs only, so the Budgets page, the Initiatives header and the footer ticker disagree with the spend report, and work starts past a hard cap. Turning the ledger read mode on fixes that and exposes a second fault: Work's budget summary then counts the Candidates tenant's spend. A program owner can also rewrite anyone's personal budget. Guest links are well built: the candidate link opened nothing of another candidate's or the staff's, at the API or the gateway. The gaps there are a share link that leads nowhere and an upload link that carries its token in the URL.

### Top gaps
1. AU-6 Initiative budgets and their brake count bot runs only in the default read mode.
2. AU-8 A program owner can set, replace or delete anyone's personal budget.
3. AU-7 In ledger read mode the Work budget summary counts every tenant's ledger rows.
4. AU-12 A recording share link is offered that this app does not serve, list or revoke.
5. AU-9 The mock agent stream reports no usage, so chats leave unknown-cost rows and 20-minute holds.
6. AU-10 The Cost page shows dollars to roles the spend report withholds them from, and never meets the ledger.
7. AU-11 The upload link token travels in the URL, and the body is read before the token is checked.
8. AU-13 The candidate's room answer carries the lead's internal user id.
9. AU-14 A throw between the voice hold and the session row leaves the hold open until expiry.

### Findings

#### AU-6: Initiative budgets and their brake count bot runs only in the default read mode
- Severity: major
- Kind: money
- Where: `GET /api/budgets`, every route that calls `reserveSpend` with an initiative; `middleware/src/providers/spend-ledger.ts:453-458`, `middleware/src/providers/budgets.ts:1103-1112`, `:1150-1166`, `:1181`; `infra/lib/middleware-service-stack.ts:1125-1126`
- Evidence: OBSERVED twice, on two fresh servers. One seeded initiative shows $8.18 spent on the budget routes and $12.45 in the spend report; the $4.27 gap is its box tasks. Org-wide, the budget summary says $37.22 and the report $44.38. With that initiative's allocation set to $9 (hard cap $11.25), an agent chat scoped to it started with no confirmation, although the ledger already showed $12.45. READ: the budget gate reads the bot-run query unless the mode is `ledger`; the mode defaults to `off`; the deploy stack sets two other spend switches and not this one.
- Why: the ledger migration stopped at its first step. Agent chats, deck drafting, summaries, voice and box tasks are held and booked in the ledger, but the reader the brake uses still sums bot runs. Their money counts while the hold is open and vanishes from the brake when it settles.
- Fix: run the documented backfill and one dual-read pass, then set the ledger mode in the local mock script and the deploy stack; fix AU-7 in the same change. Size M. Repo: middleware (and infra)
- Ledger: new (P-5 asks for the spend map to be reconciled; it does not name the read mode)
- Fixed: 1 December, `99f61aa95`. Budgets and their brake read the spend ledger; the summary leaves out other tenants' spend; headers show one month total with an unattributed line; the Budgets table shows the reserve.

#### AU-7: In ledger read mode the Work budget summary counts every tenant's ledger rows
- Severity: major (latent until the mode is switched, which AU-6 asks for)
- Kind: trust
- Where: `GET /api/budgets` `summary`, roles org-leader, hr-admin, program-owner; `middleware/src/providers/budgets.ts:1547`, `:1620-1636` (SQL), `:1519-1530` (mock)
- Evidence: OBSERVED on a server started in ledger mode, in two separate reads. The summary total was $61.39 with a "by trigger" group of $17.01 over 32 interview entries. The same person's spend report said $44.38, and the budget rows summed to $43.46. $61.39 is the figure only the cross-tenant admin is meant to see. READ: the summary sums the ledger with a date filter only; the report excludes the interviews source (`middleware/src/providers/spend-report.ts:58-62`).
- Why: the summary was written when the ledger held only Work sources.
- Fix: apply the report's source filter in the ledger summary and its mock branch, and add a test that the summary equals the report's total for the same period. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Budgets and their brake read the spend ledger; the summary leaves out other tenants' spend; headers show one month total with an unattributed line; the Budgets table shows the reserve.

#### AU-8: A program owner can set, replace or delete anyone's personal budget
- Severity: major
- Kind: trust
- Where: `PUT` and `DELETE /api/user-budgets/:userId`, role program-owner; `middleware/src/routes/user-budgets.ts:27-28`, `:83-111`, `:113-120`
- Evidence: OBSERVED twice, from fresh sign-ins on two servers. The mock's program owner gave the org leader a $1 budget with a $1 hard cap; the org leader's agent chat and voice session were then refused at the hard cap until the row was removed. The same person deleted a budget another holder had set. Their own budget was refused, and so was an initiative budget they do not own.
- Why: the write gate is the budget action plus "not yourself". Initiative budgets add an ownership check; personal budgets have none, so a role scoped to its own initiatives has org-wide reach here.
- Fix: limit a program owner's personal-budget writes to people on initiatives they own, or reserve them to org-wide roles; never let a holder lower or delete the budget of a higher role. Size S to M. Repo: middleware
- Ledger: new (P-8 lists "program-owner scope" among open authority decisions; it does not name this route)
- Fixed: 1 December, `e23bf6199`. Every by-id registry route checks the entry's tenant; a program owner writes personal budgets only for people on initiatives they own.

#### AU-9: The mock agent stream reports no usage, so chats leave unknown-cost rows and 20-minute holds
- Severity: minor
- Kind: mock-only
- Where: `POST /api/agents/:agentId/invoke` on the mock; `middleware/src/routes/agents.ts:675-690`, `middleware/src/providers/spend-holds.ts:401-420`
- Evidence: OBSERVED. Each chat scoped to an initiative added one ledger row with no cost and one $0.05 hold that stayed open for 20 minutes. Ten chats left $0.45 "in flight" and ten unknown-cost rows on the Budgets and personal-budget views. The mock also ran a full answer for an agent id that does not exist and for a request with no message. READ: real agents put usage on their final event, so a real chat settles its hold.
- Why: a ledger row with no known cost leaves its hold until expiry, by design; the mock stream never carries a usage block.
- Fix: have the mock's final event carry usage, and refuse an unknown agent id as the real runtime would. Size S. Repo: middleware
- Ledger: new (A-9 notes the mock world has no unknown-cost row; here they are made live)
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

#### AU-10: The Cost page shows dollars to roles the spend report withholds them from, and never meets the ledger
- Severity: minor
- Kind: trust
- Where: `GET /api/observability/cost/summary`, roles member and sme; `middleware/src/index.ts:545`, `middleware/src/routes/spend-report.ts:54-76`
- Evidence: OBSERVED. A Work member's spend report had its dollar fields withheld and showed only their own row. The same member read the Cost summary: an org total, cost per agent and per model, and the most expensive invocations with the first words of each prompt. The page's total ($0.40 over about 340 invocations) is priced from traces; none of it is in the ledger or any budget. On the mock the invocation count rose with this lane's chats while the total stayed the same, and the ledger booked those chats as unknown cost.
- Why: two stores price the same chat, and the Cost page sits behind the observability gate, not the budget tier.
- Fix: decide the tier for the Cost page; label its figures as token estimates, or read the booked row for each invocation. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

#### AU-11: The upload link token travels in the URL, and the body is read before the token is checked
- Severity: minor
- Kind: trust
- Where: `GET /api/drop/:token`, `POST /api/drop/:token/upload`, portal route `drop/:token`; `middleware/src/routes/drop.ts:53-60`, `:63-92`
- Evidence: OBSERVED. The link's answer carried no `no-store` header and a referrer policy that sends the full path to same-origin pages. A request with a made-up token and a 2 MB body was refused only after the body arrived. READ: the body parser accepts up to 50 MB ahead of the token lookup. The candidate link does this differently: its token rides in the URL fragment and is exchanged once by POST.
- Why: the drop link predates the invite design and was not brought in line.
- Fix: move the token to the fragment and a header or exchange, add `no-store` and `no-referrer`, and look the link up before reading the body. Size S to M. Repo: middleware and portal
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-12: A recording share link is offered that this app does not serve, list or revoke
- Severity: major
- Kind: dead-end
- Where: Social recordings, role community-admin; `middleware/src/providers/social-platform.ts:633-644`, `middleware/src/routes/social.ts:533`, `portal/src/pages/social/RecordingsPane.tsx:56-58`
- Evidence: OBSERVED twice. Sharing a recording answered 201 with a link valid for seven days. Following it answered 404, and there is no route to list or withdraw a share. READ: no portal route and no middleware route serves the share path. With the platform backend the link is minted by another service; whether anything routes that path there was not checked.
- Why: the create half was built and the open, list and revoke halves were not.
- Fix: serve the link from a guest page scoped to one recording, or remove the control until it exists; add list and revoke beside it. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 1 December, `5b3546fa9`. A shared file opens or downloads; a deleted message's file is gone for everyone; a refused file is refused when picked; the recording Share control is removed until a guest page exists.

#### AU-13: The candidate's room answer carries the lead's internal user id
- Severity: polish
- Kind: trust
- Where: `GET /api/interview-invite/room`, admitted guest; `middleware/src/routes/interview-invite.ts:229-251`
- Evidence: OBSERVED twice. The room answer for an admitted candidate included the lead interviewer's internal user id as the call id. The lead's name is shown on purpose; the id is not needed by a person.
- Why: the lead's call is keyed by the staff user id.
- Fix: hand the guest an opaque call reference. Size S. Repo: middleware
- Ledger: new

#### AU-14: A throw between the voice hold and the session row leaves the hold open until expiry
- Severity: polish
- Kind: money
- Where: `middleware/src/routes/voice.ts:308-317`
- Evidence: READ only. After the hold is taken, the tool list and the caller's voice settings are loaded outside the `try` that releases the hold. Every other exit of that route releases it. Not reproduced: the mock store has no failing branch.
- Why: the release wraps the insert only.
- Fix: widen the `try` to start right after the hold. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `210d686d7`. A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.

### Already known
- P-5: the spend map is stale in both directions. Agent chat and summarise are now held and booked (`middleware/src/routes/agents.ts:349`, `middleware/src/lib/conversation-summarize.ts:288`). Still unheld and unbooked: the plan step, the assessment drafter, the conversation artifact drafter, the harness case invoke and replay. Replay was observed: 200, no hold, no row. All twelve direct model calls still book with no person or initiative.
- P-12: the assessment dispatcher has no hold (`middleware/src/lib/assessment-dispatcher.ts:67`); read only.
- M-5: Milo's transcription, speech and Decide spend was not driven.
- P-11: the zero hold for a reply into a held machine was not exercised; it needs a box.
- Spend map section 1f: unattributed spend is allowed. Observed: a member with no personal budget and no initiative scope started agent work with no hold and no brake. Seven of the nine mock spenders have no personal budget.
- AU-2 (first part of this lane): a request carrying the guest cookie never becomes the demo identity (`middleware/src/lib/session.ts:608-615`), so the guest routes can be exercised locally after all.
- C-27 and CI-13: a guest at a staff route answers 401. Observed on twelve staff routes.
- D-4 and D-7: only the middleware's built-in gateway was probed, not the separate gateway image.
- C-3: the candidate code run on the mock used the simulated runner.

### Coverage
| Page or flow | Roles walked | Depth (walked / read only / not covered) | Notes |
|---|---|---|---|
| Money reads and writes: budgets, lines, grants, limits, personal budgets, my spend, spend report and entries, kill switches, Cost summary | 21 people (every role of every tenant, plus the admin) | walked (12 reads and 8 writes each) | No other tenant reads or changes anything. Member and sme get the withheld report. See AU-8, AU-10. |
| Limits: initiative allocation and hard cap, personal budget and hard cap | org-leader, sme | walked | Soft limit answers 409 with the reason and a confirm flag; the spender may confirm past their own budget up to the cap. Hard cap answers 403 "No work was started". No hold is left by a refusal. |
| Hold exits | org-leader, sme, member, guest | walked | Success settles (voice close, candidate run, marketplace run). Refusal leaves no row. A thrown error releases. A client disconnect books an unknown-cost row and keeps the hold. Timeout: a hold was closed 14 seconds after its 20-minute expiry. Closing twice changes nothing. |
| Totals across surfaces, both read modes | org-leader, admin | walked (script) | Personal budgets equal the report by person. Floor plus discretionary equals total on all 14 rows. See AU-6, AU-7. |
| Paid work started on the mock | Work, Candidates guest | walked: agent chat, voice, marketplace run, candidate code run, replay | Summarise, drafts, assessment, pipelines, harness and canary reached validation only. |
| Candidate invite link | recruiter, interviewer, hiring-manager, two guests | walked | READ: 32 random bytes, stored hashed, carried in the URL fragment, exchanged by POST for an HttpOnly, SameSite=Strict cookie scoped to the invite path. Lives until 24 hours after the scheduled time, 14 days if unscheduled, 30 days at most. Revocable by the recruiter; a re-issue kills the old link. Not single-use by design: each opening replaces the session and starts un-admitted. OBSERVED: before admission only the interview summary, consent, knock and admission answer. After admission the room and the interview's own runs open. Another candidate's run, another call's read marks and every staff route were refused. |
| Guest realtime token and gateway | guest | walked | 10-minute token with no tenants and the guest role. Before admission every channel was denied. After admission only the guest's own interview channel opened. |
| Upload drop link | hr-admin, admin, outsider | walked | READ: 32 random bytes, stored hashed, 72 hours by default and 30 days at most, a file-count and size limit, revocable. OBSERVED: only hr-admin and admin create one; file limit, type list, revoke and path cleaning all held; write-only for the recipient. See AU-11. |
| Recording share link | community-admin | walked | See AU-12. |
| Meeting join links | n/a | read only | No tokenized join link exists; meetings are joined by signed-in staff. |

### Not covered
- Box tasks, queued jobs, local compute and the code interpreter: they need a person with the devbox action and a running box.
- The assessment drafter and runs, pipelines runs, deck proposals, summarise and drafting were not driven past validation; their state is read from code only.
- Meeting assistant sessions and Milo spend: need a live call.
- Candidate captions (flag off), the media seat (needs the social stack), the guest Milo request and pad events.
- Whether two uploads with the same name on the same day overwrite each other in the landing zone.
- The Initiatives list figure at the API in ledger mode.
- The separate gateway image, the platform backend for recordings, and every cloud-backed store.
- Fail-closed behaviour when the hold store or budget state cannot be read.

## Authority, surfaces (what the server fetches, writes, renders and runs; peers; service planes)

### Summary
Ownership between same-role peers holds almost everywhere: saved searches, voice sessions, command runs in a direct message, pins, recordings, calls, chat files, interviewers' candidates and private notes, paired machines and initiative-scoped writes all refused the peer. The four earlier fixes that had not been re-checked still hold. The gaps are at the edges. The knowledge-base registry lets a Work hr-admin read, write and delete another tenant's knowledge base by id. The shared job queue lets someone other than the owner put a cancelled job back on that person's machine. Two findings in this pass are withheld until they are fixed. No route was found that runs caller-supplied commands on the server, and no deck or chat text reaches server-built markup.

### Top gaps
1. AU-25 A Work hr-admin reads, uploads into, renames and deletes another tenant's knowledge base through the per-id and per-slug registry routes.
2. AU-21 A job its owner cancelled on their own paired machine can be put back on that machine by a same-role peer or an org leader.
3. AU-31 The sign-in callback wrote its `error` value into an HTML answer (fixed).
4. AU-20 A development-mode server accepted any Host name (fixed).
5. AU-24 A local machine run has a wider blast radius than the job implies: jobs with no repository run where the worker was started, and checkouts are shared by repository name.
6. AU-22 Every Work member reads the prompt of another person's machine job, and an SME peer can cancel it.
7. AU-26 The interactive browser takes any URL and scheme, while the crawlers refuse non-public destinations.
8. AU-23 The mock devbox workspace path is built from a session id that is only length-checked, and the delete is recursive.
9. AU-28 An agent project accepts a repository name with dot segments, so its checkout path leaves the workspace.
10. AU-30 A control character in deck text is written raw into the exported PowerPoint, whose XML is then not well formed.

### Findings

#### AU-20: A development-mode server accepted any Host name
- Severity: major
- Kind: trust
- Where: every route on a development-mode server; `middleware/src/lib/browser-origin.ts`
- Evidence: OBSERVED, twice. A development-mode server accepted any Host header and treated an Origin that matched that Host as its own, so a web page whose host name pointed at the local machine could act as the demo identity.
- Fix: done. A development server now answers only to its own host names, and browser origins are checked only against the configured public origins, never the request's Host. Size S. Repo: middleware
- Fixed: 1 December, `e23bf6199`.
- Ledger: was row P-21

#### AU-21: A job cancelled on one person's paired machine can be put back on it by someone else
- Severity: major
- Kind: trust
- Where: `POST /api/work/jobs/:id/requeue`, Work roles sme and org-leader; `middleware/src/routes/work.ts:365-392`
- Evidence: OBSERVED, three runs with fresh pairings. One SME handed a task to their own paired machine and cancelled it. A second SME, who does not own the machine, requeued it (201); the copy kept the first person's machine id and named the second person as requester. An org leader got the same answer; a member was refused (403). The machine's next claim, made with its own token, received the requeued job. No worker was attached, so nothing ran.
- Why: requeue copies the dead job's payload, machine id included (`requeueJob`, `middleware/src/providers/agent-jobs.ts:406`). For a job with no initiative it asks only for org-leader or ManageDevbox. Both enqueue routes do check that the caller owns the machine (`ownedNode`, `middleware/src/routes/local-compute.ts:1437-1443`); requeue never does. The prompt is the owner's own, unchanged, but it runs on their computer after they stopped it.
- Fix: for a job addressed to a machine, let only the machine's owner requeue it, or drop the machine address when anyone else does. Add the case to the local-compute targeting tests. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `6200e7aa8`. Only a machine's owner can put a job back on it; a machine job's prompt and output are read by its owner, its requester and the trace roles; each job runs in its own fresh folder.

#### AU-22: Every Work member reads another person's machine-job prompt, and an SME peer can cancel it
- Severity: minor
- Kind: trust
- Where: `GET /api/work/jobs`, `GET /api/work/jobs/:id`, `DELETE /api/work/jobs/:id`; `middleware/src/routes/work.ts:194-204` and `:394-402`
- Evidence: OBSERVED, twice with the roles swapped. A member and an SME read the full prompt of a task another person had handed to their own machine, in the list and by id. The SME peer then cancelled the queued job (200). Other tenants were refused (403). By contrast the machine itself is owner-only: its log, rename, removal and work routes answered the same peer 404.
- Why: the queue's list and read have no owner or machine filter, and cancel checks the action plus initiative scope only when the job serves an initiative.
- Fix: decide whether a personal machine job belongs on the shared queue. If it stays, hide its prompt from everyone but its owner and stewards, and apply the owner rule to cancel. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `6200e7aa8`. Only a machine's owner can put a job back on it; a machine job's prompt and output are read by its owner, its requester and the trace roles; each job runs in its own fresh folder.

#### AU-23: The mock devbox workspace path is built from a session id that is only length-checked
- Severity: minor
- Kind: mock-only
- Where: `/internal/devbox/:sessionId/*` on a server with the mock agent runtime; `middleware/src/routes/internal-devbox.ts:150-157`, `middleware/src/mock/devbox-agent-loop.ts:82-96`, `middleware/src/lib/devbox-files.ts:59-81`
- Evidence: READ, plus a read-only function-level check run twice. A session id containing parent-directory segments resolved the workspace outside the mock folder, and the file listing returned the entries of the folder it pointed at. The HTTP route was not exercised: the plane needs a service signature and answered 503 on the local server, with no development bypass. The delete was never called.
- Why: the id is joined into a path under the temp folder with no shape check, and the session delete removes that folder recursively (`devbox-agent-loop.ts:95`). A holder of the service credential on a mock-backed server could list or remove folders outside the workspace.
- Fix: accept only the shape `POST /sessions` mints, and assert the resolved path stays inside the mock root before list, read, write and delete. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-24: A local machine run reaches further than the job implies
- Severity: major
- Kind: trust
- Where: `tools/local-compute-worker.mjs:733-761`, `tools/local-compute-policy.mjs:18-29`, `tools/local-compute-skills.mjs:13-16`
- Evidence: READ; the lines were verified by a second read, and nothing was run (it needs a real worker, git and the network).
- Why: three separate behaviours.
  - A job with no repository runs in the directory the worker was started from, with file edits and writes allowed (`local-compute-worker.mjs:734`). The prompt can be a work item's text, written by someone else.
  - The checkout folder is the repository's base name. An existing folder is reset, cleaned and pulled without comparing its origin with the job's repository (`:739-753`), so a fork and its upstream share one folder and a job can run in the wrong repository.
  - The run honours the cloned repository's own project settings, and the default tool list includes that repository's test commands, which run as the machine's user.
- Fix: run repository-less jobs in a fresh empty folder; name checkouts by host, owner and name and verify the origin before reuse; decide whether project settings from a cloned repository should load at all. Size M. Repo: other (the worker in `tools/`)
- Ledger: new
- Fixed: 1 December, `6200e7aa8`. Only a machine's owner can put a job back on it; a machine job's prompt and output are read by its owner, its requester and the trace roles; each job runs in its own fresh folder.

#### AU-25: The knowledge-base registry's per-id and per-slug routes cross tenants
- Severity: major
- Kind: trust
- Where: `/api/admin/kb-registry/:id` and its sub-routes, `/api/admin/kb-registry/upload-links`, `/api/ingest/queue?kbSlug=`; role hr-admin in Work; `middleware/src/routes/kb-admin.ts:385-420`, `:429-457`, `:461-530`, `middleware/src/routes/ingest.ts:181`
- Evidence: OBSERVED, twice, each time on a fresh knowledge base registered to the Assessment tenant. The Work hr-admin's own list did not show it. By its id or slug the same person:
  - created an upload link (201); a file was then uploaded through that link with no session (200);
  - listed its landing zone and uploaded into it (200);
  - read the link's files and its queue statistics (200);
  - renamed it (200) and deleted it (200, "deprovisioning started").
- Fixed: 1 December, `e23bf6199`. Every by-id registry route checks the entry's tenant; a program owner writes personal budgets only for people on initiatives they own.

  Assessment's own program lead cannot reach the registry at all (403). The three seeded knowledge bases all belong to Work, so the target had to be created for the test.
- Why: the list and create routes take the tenant from the session (`kb-admin.ts:246-253`, with the comment "Tenant scope comes from the session, never the client"). The routes that look an entry up by id or slug never compare its tenant with the caller's. The mount (`middleware/src/index.ts:346`) is a role gate only.
- Fix: one helper that loads the entry and answers not-found unless its tenant is the caller's (any tenant for the cross-tenant admin), used by every by-id and by-slug route, the read-only ones included. Add a cross-tenant case to the registry tests. Size S. Repo: middleware
- Ledger: new (P-3 covers the per-tenant data source migration, not this)

#### AU-26: The interactive browser takes any URL, while the crawlers refuse non-public destinations
- Severity: minor
- Kind: trust
- Where: `POST /api/capabilities/browser-sessions` and `/:sessionId/navigate`, holders of ManageDevbox; `middleware/src/routes/capabilities.ts:166-178` and `:220-224`
- Evidence: OBSERVED, as two different people. Eleven destinations were each accepted (201) and recorded as the session's current URL: the cloud metadata address, loopback in five spellings, two private ranges, and the `file:` and `gopher:` schemes. The mock browser only records the URL; nothing was fetched. The same destinations were refused on both crawl routes and failed inside the survey job with the guard's message. READ: the web question route in the same file (`:311`) takes a URL too.
- Why: the crawler and survey call `assertPublicWebTarget` and insist on a public browser (`middleware/src/lib/crawler.ts:185-186`, `middleware/src/lib/site-survey.ts:566-567`). The interactive path hands the caller's URL straight to the browser. The real exposure depends on where the managed browser sits: deployed as a public-network browser it is small; pointed at a private network it is a full read.
- Fix: run the same guard and an http/https allowlist on session start, navigate and web question. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-27: A refused crawl destination answers 500
- Severity: minor
- Kind: broken
- Where: `POST /api/capabilities/browser/crawl`, `POST /api/ingest/crawl`
- Evidence: OBSERVED, two people, eleven destinations each: every refusal was `500 {"error":"Internal server error"}`. The server log shows the guard's own error ("Non-public crawl address is forbidden") arriving unhandled. The survey route answers 202 for the same input and reports the failure only inside the finished job.
- Why: the guard throws a plain error (`middleware/src/lib/public-web-fetch.ts:35`, reached from `crawler.ts:185`) that the routes do not map to a client error.
- Fix: throw the validation error type, so the caller sees a 400 with the reason; refuse the survey at the door the same way. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-28: An agent project accepts a repository name with dot segments
- Severity: minor
- Kind: trust
- Where: `POST /api/agent-projects`, holders of ManageDevbox; `middleware/src/routes/agent-projects.ts:55-57`, `middleware/src/providers/agent-projects.ts:227-230` and `:258-268`
- Evidence: OBSERVED, twice. A repository name whose second part is a parent-directory segment was accepted (201), and the project list then showed its checkout path as the parent of the workspace. READ: the clone command is a shell string that begins by removing the checkout path. It runs inside the caller's own devbox, where they already hold a shell, so the damage stays in that box. The probe project was removed.
- Why: the route checks only an owner/name shape. Local compute already has a stricter rule (`normaliseRepo`), which refused all 28 hostile values tried on the job route.
- Fix: validate with the same rule (no segment made of dots or starting with a dash), and build the clone as an argument list. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-29: A development-mode server binds any address it is told to, with no second switch and no warning
- Severity: minor
- Kind: trust
- Where: `middleware/src/lib/bind-host.ts:12-16`
- Evidence: READ, plus a function-level check run twice. With the development flag and `BIND_HOST=0.0.0.0` the helper returned `0.0.0.0` and printed nothing; no other code reads the variable. A real non-loopback bind was not tried, to keep this lane's server off the network. The compose file is safe as written: every port is published on the loopback address.
- Why: the development flag hands out the demo identity and opens the unconfigured service planes, and `BIND_HOST` alone moves that onto the network. The realtime gateway service in the same compose file needs a second explicit flag before it will do the same (`docker-compose.yml:195`).
- Fix: under the development flag, refuse a non-loopback `BIND_HOST` unless a second flag acknowledges it, and print a warning when it is set. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-30: A control character in deck text breaks the exported PowerPoint
- Severity: minor
- Kind: broken
- Where: `POST /api/initiative-decks/:id/revisions`, then `GET …/revisions/:rid/file?format=pptx`; the deck spec validation in realtime-modules (`deck/DeckSpec.js:185` in the installed build)
- Evidence: OBSERVED, twice on fresh decks. A revision whose title held a control character was saved (201). In the downloaded file both `docProps/core.xml` and `ppt/slides/slide1.xml` held the raw byte, and an XML checker rejected both parts as not well formed. Whether PowerPoint refuses or repairs the file was not tried.
- Why: the spec caps length but removes nothing, and the PowerPoint writer escapes only the five markup characters. Text pasted from a terminal or a PDF can carry such characters.
- Fix: strip control characters other than tab and line breaks when a spec is validated. Size S. Repo: realtime-modules
- Ledger: new
- Fixed: 1 December, `a081c47f2`. Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.

#### AU-31: The sign-in callback wrote its `error` value into an HTML answer
- Severity: major
- Kind: trust
- Where: `GET /api/auth/callback`, only when single sign-on is configured; `middleware/src/routes/auth.ts`
- Evidence: OBSERVED, twice, on a server with a dummy single sign-on configuration. The callback wrote the identity provider's `error` value into an HTML answer without escaping it.
- Fix: done. The callback answers in plain text and names only standard OAuth error codes, and the API's content policy adds `form-action 'none'` and `base-uri 'none'`. Size S. Repo: middleware
- Fixed: 1 December, `e23bf6199`.
- Ledger: was row P-21

### Already known
- P-9: the bucket name that carries the cloud account number also appears in the answers of `/api/ingest/upload` and `/api/ingest/queue` on the mock.
- AU-2 (first authority pass): on a development server a caller with no cookie is the demo identity. AU-29 is about who can reach that server; AU-2 is about not being able to test without it.
- AU-5 (first authority pass): the same validation-before-authority order shows on the internal compute-capabilities plane, where an empty body gets 400 before the credential check. Nothing is exposed.

### Coverage
| Page or flow | Roles walked | Depth (walked / read only / not covered) | Notes |
|---|---|---|---|
| Saved searches, voice sessions, pins by channel | two Work members; org-leader and admin on voice | walked | Peer rename and delete 404. A voice session is unreadable by id to a peer, an org leader and the admin. Pins refuse non-members. |
| Command runs, pins, recordings, calls in a direct message | two Social participants, moderator | walked | All 403 or 404 for the non-member. The generic gateway proxy routes are retired (410). |
| Chat files by channel name over HTTP | four people, four channels, twice | walked | Non-members 403, other tenants 404. Upload and download rules read only. |
| Interviewer against another interviewer | two interviewers, recruiter, hiring manager | walked | 127 of 128 probes refused. The one success is the documented recap rule (`middleware/src/routes/interviews/recap.ts:8-16`). Private notes stay with their author. |
| Initiative member against an initiative they are not on | two members, two SMEs, program owner | walked | Decks, workspace documents and owner or contributor changes refuse the non-member. Reads are tenant-wide by design. One refusal message has a doubled word. |
| Local compute: pairing, machines, job targeting | two members, two SMEs, org-leader | walked | A peer cannot read a pairing code, read the log, rename, remove or address work to another's machine. Re-claiming a machine id yields a fresh id. Codes are single use. See AU-21, AU-22. |
| Job repository field | SME | walked | 28 hostile values refused at the route. The worker's use of argument lists was read. |
| Assessment decks and feedback, capability sessions | two assessors, two members | walked | Team-shared by design; members cannot write capability sessions. |
| Ingest upload prefix and file name | admin, hr-admin, four lower roles | walked | Exact-match prefix list holds against 13 variants; file names are reduced to a safe base name. |
| Crawl, survey, interactive browser destinations | admin, SME | walked | Crawl and survey refuse before connecting. See AU-26, AU-27. |
| Deck preview and exports | SME | walked | The preview's image markup is a bitmap wrapper with no user text. Exports are attachments with a slugged name and `nosniff`. See AU-30. |
| Mock control plane and development call plane | no cookie, low role, foreign origins | walked | Open to any local caller in development mode, by design. They close with the shared secret (401, twice) and are off in production or without mock stores (read). |
| Mock demo director that starts a shell | n/a | read only | Runs one command taken from a code constant after a hash check; started only from the mock control plane. |
| Service planes under `/internal` | no cookie | walked and read | Devbox and document-grants answer 503 with no secret, even in development mode. Compute-capabilities needs a signature. |
| Legacy service headers | n/a | walked | With a secret set, a static header carrying the right secret is refused on the signed routes (401, twice). |
| Candidate code runs | n/a | read only | Container flags, limits and submit rules read; nothing executed. |
| Portal rendering sinks | n/a | read only | Chat HTML allowlist, markdown renderer and link filter read; nothing driven in a browser. |

### Not covered
- A real worker run: AU-24 is from reading. Whether a cloned repository's hooks fire in a non-interactive run is unverified.
- The internal devbox plane over HTTP (needs the service secret and a signed request), and whether its file read serves a box's HTML file inline.
- Production and strict configurations: a server without the development flag will not start locally, so production gating of the planes rests on reading plus the secret-set runs.
- The portal in a browser. Three reader claims are unverified: links in shared documents are filtered by a short deny list, the project page opens a repository URL with no scheme check (no route sends that field today), and the embed defaults of the drawing canvas.
- The proxied recording routes against the real platform service: a dot-segment id may reach a different upstream path. This needs the Docker social profile.
- Candidate code execution and the guest invite routes (the money and guest-links pass has the latter).
- Python agents' outbound calls, the realtime gateway's own repository, and cloud-backed stores.
- Access peers (the mock has one requester) and Pipelines decks (need a finished run).
- Whether PowerPoint opens the AU-30 file.
