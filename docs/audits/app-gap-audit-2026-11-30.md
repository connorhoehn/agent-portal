# App gap audit, 30 November 2026

The owner asked for an audit of the whole app that finds its gaps and writes them down. This is that audit. It looked at the six tenants as their users see them, at who can read and do what at the API, at what stands between the code and running anywhere but a local mock world, and at what the public repositories give away.

It found 436 gaps: 4 blockers, 131 majors, 232 minors and 69 polish items. Nothing was fixed in this pass.

The audit ran against commit `db9474c39` on the local mock world. Real audio and video, the live model, the live voice and the cloud were out of reach; what that leaves unjudged is listed under "What was not covered".

Every finding says whether it was OBSERVED in the running app or READ from the code, names the file behind it, and sizes the fix. Findings are numbered by area: WP and WB for Work, AS for Assessment, CA for Candidates, PA for Pipelines and Access, CM for communication and the shell, AG for the agent composer, AU for authority, EH for engineering, HY for repository hygiene and SW for the route sweep. The work that follows from the audit is tracked in the [ledger](../ledger.md), one row per package of fixes; the last section maps its rows to findings.

## Fixed since the audit

The counts in this document are as found on 30 November. Each fix is also marked on its finding.
- 30 November, `02240e622`: WP-1, WB-34, AG-2 (ledger W-1, W-3, CO-1). A childless epic shows with Add story; the runbook form renders the server's problems and its starting text passes; the mock picks its answer from the question alone.
- 1 December, `e23bf6199`: WB-1, WB-2, WB-3, WB-8, WB-29, SW-2 (ledger W-2). The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.
- 1 December, `e23bf6199`: AU-25, AU-8 (ledger P-16, P-14). Every by-id registry route checks the entry's tenant; a program owner writes personal budgets only for people on initiatives they own.
- 1 December, `e23bf6199`: AU-20 and AU-31, the two withheld API findings, are fixed and now published in full in the authority document. HY-5 stays withheld.
- 1 December, `e23bf6199`: the mock world no longer reads $0 spent on the first days of a month.
- 1 December, `d65991603`: PA-1, PA-2, AU-1, WB-43, WB-49, WB-18 (ledger P-17, P-18). Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.
- 1 December, `99f61aa95`: AU-6, AU-7, WP-2, WP-3 (ledger P-13). Budgets and their brake read the spend ledger; the summary leaves out other tenants' spend; headers show one month total with an unattributed line; the Budgets table shows the reserve.
- 1 December, `99f61aa95`: AS-1, AS-6, AS-24, AS-30, AS-32, AS-34, AS-41 (ledger AT-1). Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.
- 1 December, `b32ab244a`: CA-1, AG-20, AG-29 (ledger C-28, CO-5). An untouched scorecard draft is never stored or uploaded; the Prepare job card takes no focus on load and a decision-blocked item is blocked; every deck edit goes through the Apply card.
- 1 December, `916c93789`: CM-3, CM-4, CM-5, CM-13, CM-29 (ledger S-1). A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.
- 1 December, `29b5f3380`: EH-21, EH-22 (ledger P-26). The recording's user id and speech are redacted, the account ids outside infra are placeholders, and a check in CI keeps them out; the seed uses the in-month rule.
- 1 December, `c9161d142`: CM-1, CM-50, CM-51, CM-52, CM-53, CM-54 (ledger S-4). A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).
- 1 December, `76cf44f23`: CA-2, CA-4, CA-5, CA-9, CA-7, CA-14 (ledger C-29, C-32). A recruiter can end an application before a first round; hold and reject need no scorecard; an owed scorecard can be waived; a move to another day asks seats to accept again; the reminder's mark is stored.
- 1 December, `7b0545d03`: WP-5, AU-3, AS-4, AS-27 (ledger W-12, AT-3). Owner, role, grant and user writes work on the mock; archive, restore and reset are for leads, archive replaces delete, and a reset keeps history, records itself and saves the previous result.
- 1 December, `5b3546fa9`: CM-22, CM-23, CM-28, AU-12 (ledger S-3). A shared file opens or downloads; a deleted message's file is gone for everyone; a refused file is refused when picked; the recording Share control is removed until a guest page exists.
- 1 December, `32453ece7`: CA-6, CA-11, CM-63, CM-64, CM-65, CA-22, CA-23, CA-24 (ledger C-30, C-33). The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.
- 1 December, `a081c47f2`: AU-4, AU-5, AU-11, AU-23, AU-26, AU-27, AU-28, AU-29, AU-30 (ledger P-24). Authority is checked before lookups and parameters; the interactive browser and crawls refuse non-public targets with a 400; repository names and devbox session ids are validated; a development server refuses a network bind unless acknowledged; the drop link is not cached; deck text drops control characters.
- 1 December, `210d686d7`: WB-6, AU-9, AU-10, AU-14, AG-15, AG-31 (ledger P-15). A run shows its booked cost and who dispatched it; each total says what it counts; Cost page dollars follow the budget tier and are labelled estimates; the mock's agent chat settles its hold; the voice hold is released on any failure; an answer shows its charge.
- 1 December, `1b9499157`: CA-3 (ledger C-35, C-31). The candidate's call bar collapses into More at phone width with Leave always on the row; a room on a site with no video calls says so and the lead can start and end the round without a call.
- 1 December, `6200e7aa8`: AU-21, AU-22, AU-24 (ledger P-19). Only a machine's owner can put a job back on it; a machine job's prompt and output are read by its owner, its requester and the trace roles; each job runs in its own fresh folder.
- 1 December, `448102a21`: AS-5, AS-25, AS-33, AS-35, AS-40 (ledger AT-4). Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.
- 1 December, `219c4904d` (ledger S-11, C-36). A composer left on an ended huddle moves to the running call on join; admitting a candidate sends the room a live event, so the lead's page refreshes at once.
- 1 December, `f617b03e7`:  (ledger C-3, C-5, C-6, C-17, C-21, C-22). Small Candidates rows: an abandoned correction no longer reopens; a recruiter clears a candidate's notice from Upcoming; a missed round is not the next interview; the call-tile workaround is deleted; one more route table is checked. Decided: the code runner stays the mock by default.
- 1 December, `9d7ce9a74`: AS-26, AS-36, AS-38, AS-39 (ledger AT-5, AT-9). The bell carries requests, decisions, resets and finished runs; waiting-on-you is per person and each task has an owner; a scorecard refreshes when someone else changes it and a stale save is refused by name; a target-level change is confirmed with its team count and recorded.
- 1 December, `126eab7fa`:  (ledger CI-13, C-38, CI-2, CI-8, H-3, M-14, V-4, CI-10). The walk tables expect the 401 the gate has answered since 18 November (decided: a guest at a staff route stays 401, since the guest cookie never travels there); the voice inventory keys on method, path and file; the search-writers check passes and runs in CI; the dead audit script is gone; settings and the voice position per tenant are documented; the offline Milo judge runs in CI.
- 1 December, `81b58eded`:  (ledger AC-5, A-5, C-37, C-2). Access notifications name people and things, the admin lands on open requests, approvals confirm in place and the mock has a second admin; deleting a record clears its private answers; candidate notes are edited in place on the profile; Offer declined is walked.
- 1 December, `d049660cd`: PA-20, PA-21, PA-7, PA-13, PA-30, PA-24, PA-25 (ledger AC-1, AC-3, AC-4). Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.
- 1 December, `4c8eb6eee`: WP-4, WB-4, WB-9, WB-11, WB-46 (ledger W-5, W-6). An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.
- 1 December, `0ef4c1d2b`: AG-4, AG-5, AG-6, AG-7, AG-10, AG-11 (ledger CO-3, CO-4). An agent's answers survive a reload with their charge and only the asker reads them; a table composer's chip says Filter or Commands, with 'or ask' only where the tenant answers, and a phrase it cannot handle says where to ask.
- 1 December, `be974425f`: WB-26, WB-27, WB-30, WB-31, WB-32 (ledger W-8). A bot can be deleted and keeps its runs on record; its run cap and daily budget trip on the mock; its row updates after a run and Run confirms what it may spend; its schedule reads in words and can be edited; the PR trigger's wording says what it does.
- 1 December, `07f475896`:  (ledger D-5, D-7, D-13). Dependency releases: platform-api 0.2.0 and 0.2.1, realtime-examples 0.2.15 and 0.2.16, live-video-streaming 3.0.0, and pin-forward patches of service-runtime, managed-nosql-store, message-queue, pipeline-runtime, event-catalog and realtime-modules; every repository now pins event-catalog 0.10.9.
- 1 December, `39d25c7a9`:  (ledger D-6, D-14). The portal pins distributed-core 0.52.0, service-runtime 0.8.1, message-queue 0.7.1 and realtime-modules 0.157.1; platform-api 0.2.2 uses the library's work-graph type and pins realtime-modules 0.157.1.
- 1 December, `59ae85b93`:  (ledger AT-10, AC-6, C-40, W-14). Change lead, New campaign, the review keep and revoke, the candidate's Edit details and the job page's Cancel are in the page, not dialogs; the Access trail filters by whose access; a review task names the tenant's leads; an answered question shows on its session with a link from the run.
- 1 December, `048a7d643`: SW-1, SW-25, SW-27, SW-38, AS-10, AS-12, AS-14 (ledger S-9, AT-7). Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.
- 1 December, `ee985fa23`: WB-41, WB-42, WB-44, WB-35 (ledger W-9). On the mock an uploaded document syncs, is listed, is found in search by its text and can be deleted; the Documents tab reads the mock and says a refused credential in plain words; the Landing zone tab lists files; a runbook is no longer matched to a run on common words.
- 1 December, `79e4ad1c2`: WB-36, WB-37 (ledger W-10). A run reports what it did with each runbook it was given; a runbook can be retired and a proposal withdrawn or corrected, each with a reason and a record; a draft is linted before filing; the Runbooks pages open on the latest item.
- 1 December, `58ca4e82d`: WB-7, WB-12, WB-13, WB-14, WB-15, WB-48, WB-52, WB-53, SW-23, SW-15 (ledger W-11). The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.
- 2 December, `b00f4f57b` (ledger C-39, A-9, V-2). Both learning-loop walks pass 18 of 18 again: New runbook is back on the Runbooks page, Retry is offered only to people the server lets requeue, and the Runs list keeps its eight columns. The voice catalogue finds a decision's record by id, reads the bell, and calls runbooks runbooks. The mock holds an unknown-cost run and a second page of older runs that no longer crowd search or briefs. The two interview walk failures were the walk.
- 2 December, `2016efbea` (ledger C-18). A new opening's kit can start as a copy of another opening's, picked in the page, and says where it came from; no seeded run predates its work item.
- 2 December, `afa84997e`: WP-6, WP-7, WP-8. An initiative can be renamed, closed with a reason and reopened; a sprint can be edited, started and completed; a decision can be raised from an initiative or a work item.
- 2 December, `66d7cfe66`: WP-9, WP-10, WP-13. The Designs page says where designs come from and each design has a discussion thread; Add contributor opens a prefilled Access request for the people the viewer may request for; a decided decision can be reopened with a reason and its header names who decided.
- 2 December, `c84fe1279`: AG-1. On an initiative the agent proposes typed changes to work items, decisions and the initiative as a card with Apply, made as the person through the existing routes and recorded as through the agent.
- 2 December, `9681f4e09`: AS-2, AS-3. Publishing stores a snapshot of the team's result with a history; a lead signs a round off and it locks; Reset starts a new round and the previous result stays readable.
- 2 December, `d3c32a9d5` (ledger AT-2). Every writer honours a locked round through one check and a run finishing after sign-off is refused; publishing and signing off ring the team; the portfolio report is stored and the Reports page shows each team's last publication; evidence says which round it is from.
- 2 December, `97942c16a`: CM-7, CM-24, CM-36. A channel can be renamed, described, archived with a reason and restored; members are listed, added and removed; the last owner hands over before leaving; a channel whose last member leaves is archived.
- 2 December, `3b46d6ea5`: PA-28, PA-29 (ledger W-15, AC-7). A bot's name and target are edited in place and its table fits; an Access review's keep and revoke open under the row and a keep takes a comment; the Pipelines work graph opens a run and decks name their runs; Did not take place is on My interviews.
- 2 December, `608360a00`: WP-21 (ledger W-4). Cancelled is how a mistaken work item is removed: it takes a reason, says who and why on the item, leaves the board, the list and every count, and can be reopened; a cancel is refused while a run on the item is in flight.
- 2 December, `bc20dcf33`: CM-6, CM-8, CM-25 (ledger P-29). A Social admin or a channel's owner removes another person's message with a reason, kept in a moderation log and told to the author; channel rows show unread counts; the last-owner rule is the library's; the deck engine strips control characters itself (realtime-modules 0.158.0).
- 2 December, `2d88a76e9`: AS-9 (ledger C-41). ui-components 2.554.1 adopted: an initiative is renamed by clicking its title; Assessment's work graph says Team; a withdrawn proposal says Withdrawn; the call walk switches the composer to the huddle and passes.
- 2 December, `b799de376`: PA-3, PA-12, AG-8 (ledger PL-1, S-14). Pipelines reads, decisions and its live stream are scoped to the tenants the viewer holds a role in, a question goes to its named decider, and the operator role is a sensitive item. Voice proposes record changes through the same registry as the agent; a cancel can be asked and asks for its reason; a proposal survives a reload. On joining a call an empty composer moves to the huddle.
- 2 Dec 2026, `3bf3872fe`: EH-11, EH-12, EH-13, EH-14, EH-38, EH-39, EH-40, EH-41, EH-42, EH-43, EH-44, EH-45 (ledger CI-14). scripts/test-real-stores.sh runs the ten Postgres suites and the Python Postgres suites against a throwaway labelled container (102/102); fixed a schema-blind column probe and two Social tables missing from row-level security. Optional, not in the merge check.
- 2 Dec 2026, `9c548d729`: EH-7, EH-10, EH-33, EH-34, EH-35, EH-36, EH-37, PA-18 (ledger H-1, H-4). Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.
- 2 Dec 2026, `c5cfeb9bc`: SW-10, CM-26, AS-13, WP-12, CA-12, PA-14, WB-28, WB-45 (ledger S-7). No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.
- 2 Dec 2026, `52b98e9da` (ledger P-12, M-5). Assessment runs hold spend; the deck editor shows a budget refusal; Milo's transcription, speech and Decide spend is metered into budgets and the interview cap (rates in the price table, two marked estimates).
- 2 Dec 2026, `c5c21d8bd`. S-2: team removal confirmed and announced, Social's first setting (who can create channels), channels named by their current name.
- 2 Dec 2026, `e7bdb2a92`: PA-9 (ledger AC-2). Access admins add, retire and restore catalog items (sensitive adds need a second admin); a policy can be marked no override (sod-004 seeded as blocking with no override).
- 2 Dec 2026, `6c650fc23`: AS-7, AS-28, AS-29, AS-31, AS-37, AS-43 (ledger AT-6). Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.
- 2 Dec 2026, `6c45b4dd0`: PA-8, PA-22, PA-23. A blocked request is filed as blocked and can be overridden; memberships are refused to people who cannot enter; anyone signed in can ask for a workspace's entry role from its refusal page.

