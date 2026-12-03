# Work: Plan and Design

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

Initiatives, My work, Decisions, Budgets, Designs and sprints in the Work tenant, walked as all five roles.

## Work, Plan and Design

### Summary
Reading and navigating Plan and Design is solid: every page loads for all five roles with no console errors apart from one 403 for members, and creating an initiative, deciding a decision, answering and signing off a design, and setting a budget all work and propagate. The gaps are in what comes after "create". A hand-made initiative can never get a story, its owner cannot be changed in the mock world, and nothing about an initiative or a sprint can be edited, closed or deleted. Money does not agree: three different month totals are on screen, and the Budgets table at 1440 shows Budget, Spent and Left figures that do not add up. The `member` role is read-only everywhere in Plan, including on its own assigned work. Decisions and designs cannot be started from the portal at all. At 390px the Initiatives list, Sprints and Designs squeeze their content into an unreadable sliver.

### Top gaps
1. WP-1 A hand-made initiative can never get a story: the new epic is invisible and cannot be opened.
2. WP-2 Three different "spent this month" totals: $36.80, $37.22 and $44.38.
3. WP-3 Budgets table at 1440 shows Budget, Spent and Left that do not add up and contradict the rail beside it.
4. WP-4 A member cannot update their own work item or post in their own initiative's discussion.
5. WP-5 Changing an initiative's owner or a contributor's role fails with "require Aurora" in the mock world.
6. WP-6 An initiative cannot be renamed, edited, moved out of Planning, closed or deleted.
7. WP-7 A sprint cannot be started, completed, edited or deleted after it is created.
8. WP-8 No control anywhere records or raises a decision; only voice calls the route.
9. WP-9 Designs cannot be created or edited, and a person cannot comment unless a question is open.
10. WP-11 Initiatives list, Sprints and Designs are unusable at 390px.

### Findings

#### WP-1: A hand-made initiative can never get a story
- Severity: blocker
- Kind: broken
- Where: `/iq/projects/<new id>?tab=work`, program-owner, 1440
- Evidence: OBSERVED twice (same session and a fresh session). Created "Billing Ledger Rewrite", then ⋯ › New epic › "Ledger schema and write path" › Create. The dialog closed with no error and the Work tab still read "Work 0 … No work yet — ingest this initiative's documents or add an epic". The API had the epic. Opening it by URL (`&item=wi-mock-1`) gave "Work item unavailable. This item is not in the current work list." The ⋯ menu offered only "New epic, Initiative details, Workspace documents, Contributors". The composer's Workflow menu was all disabled ("Open a work item first"). Screenshots `work3-1-after-epic.png`, `work4-2-epic-direct.png`.
- Why: the work list shows stories and bugs only (`portal/src/pages/project-detail/workListModel.ts:5-7`, `projectFormat.ts:236`), and "New story in …" is offered only while a story is open (`portal/src/pages/ProjectDetailPage.tsx:666-667`). An epic with no children is invisible, so there is no first story.
- Fix: show childless epics in the list with an "Add story" action, or offer "New story" with an epic picker from the Work tab and its empty state. Size M. Repo: portal
- Ledger: new
- Fixed: 30 November, `02240e622`. A childless epic shows with Add story; the runbook form renders the server's problems and its starting text passes; the mock picks its answer from the question alone.

