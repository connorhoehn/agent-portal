# Audit of the ledger and the work of 7–8 December 2026

Written 8 December 2026. Seven independent auditors read a frozen snapshot of `main`
(`8683cd9c4`) and the sibling repositories' `origin/main`. They covered about 320 commits
made since the evening of 7 December, the 34 ledger rows deleted as done in that time, and
the releases of ui-components, realtime-modules, managed-nosql-store and
live-video-streaming. They changed nothing. Every finding carries a file and line or a
command, and is marked confirmed (seen) or suspected (not fully proven).

## Verdict

The work is real: the features exist, the designs are mostly sound, and the areas the
auditors read closely for authority (guest links, deck pictures, Pipelines re-run,
candidate export, the blind rule) held up. But "done" was overstated in four ways.

1. **`main` has had no green CI run since 07:40Z on 8 December.** Two of 51 runs were
   green; 251 commits followed the last one. The local merge check that every merge
   passed leaves out most of what CI runs, so the two failing steps were never seen.
2. **Four blockers reached `main`:** one privacy defect, two money defects in the meeting
   assistant, and one code-execution path on paired machines.
3. **Ledger rows were deleted with work still attached.** Rows went out with named
   leftovers, with walks their own text said were never done, and in one case 31 seconds
   after the gate they depended on was committed (it has failed ever since).
4. **Nothing written for SQL or DynamoDB in the period has run against a database.**
   Docker was down locally, and the CI step that would have run the durable stores was
   skipped on every run because an earlier step failed.

## Counts

| Auditor | Dimension | Blocker | High | Medium | Low |
|---|---|---|---|---|---|
| A | Is the ledger true | 0 | 8 | 8 | 1 |
| B | Authority on new routes | 1 | 0 | 8 | 4 |
| C | Milo, calls and money | 3 | 2 | 6 | 5 |
| D | Data layer, mock against real | 0 | 4 | 6 | 2 |
| E | Can the green checks be believed | 0 | 5 | 5 | 0 |
| F | Portal frontend | 0 | 0 | 5 | 8 |
| G | Sibling repository releases | 0 | 4 | 6 | 2 |

Several highs are the same fact seen from two sides (the red CI, route coverage, the
library gates), so the distinct count is lower than the sum.

## Blockers

Detail that would help someone exploit a defect is withheld until the fix is on `main`.

| Id | What | Status |
|---|---|---|
| B-1 | The rule that keeps a paired machine's job brief and report to its people is applied on two routes and missing on sibling routes that return the same documents. It also fails open when the job store errors, and its only test uses a stub (B-2, B-3). | Fix in progress (AU-1) |
| C-1 | Every finished Milo call is still billed its listening minutes at the speech-to-speech rate, for a session that no longer exists, on top of the real per-unit costs. `middleware/src/lib/meeting-assistant/spend.ts` `settle`. Reproduced: a 60-minute Work call books an extra $3.00. | Fix in progress (AU-2) |
| C-2 | The per-call request cap does not count every kind of request, so some requests reach a paid model call uncounted, on the inviter's budget. Detail withheld. | Fix in progress (AU-2) |
| C-6 | A paired machine's run can still execute a cloned repository's code as the operator. The flags added for P-30 stop the repository's hooks, settings and skills, which is what P-30 claimed, but not this. Detail withheld. | Fix in progress (AU-4) |

## High findings

**Process and checks**

- **E-1, E-2** `main` CI is red. `node scripts/check-search-writers.mjs` fails: eight Access
  durable-store writers never update the search index. `npm run milo-judge:test` fails at
  `scripts/milo-judge/judge.test.mts:201`: the expected tool lists predate the interview
  room tools. Because the judge step fails first, the shard that runs the durable stores
  against DynamoDB Local is skipped, so those stores have never run against a table. The
  six newly skipped tests are exactly the durable-table tests.
- **E-6** (medium, but the cause) `scripts/merge-check.sh` rewrites the generated files
  instead of comparing them, and does not run: the search-writer check, the Milo judge,
  the story check, doc links, the portal build, the bundle and dev-server checks, the infra
  and Python tests, or any `validate-*.sh`.
