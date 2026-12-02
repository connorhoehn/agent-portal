# Ledger of open work

First written 25 November 2026 after a read-only sweep of the portal and every repository in its dependency chain, brought up to date on 27 November after two days of working it, and extended on 30 November with the rows that came out of the [app gap audit](audits/app-gap-audit-2026-11-30.md). This is the single list of what is open. An id such as WP-1 or CM-3 in a row's evidence is a finding in the audit's area documents, which hold the detail. Each row was checked against the code, the git history or the CI runs when it was written, not copied from older notes. [next-steps.md](next-steps.md) stays as history and as the record of decisions; where the two disagree, this file is the newer one.

Keeping it: when a row is done, delete it and name the row id in the commit message. When something new turns up, add a row with its evidence. Sizes are S (an hour or two), M (a day), L (several days).

## Where things stand (1 December)

- **The whole app was audited on 30 November** ([the audit](audits/app-gap-audit-2026-11-30.md)): six tenants walked as their users, authority and money tested at the API, the code read for what cannot leave the mock, and the public repositories scanned. It found 436 gaps, 4 of them blockers and 131 majors. The audit's top document lists what has been fixed since.
- **All four blockers are fixed,** and so are the trust and money findings: budgets and their brake read the spend ledger, a revoked grant is refused at the next request, the registry and the wide reads are scoped, local compute keeps a machine's jobs to their people, and the smaller authority gaps are tightened. One finding stays withheld until the owner supplies a CI token (P-21).
- **The small and medium rows of every tenant were worked on 1 December:** Work (mock writes, the queue and Inbox, bots, money on screen), Assessment (evidence, exceptions, notifications), Candidates (the guest's pages, what a round says afterwards), Access (the trail, renewals, campaigns), Social (files in chat, calls), the composer's chip and saved answers, and each tenant's own title and brand.
- **What is left is mostly large:** the agent cannot act outside decks (CO-2), records cannot be managed after they are made (W-4, S-2), an assessment never closes (AT-2), Pipelines is read-only (PL-2), several features cannot leave the mock (P-23), and Milo's rebuild is half landed (M-1 to M-3).
- **Dependencies are level:** every repository released and pinned forward on 1 December, and the portal pins the current release of each.
- **Not re-checked since 27 November:** the two side worktrees (B-3, B-4) and Actions on the private repositories (CI-1).
- **95 rows are open:** platform and money 15, Candidates 11, Milo 10, Social and the shell 8, dependency repositories 8, Work 6, meeting assistant 6, CI 5, the agent composer 5, branches 4, Assessment 3, Pipelines 3, voice 3, UI library 3, Access 2, documents 2, planned 1.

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

1. **The rows in flight** (1 December): Knowledge and Runbooks on the mock (W-9, W-10), the Operate pages and Pipelines' smaller gaps (W-11, PL-3).
2. **The larger packages,** in the order the owner's way of working needs them: typed actions for the composer (CO-2), managing records after they are made (W-4, S-2), closing an assessment (AT-2), then the no-modals sweep (S-7) and phone width (S-8, with the library batch U-4).
3. **Money.** Milo's unmetered spend (M-5) and the assessment dispatcher (P-12).
4. **Milo (M-1 to M-3).** The audio gate, then the turn owner as the default, then the phase-1 deletion, which also stops paying for the unused speech-to-speech session.
5. **Proof against real things.** The real-database suites once locally (CI-14); a real gateway for the panel member's admit (C-1).
6. **Documents (H-1, H-4).** Strike the stale lines in `next-steps.md`; fix the user-visible error that cites a removed document.

### Needs the owner

- **CI-1** Actions on the private repositories; four repositories are verified locally only.
- **P-21** A fine-grained read-only token for CI in place of the broad one. The one finding still withheld from the public audit waits on it.
- **P-25** The global noreply address, secret scanning and push protection on four public repositories, the commit-message hook, and the history decision retaken with the full list.
- **B-3, B-4** The two side worktrees: commit and push them, or say that this lane may. About 3,600 lines of pipeline-runtime and eleven ui-components source files exist nowhere else.
- **C-27** The candidate notice wording and Milo's three prompts.
- **K-1** API credits for the live voice film; read the deck plan and overrule any of its twelve decisions.
- **The deploy machine.** Pull `main`; write the deployed-state paragraph (P-1); follow the deploy steps in P-22; build the social images from the new pins (D-4); read the CDK package diff (D-3); move the `infra/` account ids (P-25).

## Branches and unmerged work

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| B-3 | pipeline-runtime: a new `/local` subpath (a SQLite-backed local job queue with lanes, gates, leases and a supervisor; changelog entries 1.9.0 and 1.9.1) is uncommitted in a side worktree and already in use from a packed tarball. `main` is still 1.8.1. | Worktree branch `handbuilt-local-jobs`, no upstream: `src/local/`, `test/local/`, `CHANGELOG.md` "[1.9.1] — 2026-11-25" | Uncommitted; untouched since midday on 25 November | Commit and push the branch now, then merge and tag 1.9.1 so the consumer stops depending on a side tarball | M |
| B-4 | ui-components: the Loops-page primitives are uncommitted in a side worktree: spacing fixes in `MarkdownView`, `MetaLine` and `ConnectionPill`, plus `StopCircleIcon` and `RelaunchIcon`. The work is based on 2.543.0 and labelled 2.544.0, a number `main` has since given to a different release; six of its files also changed on `main`. | Worktree branch `loops-page-primitives`, no upstream, base `d619f3581`; `main`'s 2.544.0 is `b5f2ac9bf` | Uncommitted; untouched since midday on 25 November | Rebase onto the current release (2.553.0 on 1 December), take the next free number, merge the six overlapping files, commit and release | M |
| B-5 | ui-components `main` has parked local changes: `.storybook/main.ts` points Storybook at an untracked `reference-sheets/` folder (728 files, 85 MB of design reference images). | Both dated 20 November; nothing upstream touches them | Parked | Decide: keep the sheets out of the public repository and revert the Storybook line, or commit the stories without the images | S |
| B-6 | Finished leftovers: the remote branch `origin/infra-interviews-milo-cloud` (merged on 26 November); a ui-components release clone on `t49-second-release` (26 commits behind `main`); three ui-components stashes from 2 November. The portal's main checkout still sits on a branch named `codex/milo-coding-film`, pushed as `main`. | `git branch -r`, `git stash list` | Finished or stale | Each owner removes its own; switch the checkout to `main`; nothing to merge | S |

## CI and checks

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| CI-1 | Actions does not start jobs on the private chain repositories: realtime-examples, pipeline-runtime, distributed-core, service-runtime. Every run since 11 November is red without executing. | Latest `main` runs of 11 to 18 November in each repository | Open, account-level | Owner restores Actions for private repositories (the three guest-isolation commits in realtime-examples, released on 1 December, have still never run in CI), then re-runs the latest `main` run in each; expect first-run failures to fix | S (owner) |
| CI-7 | The portal's CI dependency token is the owner's CLI token, so logging out revokes it. | `docs/next-steps.md:455` | Unverified | Swap in a dedicated token and record it | S |
| CI-9 | Three kept validators were failing on real debt on 7 November and were not re-run: route coverage (11 untested routes), component discipline (raw styled elements over budget), mock floor (stale wire snapshots). | `docs/next-steps.md:31-33` | Unverified | Run each with `--quick`, record the counts, then burn down or delete | M |
| CI-12 | Failures seen once each and not since: `npm ci` died compiling a native module inside a git dependency (platform-api on 19 November, the portal on 26 November), and `json-body.test.ts` answered 404 for a board snapshot in one full local run. | platform-api run on `e029313`; portal run on `92071b525`, shard 1; a local full run of 27 November | Unverified | Record a second sighting here and fix it then; if the install failure repeats, check the dependency token | S |
| CI-14 | Tests that never run, in CI or locally: ten Postgres real-store suites (the spend ledger, holds, budget periods, run controls, the Access and Candidates stores), the interviews real-Postgres and real-Docker suites (35 tests skipped; a 19-column insert with 18 values lived for two days in November because only a real database would catch it), the meeting assistant's SQL stores (checked as text only), two SQL reads added on 1 December (`bookedForRuns`, `chargeOf`), 240 Python tests (the row-level-security proof among them), and every Playwright spec and journey. | Audit EH-11 to EH-14, EH-38 to EH-45; `mw/lib/interviews/__tests__/interviews-postgres.test.ts:32`; `mw/lib/interviews/runs/__tests__/docker-executor.real.test.ts:16`; `docs/next-steps.md:1091` | Open | Run the real-store suites once against the local Postgres container and record the counts; then a database service in CI, a Python job, and one journey in CI | M |

## Candidates tenant

`mw/` below is `middleware/src/` and `pt/` is `portal/src/`.

### Hiring-loop gaps (from `docs/audits/candidates-gap-audit-2026-11-20.md`, each re-read in the code)

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-1 | What is left of closing a round and the waiting room (built 26 and 27 November, walked in piece G1): "Did not take place" is missing from the My interviews list; a panel member's admit while the lead is away has not been walked, because presence comes from live sockets; "bell sent" is remembered in memory and falls back to the inbox after a restart. | `mw/lib/interviews/cancel.ts`; `mw/lib/interviews/waiting-room.ts`; `mw/routes/interviews/admission.ts`; walk piece G1 (G1g says "NOT WALKED") | Partly | Add the missing list action; walk one knock with the lead absent against a real gateway | S |
| C-7 | One role per person at a time: only holders of `interviewer` can be seated. | `mw/routes/interviews/assignments.ts:57-62`; audit section 7 | Open | Derive reach from all of a person's grants in the tenant, or let a hiring manager or recruiter hold a seat | M |
| C-8 | Milo reads speech only. The recap, coach and plan see no résumé, pad or run results; one question has expected values; there is no tool to set the pad language, run code, move to the next question or write on the board. Since the audit he reads the board as text and his probes join the recap timeline. | `mw/lib/interviews/recap/prompt.ts:13`; `mw/lib/interviews/coach/prompt.ts:19`; `mw/lib/interviews/milo-tools/references.ts:46`; audit section 8 | Partly | Give the recap the final pad snapshot, run results and board text as citable sources; extract résumé text at upload; add a reference solution to kit questions; then the missing tools | L |
| C-9 | "Milo recommends" is now off by default behind `INTERVIEWS_MILO_RECOMMENDATION` (28 November; the scorecard page reads it as `miloRecommends` and renders nothing of the block, and computes no advice, unless it is `on`). Left: it is still computed in the browser only, is not stored or exported, and contradicts the one published notice version, so compute it on the server, store it with each scorecard version, show it on the debrief and export, and publish a matching notice version (C-27) before the setting is turned on. | `pt/lib/interviewsMiloAdvice.ts`; `mw/lib/interviews/consent/notice.ts:21,27`; audit section 9 | Open | Compute it on the server, store what was shown with each scorecard version, show it on the debrief and the export, publish a matching notice version (C-27) | M |
| C-11 | Candidate accessibility: live captions for the candidate are built and off (`INTERVIEWS_CANDIDATE_CAPTIONS`), because the notice candidates accept says they are not shown the transcript; three Yes/No questions are unnamed to screen readers because the library's radio group cannot be named. (The door walk at 768 and 390 pixels passes since 1 December.) | `mw/routes/interview-invite.ts` (captions); `pt/pages/join/`; `docs/ui-components-queue.md` | Partly | A notice version that covers captions (C-27), then turn them on; name the radio groups with the next library batch (U-4) | S |

### Smaller gaps

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-18 | A new opening's kit starts empty with no way to copy another's. Needs a body field or route, a snapshot recapture and a picker on the new-opening page. | `middleware/src/routes/interviews/openings.ts:103` | Open | Copy a kit from another opening | M |
| C-39 | Two walk failures seen on 1 December and not yet looked at: the starting-soon sweep rings no bell (harness check H0.h), and one of two open interview windows stays in after a reload (I2.1g). | `npm run journey:interviews`; walk piece I2.1 | Open | Reproduce each, decide product or walk, fix | S |

### Delivery and coverage

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| C-23 | Shipped with unit tests only, no judge row or walk: the whiteboard round end to end (draw, checkpoint, reveal, playback); the call chat unread and call float walks (files exist, no rows); `POST /interviews/:id/milo-intro` (no test); `ask_probe`, the pad confirmation and the board outline. | `scripts/validate-interviews.sh`; walk files `C1`, `C3`; commits `49db8197f`, `22256caef`, `379346511`, `da3a0929a` | Open | One whiteboard walk and its row; the two missing rows; one route test; one walk covering the three Milo tools | M |
| C-26 | Thirty-three look findings owned by the library are accepted, not fixed: contrast tokens, the dock at 900px, `SplitPane` rounding, marker spacing. | `scripts/validate-interviews.d/E3.findings` | Open | Fix in ui-components with U-1, then delete the rows | M |
| C-27 | Owner wording still open: the candidate notice and Milo's three prompts. One new notice version unblocks C-9 ("Milo recommends") and C-11 (captions). A star rating input is queued for the library. (The gate's answer to a guest was settled on 1 December: 401.) | Plan lines 205, 213, 259 | Open | Needs the owner's wording; then publish one notice version | S |
| C-34 | The smaller Candidates gaps: a panel member belled with no way to admit, a room that does not notice the round ended, an interviewer taken off a round and not told, no export of a candidate's file, a second kit save that must be retyped, PDF-only résumés, phone-width profile pages. | Audit: the minor and polish findings in the Candidates document | Open | Work through them | M |