#### WP-2: Three different "spent this month" totals
- Severity: major
- Kind: money
- Where: `/iq/projects`, `/admin/budgets`, the footer ticker, `/api/spend/report`; org-leader, 1440
- Evidence: OBSERVED. Initiatives list header: "$36.80 spent in November of $467.20 allocated". Budgets header and footer ticker: "$37.22 of $467.20 spent this month (8%)". The same Budgets header shows "$44.88 projected month-end" with 0.13 days left, because that figure comes from the spend report, which already counts $44.38 (bot runs $37.22 plus box tasks $7.16). Auth Migration reads $8.18 on the list, the initiative page and the Budgets rail, and $12.45 in the spend report; Cost Optimization reads "$1.79 of $2.20" against $2.21. The $0.42 between the list and Budgets is unattributed runs that no page names.
- Why: budget readers sum bot runs only unless `SPEND_LEDGER=ledger` (`middleware/src/providers/spend-ledger.ts:453-458`), and `dev:mock` does not set it. The org total counts every period run (`middleware/src/providers/budgets.ts:1506-1537`), while the list sums per-initiative rows.
- Fix: run the mock in ledger mode (or flip the default once the deployed ledger is proven), and add an "unattributed" line so the per-initiative sum equals the total. I did not restart with `SPEND_LEDGER=ledger` to confirm the numbers then agree. Size S for the mock setting, M for the default. Repo: middleware
- Ledger: new (P-5 is the documentation half of this)
- Fixed: 1 December, `99f61aa95`. Budgets and their brake read the spend ledger; the summary leaves out other tenants' spend; headers show one month total with an unattributed line; the Budgets table shows the reserve.

#### WP-3: Budgets table at 1440 does not add up
- Severity: major
- Kind: money
- Where: `/admin/budgets`, org-leader, program-owner, hr-admin, 1440
- Evidence: OBSERVED. Observability Platform: rail "$5.97 of $100.00"; table Budget $100.00, Spent $4.06, Left $93.84. SOC2 Compliance: rail "$1.08 of $25.00"; table Spent $0.00, Left $23.81. Ten of fourteen rows show Spent $0.00 next to a non-zero rail figure. At 390px the cards carry the full labels (Floor, Discretionary spent, Discretionary left) and the arithmetic works.
- Why: the columns are "Discretionary spent" and "Discretionary left" under the short headers "Spent" and "Left", and the Floor column that explains the difference is the first to hide behind "+2 columns" (`portal/src/pages/budgets/InitiativesReport.tsx:368-410`).
- Fix: keep Floor visible whenever Spent and Left are, or show total spent in the table and move the split into the row's tooltip. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `99f61aa95`. Budgets and their brake read the spend ledger; the summary leaves out other tenants' spend; headers show one month total with an unattributed line; the Budgets table shows the reserve.

#### WP-4: A member is read-only on their own work
- Severity: major
- Kind: missing
- Where: `/iq/my-work` then the item, member (Theo Chang), 1440
- Evidence: OBSERVED. Theo is an SME on Design System API and the assignee of ORG-DSAPI-2. On that item the status, points, assignee and priority each read "Your role cannot edit work items", and the composer reads "You can read messages. Your current role cannot post to this discussion." Screenshot `member2-1-member-item.png`. Twelve of the mock's Work people hold only this role.
- Why: all work-item writes and the initiative thread are gated on `DispatchAgentRun` (`middleware/src/routes/work-items.ts:115`, `portal/src/pages/ProjectDetailPage.tsx:211,307`, `portal/src/pages/projects/initiativeDiscussionTarget.ts:93`). The server's discussion-comment gate is only `ViewWorkItems` (`work-items.ts:157,173`), so the portal is stricter than the server.
- Fix: let an assignee move their own item's status and let contributors post in their initiative's thread; this is an authority decision first. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 1 December, `4c8eb6eee`. An assignee edits their own item and a contributor posts in their initiative's discussion; runs in flight show on Runs and can be cancelled with the hold released; the Inbox counts only what the reader can decide and lists recent answers; the org leader requeues failed jobs from the page.