## Summary

| Area | Findings | Blockers | Majors | Minors | Polish |
|---|---|---|---|---|---|
| [Work: Plan and Design](app-gap-audit-2026-11-30/work-plan.md) | 24 | 1 | 9 | 11 | 3 |
| [Work: Build and Operate](app-gap-audit-2026-11-30/work-build.md) | 59 | 2 | 17 | 34 | 6 |
| [Assessment](app-gap-audit-2026-11-30/assessment.md) | 43 |  | 15 | 25 | 3 |
| [Candidates](app-gap-audit-2026-11-30/candidates.md) | 37 |  | 9 | 21 | 7 |
| [Pipelines and Access](app-gap-audit-2026-11-30/pipelines-access.md) | 32 |  | 11 | 15 | 6 |
| [Communication and the shared shell](app-gap-audit-2026-11-30/communication.md) | 57 |  | 18 | 29 | 10 |
| [The agent composer](app-gap-audit-2026-11-30/composer.md) | 38 | 1 | 17 | 17 | 3 |
| [Authority, isolation and money at the API](app-gap-audit-2026-11-30/authority.md) | 26 |  | 12 | 11 | 3 |
| [Engineering health](app-gap-audit-2026-11-30/engineering.md) | 68 |  | 14 | 42 | 12 |
| [Repository hygiene across the public repositories](app-gap-audit-2026-11-30/hygiene.md) | 13 |  | 5 | 8 |  |
| [The route sweep](app-gap-audit-2026-11-30/sweep.md) | 39 |  | 4 | 19 | 16 |
| **All** | **436** | **4** | **131** | **232** | **69** |

