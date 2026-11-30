# Ledger of open work

First written 25 November 2026 after a read-only sweep of the portal and every repository in its dependency chain, brought up to date on 27 November after two days of working it, and extended on 30 November with the rows that came out of the [app gap audit](audits/app-gap-audit-2026-11-30.md). This is the single list of what is open. Each row was checked against the code, the git history or the CI runs when it was written, not copied from older notes. [next-steps.md](next-steps.md) stays as history and as the record of decisions; where the two disagree, this file is the newer one.

Keeping it: when a row is done, delete it and name the row id in the commit message. When something new turns up, add a row with its evidence. Sizes are S (an hour or two), M (a day), L (several days).

## Where things stand (30 November)

- **The whole app was audited on 30 November** ([the audit](audits/app-gap-audit-2026-11-30.md)): six tenants walked as their users, authority and money tested at the API, the code read for what cannot leave the mock, and the public repositories scanned. It found 436 gaps, 4 of them blockers and 131 majors, and fixed none. They are tracked below as 71 rows, one per package of fixes.
- **What holds up:** every route renders for every role; the server refused every lower-role write and every cross-tenant read the route matrix tried; chat, the spend brakes, guest links and the Access flow all work on the mock.
- **The four blockers are small:** a hand-made initiative can never get a story (W-1); a dispatched run's page is broken (W-2); the new-runbook form crashes the page (W-3); the agent gives one canned answer on the flagship initiative (CO-1).
- **Trust and money come next:** budgets and their brake count only bot runs (P-13); a revoked grant works for two minutes (P-17); the knowledge-base registry crosses tenants (P-16); two reads are wider than their pages (P-18); a program owner can rewrite anyone's budget (P-14); three findings are withheld until they are fixed (P-21).
- **The agent cannot act outside decks** (CO-2). That is the largest gap against how the owner means to work.
- **`main` was green** at `db9474c39`, the commit the audit ran against.
- **The deck builder is built** (K-1): designed layouts, editing in place, the composer's proposal card and five sample decks are on `main`.
- **Carried over from 27 November and not re-checked:** the two side worktrees (B-3, B-4), Actions on the private repositories (CI-1), and Milo's rebuild, half landed (M-1 to M-3).
- **158 rows are open:** Candidates 26, platform and money 23, dependency repositories 14, Work 13, Milo 13, CI 10, Social and the shell 10, meeting assistant 9, Assessment 8, the agent composer 8, Access 5, branches 4, voice 4, UI library 4, Pipelines 3, documents 3, planned 1.

## Closed since the first sweep

For orientation only; the commits name the row ids.

- **26 November:** the film branch merged (B-1); the portal's four CI failures (CI-3 to CI-5 and the stale half of CI-2); both pin bumps (D-1, and the adoption half of D-2); the cloud branch merged, with one function choosing the code runner (B-2, C-19); cancel, no-show and withdraw (the built part of C-1).
- **27 November:** the recruiter's stage moves and the no-hiring-manager warning (C-2); the runner label (C-3); the waiting-candidate bell and the panel member's admit (C-4); the demo director's real race, which exposed P-11. Overnight into the 28th, in seven pushes that each passed the merge check and CI: the merge check as one command (CI-11); the two walks and their fixes; deck bullets (K-2); an interviewer no longer receives a candidate's contact details, and Milo's listening side checks consent on every frame (C-18's first item, M-9); deck drafting holds spend in three tenants (most of P-12); five small Candidates rows (C-10, C-12, C-13, C-14, C-16); the README's tenants and document map (H-2, H-4, C-20); notes and drafts (most of C-5); scheduling (most of C-17).

## Decisions taken on 28 November

The owner asked for these to be decided rather than held for review. Each is recorded with its reason so it can be overruled later.

| Decision | Reason | What follows |
|---|---|---|
| **A reply into a machine a run holds takes a hold of zero while it is in flight** (P-11). Its real cost is still recorded when it settles. | The code already says the run's own hold covers that money and the reply is held "for visibility". Counting it again refuses the next piece of work for money that is not in flight twice. The worst case of not counting it is one reply's forecast, briefly. | Implement with tests; P-11 closes. |
| **"Milo recommends" is switched off until it is stored and the notice covers it** (C-9). | Today it is computed in the browser, kept nowhere, and contradicts the one notice candidates accept. Showing a recommendation nobody can audit is worse than showing none. | A setting, off by default; C-9 stays open for the stored version, C-27 for the wording. |
| **A round keeps starting when the lead opens the room** (C-1). | The films and the walks rely on it, and a recruiter can now end or void a round the lead abandoned, which was the harm. | That clause leaves C-1. |
| **The panel does not confer inside the product before deciding** (C-15). | Independent scorecards are the point of the blind rule; a discussion thread beside them weakens it. The debrief is where they meet. | C-15 closes. |
| **Hiring managers keep a candidate's contact details; interviewers do not.** | The plan gives the profile page to recruiters and hiring managers; an interviewer needs only what the round needs. | As built. |
| **A candidate's deletion request removes interviewers' private notes; scorecards stay.** | Notes are free text about a person, like recordings. Scorecards are the record the plan deliberately keeps. | As built. |
| **On an email match the existing candidate record wins** and the form's typed details are ignored. | Overwriting a record from a second form would let a typo change a person's details across openings. | As built. |
| **Public history is not rewritten** (P-8, P-9). Commits from 28 November carry a noreply address. | Rewriting a public repository's history breaks every clone and the deploy machine for the sake of a hostname. | Account ids in tracked `infra/` files stay with the deploy machine, which must change them together with its config; the stray spec is deleted. |
| **The deck builder starts** (K-1): phase 0, with the PDF spike beside it. | Its phase 0 is all debts worth paying anyway, and two of them are already paid. | Begin when the money rows above are in. |
| **The two side worktrees are not touched from this lane** (B-3, B-4). | They are other sessions' unfinished work. Their owners are asked to commit and push. | Stays in "Needs the owner" until they move. |
| **The rest of P-8** (registry default, back-publishing, program-owner scope, who edits policies, who sees the guardrail editor, comments, retrying a failed run) is decided in one pass that reads the code first and records each decision in `next-steps.md` section 9. | They are authority questions; each needs the current rule read before it is changed. | One builder pass; P-8 closes when it lands. |

## Next, in order

### First: the audit of 30 November

1. **The four blockers** (W-1, W-2, W-3, CO-1). Two are under an hour each.
2. **The withheld findings** (P-21), then the registry that crosses tenants (P-16), the two wide reads (P-18) and the personal-budget rule (P-14). All small.
3. **Money:** the ledger read mode (P-13), which also settles the three totals on screen.
4. **Session freshness** (P-17), which Access's promises depend on.
5. **The commit address and the scanning settings** (P-25): two settings stop new exposure the day they are made.
6. **The smallest things that unblock a demo:** the Assessment controls that fail (AT-1), the scorecard draft (C-28), the bell (S-1), a call that shows as live (S-4), paid runs started by one Enter (CO-5).
7. **Then the larger packages,** in the order the owner's way of working needs them: typed actions for the composer (CO-2), managing records after they are made (W-4, S-2), closing an assessment (AT-2).

The earlier list follows and keeps its own numbers.

### Finishing what is in flight

1. **The panel member's admit, against a real gateway.** The walk (piece G1) now covers the rest of C-1 to C-4 and found two defects, both fixed on 27 November; the admit cannot be walked in the mock world because presence comes from live sockets.
2. **CI-2.** The merge check is one command now (`scripts/merge-check.sh`); the voice inventory still goes stale whenever a line number moves.

### Then, work that needs nobody else