- **E-3, A-1 to A-3** The claim made when CI-9 was deleted, "every HTTP route has a test
  that proves who is refused", is not what the scanner measures: it credits a test for
  calling a path. In a 30-route sample, 5 had no refusal assertion. The validator is red at
  the snapshot (6 of 1,110 routes untested, all deck picture and preview routes added four
  hours after the row was deleted) and nothing runs it.
- **E-4** `scripts/validate-interviews.d/E3.findings` gained 39 allowlist rows in a commit
  whose subject names only removals. The footer and required-region rules are exempted on
  all 16 interviews routes, and one table rule went from 4 accepted instances to 24.
- **E-5, G-U1, G-U2, G-R1, A-6** The library versions the portal ships did not pass their
  own repositories' CI. ui-components 2.561.0 and 2.562.0 were tagged and never published:
  the new publish gate has failed every time (a sibling-folder dependency that does not
  exist on a runner, two test files, and a stale export snapshot at the 2.561.0 tag).
  realtime-modules 0.160.1 and 0.161.0 have no green run. D-16 was deleted as done 31
  seconds after its gate was committed.

**Ledger**

- **A-4** S-6 was deleted with four named leftovers. One is a live defect: Social's Milo
  notifications link to Work's `/iq/meetings` (`middleware/src/lib/meeting-assistant/policy.ts:240`).
- **A-5** P-27 (performance reviews reachable by agents on a cloud deploy) was closed on a
  mock proof. No deploy step re-runs the loader or re-ingests the knowledge base, so a
  deployed base may still serve review text.
- **A-7** One commit deleted AT-8, S-6, S-8 and S-12. The Assessment scorecard at phone
  width was handed from AT-8 to S-8 to S-13 and never walked; the page was rebuilt after
  the last time anyone could have looked at it.
- **A-9** Six deleted rows said in their own last text that nobody had looked at the
  result in a browser (CI-9, CO-6, PL-3, S-12, S-2, S-13). None of those walks reached an
  open row. S-12 is a signed-out public page serving a recording and its transcript.

**Data layer**

- **D-1, B-4** `social_recording_shares` has a tenant column and no row-level-security
  policy; `schema/test_row_level_security.py` is red on `main` and CI does not run it.
- **D-2, A-8** `schema/prompt_retire_schema.sql` is in no loader manifest, so off the mock
  a prompt retire fails the old CHECK constraint.
- **D-10** The scoring job's database login has no grant on `review_mentions`, which its
  one scoring query now reads (`agents/scoring/main.py:123-126`,
  `schema/service_roles.sql:122-127`). The middleware login, which should not read it, can.
- **D-5** The durable stores were proven only against managed-nosql-store, never DynamoDB
  Local (see E-2).

**Milo and release gates**

- **C-3** Decide and transcription are paid before, and regardless of, the turn hold. At
  zero budget only the voice stops.
- **C-4** "A simulated eval can no longer release a prompt" (P-23) is true of the label
  only. `decideDeploy` has one caller, a GET that fills a checklist. The routes that move
  a prompt toward traffic pass on structural checks with no eval or a simulated one
  (`middleware/src/lib/prompt-pointers.ts:233-239`).

**Sibling repositories**

- **G-R2** realtime-modules 0.160.0 and 0.160.1 changed the meaning of three exported
  call-dock fields in a minor and a patch, with no breaking marker. Other apps consume
  this library.

## Medium and low findings

One line each; the auditors' files hold the evidence.

**Authority (B).** B-5 Pipelines promote writes only an in-process fixture and has no
author check. B-6 / D-4 the decisions route filters by run and scope after a global limit
of 500. B-10 deck picture routes are tested for one tenant of four. B-11 hollow assertions
in three route tests. B-12 the route scanner file is stored by git as binary, so its
changes cannot be reviewed. B-7 the readable-decks list fails whole on one bad channel
name. B-8 the draft advice route reveals whether the lead has submitted. B-9 (suspected)
deck picture checks trust the first 24 bytes and buffer before the authority check. B-13
one party to a direct call can share its recording outside without the other being told.