#### WP-5: Owner and contributor-role changes fail in the mock world
- Severity: major
- Kind: mock-only
- Where: `/iq/projects/p-auth-migration`, org-leader, 1440
- Evidence: OBSERVED. "Change who runs this initiative" › Nora DaSilva gave two toasts: "Changing the initiative owner failed — project owner updates require Aurora" and "Marking the owner's contributor role failed — contribution role updates require Aurora" (`PATCH /api/graph/projects/p-auth-migration` 503). Clicking a contributor's role chip on the Contributors tab fired a 503 with no menu first.
- Why: both writers return 503 when the mock store is on (`middleware/src/providers/projects.ts:881`, `:935`).
- Fix: implement both writes against the mock initiatives fixture, as `addContribution` already does (`projects.ts:967-975`). Size S. Repo: middleware
- Ledger: new
- Fixed: 1 December, `7b0545d03`. Owner, role, grant and user writes work on the mock; archive, restore and reset are for leads, archive replaces delete, and a reset keeps history, records itself and saves the previous result.

#### WP-6: An initiative cannot be edited, closed or deleted
- Severity: major
- Kind: missing
- Where: `middleware/src/routes/projects.ts:164-183`; the initiative header and Details pane
- Evidence: READ and OBSERVED. `PATCH /api/graph/projects/:id` accepts only `ownerId`. The new initiative's ⋯ menu and Details pane have no rename, summary, status, sponsor or repository control; it stays "Planning". `docs/create-initiative-design.md` decision 7 says a mistaken initiative "is closed through the status it already has", but nothing writes status.
- Why: only the create route and the owner route were built.
- Fix: extend the PATCH to name, summary, status, sponsor and repository, with in-place editing in the Details pane. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `afa84997e`. An initiative can be renamed, closed with a reason and reopened; a sprint can be edited, started and completed; a decision can be raised from an initiative or a work item.

#### WP-7: A sprint cannot be started, completed, edited or deleted
- Severity: major
- Kind: missing
- Where: `middleware/src/routes/sprints.ts:259-345`; `/iq/projects?lens=sprints&sprint=…`, program-owner
- Evidence: READ and OBSERVED. The routes are list, envelopes, create, add items and remove an item. The sprint I created as "planned" showed only "+ Add work item". There is no way to make it active, close it, fix its dates or remove it.
- Why: no update or delete route exists.
- Fix: add `PATCH /api/sprints/:id` (name, dates, steward, status, goal) and controls in the sprint header. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `afa84997e`. An initiative can be renamed, closed with a reason and reopened; a sprint can be edited, started and completed; a decision can be raised from an initiative or a work item.

#### WP-8: Nothing in the portal records or raises a decision
- Severity: major
- Kind: missing
- Where: `/iq/decisions`, an initiative's Decisions tab; all roles
- Evidence: OBSERVED and READ. The Decisions page offers filters, search and refresh only. The new initiative's tab says "No decisions linked to this project yet." with no action. The only caller of `POST /api/graph/decisions` is the voice navigator (`portal/src/lib/voice/records.ts:696`).
- Why: the create route (`middleware/src/routes/decisions.ts:127`) has no page control.
- Fix: a "Raise a decision" action on the initiative's Decisions tab and the Decisions page, in the layout. Size M. Repo: portal
- Ledger: new (V-2 covers only how voice finds decision records)
- Fixed: 2 December, `afa84997e`. An initiative can be renamed, closed with a reason and reopened; a sprint can be edited, started and completed; a decision can be raised from an initiative or a work item.

#### WP-9: Designs cannot be created or edited
- Severity: major
- Kind: missing
- Where: `/iq/designs`, `/iq/designs/des-auth-rotation`; `middleware/src/routes/designs.ts:30-83`
- Evidence: OBSERVED and READ. The routes are list, read, answer and sign-off. The list page has no create control. In a thread an SME gets an answer box only while a question is open; after answering, only Approve and Reject remain, so an objection can only be a rejection. Approve and Reject stay visible after your own sign-off.
- Why: design threads are written by agents only, and no page says so.
- Fix: decide whether people can start a design; if yes add create and a comment box, if no say on the page where designs come from. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `66d7cfe66`. The Designs page says where designs come from and each design has a discussion thread; Add contributor opens a prefilled Access request for the people the viewer may request for; a decided decision can be reopened with a reason and its header names who decided.

