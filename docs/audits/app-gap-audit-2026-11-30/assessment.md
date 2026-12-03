# Assessment

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

The Assessment tenant end to end, walked as assessor, lead assessor and program lead.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Assessment

### Summary
The tenant opens cleanly for all three roles: 16 routes, no page errors apart from the document canvas, no sideways page scroll, and seeded data that tells one consistent story (the desk's 55 assessed dimensions, 28 open claims and 12 open questions match the portfolio and the question queue). One assessment can be run from a new team through evidence, a submission and a scoring run. It stops at the end: publishing saves nothing, and nothing closes or locks an assessment. Mistakes are hard to undo: evidence cannot be edited, a dismissed question cannot be reopened, and any assessor can delete a team. Two controls don't do what they say: "Clear" always fails, and the cohort motions in Configuration feed nothing. As a product it still reads partly as Work: the tab title, the word "Project" in the work graph, and a Communication section full of other products' channels.

### Top gaps
1. AS-1 "Clear" on Submissions always fails with a 400.
2. AS-2 "Publish report" saves nothing.
3. AS-3 No round, lock or sign-off.
4. AS-4 An assessor can delete a team for good.
5. AS-5 Evidence cannot be edited or removed.
6. AS-6 Dates show a day early.
7. AS-7 An unprocessed submission's page has no way to process it.
8. AS-12 Configuration's cohort motions are unused and disagree with the app.
9. AS-14 No rubric page and no people page.
10. AS-9 "Work Portal" title and "Project" wording.

### Findings

#### AS-1: "Clear" on Submissions always fails
- Severity: major
- Kind: broken
- Where: /assessment/submissions, assessor and lead
- Evidence: OBSERVED by API, READ in code. As u-asha, `POST /api/assessment/submissions/clear` with the body the page sends answered `400 {"error":"targets must be an array"}`. The UI click itself was not completed; my script could not press the confirm button.
- Why: the page sends `{ items, reset_assessments }` (`portal/src/pages/assessment/SubmissionsPage.tsx:296`); the route reads `targets` and `reset` (`middleware/src/routes/assessment.ts:615-624`).
- Fix: send `targets` and `reset`, and add a test over the pair. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-2: "Publish report" saves nothing
- Severity: major
- Kind: missing
- Where: /assessment/reports, lead and program lead
- Evidence: OBSERVED. As u-jonas, "Publish report" showed the toast "Report published" with no confirmation. After a reload the page says nothing about a publication. u-asha sees no button and no trace. The API answers with a record (`published_at`, `published_by: "u-jonas"`, team count) and keeps none of it.
- Why: the route builds the record and returns it (`middleware/src/routes/assessment.ts:493-504`); the page only toasts (`portal/src/pages/assessment/ReportsPage.tsx:235-249`).
- Fix: store each publication with its snapshot, show "last published by, when" and a history, confirm first, and notify the team's assessors. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 December, `9681f4e09`. Publishing stores a snapshot of the team's result with a history; a lead signs a round off and it locks; Reset starts a new round and the previous result stays readable.

#### AS-3: No round, lock or sign-off
- Severity: major
- Kind: missing
- Where: the whole tenant
- Evidence: READ and OBSERVED. A team has three statuses, NEW, IN_PROGRESS and ASSESSED (`VALID_TEAM_STATUSES`, about line 110 of `middleware/src/routes/assessment.ts`). No route or page mentions a round, a lock or a sign-off. The scorecard offers Team details, Review (Exceptions, How it was assessed, Printable report), Add evidence, and a menu with Create review deck, Change lead, Reset assessment and Delete team.
- Why: re-assessing a team means "Reset assessment", which returns every score to unassessed and keeps no copy of the previous result (`portal/src/pages/assessment/dashboard/TeamActionsMenu.tsx:129-138`).
- Fix: add a round per team (opened, scored, signed off by a lead, locked) with past rounds readable, and make Reset start a new round. Size L. Repo: middleware, portal
- Ledger: new
- Fixed: 2 December, `9681f4e09`. Publishing stores a snapshot of the team's result with a history; a lead signs a round off and it locks; Reset starts a new round and the previous result stays readable.

#### AS-4: An assessor can delete a team for good
- Severity: major
- Kind: trust
- Where: /assessment/teams/:id actions menu, assessor
- Evidence: OBSERVED. As u-asha the menu lists Create review deck, Change lead, Reset assessment and Delete team. `DELETE /api/assessment/teams/TEAM-008` as u-asha answered `200 {"ok":true}`; the team then answered 404 and its two submissions were gone. Reset was read, not run.
- Why: delete and reset use the same `ScoreAssessment` gate as logging a note (`middleware/src/routes/assessment.ts:285`, `:320`), and the confirm text says "This cannot be undone".
- Fix: give delete and reset their own action for leads and up, and make delete an archive that can be restored. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `7b0545d03`. Owner, role, grant and user writes work on the mock; archive, restore and reset are for leads, archive replaces delete, and a reset keeps history, records itself and saves the previous result.

#### AS-5: Evidence cannot be edited or removed
- Severity: major
- Kind: missing
- Where: /assessment/teams/:id?tab=evidence
- Evidence: OBSERVED. I saved a note on a new team ("Touchpoint note saved."); its lineage ledger row has no controls.
- Why: evidence has read and create routes only (`middleware/src/routes/assessment.ts:155-171`, `:240-266`). The only ways out are Reset, which keeps evidence, or deleting the team.
- Fix: let the author or a lead withdraw an evidence item with a reason, kept in the lineage. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `448102a21`. Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.

#### AS-6: Dates show a day early
- Severity: major
- Kind: broken
- Where: evidence ledger "When", and any other caller that passes a date-only value
- Evidence: OBSERVED once, on 30 November in US Eastern time. The API held `captured_at: "2026-11-30"` and the ledger showed "Nov 29, 2026" (e2e-04-evidence-ledger.png).
- Why: `fmtDate` does `new Date(iso).toLocaleDateString()` (`portal/src/pages/assessment/types.ts:482-489`); a date-only string is UTC midnight, so it lands on the previous day west of UTC.
- Fix: format date-only values in UTC or parse them as local dates. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-7: An unprocessed submission's page has no way to process it
- Severity: major
- Kind: dead-end
- Where: /assessment/submissions/:id
- Evidence: OBSERVED. The page of a submission marked "Unprocessed" offers only "Delete submission" (e2e-07-submission-record.png). Fetching links and running the prompt exist only as steps 3 and 4 of "Add submissions". Uploading the same file again marks the row "Seen" with nothing to commit, so the wizard cannot be re-entered. I did not click the "Fetch 1" cell in the list. The other route is the "Run a command" form on the run ledger; launching `process-self-assessment` by API answered 202 and completed ("Scored 1 dimensions: 1 from evidence").
- Why: the record view renders details and Delete only (`portal/src/pages/assessment/SubmissionsPage.tsx:150-190`).
- Fix: put "Fetch links" and "Process" on the record page. Size M. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

#### AS-8: Every document page opens with a failure banner on the default mock
- Severity: minor
- Kind: mock-only
- Where: /assessment/enterprise, /workspace, /prompts, /rules, all roles
- Evidence: OBSERVED. Each shows "Document collaboration is unavailable. Your existing document is preserved." with "Retry connection", a console error, and `503 POST /api/assessment/knowledge/canvas`. The text is shown with a word count; Versions and Reviews are disabled. I did not try to edit.
- Why: the canvas needs the social Docker profile, which the default mock does not start.
- Fix: when the canvas is not configured, show a neutral read-only note with no Retry, or fall back to a plain editor on `PUT /knowledge/doc`. Size M. Repo: portal
- Ledger: new

#### AS-9: The tenant still says "Work"
- Severity: minor
- Kind: content
- Where: every route; /assessment/activity; the team's Activity tab; /assessment/decks/new
- Evidence: OBSERVED. `document.title` is "Work Portal" on all 16 routes. The work graph legend reads "Project 3 · Run 3", and "Project 1" on a team, where the things counted are teams. The new-deck examples are about an invented logistics firm and include "Interview debrief: a hiring panel's summary".
- Why: not traced; the graph's kind labels probably live in `portal/src/lib/workGraph.ts`.
- Fix: a title per tenant, "Team" for assessment nodes, and assessment examples. Size S. Repo: portal
- Ledger: new
- Fixed: 2 December, `2d88a76e9`. ui-components 2.554.1 adopted: an initiative is renamed by clicking its title; Assessment's work graph says Team; a withdrawn proposal says Withdrawn; the call walk switches the composer to the huddle and passes.

#### AS-10: Three different things are called "Activity"
- Severity: minor
- Kind: consistency
- Where: nav and team tabs
- Evidence: OBSERVED. The nav's "Activity" is the run ledger at /assessment/runs, "Work graph" is at /assessment/activity, and a team's "Activity" tab is that team's work graph.
- Why: `portal/src/components/shell/Layout.tsx:180`, `:185`.
- Fix: call the ledger "Runs" and the tab "Work graph". Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### AS-11: Communication is mostly other products' chatter
- Severity: minor
- Kind: trust
- Where: /assessment/communication (for the Communication lane)
- Evidence: OBSERVED. The channel list is #auth-migration, #llm-platform, #observability, #design-reviews and so on, with messages about billing exports from people outside the Assessment cast. u-farah landed on a DM with "Lena Brandt". Only "My teams" is about assessments.
- Why: the Social plane is embedded whole, by design.
- Fix: default the embedded view to the tenant's team discussions and its own channels. Size M. Repo: portal, middleware
- Ledger: new

#### AS-12: Configuration's cohort motions are used nowhere
- Severity: minor
- Kind: broken
- Where: /assessment/configuration, program lead
- Evidence: OBSERVED and READ. Configuration lists White Glove, Self-Service and General (tag STANDARD) with hex accents. The New team form offers White Glove, Self-Service and "Assessment Factory". I did not save a change in the UI.
- Why: names, tags and colours come from a constant (`portal/src/pages/assessment/types.ts:44-69`); only `ConfigurationPage.tsx` reads `configuration.motions`.
- Fix: read motions from the configuration everywhere, or remove the section. Size M. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### AS-13: Modals and drawers for feature surfaces
- Severity: minor
- Kind: rule
- Where: desk and scorecard
- Evidence: OBSERVED for New team (a `role=dialog`, e2e-01-new-team-dialog.png); READ for the rest.
- Why: `dashboard/NewTeamModal.tsx:63`, `dashboard/TeamActionsMenu.tsx:110` (change lead), `dashboard/ExceptionsModal.tsx:87` (the lead's approve and deny surface), `dashboard/TeamScorecard.tsx:335` (team details drawer), `dashboard/ScoringLogsDrawer.tsx`, `knowledge/RenameNodeDialog.tsx`, all under `portal/src/pages/assessment/`.
- Fix: move each into the page layout, as decks already did. Size M. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### AS-14: No rubric page and no people page
- Severity: minor
- Kind: missing
- Where: nav, program lead
- Evidence: OBSERVED and READ. The nav has twelve entries plus Settings. Configuration holds two settings. The seventeen dimensions are readable only one at a time inside a scorecard.
- Why: the role text promises the program lead "user management" and the lead a curated knowledge base (`middleware/src/lib/role-registry.ts:28-29`); no assessment route covers people or the rubric (`portal/src/App.tsx:374-417`).
- Fix: a read-only rubric page first, then people and roles. Size L. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### AS-15: An answered or dismissed question cannot be reopened
- Severity: minor
- Kind: missing
- Where: /assessment/feedback/:taskId
- Evidence: OBSERVED. After a dismiss (200) the question's page says "Question not found. No open question has the id "fb-link-notifications-repos"", with the raw id in the breadcrumb. `POST …/reopen` answered 404.
- Why: the routes are resolve and dismiss only (`middleware/src/routes/assessment.ts:366-384`).
- Fix: keep closed questions readable with their answer, and add reopen. Size M. Repo: middleware, portal
- Ledger: new

#### AS-16: Drafts are credited to "Nova" on the mock, with no cost shown
- Severity: minor
- Kind: trust
- Where: dimension detail, "Assistant drafts"
- Evidence: OBSERVED. The panel says "Nova drafts; nothing changes until you accept". The summary for Northstar Payments, dimension 1, is believable and quotes the team's own evidence. It also shows the slug "summarize-evidence" and step labels "Updated, Received, Processing via pipeline, Updated, Updated". Nothing marks the text as offline, and no cost appears; the run ledger holds `costUsd: null`.
- Why: with AgentCore mocked the text comes from `mockEnvelope` (`middleware/src/lib/assessment-drafts.ts:160-219`).
- Fix: carry an "offline sample" flag to the panel; cost follows P-12. Size S. Repo: middleware, portal
- Ledger: new (the cost half is already row P-12)

#### AS-17: The lead is free text, and a team cannot be renamed
- Severity: minor
- Kind: missing
- Where: New team, Change lead
- Evidence: OBSERVED and READ. I typed a name as the lead and the header showed it. No control renames a team or changes its cohort, though the API accepts both.
- Why: `dashboard/NewTeamModal.tsx:102`, `dashboard/TeamActionsMenu.tsx:53`, both under `portal/src/pages/assessment/`.
- Fix: a person picker over the tenant's people, plus rename and cohort. Size M. Repo: portal
- Ledger: new

#### AS-18: Raw ids and raw date strings
- Severity: minor
- Kind: content
- Where: several pages
- Evidence: OBSERVED. The decks list shows "TEAM-001" as the team. Wizard step 3 is headed "TEAM-008 sub-20261129T101500Z-form41-pat-rivera". Delete buttons are named "Delete sub-…". The ledger path reads "touchpoint://TEAM-008/EV-…". The Received column mixes "11/26/26 13:43" and "11/29/2026 11:02" while other pages say "Nov 26".
- Why: `SubmissionsPage.tsx:175`, `:177`, `submissions/RunPromptStep.tsx:75`, `dashboard/TeamActionsMenu.tsx:82`, all under `portal/src/pages/assessment/`.
- Fix: show names, and parse the received time once. Size S. Repo: portal
- Ledger: new

#### AS-19: Scorecard and documents are squeezed at 390px
- Severity: minor
- Kind: consistency
- Where: /assessment/teams/:id and document pages at 390×844
- Evidence: OBSERVED (sheet-D-phone.png). The dimension rail takes about three quarters of the width and the content is a sliver. Document text wraps at about twelve characters. Tables show two or three columns.
- Why: the rails do not collapse at phone width.
- Fix: collapse the list rail by default under 640px. Size M. Repo: portal, ui-components
- Ledger: new

#### AS-20: "Run a command" lists two commands it cannot run
- Severity: minor
- Kind: dead-end
- Where: /assessment/runs
- Evidence: OBSERVED in the list ("Prepare draft-review-deck", "Prepare revise-review-deck"); READ for the refusal; not clicked.
- Why: the provider answers 400 for deck commands launched from there (`middleware/src/providers/assessment.ts:2037-2039`).
- Fix: leave them out of the list or link them to the deck pages. Size S. Repo: portal
- Ledger: new

#### AS-21: Clipping at 1440
- Severity: polish
- Kind: consistency
- Where: /assessment/feedback, /assessment/reports, scorecard
- Evidence: OBSERVED (sheet-A-asha-core.png, sheet-B-asha-analyze.png). The question queue's "Raised" column is cut ("8h ag"). The heatmap shows 15 of 17 dimension columns. The scorecard's tab strip is cut at "Evidence & Inta" with the discussion pane open.
- Why: not traced.
- Fix: let the question column shrink, and give the heatmap and tab strip an overflow affordance. Size S. Repo: portal
- Ledger: new

#### AS-22: The preview's "Submitted" column shows a dash
- Severity: polish
- Kind: broken
- Where: Add submissions, step 2
- Evidence: OBSERVED. Both rows of my file had a completion time; the preview showed a dash; after commit the list showed the time.
- Why: not traced.
- Fix: show the parsed completion time. Size S. Repo: portal
- Ledger: new

#### AS-23: A few hand-set type tags
- Severity: polish
- Kind: rule
- Where: `portal/src/pages/assessment/dashboard/`
- Evidence: READ. Raw `<strong>` or `<h2>` with size and weight classes at `ImprovementPlan.tsx:114`, `:125`, `:207`, `:224`, `StoriesPanel.tsx:60`, `DimensionMasterDetail.tsx:95`, `DimensionDetailHeader.tsx:23`. No inline `style` in any assessment page.
- Why: text not routed through the library's `T`.
- Fix: swap for `T` with the neighbouring tokens. Size S. Repo: portal
- Ledger: new

### Already known
- P-12: assessment commands run with no spend hold. The run ledger holds `costUsd: null` for a scoring run and drafts show no cost.
- K-1: decks. The list and the new-deck page open for all three roles; not walked further.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Desk, /assessment/teams | all three, plus 390px | walked | Created a team in the UI |
| Scorecard and its tabs | all three, plus 390px | walked | Tabs opened on a new team; evidence note saved |
| Submissions list, record, add wizard | assessor | walked | Steps 1 and 2 in the UI; link and run by API |
| Scoring run | assessor | walked by API | Completed on the mock |
| Evidence drafts | assessor | walked | Summary only |
| Question queue | all three | walked | Dismiss and reopen by API |
| Portfolio and publish | all three | walked | Publish in the UI as lead |
| Exceptions | lead | read only | List read by API |
| Configuration | all three | walked, read only | Not saved |
| Enterprise, Workspace, Prompts, Rules | all three, plus 390px | walked, opened only | Canvas unavailable |
| Run ledger, work graph | all three | walked, opened only | |
| Decks list and new page | all three | walked, opened only | K-1 |
| Communication | all three | opened only | Other lane |
| Settings | all three | opened only | |
| Role gates | all three | walked by API | Assessor: score, submissions, run. Lead adds exceptions, publish, knowledge. Program lead adds configuration. |

### Not covered
- Bell notifications per role: my guess at the endpoint answered 404 and I did not open the bell. What I saw of "who waits on what" is the question queue ("3 waiting on you", a row telling the lead to decide an N/A request) and the desk's "Next action" column.
- Approving or denying an exception in the UI, and the self-approval rule: my script could not open the Review menu before the machine slept.
- Saving Configuration in the UI, and Reset assessment.
- Wizard steps 3 and 4 in the UI.
- Improvement plan drafting, stories, follow-up drafts, and accept, discard and revise.
- Document editing, comments, history, reviews and recordings: the canvas needs the social profile.
- Decks beyond the list and new page, Communication beyond opening, calls and huddles, voice, and search.
- Flows at 390px: screenshots only.
- A seeded run that showed "running" with no duration on first load: not rechecked.
- A second fresh-session check: AS-1, AS-2 and AS-4 were seen in the running app and confirmed in code; the rest were seen once.

## Assessment, second pass

### Summary
The exception flow works at the API and half-works in the UI. A lead can approve and deny, but the dialog hides those buttons off its right edge, and nothing tells the assessor the outcome or tells the lead a request is waiting. Reset is the most damaging control: an assessor wiped the showcase team's 21 history entries and 6 open questions in two clicks, and no record of it exists. Agent-drafted work stops short of being usable: a summary has no destination, a story can't be read in the page, and "Draft story" produces nothing on the mock. Wizard steps 3 and 4 can be finished in the UI and handle a stopped run and a duplicate launch well, but step 3 fetches nothing and its undo always fails. Configuration saves and takes effect at once on three pages.

### Top gaps
1. AS-24 The exceptions dialog opens with Approve and Deny off-screen.
2. AS-27 Reset erases history and questions, orphans exceptions, records nothing.
3. AS-25 No way to request an exception; pending and denied are invisible on the scorecard.
4. AS-26 The bell carries nothing about assessment work.
5. AS-28 "Draft story" reports success and produces nothing on the mock.
6. AS-29 A story can't be read or acted on in the page.
7. AS-30 A Rules-document mention lands on an empty Workspace page.
8. AS-31 "Fetch links" collects nothing.
9. AS-36 Two people at once: no live update, last save wins.
10. AS-35 A lead can approve an N/A their own run asked for.

### Findings

#### AS-24: The exceptions dialog opens with Approve and Deny off-screen
- Severity: major
- Kind: broken
- Where: /assessment/teams/:id, Review, Exceptions; lead and program lead; 1440×900 and 390×844
- Evidence: OBSERVED twice. The dialog spans x 240 to 1200; the table inside is 1,415 px wide in a 912 px scroller. Status starts at x 1413, Decided at 1510, Actions at 1590; the Approve button sits at x 1602 to 1630, outside the dialog and the window. What shows is Dimension, Source, one unwrapped line of Reason, and "Close" (r2b-08-exceptions-lead.png, r3-01-exceptions-modal.png). Seen with a run-opened reason (about 250 characters) and a 150-character one.
- Why: the Reason cell is an unwrapped `T` (`portal/src/pages/assessment/dashboard/ExceptionsModal.tsx:119`).
- Fix: wrap or clamp the reason and pin the actions column. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-25: Nobody can request an exception, and the scorecard never shows one pending or denied
- Severity: major
- Kind: missing
- Where: scorecard and dimension page, assessor
- Evidence: OBSERVED and READ. No control asks for N/A on a dimension, and no portal code calls `POST /teams/:id/scores/apply`. A request appears only when a scoring run finds "not applicable", "n/a" or "does not apply" in a submission's main answer; I produced two this way through the wizard. Afterwards the step-4 card said "Scored 2 dimensions: 2 from evidence… 0 follow-ups opened", the scorecard showed the dimension as "Not yet assessed", and the dimension page had no "exception" or "N/A" text. After the lead denied it, the dimension page was unchanged and its history had no entry (r3-02-assessor-denied-dimension.png). The only trace is the row in Review, Exceptions.
- Why: requests are made inside scoring (`middleware/src/providers/assessment.ts:1405-1413`, pattern at `:2626`); the scorecard reads only `is_na`.
- Fix: a "Request N/A" action with a reason on the dimension; show pending and denied on the dimension and in the rail; add history entries for request and decision. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `448102a21`. Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.

#### AS-26: The bell carries nothing about assessment work
- Severity: major
- Kind: missing
- Where: header bell, all three roles
- Evidence: OBSERVED. After four new exception requests, the lead's bell read "Nothing new. Activity will appear here." After approvals, a denial, a reset of his own team, a configuration change, finished runs and an accepted draft, no role's bell gained an item. The assessor's bell held one seeded document mention. The program lead's held 9, mostly "Social · Message" items from people outside the Assessment cast. The question queue's only `exception_review` row is the seeded one, and it stayed open after I approved that exception.
- Why: the assessment routes notify only on document comments (`middleware/src/routes/assessment.ts:842-850`, `middleware/src/routes/assessment-document-workflows.ts:91`); `patchException` never touches the queue (`middleware/src/providers/assessment.ts:1010-1071`).
- Fix: notify leads when a request opens, the team's assessors when it is decided, the lead on reset, and the launcher when a run ends; open and close the queue row with the exception. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `9d7ce9a74`. The bell carries requests, decisions, resets and finished runs; waiting-on-you is per person and each task has an owner; a scorecard refreshes when someone else changes it and a stale save is refused by name; a target-level change is confirmed with its team count and recorded.

#### AS-27: Reset erases the change history and open questions, leaves approved exceptions orphaned, and records nothing
- Severity: major
- Kind: trust
- Where: scorecard actions menu, Reset assessment; run as assessor on Northstar Payments
- Evidence: OBSERVED. Before: 15 of 17 assessed, 2 N/A, 21 history entries, 6 open follow-ups, 7 open queue rows, 2 approved exceptions, 1 story, 18 ledger items. The confirmation says "Every dimension's score returns to unassessed and the workflow resets to step 1. Evidence and lineage are kept. This cannot be undone." After: status New, 0 assessed, 0 N/A, 0 history entries, 0 follow-ups; the team's queue held one row, dismissed. Both exceptions still read "approved" in the dialog while no dimension is N/A. The story still reads "READY TO PUSH". Evidence, ledger and runs are kept. Nothing records the reset: no field on the team, nothing in the Activity tab or run ledger, and the lead's bell read "Nothing new" while his desk row said "Not yet assessed 0/17 … Start intake" (r3-03-reset-confirm.png, r3-04-after-reset.png).
- Why: `resetAssessmentImpl` blanks `history` and `follow_up_questions`, dismisses open tasks, skips `team.exceptions` and takes no user (`middleware/src/providers/assessment.ts:750-771`; route `middleware/src/routes/assessment.ts:285-290`).
- Fix: name everything it removes in the confirmation; keep history and add a "reset by, when" entry; snapshot the previous result (AS-3); handle exceptions consistently; tell the lead; leads only (AS-4). Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `7b0545d03`. Owner, role, grant and user writes work on the mock; archive, restore and reset are for leads, archive replaces delete, and a reset keeps history, records itself and saves the previous result.

#### AS-28: "Draft story" reports success and produces nothing on the mock
- Severity: major
- Kind: mock-only
- Where: scorecard, Improvement Plan, an expanded entry
- Evidence: OBSERVED. "Draft story" answered 202 and toasted "Story draft started. Dimension 2 — check the Stories tab shortly." The run ended `completed` with "Mock run completed for develop-jira-story." and no files. `GET /teams/TEAM-002/stories` returned an empty list, the Stories tab still said "Nothing has been drafted for this team yet", and the plan entry still offered the button. The request has no `team_id`, so the run is not listed under the team.
- Why: the mock completion writes no story for this command (`middleware/src/providers/assessment.ts:2129`); the page sends only `command` and `args` (`portal/src/pages/assessment/dashboard/ImprovementPlan.tsx:85-87`).
- Fix: have the mock write a story from the plan entry, send `team_id`, and show the run's state on the entry. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

#### AS-29: A drafted story can't be read or acted on; the tab ends at a shell command
- Severity: major
- Kind: dead-end
- Where: scorecard, Stories tab (seeded story on Northstar Payments)
- Evidence: OBSERVED. The card shows a title, "READY TO PUSH", "Drafted Nov 28, 2026", a filename, and "Copy this command and run it from the repo root": `uv run -m sdlcd.main jira push-story --team TEAM-001 --file workspace/teams/TEAM-001/stories/story-dim1-ci-evidence.md`. The only button is Copy (r7-01-seeded-story.png). The story's body is not shown, and nothing accepts, revises or discards it, although the tab says each story "is reviewed before it goes anywhere".
- Why: the panel is read-only and never fetches the body, though `GET /teams/:id/stories/:file` exists (`portal/src/pages/assessment/dashboard/StoriesPanel.tsx:44`; `middleware/src/routes/assessment.ts:147`).
- Fix: show the body in the page, add accept, revise and discard as drafts have, and a push or export action. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

#### AS-30: A mention on a Rules document lands on an empty Workspace page
- Severity: major
- Kind: broken
- Where: bell, assessor
- Evidence: OBSERVED twice. The item reads "Farah Osei mentioned you. Assessment · Mention. On "What Counts as Evidence"…". Clicking it opens `/assessment/workspace?doc=rule%3Awhat-counts-as-evidence.md&tab=comments`, which shows the library and "Select a document from the library to view it."; the comment is not shown (r4-05-bell-landing.png). The same query on `/assessment/rules` opens the document with the comment.
- Why: every id that doesn't start with `prompt:` is sent to `/assessment/workspace` (`middleware/src/lib/social-notify.ts:208-211`).
- Fix: map `rule:` ids to Rules and enterprise ids to Enterprise. Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-31: "Fetch links" collects nothing
- Severity: major
- Kind: missing
- Where: Add submissions, step 3
- Evidence: OBSERVED and READ. The wizard promises to "collect the linked evidence and process it". Step 3 says "Download each linked evidence page, then mark it fetched — or skip it if there is nothing to add." It offers open-in-new-tab, a tick and a cross; there is nowhere to put a downloaded page. The run's "2 from evidence" came from the form's own text. Whether a live agent fetches links itself was not checked; this is the mock stack.
- Why: marking a link only flips its status (`middleware/src/providers/assessment.ts:2558-2590`); copy at `portal/src/pages/assessment/submissions/FetchLinksStep.tsx:93`.
- Fix: fetch the page server-side into the team's evidence, or rename the step "Review links" and send downloads to the team's document drop. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

#### AS-32: Undo and unskip in step 3 always fail
- Severity: minor
- Kind: broken
- Where: Add submissions, step 3
- Evidence: OBSERVED. "Fetched — click to undo" sent `status: "pending"` and got `400 {"error":"status (\"fetched\"|\"skipped\") is required"}`; the Status cell then showed that raw text as a red chip (r2-02-step3-undo.png). A link ticked by mistake stays fetched, and Skip is disabled once it is. A dropped request shows "Failed to fetch" in the cell. Two links from one answer carry the same label, "Evidence / Additional Context for Dimension 1"; the address is only a tooltip. The step has two navigation rows, "← Back / Continue" and "Back / Next".
- Why: the page sends `pending` (`portal/src/pages/assessment/submissions/FetchLinksStep.tsx:154`, `:162`); the route accepts two values (`middleware/src/routes/assessment.ts:633`); label at `FetchLinksStep.tsx:110`.
- Fix: accept `pending`, label links by address, keep one navigation row. Size S. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-33: A denial can't be changed, carries no reason, and doesn't stick
- Severity: minor
- Kind: broken
- Where: Review, Exceptions
- Evidence: OBSERVED. The confirmation has no reason field and reads "Continuous Delivery (CD) is marked N/A is not excused and stays in scope for scoring." After the denial the row has no actions; approving it by API answered `404 no requested exception found for that team/dimension`. Processing the same submission again opened a second request, so the list held "denied" and "requested" rows for one dimension.
- Why: a request opens whenever none is approved or pending (`middleware/src/providers/assessment.ts:1407`); only `requested` rows can be patched (`:1047`); copy at `portal/src/pages/assessment/dashboard/ExceptionsModal.tsx:141`.
- Fix: a decision reason, a reopen for leads, and no new request for a claim already denied from the same submission. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `448102a21`. Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.

#### AS-34: After an exception decision the scorecard still shows the old state
- Severity: minor
- Kind: broken
- Where: scorecard behind the exceptions dialog, lead
- Evidence: OBSERVED twice (Northstar Payments, Kubernetes Operator). After "Exception approved" and Close, the rail had no "Not applicable" group for the dimension, and still none 5 seconds later. After a reload it read "Not applicable 1".
- Why: the dialog refreshes only its own list (`ExceptionsModal.tsx:66`); the scorecard passes it no refresh (`portal/src/pages/assessment/dashboard/TeamScorecard.tsx:355-357`).
- Fix: refresh the team after a decision. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-35: A lead can approve an N/A their own run asked for; runs don't record who started them
- Severity: minor
- Kind: trust
- Where: Review, Exceptions; run ledger
- Evidence: OBSERVED. The lead launched `process-self-assessment` for Internal Tools; the request was stored as requested by `agent:process-self-assessment`, and he approved it himself ("Exception approved"). A request he staged under his own id (API only) was refused with the toast "cannot approve or deny an exception you requested yourself — ask another lead-assessor or program-lead, or have admin resubmit with { override: true }". The seeded request has no requester. The table has no "Requested by" column. Run records hold no launcher, and a stopped run says only "stopped by operator".
- Why: run completion passes the agent as requester (`middleware/src/providers/assessment.ts:2244-2247`); run records have no launcher field (`:2068`, `:2090`).
- Fix: record who launched and stopped each run, use the launcher as requester, show "Requested by" and "Decided by", and reword the toast. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `448102a21`. Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.

#### AS-36: Two people on one scorecard: no live update, and the last save wins silently
- Severity: minor
- Kind: missing
- Where: /assessment/teams/:id, assessor and lead together
- Evidence: OBSERVED. With the lead's scorecard for Data Platform open, the assessor changed the lead and a level; 8 seconds later his page still showed "Farah Osei". He opened Change lead (prefilled with the stale name), she set "Deepa Natarajan", he saved "Jonas Lindqvist": 200, toast "Assessment lead updated", no warning, and her change was gone.
- Why: the scorecard reads the team once (`portal/src/pages/assessment/dashboard/useTeamDetail.ts`); only the run ledger and document explorer listen to the tenant's events (`portal/src/pages/assessment/RunsPage.tsx:216`); `PATCH /teams/:id` has no version check (`middleware/src/routes/assessment.ts:299-318`). Drafts do check a revision.
- Fix: refetch the scorecard on the events stream and send `updated_at` as a precondition. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `9d7ce9a74`. The bell carries requests, decisions, resets and finished runs; waiting-on-you is per person and each task has an owner; a scorecard refreshes when someone else changes it and a stale save is refused by name; a target-level change is confirmed with its team count and recorded.

#### AS-37: An evidence summary has nowhere to go, and Revise changes nothing on the mock
- Severity: minor
- Kind: dead-end
- Where: dimension page, Progress & follow-ups, Assistant drafts (Kubernetes Operator, dimension 1)
- Evidence: OBSERVED.
  - Summary: the card offers only "Revise…" and "Discard", under the hint "nothing changes until you accept". Its text was the team's one evidence quote printed twice. Discard gives no toast.
  - Follow-up drafts: three questions of the form "What evidence shows that the team meets: <next-level criterion>?", for a team already verified at L4 against a target of L3; none used the team's evidence.
  - Revise: "Shorter, and name the repository in each question" returned "version 2 · Revised: …" with the same three questions.
  - Accept: added 3 questions with a toast. The card then still offered "Revise…", which the server refuses (409 "This draft cannot be revised right now.").
  - Provenance and cost: the queue row for an accepted question has no author or source. No cost is shown, and each suggestion is signed "powered by Nova Pro" (AS-16).
- Why: only follow-up drafts can be accepted (`middleware/src/routes/assessment-drafts.ts:92`); `portal/src/pages/assessment/dashboard/EvidenceDraftsPanel.tsx:123`, `:149`.
- Fix: let a summary be saved to the dimension, hide Revise after a decision, mark drafted questions with their source, flag offline text. Size M. Repo: portal, middleware
- Ledger: new (cost is row P-12)
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

#### AS-38: "Waiting on you" is the same number for everyone
- Severity: minor
- Kind: trust
- Where: /assessment/feedback
- Evidence: OBSERVED. Assessor and lead both saw "6 open questions • 2 waiting on you". The two rows begin "Farah Osei: ask Martina Kovacs…" and "Farah Osei: link the ENG-DATA Confluence space…". As the assessor I answered one of them ("Answer recorded"). Before the reset, the row "Jonas Lindqvist to decide: approve or deny the N/A request…" was in the assessor's list, though that role gets 403 on the decision.
- Why: the count is every open row that isn't a follow-up (`portal/src/pages/assessment/secondaryFormat.ts:418-431`, `portal/src/pages/assessment/FeedbackPage.tsx:348`); tasks have no owner.
- Fix: an owner on each task, counted for the signed-in person. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `9d7ce9a74`. The bell carries requests, decisions, resets and finished runs; waiting-on-you is per person and each task has an owner; a scorecard refreshes when someone else changes it and a stale save is refused by name; a target-level change is confirmed with its team count and recorded.

#### AS-39: Changing the target level re-grades every team at once, with no confirmation and no record
- Severity: minor
- Kind: missing
- Where: /assessment/configuration, program lead
- Evidence: OBSERVED. Level 3 to Level 4, Save, "Configuration saved". After a reload the page shows Level 4, the desk reads "verified at L4", Reports "At or above L4" and scorecards "target L4". There is no confirmation, no count of teams affected, and nothing says who changed it or when. An assessor sees the page read-only with "Only a program lead can change these settings".
- Why: the page PUTs the form (`portal/src/pages/assessment/ConfigurationPage.tsx:63-65`); the API keeps only `updated_at` (`middleware/src/routes/assessment.ts:525`).
- Fix: confirm with the number of teams whose headline changes, store and show "changed by, when", notify leads. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `9d7ce9a74`. The bell carries requests, decisions, resets and finished runs; waiting-on-you is per person and each task has an owner; a scorecard refreshes when someone else changes it and a stale save is refused by name; a target-level change is confirmed with its team count and recorded.

#### AS-40: A note can be recorded under any name
- Severity: minor
- Kind: trust
- Where: scorecard, Evidence & Intake, "Log a 1:1 / discussion note"
- Evidence: OBSERVED. "Recorded by" is a required free-text field, empty by default. Signed in as Asha Nair I typed "Asha Verma"; the note saved and the ledger's Via column shows that name.
- Why: the page sends the typed string as `captured_by` (`portal/src/pages/assessment/dashboard/EvidenceIntake.tsx:75`, field at `:97`).
- Fix: take the author from the session; make attendees a separate optional field. Size S. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `448102a21`. Evidence is corrected by its author and withdrawn with a reason; N/A is requested on the dimension and shows pending or denied; a decision can be changed with a reason; a lead cannot approve their own request; a note goes under the signed-in person's name.

#### AS-41: A seeded run is "running" for ever and blocks scoring for Checkout Experience
- Severity: minor
- Kind: content
- Where: /assessment/runs; any `score-dimensions` launch for that team
- Evidence: OBSERVED. The ledger shows "Score dimensions · Checkout Experience, running, 17m ago", with the clock starting when the server does and no duration. Launching `score-dimensions` for that team answered `409 a "score-dimensions" run is already in progress for TEAM-003`. The row has no Stop; the run's page has one (r6-01-running-run.png).
- Why: a fixture seeded as `running` with no timer to finish it, in `middleware/src/mock/assessment.ts` (line not traced).
- Fix: seed it finished, or let the mock complete it; put Stop in the row. Size S. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Clear works; dates read as calendar days; Approve and Deny stay in view; the mention, the wizard's undo, the stale scorecard and the stuck run are fixed.

#### AS-42: At phone width the question page leaves 78 px for the answer
- Severity: minor
- Kind: consistency
- Where: /assessment/feedback/:taskId and the scorecard header at 390×844, assessor
- Evidence: OBSERVED by walking the flows.
  - Works: the desk becomes one card per team with every field; "+ Add evidence" opens a full-width note form and the note saved; wizard step 1 fits; an answer was recorded.
  - Breaks: on a question page the list takes x 0 to 288, the question wraps at one or two words a line, the answer box is 78 px wide and "Record answer" runs to x 395, past the edge (r6-02-phone-question.png).
  - Also: the queue shows Team and Dimension but not the question, and the exceptions dialog shows Dimension and Source only.
- Why: the list rails don't collapse under 640 px, as in AS-19.
- Fix: the AS-19 fix, applied to the question page too. Size M. Repo: portal, ui-components
- Ledger: new

#### AS-43: A run says "Scored 2 dimensions" when it set no level
- Severity: minor
- Kind: content
- Where: Add submissions, step 4; run ledger
- Evidence: OBSERVED. For a submission with no rating columns, one answer being an N/A claim, the card read "Scored 2 dimensions: 2 from evidence, 0 low-confidence with no evidence; 0 follow-ups opened." The scorecard stayed at 0/17, all "Not yet assessed". The card has no link to the team or the run and doesn't mention the exception request it opened.
- Why: the summary counts log entries, not levels set (`middleware/src/providers/assessment.ts`, about line 2148).
- Fix: report levels set, claims recorded and requests opened, with a link to the scorecard. Size S. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c650fc23`. Drafted stories, summaries saved to round notes, server-side link fetching, and processing from a submission's own page.

### Re-checked
- AS-1: confirmed through the UI. Tick a row, "Clear selected", confirm "Clear": `POST /api/assessment/submissions/clear` with `{"items":[…],"reset_assessments":true}` answered `400 {"error":"targets must be an array"}`; toast "Could not clear. targets must be an array"; all three rows remained (r1-02-clear-result.png).
- AS-5: confirmed. Ledger rows have no controls, on hover as well, on a seeded team and on a note I had just saved.
- AS-6: confirmed. A note saved with `captured_at: "2026-11-30"` showed as "Nov 29, 2026" in US Eastern time (r1-04-evidence-ledger.png).
- AS-7: confirmed. An Unprocessed submission's page offers only "Delete submission". Two additions: a reload at step 4 returns the wizard to step 1, and the seeded "Checkout Experience Form #12" is `staged`, shown as "Unprocessed", and can't be processed (400 "submission must be committed and belong to this team").
- AS-4: confirmed in the UI for Reset; the assessor's menu lists it and it ran (AS-27).
- AS-12: confirmed by saving. The General motion saved as "Standard Track" and appeared on no page.
- Wizard step 4 behaves well in the middle: a run stopped from another session shows "Failed. stopped by operator" with "Process submission" to retry, and a second launch is refused with "Run not started. Already running for this team."
- Self-approval: a request staged under a person's own id is refused (409). A program lead may approve a lead's request; an assessor gets 403.

### Already known
- P-12: no cost on drafts or runs; the assessment run table has no cost column.
- I did not re-read the whole ledger; I searched it for these topics and found only P-12 for this tenant.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Exceptions: open, approve, deny, self-approval | all three | walked in the UI | Requests opened by wizard runs and by API |
| Follow-up and summary drafts | assessor | walked in the UI | Start, revise, accept, discard |
| Improvement plan, Draft story, Stories | assessor | walked in the UI | Plan is computed, not drafted |
| Add submissions, steps 1 to 4 | assessor, lead by API | walked in the UI | Stop mid-run, duplicate launch, reload, dropped request |
| Reset assessment | assessor; lead's view after | walked in the UI | On the seeded showcase team, in my own mock |
| Configuration save and effect | program lead, assessor | walked in the UI | Target level restored afterwards |
| Bell | all three | walked | One click-through; a team-discussion mention not tried |
| Two people on one scorecard | assessor and lead | walked | Lead change in the UI; the other side by API |
| Phone width, 390×844 | assessor | walked | Desk, scorecard, note, exceptions, wizard step 1, question |
| Run ledger | lead | opened | Seeded running run and its page |

### Not covered
- A bell item from a team-discussion mention or message, and where it lands: not attempted.
- The composer's `/summarize`, `/followups` and `/deck` commands, and voice.
- Whether a live agent fetches submission links itself: mock stack only.
- Decks, Communication, calls and huddles.
- Document editing, comments, history and reviews: the canvas needs the social profile.
- Publish (AS-2), Delete team (AS-4) and the reopen route (AS-15) were not walked again.
- Phone width as lead or program lead; Configuration and Reports at phone width.
- A second person watching a reset happen live: inferred from AS-36, not observed.