A **blocker** breaks a demo or a core flow. A **major** leaves a real user stuck or misled. A **minor** works but is wrong or awkward. **Polish** is cosmetic.

### What holds up

- **Every route renders.** 1,394 page loads across six tenants and 20 people raised no crash, no blank page and no timeout, and every role gate behaved as the route table declares.
- **The server is the gate almost everywhere.** About 17,600 scripted requests, as every role of every tenant, found no write a lower role could make, and the realtime gateway refused every channel outside the caller's tenant. The exceptions are a handful of routes that look a record up by id; they are in the list below.
- **Chat works between two people in real time:** presence, typing, delivery, reactions, pins, threads, edits and deletes.
- **The spend brakes refuse plainly** and leave no hold behind, and holds were given back on every exit that was walked.
- **Guest links are well built.** A candidate's link opened nothing of another candidate's or of the staff's.
- **Access works end to end on the mock:** request, approval chain, a real grant, revocation and an audit trail.
- **The pages are built from the component library.** No page has an inline style, the footer bar keeps to one row at every width, and visible text is clean of "undefined", "NaN" and filler.

### Where the gaps are

Seven patterns account for most of the 436.

1. **Creating works; what comes after does not.** An initiative, a sprint, a channel, a prompt, a piece of evidence or a bot can be made and then cannot be renamed, closed, corrected or removed (WP-6 to WP-10, CM-7, WB-10, AS-5, WB-30).
2. **The agent can answer and cannot act.** Outside the deck editor, asking the composer to do something changes nothing, in any tenant (AG-1 to AG-7). The one flow where an agent does act, a dispatched run, breaks on its own page (WB-1 to WB-4).
3. **Nobody is told, and nothing is recorded.** A reset, a revocation, a membership change, a decision on an exception and a configuration save happen silently (AS-26, AS-27, PA-20, CM-31). The bell is loud about chat and silent about work (CM-3, AS-26).
4. **Numbers and states disagree.** Three totals for one month's spend (AU-6), three counts of what is deployed (WB-7), a run that needs review after its change was approved (WB-8), pages that say "Live" over fixed data (WB-52).
5. **The mock world stops one step short.** Calls cannot start (CM-1, CA-3), an uploaded document is never indexed (WB-41), a drafted story never appears (AS-28), a bot cannot be deleted (WB-26), user administration answers 503 (AU-3). Each is small, and together they decide what can be shown in a demo.
6. **Trust edges.** The broad matrix is clean; the edges are not: a revoked grant that works for two minutes (PA-1), a registry that crosses tenants by id (AU-25), reads wider than their pages (WB-43, WB-49, AU-1), destructive acts open to the lowest role (AS-4, AS-27), a budget anyone's program owner can rewrite (AU-8).
7. **The owner's own rules.** Modals in 65 files (SW-10), pages that fall apart at phone width (SW-22), a running call that is not visibly live (CM-51), and six products that all call themselves "Work Portal" in the browser tab (SW-1).