#### WP-10: No way to add a contributor from Work
- Severity: major
- Kind: missing
- Where: an initiative's Contributors tab and the work-item assignee picker; program-owner
- Evidence: OBSERVED and READ. The new initiative's Contributors tab lists only its owner and has no add control. The assignee picker lists the initiative's contributors only; searching "Theo" found nobody. Membership is written only through Access provisioning (`middleware/src/providers/projects.ts:967`).
- Why: by design membership is governed by Access, but Work shows no path to it.
- Fix: an "Add contributor" or "Request membership" action on the tab that opens the Access request. Size M. Repo: portal
- Ledger: new
- Fixed: 2 December, `66d7cfe66`. The Designs page says where designs come from and each design has a discussion thread; Add contributor opens a prefilled Access request for the people the viewer may request for; a decided decision can be reopened with a reason and its header names who decided.

#### WP-11: Initiatives list, Sprints and Designs are unusable at 390px
- Severity: minor
- Kind: consistency
- Where: `/iq/projects`, `/iq/projects?lens=sprints`, `/iq/designs`, `/iq/designs/:id`; 390×844
- Evidence: OBSERVED. The list rail stays open and the content column is about 90px wide: the description wraps one word per line, table names clip ("Observab", "Auth Migr") and the design thread becomes a one-word column. The initiative page, work item, My work, decision record and Budgets are fine at the same width. Screenshot `sheet-phone-org-leader.png`.
- Why: these pages do not fold their rail at narrow widths; I did not trace the breakpoint.
- Fix: fold the rail under 640px as the initiative page does. Size S to M. Repo: portal or ui-components
- Ledger: new

#### WP-12: New epic, New story and New sprint are modals
- Severity: minor
- Kind: rule
- Where: `portal/src/pages/ProjectDetailPage.tsx:1078-1092`; `portal/src/pages/sprints/NewSprintModal.tsx`
- Evidence: OBSERVED. `role=dialog` "New epic" and `role=dialog aria-modal=true` "New sprint". New initiative, budget and sprint add-item are in the layout, so the pattern exists. The work-item type and priority pickers show lowercase "epic" and "medium".
- Why: the forms are wrapped in the library's `Modal`.
- Fix: open them in the content area the way `?new=1` does for initiatives. Size M. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### WP-13: A decision cannot be reopened, and a decided record still says who it is waiting for
- Severity: minor
- Kind: missing
- Where: `/iq/decisions/d-cognito-cutover`, org-leader
- Evidence: OBSERVED. A digit then Enter decides with no reason and no confirmation (by design, `portal/src/pages/decisions/decisionDialogue.ts:16,140-142`), and there is no reopen. After Vera Green decided, the record still showed "Decider Sienna Garcia · Needs org-leader", the initiative's Recent activity credited "Who: Sienna Garcia", and the initiative's tab said "RESOLVED … needs org-leader" where the Decisions page says "Decided".
- Why: the header and activity read the named decider, not the actor.
- Fix: add reopen for the decider, show the actual decider, and use one word for the state. Size S to M. Repo: portal and middleware
- Ledger: new
- Fixed: 2 December, `66d7cfe66`. The Designs page says where designs come from and each design has a discussion thread; Add contributor opens a prefilled Access request for the people the viewer may request for; a decided decision can be reopened with a reason and its header names who decided.

#### WP-14: "Cancelled" is offered on a done item and always refused
- Severity: minor
- Kind: broken
- Where: work item status menu, org-leader
- Evidence: OBSERVED. Done › Cancelled gave the toast "Updating this item failed — a completed item cannot be cancelled — reopen it to in_progress first" (`PATCH` 400).
- Why: the menu lists every status regardless of the current one, and the message carries the raw enum.
- Fix: hide or disable Cancelled when the item is done; say "In progress". Size S. Repo: portal and middleware
- Ledger: new