3. **Money.** M-5 (Milo's transcription, speech and Decide spend unmetered), then the assessment half of P-12.
4. **Candidates, what is left of the audit.** C-7 (one role per person); C-8 and C-9 wait for the notice wording (C-27). A walk for the scheduling screens, and judge rows for the week's work (C-22 to C-24).
5. **Deck builder (K-1).** The two-day PDF spike that opens its phase 1 can start now, since it only produces knowledge. Phase 0 starts once the plan's decisions have been read.
6. **Milo (M-1 to M-3).** The audio gate, then the turn owner as the default, then the phase-1 deletion, which also stops paying for the unused speech-to-speech session. CI-10 alongside.
7. **Documents (H-1).** The README's tenants section and map of the documents, the scripts README and the interviews plan's status line were done on 27 November; what is left is striking the stale lines in `next-steps.md`.
8. **One ui-components batch (U-1, U-2, C-26, M-11, M-13)**, after B-4 has landed, since both would claim the next version number.

### Needs the owner

- **CI-1** Actions on the private repositories. It blocks D-7 and leaves four repositories verified locally only.
- **B-3, B-4** The two side worktrees: commit and push them, or say that this lane may. About 3,600 lines of pipeline-runtime and eleven ui-components source files exist nowhere else.
- **K-1** Read the deck plan and overrule any of its twelve decisions.
- **P-9** The account ids in tracked `infra/` files, which the deploy machine must move together with its config. The parked decisions (P-8) were all taken on 28 November.
- **C-27, C-15, C-1** The candidate notice wording, whether the panel confers in the product, and whether a round should start on first admit (the films rely on the lead's join starting it).
- **The deploy machine.** Pull `main`: it holds the merged cloud branch, so `origin/infra-interviews-milo-cloud` can go. Write the deployed-state paragraph (P-1), build the social images from the new pins, and read the CDK package diff (D-3).
- **P-21** Say whether the three withheld findings are fixed before anything else. Each is small.
- **P-25** The decision not to rewrite public history, retaken with the full list: addresses on four more repositories and on tags, and what the portal's history still serves. Also a fine-grained read-only token for CI in place of the broad one.

## Branches and unmerged work

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| B-3 | pipeline-runtime: a new `/local` subpath (a SQLite-backed local job queue with lanes, gates, leases and a supervisor; changelog entries 1.9.0 and 1.9.1) is uncommitted in a side worktree and already in use from a packed tarball. `main` is still 1.8.1. | Worktree branch `handbuilt-local-jobs`, no upstream: `src/local/`, `test/local/`, `CHANGELOG.md` "[1.9.1] — 2026-11-25" | Uncommitted; untouched since midday on 25 November | Commit and push the branch now, then merge and tag 1.9.1 so the consumer stops depending on a side tarball | M |
| B-4 | ui-components: the Loops-page primitives are uncommitted in a side worktree: spacing fixes in `MarkdownView`, `MetaLine` and `ConnectionPill`, plus `StopCircleIcon` and `RelaunchIcon`. The work is based on 2.543.0 and labelled 2.544.0, a number `main` has since given to a different release; six of its files also changed on `main`. | Worktree branch `loops-page-primitives`, no upstream, base `d619f3581`; `main`'s 2.544.0 is `b5f2ac9bf` | Uncommitted; untouched since midday on 25 November | Rebase onto 2.546.0, renumber to 2.549.0 (2.547.0 and 2.548.0 were released on 28 and 29 November), merge the six overlapping files, commit and release | M |
| B-5 | ui-components `main` has parked local changes: `.storybook/main.ts` points Storybook at an untracked `reference-sheets/` folder (728 files, 85 MB of design reference images). | Both dated 20 November; nothing upstream touches them | Parked | Decide: keep the sheets out of the public repository and revert the Storybook line, or commit the stories without the images | S |
| B-6 | Finished leftovers: the portal worktree on `codex/interview-tenant-fixes` (contained in `main`); the remote branch `origin/infra-interviews-milo-cloud` (merged on 26 November); a ui-components release clone on `t49-second-release` (level with `main`); three ui-components stashes from 2 November on `codex/huddle-prejoin-redesign`, one labelled as already integrated. The portal's main checkout also still sits on a branch named `codex/milo-coding-film`, level with `main`. | `git worktree list`, `git branch -r`, `git stash list` in each repository | Finished or stale | Each owner removes its own; switch the checkout to `main`; nothing to merge | S |

## CI and checks

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| CI-1 | Actions does not start jobs on the private chain repositories: realtime-examples, pipeline-runtime, distributed-core, service-runtime. Every run since 11 November is red without executing. | Latest `main` runs of 11 to 18 November in each repository | Open, account-level | Owner restores Actions for private repositories, then re-runs the latest `main` run in each; expect first-run failures to fix | S (owner) |
| CI-2 | The voice inventory check marks a route stale whenever its line number moves, so every merge needs a recapture (recaptured on 26 November). | `scripts/voice/inventory.mjs:789-790` | Open | Key the check on method and path and drop the timestamps | S |
| CI-6 | platform-api's latest run died in `npm ci` while preparing a git dependency; no test ran. The two runs before it were green. | Run of 19 November on `e029313` | Cause unverified | Re-run once; if it repeats, check the dependency token against the private repositories | S |
| CI-7 | The portal's CI dependency token is the owner's CLI token, so logging out revokes it. | `docs/next-steps.md:455` | Unverified | Swap in a dedicated token and record it | S |
| CI-8 | `scripts/check-search-writers.mjs` fails with nine writers that never call the search hook (two on 7 November), among them the thread writers in `social-chat.ts` and `setBotEssential` in `bots.ts`. | Run on 25 November | Open | Hook or exempt each with a reason, then add the check to CI so the count cannot grow | S |
| CI-9 | Three kept validators were failing on real debt on 7 November and were not re-run: route coverage (11 untested routes), component discipline (raw styled elements over budget), mock floor (stale wire snapshots). | `docs/next-steps.md:31-33` | Unverified | Run each with `--quick`, record the counts, then burn down or delete | M |
| CI-10 | The Milo text judge is not in CI. | `.github/workflows/ci.yml`; `docs/milo-rebuild/REBUILD-PLAN.md:100` | Open | Add an offline judge job with the stand-in decide; the live run needs a key and stays manual | S |
| CI-12 | Failures seen once each on 26 and 27 November and not since: the portal's `npm ci` died compiling a native module inside a git dependency (the same failure as CI-6), and `json-body.test.ts` answered 404 for a board snapshot in one full local run. | CI run on `92071b525`, shard 1; a local full run of 27 November | Unverified | Record a second sighting here and fix it then | S |
| CI-13 | The interviews journey's own self-check fails two of its steps before any piece runs: a guest at a staff route answers 401, and one refusal table expects 403 where the route answers 401. | `npm run journey:interviews -- --harness-check` (steps H0.b, H0.i), run on 27 November | Open | Decide which is right, the route's 401 or the table's 403, and make them agree | S |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| CI-14 | Tests that never run in CI: ten Postgres real-store suites (the spend ledger, holds, budget periods, run controls, the Access and Candidates stores), 240 Python tests (the row-level-security proof among them), and every Playwright spec and journey. | Audit EH-11 to EH-14, EH-38 to EH-45 | Open | A database service in CI for the Postgres suites; a Python job; one journey in CI | M |

## Candidates tenant

Fourteen items in the plan and the audit have closed since they were written and are not listed. `mw/` below is `middleware/src/` and `pt/` is `portal/src/`.

### Hiring-loop gaps (from `docs/audits/candidates-gap-audit-2026-11-20.md`, each re-read in the code)

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-1 | Cancel, "did not take place", withdraw and the recruiter's End were built on 26 November. What is left of the audit's blocker: "Did not take place" is missing from the My interviews list; the new pages have not been looked at in a browser; the new Postgres case has not run; no judge row or walk covers any of it. | `mw/lib/interviews/cancel.ts`; `mw/routes/interviews/cancel.ts`; `pt/pages/interviews/RoundCloseDialog.tsx`; audit section 1 | Partly | Walk the four actions once in the mock world; decide start-on-admit together with the films, which rely on the lead's join starting the round | M |
| C-2 | The recruiter's stage moves (start screening, mark hired, offer declined, reopen) and the no-hiring-manager warning were built on 27 November. Left: the new screens have not been looked at in a browser, and no judge row or walk covers them. | `mw/lib/interviews/stage-moves.ts`; `mw/routes/interviews/stage-moves.ts`; `pt/pages/interviews/StageMoveDialog.tsx`; audit section 2 | Partly | Walk the four moves and the warning once in the mock world, with C-1's screens | S |
| C-3 | The pad says when its runner is simulated or not set up, for both seats, in a line over the output; Run stays alone in the toolbar. Seen at 1440, 1280, 900 and 390 pixels by the walk. The runner is still not chosen automatically, on purpose. | `pt/pages/interviews/pad/PadRunControl.tsx`; `scripts/journeys/interviews/G1.mjs` step G1f | Partly | Decide whether a developer's machine should pick the Docker runner by itself; otherwise close | S |
| C-4 | The first knock now rings the lead and the panel, a panel member in the call can admit while the lead is not in it, and the candidate reads "told" only when someone was (27 November). Left: not looked at in a browser; "bell sent" is remembered in memory and falls back to the inbox after a restart; no judge row or walk. | `mw/lib/interviews/waiting-room.ts`; `mw/routes/interviews/admission.ts`; `mw/lib/call-chat.ts` (`usersInLobbyCall`); audit section 4 | Partly | Walk a knock with the lead absent once, with a real gateway, since presence comes from live sockets | S |
| C-5 | Private notes in the room and server-side scorecard drafts were built on 27 November and seen by the walk (piece G2). Left: "Stop correcting" clears only the browser's draft copy, since there is no delete route. | `mw/routes/interviews/private-notes.ts`; `pt/pages/interviews/room/NotesTab.tsx`; audit section 5 | Partly | Decide whether a draft needs a delete | S |
| C-6 | The recruiter can see and edit a candidate's details, an invitation message is offered beside a new link, and the candidate can say "I can't make this time", which bells the recruiter (28 November). Left: not seen in a browser; the candidate's notice window is remembered in memory after the recruiter clears it; Upcoming shows the notice but cannot clear it. | `mw/routes/interviews/candidates.ts`; `mw/routes/interview-invite.ts`; `pt/lib/interviewsUpcoming.ts`; audit section 6 | Partly | Add them to a walk; a clear control on Upcoming | S |
| C-7 | One role per person at a time: only holders of `interviewer` can be seated. | `mw/routes/interviews/assignments.ts:57-62`; audit section 7 | Open | Derive reach from all of a person's grants in the tenant, or let a hiring manager or recruiter hold a seat | M |
| C-8 | Milo reads speech only. The recap, coach and plan see no résumé, pad or run results; one question has expected values; there is no tool to set the pad language, run code, move to the next question or write on the board. Since the audit he reads the board as text and his probes join the recap timeline. | `mw/lib/interviews/recap/prompt.ts:13`; `mw/lib/interviews/coach/prompt.ts:19`; `mw/lib/interviews/milo-tools/references.ts:46`; audit section 8 | Partly | Give the recap the final pad snapshot, run results and board text as citable sources; extract résumé text at upload; add a reference solution to kit questions; then the missing tools | L |
| C-9 | "Milo recommends" is now off by default behind `INTERVIEWS_MILO_RECOMMENDATION` (28 November; the scorecard page reads it as `miloRecommends` and renders nothing of the block, and computes no advice, unless it is `on`). Left: it is still computed in the browser only, is not stored or exported, and contradicts the one published notice version, so compute it on the server, store it with each scorecard version, show it on the debrief and export, and publish a matching notice version (C-27) before the setting is turned on. | `pt/lib/interviewsMiloAdvice.ts`; `mw/lib/interviews/consent/notice.ts:21,27`; audit section 9 | Open | Compute it on the server, store what was shown with each scorecard version, show it on the debrief and the export, publish a matching notice version (C-27) | M |
| C-11 | Candidate accessibility, built on 28 November: live captions for the candidate (behind `INTERVIEWS_CANDIDATE_CAPTIONS`, off, because the notice candidates accept says they are not shown the transcript), a device check that says when the microphone is blocked, the answers page stacking at phone width, and the door's walk measuring 768 and 390 pixels. Left: the notice version that would let captions be turned on (C-27); the widened door walk has not been run; the library's radio group cannot be named, so three Yes/No questions are unnamed to screen readers (queued). | `mw/routes/interview-invite.ts` (captions); `pt/pages/join/`; `scripts/journeys/interviews/E3-door.mjs`; `docs/ui-components-queue.md` | Partly | Publish a notice version that covers captions, then turn them on; run the door walk | S |

### Smaller gaps

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-17 | The double-booking warning, the Missed label and the overdue-scorecard reminder were built on 27 November and seen by the walk (piece G3). Left: a missed round still counts as the candidate's "next interview" on the Candidates list; after a warning the Upcoming row's saved line wraps to five lines and repeats the time. | `mw/lib/interviews/conflicts.ts`; `mw/lib/interviews/missed.ts`; journey piece G3 | Partly | Decide what "next interview" shows for a missed round; shorten the saved line | S |
| C-18 | Three small audit items, re-read on 27 November and still true: a new opening's kit starts empty with no way to copy another's, Milo has one setting per interview, and the candidate `notes` field is stored and shown nowhere. (The fourth, the profile read handing an interviewer the candidate's contact details, was fixed that day.) | `mw/routes/interviews/openings.ts:103`; `mw/lib/interviews/milo-settings.ts`; audit "Minor" | Open | Copy a kit from another opening; show or drop `notes` | S |

### Delivery and coverage

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-21 | A workaround for media ids cut at a colon can probably go; the fix is in realtime-modules 0.151.0. | `pt/lib/callTileMerge.ts:1-8`; realtime-modules `d5d0f77` | Partly | Confirm the installed build keys remote media by the full id, then delete the file and its test | S |
| C-22 | Milo's tools have a judge row and no judge piece. | No `I3.11` file in `scripts/validate-interviews.d/` | Open | Write the piece | S |
| C-23 | The judge and walks do not cover the whiteboard round end to end (draw, checkpoint, reveal, playback), the call chat unread and call float walks (files exist, no rows), or `POST /interviews/:id/milo-intro` (no test). | `scripts/validate-interviews.sh`; walk files `C1`, `C3` | Open | One whiteboard walk and its row; add the two rows; one route test | M |
| C-24 | Shipped since the audit with unit tests only: `ask_probe`, the pad confirmation and the board outline. | Commits `49db8197f`, `22256caef`, `379346511`, `da3a0929a` | Open | A judge row each, or one walk covering the three | M |
| C-25 | The real-Postgres and real-Docker suites are off by default; 35 tests were skipped. | `mw/lib/interviews/__tests__/interviews-postgres.test.ts:32`; `mw/lib/interviews/runs/__tests__/docker-executor.real.test.ts:16` The interview insert named 19 columns and gave 18 values from 26 to 28 November, which only a real database would have caught (fixed on the 28th). | Open | Run both once and record the counts | S |
| C-26 | Thirty-three look findings owned by the library are accepted, not fixed: contrast tokens, the dock at 900px, `SplitPane` rounding, marker spacing. | `scripts/validate-interviews.d/E3.findings` | Open | Fix in ui-components with U-1, then delete the rows | M |
| C-27 | Owner decisions still open: the candidate notice wording and Milo's three prompts; 401 or 403 for a guest at the tenant gate; a star rating input (queued for the library). | Plan lines 205, 213, 259 | Open | Decide with P-8; one new notice version covers the wording and C-9 | S |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-28 | Opening a scorecard in a second browser erases the server-side draft while the page says it is saved. C-5 records server-side drafts as built; its walk uses one browser. | Audit CA-1; `portal/src/pages/interviews/ScorecardPage.tsx:77`, `portal/src/lib/interviewsPrivateNotes.ts:65` | Open | Do not store or compare an untouched draft; add a two-browser case to walk G2 | S |
| C-29 | Stuck states in the hiring loop: nobody can reject a candidate before a first scored round; with no scorecard in, the hiring manager cannot hold or reject either; a seat that never scores owes its scorecard forever; rescheduling keeps every acceptance and tells the candidate nothing. | Audit CA-2, CA-4, CA-5, CA-9; `middleware/src/lib/interviews/stage-moves.ts:55`, `middleware/src/lib/interviews/debrief/rules.ts:88` | Open | A recruiter "Not moving forward" move with a reason; allow hold and reject with no scorecard in; waive a scorecard with a reason | M |
| C-30 | The candidate's own pages: the interview time is cut off on a phone; a candidate who opens the link a day early knocks and is told the interviewer knows they are there; opening the link on a second device tells the first it no longer works; the tab is titled "Work Portal". | Audit CA-6, CA-11, CM-63 to CM-65; `middleware/src/routes/interview-invite.ts:194` | Open | Let the value wrap; before a window ahead of the time, say when the interview is and do not knock; a separate "opened somewhere else" state; a neutral title | M |
| C-31 | Without the media stack a round cannot be started or ended from any page, and both seats see a disabled button explained in environment-variable names. | Audit CA-3; `portal/src/lib/conversationCallModel.ts:84` | Open | A plain sentence for both seats, and a stand-in call or a "start without a call" control in the mock world | M |
| C-32 | Walk step G3c is red on re-run: the overdue reminder's once-only memory survives a mock reset, and does not survive a restart. | Audit CA-7, CA-14; `middleware/src/lib/interviews/overdue-sweep.ts:19` | Open | Clear the set on a mock reset; store the mark with the interview | S |
| C-33 | What a round says afterwards: the record page shows simulated code runs as real passes and failures; "Delete personal data" reports itself complete while the name and email stay in scorecard text and transcripts; closing an opening changes nothing for its candidates, rounds and links, and no list shows the state. | Audit CA-22, CA-23, CA-24; `portal/src/pages/interviews/InterviewRecordPage.tsx:174` | Open | Show the runner line on the record and say "simulated"; rewrite or list what a deletion leaves; on close, say what is affected and show the state everywhere | M |
| C-34 | The smaller Candidates gaps: a panel member belled with no way to admit, a room that does not notice the round ended, an interviewer taken off a round and not told, no export of a candidate's file, a second kit save that must be retyped, PDF-only résumés, phone-width profile pages. | Audit: the minor and polish findings in the Candidates document | Open | Work through them | M |

## Work tenant

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| W-1 | **Blocker.** A hand-made initiative can never get a story: a new epic is invisible in the Work tab, and "New story" is offered only while a story is open. | Audit WP-1; `portal/src/pages/project-detail/workListModel.ts:5`, `portal/src/pages/ProjectDetailPage.tsx:666` | Open | Show a childless epic in the list with "Add story", or offer "New story" with an epic picker from the Work tab and its empty state | M |
| W-2 | **Blocker.** A dispatched run's page is broken. Its link to the change is a dead route; its reads ask the runs API for the wrong id, so the timeline never loads and Retry is never offered; and the people who dispatch a run cannot read the change it produced, because the page gates and the API disagree. | Audit WB-1, WB-2, WB-3, WB-8, WB-29, SW-2; `portal/src/pages/iq/RunPage.tsx:135`, `portal/src/pages/iq/runsModel.ts:51`, `portal/src/App.tsx:876-884`, `middleware/src/routes/sdlc.ts:38` | Open | Point the link at the real route and resolve the run id from the report. Decision to implement: a dispatcher may read their own run's change; deciding it stays with the review roles; lock pages offer only roles the reader holds | M |
| W-3 | **Blocker.** "Send for review" on the new-runbook form crashes the page on the form's own starting text and loses what was typed. | Audit WB-34; `portal/src/pages/runbooks/NewRunbookForm.tsx:29` | Open | Render each problem as "line N: message", and make the starting text pass the parser | S |
| W-4 | Plan records can be created and then not managed: an initiative cannot be renamed, closed or deleted; a sprint cannot be started, completed or edited; nothing in the portal raises a decision; designs cannot be started or commented on; a contributor cannot be added from Work; a decision cannot be reopened. | Audit WP-6 to WP-10, WP-13, WP-21 | Open | Extend the initiative and sprint update routes and edit in place; add "Raise a decision"; say on the Designs page where designs come from, or add create; link "Add contributor" to an Access request | L |
| W-5 | A member is read-only on their own assigned work and cannot post in their own initiative's discussion; the portal is stricter than the server here. | Audit WP-4; `middleware/src/routes/work-items.ts:115` | Open | Decision to implement: an assignee may move their own item's status, and a contributor may post in their initiative's thread | M |
| W-6 | The queue and the Inbox: a run in flight is not on the Runs page though the Inbox says it is; nothing can be cancelled; the Inbox counts items the reader cannot decide; an answered question leaves no trace; the org leader cannot requeue a failed job the server would let her. | Audit WB-4, WB-9, WB-11, WB-46 | Open | Show in-flight runs with a cancel; count only what the reader can act on; gate Requeue on the server's rule | M |
| W-7 | The Agent library has no write path: "New asset" makes a prompt that the library and Search never show, and a prompt cannot be deleted or renamed. | Audit WB-5, WB-10 | Open | List Prompt Studio prompts in the library, or give library assets create, edit and retire; index prompts in Search | L |
| W-8 | Bots on the mock: a bot cannot be deleted, its run cap and daily budget never trip, its list row never updates, "Run now" on a list row spends with no confirmation, and its schedule cannot be edited. | Audit WB-26, WB-27, WB-30 to WB-33 | Open | Derive the mock's bot figures at read time and remove the row on delete; reuse the detail page's confirm step on the list; add a Trigger edit | M |
| W-9 | Knowledge on the mock: an uploaded document is never indexed or found, the Documents tab shows a cloud credentials error, the Landing zone tab lists nothing, and nothing uploaded can be deleted. | Audit WB-41, WB-42, WB-44 | Open | Let the mock sync job finish and feed the document list and search; render the existing landing-zone browser in its tab; add a delete | M |
| W-10 | Runbooks: on the mock a runbook cannot be seen to change what a run does; a person cannot retire one, withdraw a proposal or correct one filed with errors; runbooks are matched to a run by single shared words. | Audit WB-35 to WB-40 | Open | Have the mock runner report against the runbooks it was given; add Retire and Withdraw and lint before filing; raise the matching threshold | M |
| W-11 | Operate pages contradict each other and call fixtures live: three pages disagree on what is deployed, Sessions and Memory disagree, Observability says "Live" over numbers that do not move with traffic, Compare is empty for any selection, and "Runs" and "Changes" each name several different things. | Audit WB-7, WB-12 to WB-15, WB-19, WB-48, WB-52, WB-53 | Open | Feed the mock's own traffic into the observability reads, or mark those pages as demo data; one source for what is deployed; rename the duplicates | M |
| W-12 | Mock world: changing an initiative's owner or a contributor's role answers 503. | Audit WP-5; `middleware/src/providers/projects.ts:881` | Open | Implement both writes against the mock fixture, as adding a contribution already is | S |
| W-13 | The smaller gaps in the Work tenant: raw ids and model ids on screen, empty states with no next step, lock pages reached from links, modals for create forms, the Computers page. | Audit: the minor and polish findings in the two Work documents | Open | Work through them page by page | M |

## Assessment tenant

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| AT-1 | Controls that do not do what they say: "Clear" on Submissions always fails; dates show a day early west of UTC; the exceptions dialog opens with Approve and Deny off-screen; a mention on a Rules document lands on an empty page; undo in the wizard's third step always fails; a seeded run is "running" for ever and blocks scoring for one team. | Audit AS-1, AS-6, AS-24, AS-30, AS-32, AS-34, AS-41; `portal/src/pages/assessment/SubmissionsPage.tsx:296`, `portal/src/pages/assessment/types.ts:482` | Open | Six small fixes; add a test over the Clear request and its route | M |
| AT-2 | An assessment never closes: "Publish report" saves nothing, and there is no round, lock or sign-off, so re-assessing a team means Reset with no copy of the previous result. | Audit AS-2, AS-3; `middleware/src/routes/assessment.ts:493` | Open | Store each publication with its snapshot and show its history; add a round per team with sign-off and lock, and make Reset start a new round | L |
| AT-3 | Destructive acts are open to an assessor and leave no record: deleting a team for good, and Reset, which erases the change history and open questions, leaves approved exceptions orphaned and records nothing. | Audit AS-4, AS-27; `middleware/src/routes/assessment.ts:285,320`, `middleware/src/providers/assessment.ts:750` | Open | Decision to implement: delete and reset are for leads and above; delete becomes an archive that can be restored; Reset keeps the history and records who did it | M |
| AT-4 | Evidence and exceptions cannot be managed: evidence cannot be edited or withdrawn; nobody can request an exception in the UI and the scorecard never shows one pending or denied; a denial cannot be changed; a lead can approve a request their own run opened; a note can be recorded under any name. | Audit AS-5, AS-25, AS-33, AS-35, AS-40 | Open | Withdraw-with-reason for evidence; "Request N/A" on the dimension with its state shown; record who launched each run and use them as the requester; take a note's author from the session | M |
| AT-5 | Nobody is told: the bell carries nothing about assessment work, "waiting on you" is the same number for everyone, two people on one scorecard overwrite each other silently, and changing the target level re-grades every team with no record. | Audit AS-26, AS-36, AS-38, AS-39 | Open | Notify on a request, a decision, a reset and a finished run; an owner on each task; refetch the scorecard on the events stream with a version check | M |
| AT-6 | Agent-drafted work stops short of usable: "Draft story" produces nothing on the mock; a drafted story cannot be read or acted on in the page; a summary has nowhere to go; "Fetch links" collects nothing; an unprocessed submission's page has no way to process it. | Audit AS-7, AS-28, AS-29, AS-31, AS-37, AS-43 | Open | Show the story in the page with accept, revise and discard; have the mock write one; fetch links on the server or rename the step; put Process on the record page | L |
| AT-7 | The tenant still reads partly as Work: the tab title, "Project" in the work graph, a Communication section that lists Work's channels, three things called "Activity", cohort motions in Configuration that feed nothing, and no rubric or people page. | Audit AS-9 to AS-12, AS-14, SW-26 | Open | A title and nouns per tenant; default the embedded Communication to the tenant's own channels; a read-only rubric page first | M |
| AT-8 | The smaller gaps in Assessment: modals for feature surfaces, raw ids and mixed date formats, the phone-width scorecard, a free-text lead, clipped columns. | Audit: the minor and polish findings in the Assessment document | Open | Work through them page by page | M |

## Pipelines tenant

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| PL-1 | What Pipelines is has not been decided in the product. Today a person who holds only a Pipelines role reads Work and Assessment runs, with their titles, people and costs, and decides Work's gates; an agent question that names its decider can be answered by any operator. | Audit PA-3, PA-12; `middleware/src/providers/pipeline-definitions.ts:542-612` | Open | Decision to implement: Pipelines stays the operations view, but reads and decisions are scoped to tenants the viewer holds a grant in, the operator catalog item is marked sensitive, and a question goes to its named decider | M |
| PL-2 | Pipelines is read-only: the author role cannot author, nothing can be run or re-run, a failed run has no next step, a passed dry-run leads nowhere, a cancelled run is recorded as failed, and a rejection needs no reason. | Audit PA-4 to PA-6, PA-26, PA-27; `middleware/src/routes/pipelines.ts:247-287` | Open | Decision to implement now: say on each page where a definition is authored and where a run is restarted or promoted, and fix the role's description; authoring in Pipelines itself is planned work | L |
| PL-3 | The smaller gaps in Pipelines: its Communication section is a dead end for every role, tables clip at 1440, raw ids and cron strings, the work graph cannot open a run, run-report decks print raw ids. | Audit SW-23, SW-15, and the minor and polish Pipelines findings in the Pipelines and Access document | Open | Drop Communication where chat is off; then page by page | M |

## Access tenant

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| AC-1 | Acts that leave no audit row: a configuration save (a sensitive role was made standing, with no admin step, silently), a review "keep" and a campaign opening. The trail has one filter and no export. | Audit PA-20, PA-21; `middleware/src/routes/access.ts:1014-1041` | Open | Write events for catalog changes, campaigns and keeps, with actor and before and after; add person, actor and date filters and an export | M |
| AC-2 | Dead ends: a blocking policy refuses the request at submit, so its override can never be reached; a membership can be granted to someone who cannot enter the workspace; the "ask for access" pages have no control and most people cannot request entry at all; the catalog is fixed at nine items. | Audit PA-8, PA-9, PA-22, PA-23 | Open | File a blocked request in a blocked state for an access admin; check the beneficiary can enter the item's workspace; add entry roles to the catalog and a request control to the refusal pages | L |
| AC-3 | Time-bound grants: one cannot be renewed and its warning advises an action the API refuses; a revoked record still says "Expires in"; expiry cannot be shown on the running mock, and short grants are warned at once. | Audit PA-7, PA-13, PA-30 | Open | A renewal request inside the warning window; a clock or sweep control for Access on the mock plane; scale the warning to the grant's length | M |
| AC-4 | A request for information has no answer state; review campaigns have no deadline and cannot be closed early; removing a last role locks a person out unannounced. | Audit PA-24, PA-25 | Open | An "answered" transition that returns the step to its approver; a campaign deadline and close; warn on a last role | M |
| AC-5 | The smaller gaps in Access: raw request ids and timestamps in notifications, the admin landing on an empty list, confirmation dialogs for approvals, a single access admin in the mock cast. | Audit: the minor and polish Access findings in the Pipelines and Access document | Open | Work through them page by page | S |

## Social and the shared shell

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| S-1 | The bell: every channel message becomes an item for every member, and reading the conversation does not clear it; a deleted or edited message's text stays readable in other people's bells; Work's header bell lists Social messages that the footer's Social bell lists again; an item lands on the conversation, not the message. | Audit CM-3, CM-4, CM-5, CM-13, CM-29; `middleware/src/lib/social-notify.ts` | Open | Resolve a conversation's items when it is read and when a message is deleted; channel items for mentions only. Decision to implement: the header bell shows the active tenant's items only | M |
| S-2 | Channels cannot be managed or moderated: no rename, archive, delete or member list; a private channel can never get a second member, and its owner loses it with one click; no role can remove another person's message or act on a person, and nothing is logged; channel rows show no unread marker. | Audit CM-6 to CM-9, CM-24, CM-25, CM-31, CM-36 | Open | Channel management routes and menu items; a moderator remove-message verb in realtime-modules with a visible log; unread counts on the channel list | L |
| S-3 | Files: a shared file cannot be opened or downloaded anywhere in the UI; deleting a message leaves its file listed and downloadable; a refused file fails only on send, with a raw status; a recording's share link leads nowhere and cannot be listed or revoked. | Audit CM-22, CM-23, CM-28, AU-12; `middleware/src/lib/gateway-attachments.ts:222-299` | Open | Pass an open handler to the attachment; tie a file's life to its message; check type and size when the file is picked; serve the share link or remove the control | M |
| S-4 | Calls: a running call is not visibly live on its page to someone outside it, which breaks the owner's rule; "Start call" during a running call starts a second one; the seeded live huddle shows as live nowhere; on the plain mock, calls are disabled with a reason written in environment-variable names. | Audit CM-1, CM-50 to CM-54, SW-28 | Open | A live strip in the page header and a marker on list rows (who, how long, Join); "Join call" when one is running; plain wording, and a mock call backend so a huddle can be demoed | M |
| S-5 | Search and the palette: Enter does nothing when a query returns only records; an exact title ranks below fuzzy commands; Work's search does not cover the chat it embeds; Candidates has no search. | Audit CM-2, CM-10 to CM-12 | Open | Put record rows in the keyboard list (ui-components); rank an exact title first; decide message and candidate indexing | M |
| S-6 | The assistant and the voice log are uneven across tenants: the voice log exists in two of the five voice tenants and only on the dev server; Milo and Meetings exist only in Work while every tenant's session advertises the assistant; someone outside a call is not told that Milo is transcribing it. | Audit CM-55, CM-58 to CM-62; `portal/src/App.tsx:23` | Open | One voice log every voice tenant can reach, in production builds too. Decision to implement: stop advertising and polling the assistant in tenants that do not grant it, until M-6; show "Milo is listening" beside Join | M |
| S-7 | The owner's no-modals rule: 65 files use a modal, dialog or drawer that is not a confirmation, in every tenant. | Audit SW-10, CM-26, AS-13, WP-12, CA-12, PA-14, WB-28, WB-45 | Open | Move each into the page layout or the right-hand pane, the heaviest files first | L |
| S-8 | Phone width: every page built on a list rail keeps the rail and squeezes its content to a sliver, Work's home among them. | Audit SW-22, WP-11, AS-19, AS-42, CA-8, AG-17, WB-58 | Open | Collapse the list rail below about 640px in the library's frame, then adopt it in the portal | M |
| S-9 | Tenants as separate products: every page of every tenant is titled "Work Portal"; the workspace chooser is branded "WORK"; landing pages open on a "Pick a…" placeholder; record pages are laid out several ways; settings are named three ways. | Audit SW-1, SW-25, SW-27, SW-30, SW-38; `portal/index.html:9` | Open | Title and brand from the tenant's display name; open the most recent item on a landing page; one record frame | M |
| S-10 | The smaller gaps in Social and the shell: direct messages have no group or mute, forwarding gives no confirmation, raw ids, card grids where tables are the rule, copy slips, an empty footer bar in Candidates. | Audit: the minor and polish findings in the Communication and sweep documents | Open | Work through them page by page | M |

## The agent composer

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| CO-1 | **Blocker.** On the Auth Migration initiative every request the mock does not recognise gets one unrelated canned answer, marked Complete. | Audit AG-2; `middleware/src/mock/responses.ts:147,181` | Open | Choose the canned row from the raw question, not from the message with the initiative id appended | S |
| CO-2 | Outside the deck editor the composer cannot change anything, in any tenant, and does not say so: a request to act is answered as a question and authority is never stated. Voice, the palette and the composer each do things the others cannot. | Audit AG-1, AG-3, AG-8 | Open | Typed operations proposed as a card with Apply for each record type, as decks have, starting with work items, decisions and access decisions; one registry of actions for all three surfaces; say "advises only" until then | L |
| CO-3 | One chip, three meanings: "Agent" is an assistant on two pages, a table filter on about thirty and a three-command box on one; in four tenants a list page's composer cannot answer a question; in Assessment and Access the help text promises answers that are rejected. | Audit AG-5 to AG-7, AG-9 to AG-11 | Open | Label the table input as a filter, or pass unrecognised text to the tenant's assistant; cover the questions the help names | M |
| CO-4 | Agent answers do not survive a reload, and no answer shows a cost. | Audit AG-4, AG-15 | Open | A transcript store in the mock keyed by session, and a pane that reloads its last session; return usage to the pane | M |
| CO-5 | Two acts happen without a clear confirm: opening an open work item puts keyboard focus on Dispatch, so one Enter starts a paid run, even on an item blocked on a decision; and in the deck editor a reword request skips the Apply card and reports a change it did not make. | Audit AG-20, AG-29; `portal/src/pages/project-detail/usePrepareJobDeck.ts:284`, `portal/src/components/decks/DeckComposer.tsx:91-98` | Open | Do not take focus on load and treat an item waiting on a decision as blocked; send every deck edit through the card | M |
| CO-6 | The chat commands' results are fragile and misstated: a reload loses every unposted result; approving a paused loop after a reload makes its card vanish; the plan card says the agent is working while it waits for approval, with Approve below the fold; "Save as document" posts a chat attachment; a posted summary shows raw markdown; `/deck` creates a deck on Enter and Social has no deck list or delete; creation steps tell nobody. | Audit AG-21 to AG-27 | Open | List the requester's recent runs per conversation from the run store; a "Waiting for you" state; render markdown in messages; preview before a deck is created; post a message when a step creates something | L |
| CO-7 | The computer instruction bar refuses with no reason and no way forward, and the mock's summaries, pages, diagrams and decks are not demoable. | Audit AG-28, AG-30 | Open | Show the server's reason and offer a new conversation; write the mock outputs per seeded conversation | M |
| CO-8 | The smaller composer gaps: three names for the assistant, pages with no composer, focus lost after a send, raw ids in answers, the Inbox count, no restore on a deck version. | Audit: the minor and polish findings in the composer document | Open | Work through them | M |

## Milo and the films

Recorded and reported: the phase-1 board film, film 3 (board, name required), film 5 and film 6 (coding; the owner rejected film 6 as incoherent), then film 7 (coding, take 8, 6:13) and film 8 (system design, take 3, 3:55), each with 28 checks. Not recorded: a Work huddle film, a Social room film, and the plan's five unscripted minutes with the owner.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| M-1 | The audio gate (the plan's second gate) is not built: what was heard equals the logged row, latency p50 1.5 s and p90 2.5 s, barge-in stop within 0.7 s. | `docs/milo-rebuild/REBUILD-PLAN.md:107`; no audio script under `scripts/milo-judge/` | Open | Build it on the harness clips through the turn owner; set the latency number from measurements | M |
| M-2 | The turn owner is off by default. Interviews still run the old hands-free path unless `MILO_TURN_OWNER=1`. | `middleware/src/lib/meeting-assistant/turn/turn-owner.ts:55-57` | Open | Make it the default for interviews once M-1 is green; record the decision | S |
| M-3 | The phase-1 deletions did not happen: the old router, rules, talking, runtime, held hooks and gate all remain, and the unused speech-to-speech session is still opened, kept alive and billed. | `docs/milo-rebuild/REBUILD-PLAN.md:84`; files under `middleware/src/lib/meeting-assistant/handsfree/` | Open | One deletion commit after M-2; it also removes the keepalive spend | M |
| M-4 | Latency: every live turn takes 2.5 to 4.4 s and no film met 3 s. Film 7's measured gaps were 3.74 s and 2.48 s. Most of it is the wait for the finished sentence. | `docs/milo-rebuild/FILM-PHASE1-REPORT.md:64-73`; `FILM-3-REPORT.md:54`; film 7 report on the film branch | Open | Measure end-of-turn detection first. The standing steer is correct over fast, so this is a measurement and a decision, not a tuning sprint | M |
| M-5 | Transcription seconds, text-to-speech characters and Decide tokens are not metered into the per-user budget or the interview cap. | Audit finding F8; nothing in `middleware/src/lib/meeting-assistant/spend.ts` or `middleware/src/lib/voice/ledger.ts` | Open | Money item: do it with or before M-6 | M |
| M-6 | Phase 2: Work and Social on the turn owner (shared act, default policy, social policy), then delete the room-mix path; one Work huddle film and one Social room film. | `docs/milo-rebuild/REBUILD-PLAN.md:86-94`; only `interviews/milo-policy.ts` registers a turn policy | Open | Start after M-3; the largest remaining Milo package | L |
| M-7 | Phase 3: split `orchestrator.ts` (2,886 lines), move `handsfree/*` into `turn/`, amend decision 9 in the interviews plan. | `docs/milo-rebuild/REBUILD-PLAN.md:96-102` | Open | After M-6 | M |
| M-8 | A split request is acted on before its second half arrives; only the model's `keep_listening` prevents it. | `docs/milo-rebuild/DECIDE-BAKEOFF.md:88` | Open | Add the code rule: nothing is done until the asker has been quiet since the sentence ended | S |
| M-10 | The "talking to Milo" tile ring is missing on both seats during a hold. | `docs/milo-rebuild/FILM-3-REPORT.md:56`; wired at `portal/src/components/shell/ShellCallHost.tsx:206-209` | Open | Find why the floating gallery loses it; library first if the tile needs a prop | S |
| M-11 | Library workarounds remain: the board fit strips a toolbar class inside the canvas library, and one test-id restyle is left. | Audit finding F12; `portal/src/lib/interviewsBoard.ts:168-173`; `portal/src/components/calls/RoomCallGallery.tsx` | Partly | Ship a `fit` prop on the canvas in ui-components, then delete the workaround | M |
| M-12 | The delivered films and their handoff note live in a folder outside the repository, and two reports cite it by a home-relative path. | Film 7 and 8 reports on the film branch | Open | Decide where delivered films live (a release asset or a private bucket) and replace the paths | S |
| M-13 | The scorecard's rating form has six advisory findings: placeholder contrast 4.2:1 and label baseline alignment. | Film 7 report on the film branch | Open | Fix in the library's form field tokens | S |
| M-14 | Undocumented settings: `TRANSCRIBE_MODEL`, `MOCK_TOOL_GAP_MS`, `HF_GATE_TX_QUIET_MS`, `MILO_TURN_OWNER`, `MILO_DECIDE_MODEL`, `MILO_PAD_WRITER_LIVE`, `INTERVIEWS_RECAP_MODEL`. | Audit finding F14; found only in code and the audit | Open | One table of settings in the README or the Milo docs | S |

## Platform, deploy and money

Cloud work happens on another machine, so the deploy rows could only be read from the documents, not checked.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| P-1 | No document records a deploy since 26 and 27 October. The owed list stands: middleware image, call smoke test, devbox stack, page-thread migration, access tenant schema. | `docs/next-steps.md:55-63`, `:451` | Unverified | Get the current state from the deploy machine and write one dated "deployed state" paragraph | M |
| P-2 | The signed-request replay table is built and wired but not deployed. Foundation must deploy before the runtimes and the middleware. | `docs/next-steps.md:123`, `:803`; `infra/SECURITY-NOTES.md` | Open | Part of the next deploy | S |
| P-3 | The knowledge base's per-tenant data sources need their migration run: replace the data source, backfill tenant metadata, re-ingest. | `docs/next-steps.md:125` | Open | Part of the next deploy | M |
| P-4 | The microVM runner's fixes from its first real deploy are merged, but its design document still reads as built and unproven in places. | `docs/microvm-runner-design.md` section 16 | Partly | Rewrite section 16 with what the deploy proved; the deploy machine knows | M |
| P-5 | Budgets on real spend: `next-steps.md` says real metering of every model dollar is not built, but the spend ledger and agent usage emission have landed since. | `docs/next-steps.md:81`; `docs/spend-map.md` (last changed 8 November) | Unverified | Reconcile the spend map with the ledger code and state what is still unmetered; M-5 is a known gap | M |
| P-12 | Assessment review decks are still drafted with no spend hold; the other three tenants' deck drafting and revision were put behind one on 27 November. The assessment draft runs as an asynchronous agent run with only a concurrency cap, and a hold there would have to span the dispatch for every assessment command. A revise refused for budget now answers with a `reason`, which no page shows yet. | `middleware/src/lib/assessment-dispatcher.ts:67`; `middleware/src/lib/deck-shared/spend.ts`; `docs/spend-map.md` | Partly | Meter the assessment dispatcher as its own change; show the revise reason in the deck editor | M |
| P-6 | One 1-vCPU middleware task is CPU-bound near 100 calls and 1,000 sockets, and no option has been chosen. | `docs/next-steps.md:75` | Open | Decide between a larger task, a smaller advertised profile and the multi-node router; record it | S |
| P-7 | `k8s/crds/middleware-workload.yaml` ships `REPLACE_ME` for the signing secret and policy store, and the media server's metrics scrape needs a token. | `k8s/crds/middleware-workload.yaml:30-38`; `docs/next-steps.md:458` | Open by design until a cluster exists | Leave; note it in the deploy runbook | S |
| P-9 | Privacy in the public repository: account ids remain in eight tracked `infra/` files, one tracked spec holds a machine path, and commits on `main` carry an author address on a local hostname (git has no email configured on the build machine). | Audit finding F13; `docs/next-steps.md:809`; `portal/e2e/_tmp/shot.spec.ts` | Open | Move the ids to untracked config, delete `portal/e2e/_tmp/`, set the commit email to the noreply address; decide on history | M |
| P-10 | A fresh clone still needs access to private dependency repositories or the vendored tarballs. | Audit finding F7; `portal/vendor/` | Open | Follows from the library releases; restate once the pins are level | M |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| P-13 | Initiative budgets and their brake count bot runs only in the default read mode. So three different "spent this month" totals are on screen, and work starts past a hard cap. Turning the ledger mode on fixes that and exposes a second fault: Work's budget summary then counts the Candidates tenant's spend. | Audit AU-6, AU-7, WP-2, WB-6; `middleware/src/providers/budgets.ts:1105`, `middleware/src/providers/spend-ledger.ts:453` | Open | Run the backfill and one dual-read pass, set the ledger mode in the mock script and the deploy stack, and apply the spend report's source filter to the summary in the same change | M |
| P-14 | A program owner can set, replace or delete anyone's personal budget, the org leader's included, and so stop their paid work. | Audit AU-8; `middleware/src/routes/user-budgets.ts:83` | Open | Decision to implement: a program owner writes personal budgets only for people on initiatives they own, and never for a higher role | S |
| P-15 | Money on screen that is not explained: the Budgets table hides the reserve that makes its columns add up; a run's cost is hidden behind a "Demo data" mark and its dispatcher is never named; the Cost page shows dollars to roles the spend report withholds them from; the mock's chats leave unknown-cost rows and 20-minute holds. | Audit WP-3, WB-6, AU-9, AU-10, AU-14 | Open | Show the reserve; show the figure beside the mark and name the dispatcher; put the Cost page behind the budget tier or label it as token estimates; have the mock's final event carry usage | M |
| P-16 | The knowledge-base registry's by-id and by-slug routes cross tenants: a Work hr-admin can read, upload into, rename and delete another tenant's knowledge base. | Audit AU-25; `middleware/src/routes/kb-admin.ts:429-489` | Open | One helper that loads the entry and answers not-found unless its tenant is the caller's, used by every by-id and by-slug route, with a cross-tenant test | S |
| P-17 | Session freshness: a revoked or expired grant keeps working at the API for up to two minutes, although the page promises sign-out "at its next request"; a new grant is offered at once and cannot be entered for the same two minutes, with no message. | Audit PA-1, PA-2; `middleware/src/lib/session.ts:545`, `middleware/src/routes/session.ts:302` | Open | Compare the cookie's epoch with the user's on every request; resolve live grants on a workspace or role switch, and show the refusal in the chooser | M |
| P-18 | Two reads are wider than their pages, and one is wider than its tenant: a Work member can list the knowledge base's documents, performance reviews among them; per-person scores reach every role through the graph API; a Work hr-admin reads the people directory of all six tenants. | Audit WB-43, WB-49, WB-18, AU-1; `middleware/src/index.ts:339`, `middleware/src/routes/identity.ts:54` | Open | Gate the document listing like the Knowledge page and keep personal reviews out of the shared base; drop the score from graph answers for roles without the leaderboard. Decision to implement: hr-admin is a Work role and sees people with a Work grant; the cross-tenant admin keeps the full list | M |
| P-19 | Local compute: a job its owner cancelled on their own machine can be put back on it by someone else; every Work member reads another person's machine-job prompt; a run on a paired machine reaches further than the job implies (a job with no repository runs where the worker was started, and checkouts are shared by repository name). | Audit AU-21, AU-22, AU-24; `middleware/src/routes/work.ts:365-392`, `tools/local-compute-worker.mjs:733-761` | Open | Only a machine's owner requeues a job addressed to it; hide a personal job's prompt from others; run a repository-less job in a fresh folder and name checkouts by host, owner and name | M |
| P-20 | The signed-out path cannot be exercised locally: without the dev flag the server will not boot, and with it every caller with no cookie is a demo identity. Identity administration answers 503 on the mock. | Audit AU-2, AU-3, SW-7; `middleware/src/lib/session.ts:452-462`, `middleware/src/routes/identity.ts:135-248` | Open | A local strict profile, and a test that walks the route inventory with no cookie; back grant edits and user creation with the mock cast | M |
| P-21 | Three findings are withheld from the public audit until they are fixed: two at the API that need no sign-in, and one in CI. The owner has the detail. | Audit AU-20, AU-31, HY-5 | Open | Fix all three, each small, then publish them as found and fixed | S |
| P-22 | A first deploy "completes" with the middleware unable to log in to the database: the roles step is not in the deploy script, the health check still answers 200, there is no deploy runbook, and pipeline queues have no deployed transport. | Audit EH-1, EH-6, EH-8, EH-9; `infra/scripts/deploy.sh:1037-1044`, `middleware/src/lib/health-handler.ts:56-61` | Open | Run the roles step from the deploy script, make health fail when the datastore probe fails, and write the runbook | M |
| P-23 | Features that cannot leave the mock: the Access tenant's store, runbooks and run reports, design reviews, and prompt evals, which are simulated in every environment while their pass rate gates a prompt's release. | Audit EH-2 to EH-5; `middleware/src/providers/access.ts:43-45`, `middleware/src/providers/prompt-evals.ts:211` | Open | A real store for each, Access first; do not gate a release on a simulated eval | L |
| P-24 | The smaller authority gaps: validation before authority on a few routes, an interactive browser that takes any URL, crawl refusals that answer 500, a repository name with dot segments, a dev server that binds any address it is told to, a control character that breaks an exported deck, an upload link whose token rides in the URL. | Audit AU-4, AU-5, AU-11, AU-13, AU-23, AU-26 to AU-30 | Open | Work through them; each is small | M |
| P-25 | Privacy in the public repositories goes wider than P-9 records. The lab account id is in 13 tracked files outside `infra/`. A provider's account user id is unredacted in a tracked recording. Git has no global commit address on the build machine, so every repository but the portal still commits with its hostname, this week's library releases among them. Commit and tag metadata, and the portal's history, carry more than the 28 November decision weighed. Secret scanning and push protection are off on four of the five public repositories. | Audit EH-21 to EH-23, HY-1 to HY-4, HY-6 to HY-13 | Open | Set the noreply address globally with `user.useConfigOnly`; turn on secret scanning and push protection; redact the recording and use placeholder ids; retake the history decision with the full list | M |

## Voice navigator

Built and hardened through 10 November; nothing has changed since the interviews work began.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| V-1 | The capability catalogue is 652 characters under the context-window limit, so the next capability has to trim first. | `docs/voice-navigator-gaps.md` "Coverage (10 November)"; `portal/src/lib/voice/__tests__/contextWindow.test.ts:129` | Open | Trim or split the catalogue per tenant before adding Candidates or access capabilities | M |
| V-2 | Three catalogue gaps: decision records are found only by a naming convention, the bell's entries have no read route of their own, and a runbook is still called a "document" in one knowledge search line. | `docs/voice-navigator-gaps.md` "Coverage (10 November)", Open | Open | Three small fixes | S |
| V-3 | No real session has run in a deployed environment, and the four and a half silent minutes of 9 November have no proven cause. | `docs/next-steps.md:460`, `:767` | Open | Cloud-side; diagnostics are in place for the next occurrence | S |
| V-4 | No voice document mentions the Candidates, access or pipelines tenants, so whether the navigator is offered there is undocumented. | `docs/voice-navigator-spec.md` | Unverified | State the position per tenant in the spec | S |

## Meeting assistant and learning loop

The learning loop is done. The meeting assistant outside interviews is merged with its flag off and still on the old room-mix path; what remains is mostly proof against real things.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| A-1 | The paid proof of the old voice gate never ran. The key has worked since 19 November, but phase 2 of the rebuild replaces that gate. | `docs/meeting-assistant-audit.md` "Still open"; `docs/next-steps.md:1077` | Open, about to be superseded | Do not spend on it; strike it when M-6 lands | S |
| A-2 | No real multi-person call outside interviews has run on the current code; the echo guard is unproven on a long call and the attribution fix has not been seen live. | `docs/next-steps.md:1079`, `:1089` | Open | Hold one real call after M-6, not before | M |
| A-3 | The watcher's one-cent model check has not run because credentials had expired. | `docs/next-steps.md:1079`; `scripts/meeting-assistant/watcher-check.mjs` | Open | Run it when credentials are valid on the build machine | S |
| A-4 | The SQL stores have never run against a real database; the statements were checked as text only. | `docs/next-steps.md:1091` | Open | Run the store suite once against the local Postgres container | M |
| A-5 | Private answers stay in the asker's inbox after a record is deleted, because the notification service has no delete. | `docs/next-steps.md:1092` | Open | Add a delete to the notification service, then call it from erase | M |
| A-6 | Package 8: joining scheduled rooms on its own, a real media participant, minutes from the recorded transcript. | `docs/next-steps.md:1093` | Open | Not before M-6 | L |
| A-7 | Small leftovers: unit-test-only paths with no walk step, "Create work item" pressed twice across two servers, the meeting page missing from the DOM audit's route list, the proposal bell wording, the call bar `truncate` workaround. | `docs/meeting-assistant-audit.md` "Still open" (third sweep) | Open | Batch into one cleanup lane | M |
| A-8 | Films that were asked for and not made: document collaboration, the whiteboard, and the access tenant with live cursors. | `docs/next-steps.md:1081` | Open | The film tooling is on `main` now; schedule when wanted | M |
| A-9 | The mock world has no ledger entry with an unknown cost and fewer runs than one page, so two walk assertions only run "when present". | `docs/next-steps.md:1041` | Open | Add one unknown-cost row and enough runs to the mock world | S |

## UI library

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| U-1 | Nine queued composites are still worked around in the portal: the "Demo data" mark, a wrapping `DataTable` column, a typed `table` prop through `CollectionPage`, a read-only document without a fixed-height parent, a `ChangeReviewCard` confirmation step, a `ConfirmDialog` body node, the evidence line, a single `ComputerWorkspace`, and the mock shell wording. | `docs/ui-components-queue.md`; `portal/src/pages/iq/RunPage.tsx:159,262`; `portal/src/pages/computers/ComputersPage.tsx:300` | Open | One batched library release, then adopt; never one release per row | L |
| U-2 | Four library-first items are missing from the queue file: a canvas `fit` prop (M-11), the call bar `truncate` drawing a flex box, the form placeholder contrast (M-13), and two-line titles in the Decisions list. | Audit finding F12; `docs/meeting-assistant-audit.md`; `docs/next-steps.md:802` | Open | Add the four rows to the queue file so one release can take them | S |
| U-3 | Two layout findings from the walk of 27 November, both older than that week's work: on the scorecard the red-flag checkboxes sit at the far right edge of a full-width row, a screen away from their labels; and at 900 pixels the prepare page squeezes the plan into a narrow column beside the résumé viewer. A third from piece G3: at 900 pixels the Upcoming table is 968 pixels wide, so the page scrolls sideways and the Actions column is cut off. | Journey pieces G2 (steps G2c, G2f) and G3 (step G3b); `pt/pages/interviews/ScorecardPage.tsx`; `pt/pages/interviews/PreparePage.tsx` | Open | Put each checkbox beside its label (a library checkbox row if `Checkbox` has no label-first form); stack the prepare page below a width | S |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| U-4 | Library gaps the audit traced to ui-components: the list-rail frame has no phone-width behaviour (S-8); the palette's keyboard list leaves out record rows (S-5); `KeyValue` never wraps a value (C-30); the reply action leaves focus on its popover; `ChangeReviewCard` labels a required reason optional. | Audit SW-22, CM-2, CA-6, CM-30, WB-38 | Open | One library batch | M |

## Dependency repositories and pins

Since 11 November only ui-components (2.546.0), realtime-modules (0.151.0), platform-api, realtime-examples and pipeline-runtime (1.8.1) moved. event-catalog, distributed-core, service-runtime, message-queue and managed-nosql-store are quiet, clean and level with their remotes.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| D-3 | The portal's vendored CDK construct package is 0.1.0; its source in realtime-examples is 0.2.0. | `infra/package.json:14`; realtime-examples `cdk/package.json` | Impact unverified | Read the diff before the next cloud deploy and re-vendor if the stacks need it | S |
| D-4 | Local images for the `social` compose profile predate the 25 November pull, so the local gateway lacks the two guest-isolation commits; the three `document-workspace` images were also removed from the local machine on 25 November. | `docker-compose.yml:136`; realtime-examples `18bff74f`, `3db0a544` | Open | Rebuild through `node scripts/social-documents.mjs up` | S |
| D-5 | platform-api has 17 commits since 0.1.8 with no version, including mid-call interview recording and the captions shared secret. | platform-api `CHANGELOG.md:6` "Unreleased"; head `e029313` | Open | Cut 0.1.9, or 0.2.0 because `refresh-token` stopped forwarding `role`; re-run CI | S |
| D-6 | platform-api pins pipeline-runtime 1.5.3 and realtime-modules 0.146.5, so it lacks the 1.8.x approval fixes (a waiting run survives a restart and stays approvable). | platform-api `package.json:28-29` | Open | Move to 1.8.1 and 0.151.0, run the suite | M |
| D-7 | realtime-examples has three guest-isolation security commits that are unreleased and have never run in CI. | realtime-examples `CHANGELOG.md:3` "Unreleased"; `cef92bfe`, `18bff74f`, `3db0a544` | Open | After CI-1, re-run CI and cut 0.2.15 | S |
| D-8 | realtime-examples' own frontend and gateway are behind: realtime-modules 0.148.0 and ui-components 2.522.0. | realtime-examples `frontend/package.json:28-29`, `package.json:58` | Open, not urgent | One bump when the gateway is next touched; the portal uses its own frontend | M |
| D-9 | realtime-modules: a call ends at once when its last two sockets drop together, and the client hook never learns its call is gone after a reconnect. The portal works around both. | `docs/next-steps.md:1098-1101`; `portal/src/lib/useInterviewCallLoss.ts` | Open | Two library changes, then keep the portal's handling as the rare path | M |
| D-10 | live-video-streaming has a list of owner decisions and deploy prerequisites that nobody has acted on: Actions disabled in the repository, the media server's secrets before deploy, node size, webhook signature v2 in receivers, one real transcription, publishing the two client packages, the bucket allowlist, recording defaults. | live-video-streaming's `BACKLOG-PROGRESS.md:190` (in its docs folder), "Needs Connor" | Open since 11 November | Work the list top-down before any cloud deploy of the media server; CI and secrets first | L |
| D-11 | live-video-streaming still lists tap destinations to non-admin callers. | `docs/meeting-assistant-audit.md:96`; `docs/next-steps.md:1090` | Open | Fix in the media server's repository | S |
| D-12 | Bundled UIs carry old library tarballs: live-video-streaming (2.520.0 and 0.147.1) and event-catalog's admin (2.509.0). | Their `ui/package.json` and `src/admin/package.json` | Open, low priority | Re-pack only when those UIs are next changed | S |
| D-13 | Four repositories pin event-catalog 0.10.7, one behind the metrics rate-limit fix in 0.10.8. | Pins at `a045aca` in platform-api, realtime-examples, realtime-modules, live-video-streaming | Open, low priority | The fix is server-side; take 0.10.8 in the next pin round | S |
| D-14 | distributed-core 0.52.0 and service-runtime 0.8.0 are adopted nowhere; every repository pins 0.51.2 and 0.7.3. | Pins at `5ff83f5c` and `6fb67ad` | Open, optional | No consumer needs the SQLite graph store or `superviseWorker` yet; move every repository together when one does | M |
| D-15 | dc-k8s-operator has been dormant since August on distributed-core 0.42.1. | Head `c1f8047d`, 18 August | Dormant | Decide whether it is still on the deploy path; if not, mark it retired | S |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| D-16 | Dependency CI: realtime-modules exceeds its 45-minute limit, so release 0.156.0 has no finished run; ui-components publishes with no test or lint step; pipeline-runtime's `main` cannot compile its own tests against the distributed-core it pins. | Audit EH-15 to EH-19 | Open | Raise or split the realtime-modules job; add test and lint to the ui-components publish workflow; move the pipeline-runtime pin | M |

## Documents and housekeeping

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| H-1 | `docs/next-steps.md` is 1,101 lines of dated narrative with open items buried between closed ones. Its status table describes 6 November; it says CI is green, that the access tenant is unfinished and that the microVM runner has never run in the cloud. It has no Milo section. | `docs/next-steps.md:7-18`, `:20-45`, `:74`, `:455` | Partly (it now points here) | Strike the stale lines as their rows here are closed; keep section 9 as the decision record | S |
| H-3 | `scripts/audit-loop/run.sh` points at three files that no longer exist, so it cannot run. | Path check on 25 November | Open | Delete the folder or restore the prompts | S |

### From the app gap audit of 30 November

From the [app gap audit of 30 November](audits/app-gap-audit-2026-11-30.md). Ids such as WP-1 or CM-3 are findings in its area documents, which hold the evidence.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| H-4 | 99 removed documents are still cited in the code (758 references), one of them in an error a user sees; the README and several comments describe things that are no longer true. | Audit EH-7, EH-10, EH-33 to EH-37, PA-18; `scripts/docs/removed-docs.txt` | Open | Fix the user-visible error first; strip the other references as files are touched | M |

## Planned work

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| K-1 | A deck builder. Done: the engine with 23 designed layouts, five styles (bold, editorial, minimal, playful, corporate), 148 icons, 33 graphics, emphasis runs and editable regions (realtime-modules 0.156.0); the editor edits in place on the slide, with pickers in the side pane and no form under the stage (ui-components 2.551.0); typed operations incl. set_style, set_decoration, set_emphasis and set_path; the composer proposes operations as an Apply card; voice edits; eight templates; five sample decks seeded from initiative records; the decks walk and the merge check green; a feature-tour film recorded with in-place editing and the agent (docs/deck-tour-film-report.md is its report). Left: the agent cannot add a KPI or chart slide in one proposal (a chart cannot refer to a slide created in the same list); gradient emphasis on a full-colour cover falls back to plain white but is still offered; style previews in the style picker are swatches, not renders; sample decks are rebuilt on boot so edits to them are lost on restart; no pipelines sample; image layouts hidden until an asset store exists; the live voice film waits on API credits; reports exist only for the Work tenant; kits, the drafting pipeline, the deck skill and platform-api on the shared engine are not started. | `docs/deck-builder-plan.md`; `docs/deck-edit-operations.md`; `docs/deck-tour-film-report.md` | Started | Let the agent add a chart slide in one proposal; hide gradient where it cannot show; the voice film once credits are added; then an asset store for images | L |

## Documents that now mislead

- `docs/next-steps.md`: "Where things stand", sections 1 to 4, and the CI line in section 10.
- `docs/milo-rebuild/FILM-5-CODING-REPORT.md`: its acceptance was withdrawn by the coding film restart note (on the film branch).
- `docs/milo-rebuild/FILM-PHASE1-REPORT.md` and `FILM-3-REPORT.md`: five items in their open lists are fixed.
- `docs/microvm-runner-design.md` section 16: "nothing has run against AWS".
- `docs/voice-navigator-gaps.md` section 4: reads as a plan; all of it is built.
- `docs/interviews-tenant-plan.md` decision 9: the rebuild plan says it must be amended.

## Not verified in this sweep

- The state of the cloud deploy, and anything else that only the deploy machine can see.
- The three validators in CI-9 and the full test suites; only static checks and the Candidates suites were run.
- Why platform-api's install failed (CI-6), and whether the vendored CDK package differs materially from its source (D-3).
- Who owns the two in-flight side worktrees (B-3, B-4); their sessions were not contacted.
- Whether a candidate's media join works against platform-api `main`; it is closed by commit message only (`a1cd486`).
- Anything that needs a running stack: the Candidates judge's current colour, the journeys, the real-Postgres and real-Docker suites.
- The four items in row C-18.