## Work tenant

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| W-4 | Plan records can be created and then not managed: an initiative cannot be renamed, closed or deleted; a sprint cannot be started, completed or edited; nothing in the portal raises a decision; designs cannot be started or commented on; a contributor cannot be added from Work; a decision cannot be reopened. | Audit WP-6 to WP-10, WP-13, WP-21 | Open | Extend the initiative and sprint update routes and edit in place; add "Raise a decision"; say on the Designs page where designs come from, or add create; link "Add contributor" to an Access request | L |
| W-7 | The Agent library has no write path: "New asset" makes a prompt that the library and Search never show, and a prompt cannot be deleted or renamed. | Audit WB-5, WB-10 | Open | List Prompt Studio prompts in the library, or give library assets create, edit and retire; index prompts in Search | L |
| W-10 | Runbooks: on the mock a runbook cannot be seen to change what a run does; a person cannot retire one, withdraw a proposal or correct one filed with errors; runbooks are matched to a run by single shared words. | Audit WB-35 to WB-40 | Open | Have the mock runner report against the runbooks it was given; add Retire and Withdraw and lint before filing; raise the matching threshold | M |
| W-11 | Operate pages contradict each other and call fixtures live: three pages disagree on what is deployed, Sessions and Memory disagree, Observability says "Live" over numbers that do not move with traffic, Compare is empty for any selection, and "Runs" and "Changes" each name several different things. | Audit WB-7, WB-12 to WB-15, WB-19, WB-48, WB-52, WB-53 | Open | Feed the mock's own traffic into the observability reads, or mark those pages as demo data; one source for what is deployed; rename the duplicates | M |
| W-13 | The smaller gaps in the Work tenant: raw ids and model ids on screen, empty states with no next step, lock pages reached from links, the Computers page. | Audit: the minor and polish findings in the two Work documents | Open | Work through them page by page | M |
| W-15 | Left from the bots work of 1 December: the Bots table still scrolls sideways at 1280 and 1440 with the first column pinned; a bot's name and target cannot be edited. (Bots in Work search landed the same day with ui-components 2.553.0.) | `portal/src/pages/admin` bots list | Open | Fit the table; name and target edits | S |