#### WP-15: Members get a 403 on every initiative page
- Severity: minor
- Kind: broken
- Where: `/iq/projects/:id`, member
- Evidence: OBSERVED on three initiatives. `GET /api/run-reports?initiative=…&outcome=failed&limit=200` returns 403 `{"action":"ManageBots","role":"member"}` and logs a console error.
- Why: the Overview's "runs failed" card fetches without checking the capability.
- Fix: skip the fetch when the viewer lacks `ManageBots`. Size S. Repo: portal
- Ledger: new

#### WP-16: Raw ids and odd keys on hand-made records
- Severity: minor
- Kind: content
- Where: sprint detail and work-item key for a hand-made initiative
- Evidence: OBSERVED. The new sprint's header read "planned · p-billing-ledger-rewrite · Steward: unassigned · 1 Dec → 14 Dec · 15 days left" (a seeded sprint shows the initiative's name, and the window is 14 days). The epic's key was `ORG-BILLING-LEDGER-REWRITE-CDCA72-1` while the list shows the initiative's key as "BLR".
- Why: not traced; the name lookup and key generator appear to cover seeded initiatives only.
- Fix: resolve the name from the initiative record and derive the item key from the initiative's short key. Size S. Repo: portal and middleware
- Ledger: new

#### WP-17: The hr-admin has nothing to do on My work, and its sprint summary says "unknown"
- Severity: minor
- Kind: dead-end
- Where: `/iq/my-work`, `/iq/projects?lens=sprints`; hr-admin (Helen Desai)
- Evidence: OBSERVED. My work: "Your account is not linked to a person in the org directory … A workspace admin links it in Identity, under Users." The Sprints summary ends "unknown · my envelope". The hr-admin can manage budgets but cannot create an initiative or a sprint.
- Why: the mock hr-admin has no linked person, and the envelope stat prints its fallback.
- Fix: link the mock hr-admin to a person or hide My work and the envelope stat for unlinked accounts. Size S. Repo: middleware and portal
- Ledger: new

#### WP-18: Empty states on a new initiative name no reachable next step
- Severity: minor
- Kind: dead-end
- Where: a new initiative's Overview, Work and Decisions tabs
- Evidence: OBSERVED. Overview: "Nothing is blocked. Nothing is up next. No activity yet." Work: "add an epic", but the control is in the header's ⋯ menu. Decisions: "No decisions linked to this project yet."
- Why: copy written for populated initiatives.
- Fix: put the action in each empty state, and say "initiative". Size S. Repo: portal
- Ledger: new

#### WP-19: The initiatives list hides a budget when spend is zero
- Severity: minor
- Kind: consistency
- Where: `/iq/projects`, Spend (MTD) column
- Evidence: OBSERVED. Zero Trust Network ($20.00 allocated), Data Lake Migration ($15.00) and my $40.00 initiative all show "—", while the header counts them in the allocated total.
- Fix: show "$0.00 of $20.00". Size S. Repo: portal
- Ledger: new

#### WP-20: A recording-service configuration message is shown to users
- Severity: minor
- Kind: mock-only
- Where: an initiative's Docs and Activity tabs
- Evidence: OBSERVED. "Recordings: The call recording service is not configured."
- Fix: hide the recordings block when the service is off. Size S. Repo: portal
- Ledger: new

#### WP-21: No delete for a work item
- Severity: minor
- Kind: missing
- Where: `middleware/src/routes/work-items.ts:536-539`
- Evidence: READ (the route comment says "there is no DELETE") and OBSERVED: no delete control on the item I created by mistake-proofing the flow.
- Fix: decide whether Cancelled is the only removal, and say so on the item. Size S. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `608360a00`. Cancelled is how a mistaken work item is removed: it takes a reason, says who and why on the item, leaves the board, the list and every count, and can be reopened; a cancel is refused while a run on the item is in flight.