**Milo and money (C).** C-5 the eval rate the gates read can be written by the person
releasing. C-7 the isolation tests prove flags are passed, not that they isolate. C-10 an
approved interview question holds its money twice. C-11 a recent fix makes a mis-heard
echo a second request under a bystander's name. C-12 the refused-call count lost three of
four sources in the orchestrator split. C-13 what Milo says for a read is a sentence the
asker's browser sent (by design; for the owner's eye). C-8 the cap admits one request
more than its number. C-9 one ledger number differs from the gate (71/71, not 70/70).
C-14 "Answered privately" is posted even when the private answer did not arrive. C-15
leftovers of the room mix. C-16 a hold test whose assertion cannot fail.

**Data (D).** D-3 retire and restore on SQL lose each version's lifecycle status. D-6 a
failed Access commit whose reload also fails answers 503, then lands the write later. D-7
Access "every write or none" does not hold past 100 rows, and a half-finished first seed
is taken as the whole truth. D-9 managed-nosql-store 0.13.4's three fixes are right, but
lowercase `and`/`or`/`not` and `=` on maps or lists now throw. D-11 `/health` can stay
green while Access answers 503 until a restart. D-8 (suspected) a design review is one
item and a long thread will hit the 400 KB item limit. D-12 (suspected) DM preference
timestamps are parsed as local time on SQL.

**Checks (E).** E-7 the re-captured snapshots prove response shapes for an admin, not who
is refused. E-8 two end-to-end Milo scenarios were deleted (a long quiet meeting with
near-miss names; address forms) and one was shortened to fit a new drop rule. E-9
learning-loop step L11 was retuned around a real mismatch: a budget row can read "80%"
before the 80 percent mark fires. E-10 (suspected) two suites waved through as flakes
have real races (`milo-writer`, `invite-sweep`).

**Ledger (A).** A-10 "Next, in order" scheduled deleted rows and "Where things stand"
described pins that had moved. A-11 "Needs the owner" listed six items where about twelve
rows wait on the owner. A-12 the P-23 row contained literal pipe characters and rendered
with nine columns. A-13 (suspected) P-23's DynamoDB figures cannot be reproduced. A-14
dead line references. A-15 library gaps in the queue file with no ledger row. A-16 the
deploy runbook omits work the ledger assigns to the deploy machine. A-17 smaller table
faults.

**Frontend (F).** F-1 the guest-links panel says "Nobody outside can open this
recording" before it has read the links. F-2 two modal confirmations were added on the
Computers page, against the no-modals rule. F-3 the decided-steps list shows a failure as
an empty table. F-4 on the run page a failed job read looks like a refusal. F-5 the "one
run page" body is the old job page moved unchanged, with about 20 raw-class typography
and hand-rolled row violations. F-6 a private `KeyValue` beside the library's. F-7
hard-coded colours moved from inline styles into arbitrary-value classes. F-8 new raw
sizing and typography. F-9 the assistant has three names in new strings. F-10 small state
gaps. F-11 `portal/vendor/README.md` names the wrong versions. F-12, F-13 (suspected) the
deck picture control and phone width need a look in a browser.

**Sibling repositories (G).** G-R3 (suspected) a viewer signed in on two devices now gets
one call tile. G-P1 the portal compose file's documented "auth bypass off" setting, with
the example token, stops live-video-streaming 3.0.2 at boot. G-C1 neither library's CI
checks that tracked `dist` matches a build of the tagged source. G-C2 ui-components has no
CI on pushes or pull requests. G-L6 live-video-streaming's two security releases had no CI
run. G-L1 no test pins a tap's `createdBy` to the credential. G-L4 the dashboard keeps the
admin token in local storage. G-L5 the bearer scheme is matched two ways. Three further
findings are withheld (G-W1 to G-W3).

## Checked and found sound