### The state of each area

**Work, Plan and Design.** Reading and navigating are solid for all five roles, and creating an initiative, deciding a decision, signing off a design and setting a budget all work and show up where they should. The gaps start after "create": a hand-made initiative can never get a story, almost nothing can be edited or closed, the member role is read-only even on its own work, and the money on screen does not agree with itself.

**Work, Build and Operate.** The pages load cleanly and the role gates hold. The life of a dispatched run is where it breaks: a dead link, no timeline, no retry, no cancel, and a change its dispatcher cannot read. Bots, runbooks and Knowledge each work at the surface and fail one step in on the mock. The Observability pages label fixtures as live.

**Assessment.** One assessment can be run from a new team through evidence, a submission and a scoring run, and the seeded data tells one consistent story. It stops at the end: publishing saves nothing and nothing closes or locks a round. Mistakes are hard to undo, an assessor can delete a team or wipe its history, and the bell says nothing about any of it.

**Candidates.** The recruiter's path works through the pages, from a new opening to a candidate admitted through the guest link. Past that point the plain mock cannot run a round, because the call is the only way to start or end one. The worst defect is in a feature recorded as built: a second browser erases a scorecard draft. The stage rules still have holes at their edges.

**Pipelines.** A read-mostly ledger of other tenants' runs. Every page has real data and almost nothing can be done: no authoring, no run, no re-run, no promotion. A person who holds only a Pipelines role reads Work and Assessment runs and decides Work's gates, which the product has not yet decided it wants.