## Assessment tenant

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| AT-2 | An assessment never closes: "Publish report" saves nothing, and there is no round, lock or sign-off, so re-assessing a team means Reset with no copy of the previous result. | Audit AS-2, AS-3; `middleware/src/routes/assessment.ts:493` | Open | Store each publication with its snapshot and show its history; add a round per team with sign-off and lock, and make Reset start a new round | L |
| AT-6 | Agent-drafted work stops short of usable: "Draft story" produces nothing on the mock; a drafted story cannot be read or acted on in the page; a summary has nowhere to go; "Fetch links" collects nothing; an unprocessed submission's page has no way to process it. | Audit AS-7, AS-28, AS-29, AS-31, AS-37, AS-43 | Open | Show the story in the page with accept, revise and discard; have the mock write one; fetch links on the server or rename the step; put Process on the record page | L |
| AT-8 | The smaller gaps in Assessment: raw ids and mixed date formats, the phone-width scorecard, a free-text lead, clipped columns. | Audit: the minor and polish findings in the Assessment document | Open | Work through them page by page; its dialogs are counted in S-7 | M |

## Pipelines tenant

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| PL-1 | What Pipelines is has not been decided in the product. Today a person who holds only a Pipelines role reads Work and Assessment runs, with their titles, people and costs, and decides Work's gates; an agent question that names its decider can be answered by any operator. | Audit PA-3, PA-12; `middleware/src/providers/pipeline-definitions.ts:542-612` | Open | Decision to implement: Pipelines stays the operations view, but reads and decisions are scoped to tenants the viewer holds a grant in, the operator catalog item is marked sensitive, and a question goes to its named decider | M |
| PL-2 | Pipelines is read-only: the author role cannot author, nothing can be run or re-run, a failed run has no next step, a passed dry-run leads nowhere, a cancelled run is recorded as failed, and a rejection needs no reason. | Audit PA-4 to PA-6, PA-26, PA-27; `middleware/src/routes/pipelines.ts:247-287` | Open | Decision to implement now: say on each page where a definition is authored and where a run is restarted or promoted, and fix the role's description; authoring in Pipelines itself is planned work | L |
| PL-3 | The smaller gaps in Pipelines: its Communication section is a dead end for every role, tables clip at 1440, raw ids and cron strings, the work graph cannot open a run, run-report decks print raw ids. | Audit SW-23, SW-15, and the minor and polish Pipelines findings in the Pipelines and Access document | Open | Drop Communication where chat is off; then page by page | M |