- Guest share links, deck picture upload and read, deck previews, deck delete, DM
  preferences, Access actions, Pipelines re-run (it runs as the person, through the
  source's own scope and spend checks), candidate export, the blind rule on ratings,
  interviews search, Work's message search, the strict `/health`.
- The mock's scripted listening and Decide cannot be reached with production settings. A
  turn hold is released on every way out of a line. The payer of a call is the inviter,
  never the request body.
- The off-mock 503 gates, pagination and conditional writes in all three durable stores.
  No SQL built from user input. No personal data in 2,516 added seed lines.
- live-video-streaming 3.0.1 and 3.0.2: no auth bypass or sink-token leak found. All
  library tags sit on the right commits, tracked `dist` matches source for all six
  releases, no exports were removed, and the portal's vendored tarballs are file-for-file
  identical to the tags.
- The 4,771 added non-test portal lines have no inline styles, raw `div`/`span`/`form` or
  `window.confirm`. Public-repository hygiene is clean across 35,068 added lines and four
  sibling repositories.
- The scope-matrix widening, the tightened budgets, the walk edits for W4 and CO-2, and
  the voice decisions for the 40 new routes.

## Not reached

A second pass is owed on these (ledger row AU-15):

- 18 changed route files, among them `kb-admin.ts`, `voice-log.ts`,
  `meeting-assistant.ts`, `conversation-artifact.ts` and `record-actions.ts`; the voice
  path to revoke; which roles hold `ManageRecordings`.
- The portal's call UI; lab machines asking which initiative pays; the interviews role
  changes of C-7, C-8 and C-9; `call-watch.ts`, `floor.ts`, `listening.ts`,
  `reconcile.ts` beyond a skim.
- The deck picture store's data path, deck version restore SQL, the Operate feeds, the
  run-reports DynamoDB store.
- About 27 of the 42 open ledger rows were not checked against the code one by one.
- Most of the 290 changed test files beyond the named places; the scanner change in
  `aa0cccba2`; `walk-signed-out.mjs`.
- Anything visual: the one-row footer, the layout cascade, tenant chrome, phone width.
  No walk was run and no SQL was executed.

## What changes in how work is merged

1. **The merge check runs what CI runs.** Anything CI runs that a laptop cannot is printed
   as a loud skip, not left out.
2. **CI on GitHub is the judge.** A push waits for the previous push's run. A red `main`
   stops feature merges until it is green.
3. **A row is deleted only when its own "left" list is empty** or every item on it has
   moved to a named open row. The builder proposes; the coordinator checks the row's last
   text before deleting.
4. **"Not walked" stays in the ledger** until someone walks it.
5. **A library is tagged only after its gate is green on `main`,** and the portal pins
   only a release whose own CI passed.
6. **A check is never loosened in the commit that makes it pass.** An allowlist row, a
   deleted scenario or a retuned threshold gets its own commit and its own ledger line.
7. **"Done on the mock" is written as that.** SQL that has not met a database is listed
   until it has.

## Where the fixes are

Ledger rows AU-1 to AU-17 (`docs/ledger.md`, "Audit of 8 December") carry every finding
to a fix or an owner. The three rows the audit showed were deleted too early (CI-9, D-16,
and the leftovers of S-6) are restored under those rows.

## What followed, the same night

The fixes for the four blockers (AU-1 to AU-4), CI (AU-5), the schema findings (AU-8) and
the library gates (AU-9) were merged to `main` on 8 December. The first rounds were read
by an independent reviewer, which found further defects in three of them (Milo's hold was
counted twice; a report leaked when its job row was gone; an untrusted run could still
execute a repository command); those were fixed too. The last pass of each fix was not
reviewed again.

The owner then changed how the work runs: large feature steps over hardening, no routine
test-writing, review or merge-check passes, and no waiting on CI between pushes. Rules 1
and 2 above are therefore not in force. Rules 3, 4, 6 and 7 stand: a row keeps its "left"
list, "not walked" and "done on the mock" are written as that, and a check is not loosened
in the commit that makes it pass. Each audit row in the ledger says what was merged and
what is still unproven.