#### WP-22: Breadcrumbs and headings drift between pages
- Severity: polish
- Kind: consistency
- Where: Plan and Design pages, 1440
- Evidence: OBSERVED. The list reads "Plan › Initiatives" but the initiative page reads "Initiatives › Auth Migration"; Designs reads "Designs" with no "Design"; a deck reads "Initiatives › <deck title>" without its initiative; the Budgets page's h1 is "Initiatives"; a decision record's h1 stays "Decisions"; every tab title is "Work Portal".
- Why: `portal/src/components/shell/breadcrumbResolve.ts:172-180` builds some trails without the group.
- Fix: one rule for the trail and the h1; per-page document titles. Size S. Repo: portal
- Ledger: new

#### WP-23: "Your role cannot edit work items" is printed four times in one header
- Severity: polish
- Kind: content
- Where: work item header, member
- Evidence: OBSERVED in the page text, once per locked field.
- Fix: say it once. Size S. Repo: portal
- Ledger: new

#### WP-24: Two stray editor backup files are tracked
- Severity: polish
- Kind: docs
- Where: `portal/src/pages/iq/iqSubNavCatalog.ts-E`, `portal/src/pages/iq/iqSubNavFormat.ts-E`
- Evidence: READ. `git ls-files` lists both.
- Fix: delete them. Size S. Repo: portal
- Ledger: new

### Already known
- P-5: the spend map has not been reconciled with the ledger code; WP-2 is what that looks like on screen.
- K-1: decks were only checked for opening; nothing new found.
- U-2: two-line titles in the Decisions list; titles still truncate with "…" at 1440.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Initiatives list | all five at 1440; org-leader at 390 | walked | member and sme land on "My initiatives" |
| Create initiative | program-owner; member as second viewer | walked | form, validation, duplicate name, list, My initiatives, search, Budgets |
| Initiative page, eight tabs and the right pane | program-owner (new), org-leader (seeded), member, hr-admin | walked | Docs, Agents, Learning and Activity tabs only on the empty initiative |
| Work items | org-leader, program-owner, member | walked | create, statuses, points, assignee picker |
| Sprints | program-owner; all five on the list | walked | create, detail tabs, add-item; envelopes read only |
| My work | all five | walked | |
| Decisions | all five on the list; org-leader, sme, member on a record | walked | decided one and followed it to the initiative and the work item |
| Budgets | all five; program-owner set one | walked | Sprints, People and Lines tabs not opened |
| Footer budget ticker | all five | read from `/api/today` and seen in screenshots | |
| Designs | all five on the list; sme and member in a thread | walked | answer and one sign-off |
| Decks | all five | walked, opening only | Docs tab and two sample decks |
| Phone width | org-leader | walked, eleven pages | |

### Not covered
- The member's "Request org-leader access" button on the Budgets denied page was not clicked; it offers the highest role where program-owner would do.
- Budgets' Sprints, People and Lines tabs, the per-initiative spend report page, threshold bells and deleting a budget.
- Granting or zeroing a sprint envelope, removing an item from a sprint, and the envelope drawer.
- Rejecting a design, and the second sign-off that would log it to the knowledge base.
- The Agent composer mode on every page, voice, and "Start call" (disabled everywhere: needs the social Docker profile).
- The prompt pages listed under Design in the command palette (Studio, Versions, Diff, Rollout, Evals); outside the scope given.
- Whether `SPEND_LEDGER=ledger` makes the totals agree; it needs a restart with a different setting.
- Tripped over elsewhere: the footer bar measures 45px, not 44; the footer's "Needs review" item sends a member to an agent question they probably cannot answer; the middleware probes `localhost:18000` for a DynamoDB table at boot.

### Servers
Both process groups I started (middleware 97165, portal 97166) are stopped, and nothing is listening on 4301 or 5301. The worktree has no tracked changes. One untracked cache folder remains in it, `portal/node_modules/.vite-journey-5301`, because I was not to run `rm -rf`.