## Access tenant

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| AC-2 | Dead ends: a blocking policy refuses the request at submit, so its override can never be reached; a membership can be granted to someone who cannot enter the workspace; the "ask for access" pages have no control and most people cannot request entry at all; the catalog is fixed at nine items. | Audit PA-8, PA-9, PA-22, PA-23 | Open | File a blocked request in a blocked state for an access admin; check the beneficiary can enter the item's workspace; add entry roles to the catalog and a request control to the refusal pages | L |
| AC-7 | In a review row the Revoke question makes the table scroll sideways while it is open; Keep no longer takes a comment. | `portal/src/pages/access` reviews | Open | Put the question on its own line under the row; decide whether a keep needs a comment | S |

## Social and the shared shell

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| S-2 | Channels cannot be managed or moderated: no rename, archive, delete or member list; a private channel can never get a second member, and its owner loses it with one click; no role can remove another person's message or act on a person, and nothing is logged; channel rows show no unread marker. | Audit CM-6 to CM-9, CM-24, CM-25, CM-31, CM-36 | Open | Channel management routes and menu items; a moderator remove-message verb in realtime-modules with a visible log; unread counts on the channel list | L |
| S-5 | Search and the palette: Enter does nothing when a query returns only records; an exact title ranks below fuzzy commands; Work's search does not cover the chat it embeds; Candidates has no search. | Audit CM-2, CM-10 to CM-12 | Open | Put record rows in the keyboard list (ui-components); rank an exact title first; decide message and candidate indexing | M |
| S-6 | The assistant and the voice log are uneven across tenants: the voice log exists in two of the five voice tenants and only on the dev server; Milo and Meetings exist only in Work while every tenant's session advertises the assistant; someone outside a call is not told that Milo is transcribing it. | Audit CM-55, CM-58 to CM-62; `portal/src/App.tsx:23` | Open | One voice log every voice tenant can reach, in production builds too. Decision to implement: stop advertising and polling the assistant in tenants that do not grant it, until M-6; show "Milo is listening" beside Join | M |
| S-7 | The owner's no-modals rule: 65 files use a modal, dialog or drawer that is not a confirmation, in every tenant. | Audit SW-10, CM-26, AS-13, WP-12, CA-12, PA-14, WB-28, WB-45 Five moved on 1 December (Change lead, New campaign, the review keep and revoke, the candidate's Edit details, the job page's Cancel). Known to remain among many: Assessment's Reset and Archive, whose confirmations need a body. | Open | Move each into the page layout or the right-hand pane, the heaviest files first | L |
| S-8 | Phone width: every page built on a list rail keeps the rail and squeezes its content to a sliver, Work's home among them. | Audit SW-22, WP-11, AS-19, AS-42, CA-8, AG-17, WB-58 | Open | Collapse the list rail below about 640px in the library's frame, then adopt it in the portal | M |
| S-10 | The smaller gaps in Social and the shell: direct messages have no group or mute, forwarding gives no confirmation, raw ids, card grids where tables are the rule, copy slips, an empty footer bar in Candidates. | Audit: the minor and polish findings in the Communication and sweep documents | Open | Work through them page by page | M |
| S-12 | A recording cannot be shared with someone outside: the Share control was removed on 1 December because its link led nowhere. | Audit AU-12 | Open | A guest page scoped to one recording, with list and revoke beside it | M |
| S-13 | Record pages are laid out several ways: Work's decision, initiative and design records, and a run shown at two addresses; Assessment's team record; Access's request and policy records; the candidate record by role; Pipelines' run and definition records; initiative breadcrumbs skip the group level. Also from 1 December: Assessment's embedded Communication opens on the person's latest direct message and still shows the shared hangout rooms; Assessment's Knowledge pages still have panels called "Activity"; Assessment has no people page; Work's Runbooks pages still open on a placeholder. | Audit SW-30, SW-26 and AS-11 (the remaining parts), SW-27 | Open | One record frame, page by page; default Communication to the tenant's own channel | M |