**Access.** The most complete of the young tenants on the mock. Its gaps are governance edges: acts that leave no audit row, a block that can never be overridden, grants that cannot be renewed, and a two-minute window in which a revoked grant still works.

**Communication and the shared shell.** Core chat is in good shape. The gaps sit around it: a noisy bell that keeps deleted text, files nobody can open, channels nobody can manage or moderate, calls that are not visibly live, and an assistant and a voice log that exist in some tenants and are advertised in all.

**The agent composer.** Present on most pages and useful for questions in Work. It cannot change a record anywhere outside the deck editor, its "Agent" chip means three different things, and its answers do not survive a reload.

**Authority and money at the API.** The broad picture is good: tenants, roles, peers' objects, guest links and the gateway all held. The findings are specific routes and rules, and the money underneath: budgets and their brake count only part of what is spent.

**Engineering health.** Most of the app can leave the mock; the Access tenant, runbooks, run reports, design reviews and prompt evals cannot. A first deploy has a missing step that nothing reports. Large groups of tests have never run in CI.

**The public repositories.** No live credential was found in any of the 13 repositories, at the tip or in history. What is exposed is personal and environment data: commit addresses, account ids and removed files that history still serves.

## The gaps that matter most

In order. "Confirmed in the code" means the coordinator opened the cited lines; "re-checked" means a second agent reproduced it from a fresh session.

1. **A hand-made initiative can never get a story** (WP-1, blocker). The new epic is invisible in the Work tab, and "New story" is offered only while a story is open. Observed twice; confirmed in the code.
2. **A dispatched run's page is broken** (WB-1, blocker; WB-2, WB-3, SW-2). Its link to the change is a dead route, the timeline never loads, Retry is never offered, and the people who dispatched the run are refused when they open its change. Found by two lanes independently; confirmed in the code.
3. **The new-runbook form crashes the page** (WB-34, blocker). "Send for review" on the form's own starting text replaces the page with an error and loses what was typed. Observed twice; confirmed in the code.
4. **On the flagship initiative the agent gives one unrelated canned answer** to anything the mock does not recognise, marked Complete (AG-2, blocker). Observed six times and re-checked from a fresh session; confirmed in the code.
5. **Outside the deck editor, asking the agent changes nothing** (AG-1, AG-3). Eighteen requests to act, across five tenants, produced no action and no proposal. The composer is advise-only by design and does not say so. The owner means to work mainly by asking.
6. **Budgets and their brake count bot runs only** (AU-6, AU-7, WP-2, WB-6). Three different "spent this month" totals are on screen, and an agent chat started on an initiative already past its hard cap. Observed on two fresh servers; confirmed in the code.
7. **A revoked grant keeps working for up to two minutes** (PA-1, PA-2). A revoked operator approved a Work change gate one second after revocation, while the page promised sign-out at the next request. Re-checked with timings; confirmed in the code.
8. **The knowledge-base registry crosses tenants** (AU-25). A Work hr-admin can read, upload into, rename and delete another tenant's knowledge base by its id. Observed twice; confirmed in the code.
9. **Two reads in Work are wider than their pages** (WB-43, WB-49). A member can list the shared knowledge base's documents, performance reviews among them, and per-person scores reach every role through the graph API. Observed; confirmed in the code.
10. **A program owner can rewrite anyone's personal budget,** the org leader's included (AU-8). Observed twice; confirmed in the code.
11. **In Assessment the lowest role can destroy work without a trace** (AS-4, AS-27). An assessor can delete a team for good, and Reset erases the change history and open questions and records nothing. Observed; confirmed in the code.
12. **An assessment never closes** (AS-2, AS-3). "Publish report" saves nothing, and nothing locks or signs off a round. Observed; confirmed in the code.
13. **A second browser erases a scorecard draft** while the page says it is saved (CA-1). The ledger recorded server-side drafts as built. Re-checked in two browser processes; confirmed in the code.
14. **The hiring loop has stuck states** (CA-2, CA-4, CA-5, CM-63). Nobody can reject before a first scored round; without a scorecard the hiring manager can neither hold nor reject; a seat that never scores owes forever; and a candidate who opens the link a day early is told the interviewer knows they are there.
15. **A running call is not visibly live on its page** (CM-51, CM-50). Someone outside the call sees only a small "Join" in the footer, which breaks the owner's rule, and "Start call" starts a second call.
16. **The bell is loud about chat and silent about work** (CM-3, CM-4, CM-5, AS-26). Every channel message becomes an item that reading does not clear, deleted text stays readable, Work's header carries Social items, and assessment work raises nothing. Re-checked.
17. **Files in chat** (CM-22, CM-23). A shared file cannot be opened or downloaded anywhere in the UI, and deleting a message leaves its file listed and downloadable. Confirmed in the code.
18. **Channels cannot be managed or moderated** (CM-7, CM-24, CM-25). No rename, archive or member list; a private channel can never get a second member; no role can remove another person's message.
19. **Plan records cannot be managed after they are created** (WP-6 to WP-10), and a member is read-only on their own assigned work (WP-4).
20. **Pipelines is read-only, and where it sits among the tenants is undecided** (PA-3 to PA-6).
21. **Access's governance edges** (PA-20, PA-22, PA-23, PA-7): acts with no audit row, a block that cannot be overridden, a membership that cannot be used, a grant that cannot be renewed.
22. **Phone width** (SW-22, CA-6). Every page built on a list rail squeezes its content to a sliver, Work's home among them, and the candidate's interview time is cut off on a phone.
23. **Modals** (SW-10). 65 files use a modal, dialog or drawer that is not a confirmation, against the owner's rule.
24. **A first deploy completes with the middleware unable to log in** (EH-1, EH-8), and four features cannot leave the mock (EH-2 to EH-5). Read, not run; re-read by a second agent.
25. **Privacy in the public repositories** (HY-1 to HY-4, EH-21 to EH-23), and three findings withheld until they are fixed (AU-20, AU-31, HY-5).