## The agent composer

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| CO-2 | Outside the deck editor the composer cannot change anything, in any tenant, and does not say so: a request to act is answered as a question and authority is never stated. Voice, the palette and the composer each do things the others cannot. | Audit AG-1, AG-3, AG-8 | Open | Typed operations proposed as a card with Apply for each record type, as decks have, starting with work items, decisions and access decisions; one registry of actions for all three surfaces; say "advises only" until then | L |
| CO-6 | The chat commands' results are fragile and misstated: a reload loses every unposted result; approving a paused loop after a reload makes its card vanish; the plan card says the agent is working while it waits for approval, with Approve below the fold; "Save as document" posts a chat attachment; a posted summary shows raw markdown; `/deck` creates a deck on Enter and Social has no deck list or delete; creation steps tell nobody. | Audit AG-21 to AG-27 | Open | List the requester's recent runs per conversation from the run store; a "Waiting for you" state; render markdown in messages; preview before a deck is created; post a message when a step creates something | L |
| CO-7 | The computer instruction bar refuses with no reason and no way forward, and the mock's summaries, pages, diagrams and decks are not demoable. | Audit AG-28, AG-30 | Open | Show the server's reason and offer a new conversation; write the mock outputs per seeded conversation | M |
| CO-8 | The smaller composer gaps: three names for the assistant, pages with no composer, focus lost after a send, raw ids in answers, the Inbox count, no restore on a deck version. | Audit: the minor and polish findings in the composer document | Open | Work through them | M |
| CO-9 | Left from the composer work of 1 December: asking from the Initiatives list still moves the person to Search; the Assessment team page's Agent mode now answers workspace questions but is neither walked nor tested; restoring a conversation from the real memory store is untested; the rejection line on a table composer is faint and cut off. | Audit AG-9; `portal/src/pages/projects/InitiativeAgentPanel.tsx`; `portal/src/lib/tenantAnswer.ts` | Open | Answer in place on the Initiatives list; a test and a walk step for the team page; a test against the real store's shape; the status line in the library (U-4) | M |

## Milo and the films

Recorded and reported: the phase-1 board film, film 3 (board, name required), film 5 and film 6 (coding; the owner rejected film 6 as incoherent), then film 7 (coding, take 8, 6:13) and film 8 (system design, take 3, 3:55), each with 28 checks. Not recorded: a Work huddle film, a Social room film, and the plan's five unscripted minutes with the owner.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| M-1 | The audio gate (the plan's second gate) is not built: what was heard equals the logged row, latency p50 1.5 s and p90 2.5 s, barge-in stop within 0.7 s. | `docs/milo-rebuild/REBUILD-PLAN.md:107`; no audio script under `scripts/milo-judge/` | Open | Build it on the harness clips through the turn owner; set the latency number from measurements | M |
| M-2 | The turn owner is off by default. Interviews still run the old hands-free path unless `MILO_TURN_OWNER=1`. | `middleware/src/lib/meeting-assistant/turn/turn-owner.ts:55-57` | Open | Make it the default for interviews once M-1 is green; record the decision | S |
| M-3 | The phase-1 deletions did not happen: the old router, rules, talking, runtime, held hooks and gate all remain, and the unused speech-to-speech session is still opened, kept alive and billed. | `docs/milo-rebuild/REBUILD-PLAN.md:84`; files under `middleware/src/lib/meeting-assistant/handsfree/` | Open | One deletion commit after M-2; it also removes the keepalive spend | M |
| M-4 | Latency: every live turn takes 2.5 to 4.4 s and no film met 3 s. Film 7's measured gaps were 3.74 s and 2.48 s. Most of it is the wait for the finished sentence. | `docs/milo-rebuild/FILM-PHASE1-REPORT.md:64-73`; `FILM-3-REPORT.md:54`; film 7 report on the film branch | Open | Measure end-of-turn detection first. The standing steer is correct over fast, so this is a measurement and a decision, not a tuning sprint | M |
| M-5 | Transcription seconds, text-to-speech characters and Decide tokens are not metered into the per-user budget or the interview cap. | Audit finding F8; nothing in `middleware/src/lib/meeting-assistant/spend.ts` or `middleware/src/lib/voice/ledger.ts` | Open | Money item: do it with or before M-6 | M |
| M-6 | Phase 2: Work and Social on the turn owner (shared act, default policy, social policy), then delete the room-mix path; one Work huddle film and one Social room film. | `docs/milo-rebuild/REBUILD-PLAN.md:86-94`; only `interviews/milo-policy.ts` registers a turn policy | Open | Start after M-3; the largest remaining Milo package. It replaces the old voice gate, whose paid proof never ran: do not spend on that | L |
| M-7 | Phase 3: split `orchestrator.ts` (2,886 lines), move `handsfree/*` into `turn/`, amend decision 9 in the interviews plan. | `docs/milo-rebuild/REBUILD-PLAN.md:96-102` | Open | After M-6 | M |
| M-8 | A split request is acted on before its second half arrives; only the model's `keep_listening` prevents it. | `docs/milo-rebuild/DECIDE-BAKEOFF.md:88` | Open | Add the code rule: nothing is done until the asker has been quiet since the sentence ended | S |
| M-10 | The "talking to Milo" tile ring is missing on both seats during a hold. | `docs/milo-rebuild/FILM-3-REPORT.md:56`; wired at `portal/src/components/shell/ShellCallHost.tsx:206-209` | Open | Find why the floating gallery loses it; library first if the tile needs a prop | S |
| M-12 | The delivered films and their handoff note live in a folder outside the repository, and two reports cite it by a home-relative path. | Film 7 and 8 reports on the film branch | Open | Decide where delivered films live (a release asset or a private bucket) and replace the paths | S |

## Platform, deploy and money

Cloud work happens on another machine, so the deploy rows could only be read from the documents, not checked.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| P-1 | No document records a deploy since 26 and 27 October. The owed list stands: middleware image, call smoke test, devbox stack, page-thread migration, access tenant schema. | `docs/next-steps.md:55-63`, `:451` | Unverified | Get the current state from the deploy machine and write one dated "deployed state" paragraph | M |
| P-4 | The microVM runner's fixes from its first real deploy are merged, but its design document still reads as built and unproven in places. | `docs/microvm-runner-design.md` section 16 | Partly | Rewrite section 16 with what the deploy proved; the deploy machine knows | M |
| P-12 | What is still unmetered, now that budgets read the spend ledger (1 December): Assessment review decks are drafted with no spend hold (an asynchronous agent run with only a concurrency cap; a hold would have to span the dispatch for every assessment command), and Milo's transcription, speech and Decide spend (M-5). A revise refused for budget answers with a `reason` that no page shows. `docs/spend-map.md` was brought up to date on 1 December. | `middleware/src/lib/assessment-dispatcher.ts:67`; `middleware/src/lib/deck-shared/spend.ts`; `docs/spend-map.md` | Partly | Meter the assessment dispatcher as its own change; show the revise reason in the deck editor | M |
| P-6 | One 1-vCPU middleware task is CPU-bound near 100 calls and 1,000 sockets, and no option has been chosen. | `docs/next-steps.md:75` | Open | Decide between a larger task, a smaller advertised profile and the multi-node router; record it | S |
| P-7 | `k8s/crds/middleware-workload.yaml` ships `REPLACE_ME` for the signing secret and policy store, and the media server's metrics scrape needs a token. | `k8s/crds/middleware-workload.yaml:30-38`; `docs/next-steps.md:458` | Open by design until a cluster exists | Leave; note it in the deploy runbook | S |
| P-10 | A fresh clone still needs access to private dependency repositories or the vendored tarballs. | Audit finding F7; `portal/vendor/` | Open | Follows from the library releases; restate once the pins are level | M |
| P-20 | The signed-out path cannot be exercised locally: without the dev flag the server will not boot, and with it every caller with no cookie is a demo identity. (Identity administration on the mock was fixed on 1 December.) | Audit AU-2, AU-3, SW-7; `middleware/src/lib/session.ts:452-462`, `middleware/src/routes/identity.ts:135-248` | Open | A local strict profile, and a test that walks the route inventory with no cookie; back grant edits and user creation with the mock cast | M |
| P-21 | One finding is withheld from the public audit until it is fixed: in CI, a broad personal token is handed to dependency install scripts. The owner has the detail. (The two API findings that were withheld with it are fixed and published.) | Audit HY-5 | Open | Needs the owner: a fine-grained read-only token for the private dependency repositories; then switch the workflows to it | S |
| P-22 | The next deploy has steps nobody has written down, and a first deploy "completes" with the middleware unable to log in to the database: the roles step is not in the deploy script, the health check still answers 200, there is no deploy runbook, and pipeline queues have no deployed transport. Owed in the same deploy: the signed-request replay table (foundation before the runtimes and the middleware); the knowledge base's per-tenant data sources (replace the data source, backfill tenant metadata, re-ingest); and, since 1 December, `schema/spend_ledger_schema.sql` and the spend backfill (`middleware/src/lib/backfill-spend-ledger.ts`) before the server starts, because budgets read the ledger. | Audit EH-1, EH-6, EH-8, EH-9; `infra/scripts/deploy.sh:1037-1044`; `middleware/src/lib/health-handler.ts:56-61`; `docs/next-steps.md:123`, `:125`, `:803` | Open | Run the roles step from the deploy script, make health fail when the datastore probe fails, and write the runbook with these steps in order | M |
| P-23 | Features that cannot leave the mock: the Access tenant's store, runbooks and run reports, design reviews, and prompt evals, which are simulated in every environment while their pass rate gates a prompt's release. | Audit EH-2 to EH-5; `middleware/src/providers/access.ts:43-45`, `middleware/src/providers/prompt-evals.ts:211` | Open | A real store for each, Access first; do not gate a release on a simulated eval | L |
| P-25 | Privacy in the public repositories, what is left after 1 December (the recording is redacted, the account ids outside `infra/` are placeholders, and `scripts/check-sensitive-values.mjs` guards both in CI). Account ids remain in eight tracked `infra/` files, which the deploy machine must move together with its config. Git has no global commit address on the build machine, so a repository commits with its hostname unless the address was set in it (the portal and the ten repositories released on 1 December have it set locally). Commit and tag metadata, and the portal's history, carry more than the 28 November decision weighed. Secret scanning and push protection are off on four of the five public repositories. The commit-message hook exists and is not enabled. | Audit EH-23, HY-1 to HY-4, HY-6 to HY-13, finding F13; `docs/next-steps.md:809` | Open | Needs the owner: set the noreply address globally with `user.useConfigOnly`; turn on secret scanning and push protection; enable the hook with `git config core.hooksPath scripts/git-hooks`; retake the history decision with the full list; the deploy machine moves the `infra/` ids to untracked config | S |
| P-27 | On a cloud deploy an agent can still reach personal performance reviews: the data generator writes one review per person into the shared folder the default knowledge base ingests, and neither the knowledge-base query tool nor the search agent filters by who is reading. The mock's base no longer holds them. | `schema/synth`; audit WB-43 | Open | Decision to implement: reviews leave the shared corpus (their own store, read only by the scoring job); then check the help and evidence routes return no review titles | M |
| P-28 | An admitted candidate's call client receives the lead interviewer's internal user id, because the call carries every participant's real id. An opaque value in the room answer alone would hide nothing. | Audit AU-13; `portal/src/lib/interviewsRoom.ts:580` | Open | In realtime-modules, give a guest aliased participant ids and translate them in the guest's signalling; then adopt | M |
| P-29 | The deck engine's own validation accepts control characters in deck text; the portal strips them at save and at export as a stopgap. | Audit AU-30; realtime-modules `deck/DeckSpec.js` | Open | Strip them in `validateDeckSpec`, release, adopt, remove the portal's copy | S |
| P-30 | On a paired machine a cloned repository's own Claude settings still load, because the org's skills are installed into the checkout and load only when project settings do. | `tools/local-compute-skills.mjs` | Open | Load the org's skills from outside the checkout so a job can run with the repository's own settings ignored | M |