## What was not covered

- **Real audio and video.** No call, huddle or interview round could run with media; they need a Docker profile the audit did not start. Call pages were walked with the media stubbed.
- **The live model and the live voice.** Every agent answer, draft and voice session came from the mock. Answer quality, whether a model obeys "advise only", and cost on a charged request could not be judged.
- **The cloud.** No deploy, no cloud-backed store. The engineering findings are read from code.
- **The shared document canvas,** which needs the same Docker profile. Document editing, comments and history were not walked.
- **28 record routes** the sweep could not reach because no link leads to them; the tenant lanes walked most of them by hand.
- **Phone width beyond first render** for most flows, the dark theme beyond twelve pages, and any width other than 1440 and 390.
- **Local compute.** No machine was paired and no worker run, by rule; those findings are read from code.
- Each area document ends with its own list of what it did not reach.

## How it was done

Twenty-three agent runs, in 11 lanes, all on one model (`claude-mythos-5-2`) at its highest effort setting. Each worked in its own copy of the repository with its own mock server, and walked the app as real users: every role the mock world has a person for, at 1440 and 390 wide.

| Lane | Runs | How |
|---|---|---|
| Work: Plan and Design | 1 | Walked as all five Work roles at 1440 and 390 wide |
| Work: Build and Operate | 2 | Two passes: every page, then the flows behind them |
| Assessment | 2 | Two passes as assessor, lead assessor and program lead |
| Candidates | 2 | Two passes as recruiter, interviewer and hiring manager, and as the candidate through the guest link |
| Pipelines and Access | 2 | Two passes as each tenant's three roles |
| Communication and the shared shell | 3 | Chat with two people at once; then moderation, files and the footer; then calls, the meeting assistant and voice in their mock modes |
| The agent composer | 2 | What it offers and answers in every tenant; then every command that acts |
| Authority, isolation and money | 3 | A route-by-person matrix with one cookie jar per person; then money and guest links; then what the server fetches or runs, and peers' objects |
| Engineering health | 3 | One lane reading the code, git history and CI; two verifiers re-reading its findings |
| Repository hygiene | 1 | Tracked files, history, tags and commit metadata of 13 repositories |
| The route sweep | 2 | Every route for every role at two widths; then a visual pass over every distinct render |

**Checking.** A lane's mistakes arrive in the same voice as its findings, so the findings were checked three ways.
- The coordinator opened the cited code for every blocker and for the trust and money findings it ranked highest: 42 findings, all of which held.
- Second-pass lanes re-ran, from fresh sessions, the serious findings a first pass had seen only once. 29 findings were re-run this way and all 29 reproduced.
- The engineering findings were read from code by a lane that leaned on helper agents, so two further agents re-read 61 of the 68 against the code. None was refuted; 18 were corrected on a count, a line number or a cause, and twelve were lowered in severity, one of them from blocker to major. Each carries a "Verified" line.

No finding failed a re-check. Findings that were seen once and not re-run say so in their evidence.

**Withheld.** Three findings are published as one line each until they are fixed, because they could be used without credentials or would point at a broad token: AU-20, AU-31 and HY-5. Five hygiene findings and three engineering findings are published without their locations. The owner has the detail in each case.

**Limits.** Everything ran on one machine against the mock world in one day. A first pass was cut short where the machine slept. Three lanes used helper agents for reading code; where a helper's claim was not re-read, the finding says "READ by a sub-agent".

## Findings by area

- [Work: Plan and Design](app-gap-audit-2026-11-30/work-plan.md): 24 findings. Initiatives, My work, Decisions, Budgets, Designs and sprints in the Work tenant, walked as all five roles.
- [Work: Build and Operate](app-gap-audit-2026-11-30/work-build.md): 59 findings. Automate, Runbooks, the Agent library, Computers, Runs, Observability, Architecture, Knowledge, Capabilities and Scores in the Work tenant.
- [Assessment](app-gap-audit-2026-11-30/assessment.md): 43 findings. The Assessment tenant end to end, walked as assessor, lead assessor and program lead.
- [Candidates](app-gap-audit-2026-11-30/candidates.md): 37 findings. The Candidates tenant end to end, walked as recruiter, interviewer and hiring manager, and as the candidate through the guest link.
- [Pipelines and Access](app-gap-audit-2026-11-30/pipelines-access.md): 32 findings. The two youngest tenants, each walked as its three roles.
- [Communication and the shared shell](app-gap-audit-2026-11-30/communication.md): 57 findings. The Social tenant, the Communication section embedded in other tenants, the footer bar, notifications, search, calls, the meeting assistant and the voice navigator in their mock modes.
- [The agent composer](app-gap-audit-2026-11-30/composer.md): 38 findings. The composer at the foot of most pages, in every tenant: what it offers, what it answers and what it can change.
- [Authority, isolation and money at the API](app-gap-audit-2026-11-30/authority.md): 26 findings. Who can read and do what at the API whatever the UI hides: sessions, tenants, roles, other people's objects, money, guest links, and what the server fetches or runs. Scripted with one cookie jar per person against a local mock server.
- [Engineering health](app-gap-audit-2026-11-30/engineering.md): 68 findings. What stands between this codebase and running somewhere other than a local mock world: mock-only features, tests, CI, the dependency repositories, first run, deploy and repository hygiene. Read from code; nothing was run.
- [Repository hygiene across the public repositories](app-gap-audit-2026-11-30/hygiene.md): 13 findings. Tracked files, history, tags and commit metadata of the portal and its dependency repositories.
- [The route sweep](app-gap-audit-2026-11-30/sweep.md): 39 findings. One mechanical pass over every route for every role at two widths, then a visual pass over every distinct render.

## Where the work is tracked

The [ledger](../ledger.md) is the single list of open work. The audit added one row per package of fixes; every blocker and major is covered by a row.