## Voice navigator

Built and hardened through 10 November; nothing has changed since the interviews work began.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| V-1 | The capability catalogue is 652 characters under the context-window limit, so the next capability has to trim first. | `docs/voice-navigator-gaps.md` "Coverage (10 November)"; `portal/src/lib/voice/__tests__/contextWindow.test.ts:129` | Open | Trim or split the catalogue per tenant before adding Candidates or access capabilities | M |
| V-2 | Three catalogue gaps: decision records are found only by a naming convention, the bell's entries have no read route of their own, and a runbook is still called a "document" in one knowledge search line. | `docs/voice-navigator-gaps.md` "Coverage (10 November)", Open | Open | Three small fixes | S |
| V-3 | No real session has run in a deployed environment, and the four and a half silent minutes of 9 November have no proven cause. | `docs/next-steps.md:460`, `:767` | Open | Cloud-side; diagnostics are in place for the next occurrence | S |

## Meeting assistant and learning loop

The learning loop is done. The meeting assistant outside interviews is merged with its flag off and still on the old room-mix path; what remains is mostly proof against real things.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| A-2 | No real multi-person call outside interviews has run on the current code; the echo guard is unproven on a long call and the attribution fix has not been seen live. | `docs/next-steps.md:1079`, `:1089` | Open | Hold one real call after M-6, not before | M |
| A-3 | The watcher's one-cent model check has not run because credentials had expired. | `docs/next-steps.md:1079`; `scripts/meeting-assistant/watcher-check.mjs` | Open | Run it when credentials are valid on the build machine | S |
| A-6 | Package 8: joining scheduled rooms on its own, a real media participant, minutes from the recorded transcript. | `docs/next-steps.md:1093` | Open | Not before M-6 | L |
| A-7 | Small leftovers: unit-test-only paths with no walk step, "Create work item" pressed twice across two servers, the meeting page missing from the DOM audit's route list, the proposal bell wording. | `docs/meeting-assistant-audit.md` "Still open" (third sweep) | Open | Batch into one cleanup lane | M |
| A-8 | Films that were asked for and not made: document collaboration, the whiteboard, and the access tenant with live cursors. | `docs/next-steps.md:1081` | Open | The film tooling is on `main` now; schedule when wanted | M |
| A-9 | The mock world has no ledger entry with an unknown cost and fewer runs than one page, so two walk assertions only run "when present". | `docs/next-steps.md:1041` The Runs page asks for 100 rows at a time, so the mock needs more than 100 runs (`middleware/src/mock/run-reports.ts`); the two checks are in `scripts/journeys/learning-loop-value-sweep.mjs`. | Open | Add one unknown-cost row and enough runs to the mock world | S |