| Ledger row | What it covers | Findings |
|---|---|---|
| W-1 | A hand-made initiative can never get a story | WP-1 |
| W-2 | A dispatched run's page is broken | WB-1, WB-2, WB-3, WB-8, WB-29, SW-2 |
| W-3 | "Send for review" on the new-runbook form crashes the page on the form's own starting text and loses what was typed | WB-34 |
| W-4 | Plan records can be created and then not managed | WP-6 to WP-10, WP-13, WP-21 |
| W-5 | A member is read-only on their own assigned work and cannot post in their own initiative's discussion; the portal is stricter than the server here | WP-4 |
| W-6 | The queue and the Inbox | WB-4, WB-9, WB-11, WB-46 |
| W-7 | The Agent library has no write path | WB-5, WB-10 |
| W-8 | Bots on the mock | WB-26, WB-27, WB-30 to WB-33 |
| W-9 | Knowledge on the mock | WB-41, WB-42, WB-44 |
| W-10 | Runbooks | WB-35 to WB-40 |
| W-11 | Operate pages contradict each other and call fixtures live | WB-7, WB-12 to WB-15, WB-19, WB-48, WB-52, WB-53 |
| W-12 | Mock world | WP-5 |
| W-13 | The smaller gaps in the Work tenant | the minor and polish findings in the two Work documents |
| AT-1 | Controls that do not do what they say | AS-1, AS-6, AS-24, AS-30, AS-32, AS-34, AS-41 |
| AT-2 | An assessment never closes | AS-2, AS-3 |
| AT-3 | Destructive acts are open to an assessor and leave no record | AS-4, AS-27 |
| AT-4 | Evidence and exceptions cannot be managed | AS-5, AS-25, AS-33, AS-35, AS-40 |
| AT-5 | Nobody is told | AS-26, AS-36, AS-38, AS-39 |
| AT-6 | Agent-drafted work stops short of usable | AS-7, AS-28, AS-29, AS-31, AS-37, AS-43 |
| AT-7 | The tenant still reads partly as Work | AS-9 to AS-12, AS-14, SW-26 |
| AT-8 | The smaller gaps in Assessment | the minor and polish findings in the Assessment document |
| C-28 | Opening a scorecard in a second browser erases the server-side draft while the page says it is saved | CA-1 |
| C-29 | Stuck states in the hiring loop | CA-2, CA-4, CA-5, CA-9 |
| C-30 | The candidate's own pages | CA-6, CA-11, CM-63 to CM-65 |
| C-31 | Without the media stack a round cannot be started or ended from any page, and both seats see a disabled button explained in environment-variable names | CA-3 |
| C-32 | Walk step G3c is red on re-run | CA-7, CA-14 |
| C-33 | What a round says afterwards | CA-22, CA-23, CA-24 |
| C-34 | The smaller Candidates gaps | the minor and polish findings in the Candidates document |
| PL-1 | What Pipelines is has not been decided in the product | PA-3, PA-12 |
| PL-2 | Pipelines is read-only | PA-4 to PA-6, PA-26, PA-27 |
| PL-3 | The smaller gaps in Pipelines | SW-23, SW-15, and the minor and polish Pipelines findings in the Pipelines and Access document |
| AC-1 | Acts that leave no audit row | PA-20, PA-21 |
| AC-2 | Dead ends | PA-8, PA-9, PA-22, PA-23 |
| AC-3 | Time-bound grants | PA-7, PA-13, PA-30 |
| AC-4 | A request for information has no answer state; review campaigns have no deadline and cannot be closed early; removing a last role locks a person… | PA-24, PA-25 |
| AC-5 | The smaller gaps in Access | the minor and polish Access findings in the Pipelines and Access document |
| S-1 | The bell | CM-3, CM-4, CM-5, CM-13, CM-29 |
| S-2 | Channels cannot be managed or moderated | CM-6 to CM-9, CM-24, CM-25, CM-31, CM-36 |
| S-3 | Files | CM-22, CM-23, CM-28, AU-12 |
| S-4 | Calls | CM-1, CM-50 to CM-54, SW-28 |
| S-5 | Search and the palette | CM-2, CM-10 to CM-12 |
| S-6 | The assistant and the voice log are uneven across tenants | CM-55, CM-58 to CM-62 |
| S-7 | The owner's no-modals rule | SW-10, CM-26, AS-13, WP-12, CA-12, PA-14, WB-28, WB-45 |
| S-8 | Phone width | SW-22, WP-11, AS-19, AS-42, CA-8, AG-17, WB-58 |
| S-9 | Tenants as separate products | SW-1, SW-25, SW-27, SW-30, SW-38 |
| S-10 | The smaller gaps in Social and the shell | the minor and polish findings in the Communication and sweep documents |
| CO-1 | On the Auth Migration initiative every request the mock does not recognise gets one unrelated canned answer, marked Complete | AG-2 |
| CO-2 | Outside the deck editor the composer cannot change anything, in any tenant, and does not say so | AG-1, AG-3, AG-8 |
| CO-3 | One chip, three meanings | AG-5 to AG-7, AG-9 to AG-11 |
| CO-4 | Agent answers do not survive a reload, and no answer shows a cost | AG-4, AG-15 |
| CO-5 | Two acts happen without a clear confirm | AG-20, AG-29 |
| CO-6 | The chat commands' results are fragile and misstated | AG-21 to AG-27 |
| CO-7 | The computer instruction bar refuses with no reason and no way forward, and the mock's summaries, pages, diagrams and decks are not demoable | AG-28, AG-30 |
| CO-8 | The smaller composer gaps | the minor and polish findings in the composer document |
| P-13 | Initiative budgets and their brake count bot runs only in the default read mode | AU-6, AU-7, WP-2, WB-6 |
| P-14 | A program owner can set, replace or delete anyone's personal budget, the org leader's included, and so stop their paid work | AU-8 |
| P-15 | Money on screen that is not explained | WP-3, WB-6, AU-9, AU-10, AU-14 |
| P-16 | The knowledge-base registry's by-id and by-slug routes cross tenants | AU-25 |
| P-17 | Session freshness | PA-1, PA-2 |
| P-18 | Two reads are wider than their pages, and one is wider than its tenant | WB-43, WB-49, WB-18, AU-1 |
| P-19 | Local compute | AU-21, AU-22, AU-24 |
| P-20 | The signed-out path cannot be exercised locally | AU-2, AU-3, SW-7 |
| P-21 | Three findings are withheld from the public audit until they are fixed | AU-20, AU-31, HY-5 |
| P-22 | A first deploy "completes" with the middleware unable to log in to the database | EH-1, EH-6, EH-8, EH-9 |
| P-23 | Features that cannot leave the mock | EH-2 to EH-5 |
| P-24 | The smaller authority gaps | AU-4, AU-5, AU-11, AU-13, AU-23, AU-26 to AU-30 |
| P-25 | Privacy in the public repositories goes wider than P-9 records | EH-21 to EH-23, HY-1 to HY-4, HY-6 to HY-13 |
| CI-14 | Tests that never run in CI: ten Postgres real-store suites (the spend ledger, holds, budget periods, run controls, the Access and Candidates… | EH-11 to EH-14, EH-38 to EH-45 |
| D-16 | Dependency CI: realtime-modules exceeds its 45-minute limit, so release 0.156.0 has no finished run; ui-components publishes with no test or lint… | EH-15 to EH-19 |
| U-4 | Library gaps the audit traced to ui-components | SW-22, CM-2, CA-6, CM-30, WB-38 |
| H-4 | 99 removed documents are still cited in the code (758 references), one of them in an error a user sees; the README and several comments describe… | EH-7, EH-10, EH-33 to EH-37, PA-18 |