## UI library

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| U-1 | Nine queued composites are still worked around in the portal: the "Demo data" mark, a wrapping `DataTable` column, a typed `table` prop through `CollectionPage`, a read-only document without a fixed-height parent, a `ChangeReviewCard` confirmation step, a `ConfirmDialog` body node, the evidence line, a single `ComputerWorkspace`, and the mock shell wording. | `docs/ui-components-queue.md`; `portal/src/pages/iq/RunPage.tsx:159,262`; `portal/src/pages/computers/ComputersPage.tsx:300` | Open | One batched library release, then adopt; never one release per row | L |
| U-3 | Two layout findings from the walk of 27 November, both older than that week's work: on the scorecard the red-flag checkboxes sit at the far right edge of a full-width row, a screen away from their labels; and at 900 pixels the prepare page squeezes the plan into a narrow column beside the résumé viewer. A third from piece G3: at 900 pixels the Upcoming table is 968 pixels wide, so the page scrolls sideways and the Actions column is cut off. | Journey pieces G2 (steps G2c, G2f) and G3 (step G3b); `pt/pages/interviews/ScorecardPage.tsx`; `pt/pages/interviews/PreparePage.tsx` | Open | Put each checkbox beside its label (a library checkbox row if `Checkbox` has no label-first form); stack the prepare page below a width | S |
| U-4 | The next library batch (ui-components 2.553.0 on 1 December took the portal's workarounds for file rules, Documents rows, composer labels, wrapping key-values, multi-line edit in place, the calls-off notice and the bot record type). Still to build: the list-rail frame at phone width (S-8); record rows in the palette's keyboard list (S-5); the reply action leaving focus on its popover; `ChangeReviewCard` labelling a required reason optional; a `fit` prop on the canvas, so the board's toolbar-class workaround can go; the call bar's `truncate` drawing a flex box; form placeholder contrast (4.2:1) and label baseline on the scorecard's rating form; two-line titles in the Decisions list; a nameable radio group (C-11); a label override on the work graph, which says "Project" in Assessment; the attachment image viewer, still portal code. Not checked: the table composer's rejection line looked pale in one screenshot, and the footer's calls-off notice at phone width outside the interviews room. | Audit SW-22, CM-2, CM-30, WB-38, AS-9, finding F12; `portal/src/lib/interviewsBoard.ts:168-173`; `docs/ui-components-queue.md` | Open | One release, then adopt; add the missing items to the queue file first | M |

## Dependency repositories and pins

On 1 December every repository released its unreleased work and pinned the others forward: ui-components 2.553.0, realtime-modules 0.157.1, platform-api 0.2.2, realtime-examples 0.2.16, live-video-streaming 3.0.0, pipeline-runtime 1.8.2, event-catalog 0.10.9, message-queue 0.7.1, managed-nosql-store 0.13.3, service-runtime 0.8.1, distributed-core 0.52.0. All are clean and level with their remotes, and the portal pins the current release of each.

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| D-3 | The portal's vendored CDK construct package is 0.1.0; its source in realtime-examples is 0.2.0. | `infra/package.json:14`; realtime-examples `cdk/package.json` | Impact unverified | Read the diff before the next cloud deploy and re-vendor if the stacks need it | S |
| D-4 | Local images for the `social` compose profile predate the 25 November pull, so the local gateway lacks the two guest-isolation commits; the three `document-workspace` images were also removed from the local machine on 25 November. | `docker-compose.yml:136`; realtime-examples `18bff74f`, `3db0a544` | Open | Rebuild through `node scripts/social-documents.mjs up` | S |
| D-8 | Bundled frontends carry old library archives: realtime-examples' own frontend and gateway (realtime-modules 0.148.0, ui-components 2.522.0; its root, `src/` and `cell-router/` pins moved forward in 0.2.16 on 1 December), live-video-streaming's UI (2.520.0 and 0.147.1) and event-catalog's admin (2.509.0). | realtime-examples `frontend/package.json:28-29`, `package.json:58`; the others' `ui/package.json` and `src/admin/package.json` | Open, not urgent | Re-pack each when its UI is next changed; the portal uses its own frontend | M |
| D-9 | realtime-modules: a call ends at once when its last two sockets drop together, and the client hook never learns its call is gone after a reconnect. The portal works around both. | `docs/next-steps.md:1098-1101`; `portal/src/lib/useInterviewCallLoss.ts` | Open | Two library changes, then keep the portal's handling as the rare path | M |
| D-10 | live-video-streaming has a list of owner decisions and deploy prerequisites that nobody has acted on: Actions disabled in the repository, the media server's secrets before deploy, node size, webhook signature v2 in receivers, one real transcription, publishing the two client packages, the bucket allowlist, recording defaults. | live-video-streaming's `BACKLOG-PROGRESS.md:190` (in its docs folder), "Needs Connor" | Open since 11 November | Work the list top-down before any cloud deploy of the media server; CI and secrets first | L |
| D-11 | live-video-streaming still lists tap destinations to non-admin callers. | `docs/meeting-assistant-audit.md:96`; `docs/next-steps.md:1090` | Open | Fix in the media server's repository | S |
| D-15 | dc-k8s-operator has been dormant since August on distributed-core 0.42.1. | Head `c1f8047d`, 18 August | Dormant | Decide whether it is still on the deploy path; if not, mark it retired | S |
| D-16 | Dependency CI: realtime-modules exceeds its 45-minute limit, so its releases have no finished run; ui-components publishes with no test or lint step. (pipeline-runtime compiles its own tests again since 1.8.2 on 1 December.) | Audit EH-15 to EH-18 | Open | Raise or split the realtime-modules job; add test and lint to the ui-components publish workflow | M |

## Documents and housekeeping

| Id | Item | Evidence | Status | Next action | Size |
|---|---|---|---|---|---|
| H-1 | `docs/next-steps.md` is 1,101 lines of dated narrative with open items buried between closed ones. Its status table describes 6 November; it says CI is green, that the access tenant is unfinished and that the microVM runner has never run in the cloud. It has no Milo section. | `docs/next-steps.md:7-18`, `:20-45`, `:74`, `:455` | Partly (it now points here) | Strike the stale lines as their rows here are closed; keep section 9 as the decision record | S |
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
- Why the `npm ci` failures happened (CI-12), and whether the vendored CDK package differs materially from its source (D-3).
- Who owns the two in-flight side worktrees (B-3, B-4); their sessions were not contacted.
- Whether a candidate's media join works against platform-api `main`; it is closed by commit message only (`a1cd486`).
- The Candidates judge's current colour, and the real-Postgres and real-Docker suites (CI-14).
