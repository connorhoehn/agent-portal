# Pipelines and Access

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

The two youngest tenants, each walked as its three roles.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Pipelines and Access

### Summary
Both tenants are on by default: `VITE_ENABLE_PIPELINES` and `VITE_ENABLE_ACCESS` hide them only when set to the literal `false` (`portal/src/lib/features.ts:23-32`). Access is a working product on the mock: request, approval chain, provisioning into a real grant, revoke and audit trail all work end to end. Its trust edges are soft, though: a revoked grant keeps working at the API for up to two minutes, and a new grant is offered but cannot be entered for the same two minutes. Pipelines is a read-mostly ledger of other tenants' runs. Every page has real data, but nothing can be authored, scheduled, run or re-run; the only writes found are dry-running three seeded workflows, deciding approvals, cancelling, approver settings and run-report decks. A Pipelines-only operator reads Work and Assessment runs and decides Work's gates, which contradicts "tenants are separate products". Pages are built from the library (no inline styles, no hand-rolled layout), and the six main pages have no horizontal overflow at 390px.

### Top gaps
1. PA-1 A revoked grant still reads and writes for up to 120 seconds; a revoked operator approved a Work change gate one second after revocation.
2. PA-2 A new grant shows in the workspace chooser at once, but entering it fails silently for up to 120 seconds.
3. PA-3 A Pipelines-only operator reads Work and Assessment runs and decides Work's gates; the catalog item that grants this is not marked sensitive.
4. PA-4 The author role cannot author: no create, edit, delete or schedule for a definition.
5. PA-5 Nothing can be run or re-run except a dry-run of three workflows; a failed run has no next step.
6. PA-6 A passed dry-run leads nowhere: no promote step in Pipelines.
7. PA-7 A time-bound grant cannot be renewed; the expiry warning advises an action the API refuses.
8. PA-8 "Ask for access to Work" has no control, and people without an Access grant cannot request entry anywhere.
9. PA-10 Access notifications show raw request ids and ISO timestamps.
10. PA-12 An open agent question in Approvals is decided approve/reject by any operator, though it names its decider.

### Findings

#### PA-1: A revoked grant keeps working at the API for up to two minutes
- Severity: major
- Kind: trust
- Where: `/access/requests/:id` (access-admin revokes), then `/api/pipelines/*` as the revoked person
- Evidence: OBSERVED, twice (curl jars, then a reset mock world through the UI). Priya revoked Rhea's "Operator in Pipelines". One second later, on Rhea's same cookies: `GET /api/pipelines/runs` → 200, `POST /api/pipelines/approvals/change:…/decide` → 200 `{"decision":"approve","outcome":"approved"}`, `GET /api/session/me` → 401. In the first pass she also answered a consult after revocation. Her page reload shows "Sign in again", so the portal bounces her while the API still serves. Shots: `ac-flow-12-priya-revoked.png`, `ac-flow-13-rhea-after-revoke.png`.
- Why: `middleware/src/lib/session.ts:545` re-resolves grants and compares the session epoch only when the cookie is older than `GRANTS_REFRESH_S` (120, line 511). `middleware/src/lib/access-provision.ts:36-38` says the bump retires every cookie "at its next read", and the revoke dialog and banner promise "signed out at its next request" (`portal/src/pages/access/RequestRecordPage.tsx:207`). Expiry is documented as using the same path.
- Fix: compare the cookie's epoch with the user's current epoch on every request in `sessionMiddleware`, or put the access-governed routers behind the strict live check `/api/session/me` already uses. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### PA-2: A new grant is offered at once but cannot be entered for up to two minutes, with no message
- Severity: major
- Kind: broken
- Where: `/workspaces`, requester, 1440
- Evidence: OBSERVED, three runs. Five seconds after provisioning, the chooser lists "Pipelines · Operator" for Rhea. Clicking it sends `POST /api/session/tenant` → 403 `{"error":"no grants in tenant 'pipelines'"}`; the page stays put and shows nothing. Polling with the same cookies: 403 at 36, 52, 67, 82 and 98 s, 200 at 113 s. Shot: `ac-switcher-after-click.png`.
- Why: `/api/session/me` reads live grants (`middleware/src/routes/session.ts:122`), but the switch checks the cookie's cached grants (`:302`, and `:276` for roles), which refresh only after 120 s. The chooser does not surface the 403. The notification copy admits the delay ("open pages pick it up within two minutes").
- Fix: resolve live grants in `/tenant` and `/role` before refusing, and show the refusal in the chooser. Size S. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `d65991603`. Revocation and new grants take effect at the next request; hr-admin, the knowledge-base listing, graph scores and the agent fleet are scoped to what their pages show.

#### PA-3: A Pipelines-only operator reads Work and Assessment data and decides Work's gates
- Severity: major
- Kind: trust
- Where: `/pipelines/runs`, `/pipelines/approvals`, `/pipelines/workflows`; author and operator
- Evidence: OBSERVED.
  - Ines, who holds only Pipelines author, sees 197 runs "acting for" Work and Assessment, with titles, people and costs.
  - Rhea, granted only "Operator in Pipelines" through Access, approved a Work change request to a Work repository (`contextTenant: orgiq`).
  - A dry-run started by the operator produced a run whose `tenant` is `orgiq`; its toast read "allocation: within p-realtime-analytics", a Work initiative's budget.
  - The catalog lists "Operator in Pipelines" as not sensitive, 7 days by default.
- Why: Pipelines approvals are projected from Work's job reviews, change requests and consults, and decided through each source's own call (`middleware/src/providers/pipeline-definitions.ts:542-612`). The dry-run brakes read the workflow's Work initiative (`:468-483`). The registry says so by design ("Agent invocations from every workspace, read as runs", `portal/src/pages/pipelines/pipelinesSurfaces.ts:80`).
- Fix: decide the position. If Pipelines is the cross-tenant operations ledger, state the exception to the rule, mark the operator item sensitive and scope decisions by a grant in the gate's own tenant; otherwise scope reads and decisions to tenants the viewer holds. Size M to L. Repo: middleware, portal
- Ledger: new
- Fixed: 2 December, `b799de376`. Pipelines reads, decisions and its live stream are scoped to the tenants the viewer holds a role in, a question goes to its named decider, and the operator role is a sensitive item. Voice proposes record changes through the same registry as the agent; a cancel can be asked and asks for its reason; a proposal survives a reload. On joining a call an empty composer moves to the huddle.

#### PA-4: The author role cannot author anything
- Severity: major
- Kind: missing
- Where: `/pipelines/definitions`, `/pipelines/definitions/:id`, author, 1440
- Evidence: OBSERVED and READ. As the author, the Definitions page offers only About, Search, Filters, Refresh, paging and the command composer; the record offers Dry-run and chat. There is no create, edit, delete, trigger or schedule control. Schedules appear only as raw cron text in the Bots and Definitions tables. Shots: `pl-author-1440-pipelines_definitions.png`, `pl-flow-definition-record.png`.
- Why: the API has `GET /definitions`, `GET /definitions/:id` and `PUT /definitions/:id/approvers`, and nothing else for definitions (`middleware/src/routes/pipelines.ts:247-287`). All 35 definitions are projections of bots, agents, assessment commands and three seeded promotion candidates.
- Fix: decide whether Pipelines authors definitions or only lists them. If it authors: definition create and edit with steps, triggers and schedules. If not: rename the role and the catalog copy. Size L. Repo: middleware, portal
- Ledger: new

#### PA-5: Nothing can be run or re-run, and a failed run has no next step
- Severity: major
- Kind: missing
- Where: `/pipelines/runs`, `/pipelines/runs/:id`, operator, 1440
- Evidence: OBSERVED. "show failed runs" in the composer filters to 13 failed runs. A failed run's page offers Run and Activity tabs, "Copy the definition's id", "Run report deck" and chat; there is no retry or re-run. The catalog describes the operator as someone who can "Run pipelines". Shots: `pl-flow-runs-failed.png`, `pl-flow-run-failed-detail.png`.
- Why: the only start verb is `POST /definitions/:id/dry-run`, limited to workflows (`middleware/src/routes/pipelines.ts:287`, `portal/src/lib/pipelineDefinitions.ts:152`); the only other run verb is cancel (`:357`).
- Fix: add a re-run on terminal runs through each source's own start call, or link to where the run can be restarted and say so on the page. Size M. Repo: middleware, portal
- Ledger: new

#### PA-6: A passed dry-run leads nowhere
- Severity: major
- Kind: dead-end
- Where: `/pipelines/workflows`, operator, 1440
- Evidence: OBSERVED. Dry-run on "Backfill a month of events…" went pending, then "completed · Dry-run passed" after about 30 s. The row then offers only Dry-run again; nothing promotes the workflow or says where promotion happens.
- Why: the verdict is a label only (`portal/src/lib/pipelineDefinitions.ts:140-144`), and the page states "Commands never start a dry-run or promote a workflow" (`portal/src/pages/pipelines/WorkflowsPage.tsx:82`). The only promotion code I found is in Work's pages (`portal/src/pages/library/LibraryPage.tsx`), which I did not open in the running app.
- Fix: add the promote action for a role that may take it, or name the next step and who takes it. Size M. Repo: portal, middleware
- Ledger: new

#### PA-7: A time-bound grant cannot be renewed, and the warning advises a refused action
- Severity: major
- Kind: missing
- Where: `POST /api/access/requests`; the expiry notification
- Evidence: OBSERVED and READ. Requesting an item still held answers 409 "Rhea Castellanos already holds Operator in Pipelines". The 24-hour warning reads "Request … lapses at …. Request it again if the work continues." No renew or extend route exists.
- Why: the "already holds" refusal is unconditional (`middleware/src/routes/access.ts:636`); the warning copy is at `middleware/src/lib/social-notify.ts:439`. Access must lapse before it can be requested again, and then runs the full chain.
- Fix: allow a renewal request inside the warning window that extends the same grant on approval. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-8: "Ask for access to Work" has no control, and most people cannot request entry at all
- Severity: major
- Kind: dead-end
- Where: `/access/requests` and `/iq/projects` as a Pipelines-only author; `/pipelines/communication` as pipeline-admin
- Evidence: OBSERVED. The other-workspace page says "Choose another account, or ask for access to Work" with only "Choose another account" and "Back to home". Communication says "Ask an admin for Social access" with only "Open Calls". Shots: `pl-author-1440-iq_projects.png`, `pl-author-1440-access_requests.png`, `pl-admin-1440-pipelines_communication.png`.
- Why: the full form needs an Access grant, which six mock people hold. The quick request covers only items in the caller's current tenant (`middleware/src/routes/access-requests-quick.ts:17-19`). The catalog has no entry role for Work, Social or Pipelines (see PA-9). The fallback is `OtherWorkspace` (`portal/src/App.tsx:466`, `:530`).
- Fix: let any signed-in person file a request for an entry role from that page, and add the entry roles to the catalog. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 2 Dec 2026, `6c45b4dd0`. A blocked request is filed as blocked and can be overridden; memberships are refused to people who cannot enter; anyone signed in can ask for a workspace's entry role from its refusal page.

#### PA-9: The catalog is fixed at nine seeded items and misses most roles
- Severity: minor
- Kind: missing
- Where: `/access/catalog`, `/access/configuration`, `/access/policies`, access-admin
- Evidence: OBSERVED and READ. Nine items: two Work roles, two Assessment roles, Social moderator, Pipelines operator, budget visibility and two initiative memberships. There is no Work member, Social participant, Pipelines author or pipeline-admin, and no Access role. Configuration edits only default duration and the sensitive flag; Policies offers Edit only.
- Why: items come from `middleware/src/mock/access-catalog.ts`; the API has `GET /catalog` and `PUT /policies/:id` only (`middleware/src/routes/access.ts:280`, `:1043`).
- Fix: derive role items from `tenants/manifest.json` for governed tenants, and add item and policy create. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `e7bdb2a92`. Access admins add, retire and restore catalog items (sensitive adds need a second admin); a policy can be marked no override (sod-004 seeded as blocking with no override).

#### PA-10: Access notifications show raw request ids and ISO timestamps
- Severity: minor
- Kind: content
- Where: the bell, requester, 1440
- Evidence: OBSERVED. "Your access is active until 2026-12-01T05:15:29.867Z; open pages pick it up within two minutes." and "Request req-0008 moved to its next approval." Shot: `ac-bell-after-grant.png` (taken, not viewed).
- Why: every body interpolates `ev.requestId` and the ISO `ev.expiresAt` (`middleware/src/lib/social-notify.ts:430-442`).
- Fix: use the item title and a formatted date, and link the request. Size S. Repo: middleware
- Ledger: new

#### PA-11: Pipelines shows raw ids and internal jargon
- Severity: minor
- Kind: content
- Where: `/pipelines/workflows`, `/pipelines/definitions/:id`, `/pipelines/runs/:id`, `/pipelines/bots`
- Evidence: OBSERVED.
  - Dry-run toast: "job:job-c23049ad-… — Brakes: run budget: none requested; allocation: within p-realtime-analytics; envelope: none held."
  - Definition record: "Source promotion_candidates · promo-custodian-sg-drift" and a banner naming "runbook:promo-custodian-sg-drift"; the id's slug tells a different story from the title "Backfill a month of events…".
  - The record says a dry-run is "started from Runbooks", though the page is now Workflows.
  - Failed run: "error: the output did not conform (schema_valid false)" in small grey text, "route_to_agent", event names such as "run.started", and "Folds agent trace (primary) · agent trace (child)".
  - Bots: cron strings ("0 8 * * 1") and model ids ("us.amazon.nova-lite-v1:0").
  - The work graph says "1 events at 12:43 AM".
  - Shots: `pl-flow-dryrun-1.png`, `pl-flow-definition-record.png`, `pl-flow-run-failed-detail.png`.
- Why: the toast prints the run id and brake strings verbatim (`portal/src/pages/pipelines/useDryRun.ts:25`, `middleware/src/providers/pipeline-definitions.ts:483`); the rest is projected source fields shown as they are.
- Fix: name the initiative, drop the job id, word the failure, render schedules in words. Size M. Repo: portal, middleware
- Ledger: new

#### PA-12: An open agent question is decided approve/reject by any operator, though it names its decider
- Severity: minor
- Kind: broken
- Where: `/pipelines/approvals`, `POST /api/pipelines/approvals/consult:…/decide`
- Evidence: OBSERVED at the API, READ for the cause; the UI pane was not opened. The row "Which customer tenant goes first…, the smallest or the riskiest?" says it was escalated "to Sienna Garcia, the release manager, who decides it", yet lists "Operator (default)" as approver. `{"decision":"approve","note":"smallest first"}` from an operator answered it (`outcome: answered`).
- Why: consults are projected as approvals and answered with a string built from approve or reject plus the note (`middleware/src/providers/pipeline-definitions.ts:605-611`).
- Fix: give questions an answer field instead of approve/reject, and limit them to the named decider or leave them out of this inbox. Size S to M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 December, `b799de376`. Pipelines reads, decisions and its live stream are scoped to the tenants the viewer holds a role in, a question goes to its named decider, and the operator role is a sensitive item. Voice proposes record changes through the same registry as the agent; a cancel can be asked and asks for its reason; a proposal survives a reload. On joining a call an empty composer moves to the huddle.

#### PA-13: A revoked request still says "Expires in 7h", and the revoked person is not told why
- Severity: minor
- Kind: content
- Where: `/access/requests/:id` after revoke; the "Sign in again" card
- Evidence: OBSERVED. The record shows status "revoked" beside "Expires in 7h" (`ac-flow-12-priya-revoked.png`). The revoked person sees only "Your session is no longer current" (`ac-flow-13-rhea-after-revoke.png`).
- Why: the Expires row renders whenever `expiresAt` is set, whatever the status (`portal/src/pages/access/RequestRecordPage.tsx:245`).
- Fix: show "Revoked <when>" for ended grants, and carry the reason to the sign-in card or the first page after it. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-14: Approving opens a confirmation modal for a non-destructive act
- Severity: minor
- Kind: rule
- Where: `/access/requests/:id`, approver and access-admin, 1440
- Evidence: OBSERVED. "Approve this step? … Keep it / Approve" (`ac-flow-05b-omar-approve-dialog.png`). The revoke dialog is a destructive confirmation but holds a required Reason field (`ac-flow-11-priya-revoke-step.png`).
- Why: the record page confirms every decision through the shared confirm dialog.
- Fix: approve in place, with undo or the existing notice; move the revoke reason into the page beside the button. Size S. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### PA-15: Collection tables are clipped at 1440 with the rail open
- Severity: polish
- Kind: consistency
- Where: `/pipelines/runs`, `/pipelines/definitions`, `/pipelines/approvals`, 1440
- Evidence: OBSERVED. Runs cuts "STARTED" mid-word; Definitions hides four columns (runs, last run, last run at, version) behind a horizontal scroll; Approvals cuts "WAITING SINCE". Shots: `sheet-pl-1.png`, `pl-flow-runs-failed.png`.
- Why: column sets are wider than the content area; I did not read the column definitions.
- Fix: drop or merge low-value columns, or let titles truncate earlier. Size S. Repo: portal
- Ledger: new

#### PA-16: Queues puts a banner and a stat line above the table
- Severity: polish
- Kind: rule
- Where: `/pipelines/queues`, 1440
- Evidence: OBSERVED. The first row sits at y=303 against 217 on every other list page (`pl-operator-1440-pipelines_queues.png`).
- Why: the in-process warning and the counts are rendered as blocks above the table (`portal/src/pages/pipelines/QueuesPage.tsx`).
- Fix: fold both into the summary line or the About popover. Size S. Repo: portal
- Ledger: new

#### PA-17: The access admin lands on an empty Requests list with the wrong copy
- Severity: polish
- Kind: consistency
- Where: `/access/requests`, access-admin, 1440
- Evidence: OBSERVED. "0 of 0 requests — You have not requested any access yet", while nine requests exist (`ac-admin-1440-access_requests.png`).
- Why: the default scope is "mine" for everyone; "all" sits under Filters → Whose (`portal/src/pages/access/RequestsPage.tsx:49`, `:66`, `:97`).
- Fix: default deciders to "all", or name the Whose filter in the empty state. Size S. Repo: portal
- Ledger: new

#### PA-18: Source cites five tenant design documents that are not in the repo
- Severity: polish
- Kind: docs
- Where: `portal/src/App.tsx:457-525`, `portal/src/lib/features.ts:20-29`, `portal/src/pages/pipelines/pipelinesSurfaces.ts:1-9`
- Evidence: READ. `docs/access-tenant-design.md`, `docs/access-tenant-goal.md`, `docs/access-tenant-api.md`, `docs/social-tenant-design.md` and `docs/pipelines-tenant-goal.md` are absent; 137 source files cite them. The surfaces registry still describes every page as an empty state a lane "brings", and promises retention and source settings where Configuration has one setting.
- Why: the documents were removed and the comments were not.
- Fix: restore short design notes or strip the references; refresh the registry text. Size S. Repo: portal, middleware
- Ledger: new
- Fixed: 2 Dec 2026, `9c548d729`. Removed-document citations stripped or repointed (911 across 573 files), the user-visible error rewritten, a check added to check-links, README/SECURITY/k8s corrected, next-steps.md trimmed with a current-status header.

#### PA-19: Seen in passing in the shared shell (another lane owns it)
- Severity: minor
- Kind: consistency
- Where: `/workspaces`, the account menu, `/pipelines/settings`
- Evidence: OBSERVED.
  - The workspace chooser is branded "WORK" for a person with no Work grant (`ac-switcher-after-click.png`).
  - The account menu prints the raw user id "u-rhea" (`ac-flow-08-rhea-switcher.png`).
  - `/pipelines/settings` lands on the shared Settings page with "Open Identity → Users".
- Why: not investigated; outside this lane.
- Fix: for the shell lane to size. Size S. Repo: portal
- Ledger: new

### Overlap with the Work tenant
- Approvals: Pipelines Approvals and Work's own review pages decide the same job reviews, change gates and agent questions through different role gates.
- Runs: Pipelines Runs is a projection of Work's agent and bot runs plus Assessment commands, so the same run appears in two tenants' lists.
- Automate: bots and their schedules are made in Work; Pipelines only lists them under Sources → Bots.
- Promotion: a workflow is dry-run in Pipelines but, as far as the code shows, promoted in Work.

### Already known
- V-4: the voice dock is in the footer of both tenants on the dev server; the spec still does not state the position per tenant.
- H-1: `docs/next-steps.md` says the access tenant is unfinished; on the mock its request, approve, provision and revoke path works end to end.
- D-6, P-1: not exercised; both are cloud or dependency matters.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Pipelines: Runs, Definitions, Workflows, Approvals, Artifacts, Queues | operator, author (first four) | walked | Real data on every page; no console errors or failed requests |
| Pipelines: Agents, Bots, Commands, Work graph, Run reports, New run report, Configuration, Communication, Calls, Logging, 404 | pipeline-admin | walked once | Screenshots taken; this batch not viewed |
| Pipelines: failed run detail, definition record, dry-run to completion | operator | walked | Dry-run works: pending to completed in about 30 s |
| Pipelines: approve a gate, answer a consult | granted operator | API only | UI pane not opened |
| Pipelines: role gates (Configuration, other tenants) | author | walked | Configuration refused to author; Access and Work pages refused |
| Access: Requests, Catalog, New request, Approvals, Policies, Reviews, Audit, Configuration, Settings, 404 | access-admin | walked once | No console errors or failed requests |
| Access: request → two approvals → grant → use in Pipelines → revoke | requester, approver, access-admin | walked twice (API, then UI on a reset mock) | Works; see PA-1 and PA-2 |
| Access: rejected request, unknown item, ungoverned tenant, duplicate, wrong decider, revoke without reason | requester, approver | API | Refused correctly: 400, 400, 409, 403, 400; reject needs a comment |
| Access: audit trail | access-admin | API and record page | Each event has actor, change and reason |
| Phone 390×844: Runs, Approvals, Workflows, Requests, New request, Catalog | operator, requester | facts only | No overflow; footer one row, 45px |
| Page source: inline styles, hand-rolled HTML | n/a | read | None; five bare spans in `RequestNewPage.tsx` |

### Not covered
- Pipelines: the approval pane in the UI, cancelling a run, the author's approver edit, saving Configuration, building a run report deck, work-graph interaction, Communication for someone with a Social grant, huddles on a run page (needs media), Logging, search and the command palette.
- Access: review campaigns, policy edit, a separation-of-duties block and its override, delegation, saving Configuration, withdraw, request-for-information, requests on behalf of someone else, quick requests from inside Work.
- Live expiry: the shortest grant is 8 hours and I found no mock clock control; the sweeper was read only (`middleware/src/lib/access-expiry.ts`).
- Grants into Work, Assessment and Social: only the Pipelines role was proven to take effect and be removed.
- The first-pass breadth screenshots for Access and the Pipelines admin, and the phone screenshots, were recorded mechanically and not viewed.
- Cloud-backed stores. The mock middleware tried a local DynamoDB endpoint on port 18000 at start and fell back to memory; I did not start it.
- The machine slept once mid-run; the one WebSocket console error from that moment is not a product defect.

## Pipelines and Access, second pass

### Summary
The Access flows the first pass skipped mostly work on the mock. Grants into Work, Assessment and Social, budget visibility and initiative membership all take effect at a new sign-in and are gone after revocation. Self-approval is refused in every variant I tried, and policy and configuration edits apply to the next request. The gaps are at the governance edges. Configuration saves, review "keep" decisions and campaign openings leave no audit row. A blocking policy stops a request being filed, so its override cannot be reached. A membership can be granted to someone who cannot enter Work. Expiry cannot be shown on the running mock; run in-process, the sweeper warns once and expires on time. In Pipelines, the approval pane, cancel, configuration, the author's approver edit and the run-report deck all work; the defects are in what gets recorded and shown. PA-1 and PA-2 are both confirmed with timings.

### Top gaps
1. PA-20 Configuration saves, review keeps and campaign openings leave no audit row; a sensitive role was made standing with no admin step, silently.
2. PA-22 A blocking separation-of-duties policy refuses the request at submit, so the override is unreachable for any new request.
3. PA-23 An initiative membership granted to someone with no Work role shows active but cannot be used.
4. PA-24 Review campaigns: modal form, no deadline, roles of one workspace only, no early close; removing a last role locks the person out unannounced.
5. PA-25 A request for information has no answer state; the approver's inbox never shows the reply.
6. PA-21 The audit trail has no export and filters by event kind only.
7. PA-26 Cancelling a run records it as "failed", with no name and no toast.
8. PA-27 Pipelines approvals accept a rejection with no reason and keep no list of decided steps.
9. PA-30 Expiry cannot be demonstrated on the running mock, and the 24-hour warning goes out at once for 8-hour and 24-hour grants.
10. PA-28 The run-report deck and the Run reports list print raw run and definition ids.

### Re-checked

**PA-1: confirmed**
- Fresh world, one session per person. Rhea held "Operator in Pipelines" and was inside Pipelines as operator; her cookie was 0.1 s old when Priya revoked.
- +0.0 s `GET /api/pipelines/runs` → 200.
- +0.1 s `POST /api/pipelines/approvals/change:…/decide` → 200 `{"decision":"approve","outcome":"approved"}`.
- +0.1 s `GET /api/session/me` → 401.
- +60 s `POST /api/pipelines/approvals/consult:…/decide` → 200 `"outcome":"answered"`.
- Reads polled every 5 s stayed 200 until the first 401 at +125 s.
- The record then reads status `revoked` with `expiresAt` still set (PA-13).
- Expiry shares this path: the sweeper runs every 60 s (`middleware/src/lib/access-expiry.ts:40`) and revokes through the same call, so a lapsed grant can serve for up to about three minutes past its stated end. That part is READ plus the in-process run in PA-30.

**PA-2: confirmed**
- Omar was signed in 0.2 s before his "Operator in Pipelines" grant was provisioned.
- `/api/session/me` on that session listed `pipelines: operator` at once.
- `POST /api/session/tenant {pipelines}` → 403 `no grants in tenant 'pipelines'` on every 5 s poll from 0 s to 120 s, then 200 at 125 s.
- A brand-new sign-in entered Pipelines immediately.
- The same delay showed after a quick request from Work: Theo's open Work session still had budgets withheld right after approval.

#### A note on method
My first re-check run invalidated itself, and the cause is by design: any workspace or role switch bumps the person's session epoch, which retires their other cookies at the next 120 s refresh (`middleware/src/routes/session.ts:87-100`, `:287`, `:316`). A person signed in on two browsers loses one within two minutes of switching workspace on the other.

### Findings

#### PA-20: Configuration saves, review keeps and campaign openings leave no audit row
- Severity: major
- Kind: trust
- Where: `/access/configuration`, `/access/reviews`, `/access/audit`, access-admin
- Evidence: OBSERVED at the API. The audit row count stayed at 27 after each of three acts:
  - `PUT /api/access/configuration` making "Lead assessor in Assessment" non-sensitive with a standing default. The next request preview showed duration `standing` and a chain of `steward` only; the access-admin step was gone.
  - A "keep" decision with a comment on the seeded campaign.
  - Opening a new campaign with 5 items.
  - In an earlier world a campaign was opened and closed and the trail held no review event kind at all. The kinds seen across the walk were: submitted, step-approved, step-rejected, approved, provisioned, info-requested, withdrawn, sod-blocked, sod-override, revoked, expired, policy-updated, delegated, delegation-ended.
- Why: the configuration save calls `updateCatalogItem` with no event (`middleware/src/routes/access.ts:1014-1041`), while `updatePolicy` takes the actor and writes `policy-updated` (`:1054`). Campaign insert and the keep path write nothing (`:467-490`, `:519-556`).
- Fix: write events for catalog changes, campaign opened and closed, and each keep, with actor and before/after. Size S to M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-21: The audit trail has no export and filters by event kind only
- Severity: minor
- Kind: missing
- Where: `/access/audit`, access-admin, 1440
- Evidence: OBSERVED. The page offers Search, Filters and Refresh; the filter panel holds one "Event" select (`ac2-audit-filters.png`). `GET /api/access/audit` with `kind=`, `actor=`, `from=` or `format=csv` returns all 47 rows as JSON. Scoping works: Omar read 30 rows, Rhea 16. A row click opens its request.
- Why: the route reads only `requestId` and `q` (`middleware/src/routes/access.ts:353-354`); `portal/src/pages/access/AuditPage.tsx` has no export.
- Fix: add person, actor and date filters and a CSV export of the filtered set. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-22: A blocking policy refuses the request at submit, so the override cannot be reached
- Severity: major
- Kind: dead-end
- Where: `POST /api/access/requests`, `/access/requests/:id`, access-admin
- Evidence: OBSERVED.
  - Priya filing "Operator in Pipelines" for Ines (an author) → 409 "Separation of duties blocks Operator in Pipelines for Ines Moreau". No request exists, so there is nothing to override.
  - After I set "Score and approve exceptions" to block, the preview and the submit for Asha were both refused the same way.
  - The only override I could exercise was the seeded request for Eli, filed while its policy was "warn". Priya approved the last step (status `approved`, nothing granted), then recorded the override, and Eli held both roles (`ac2-sod-record.png`, `ac2-sod-overridden.png`).
  - The "Approve this step?" dialog on that blocked request does not say approval will grant nothing.
  - The same person approved the final step and recorded the override.
  - What held: an approver's override → 403; a reason under 20 characters → 400.
- Why: `assessSubmission` returns the 409 before anything is written (`middleware/src/routes/access.ts:639-641`); the override needs an existing open or approved request with a live block (`:846-862`).
- Fix: file a blocked request in a "blocked by policy" state that goes to an access admin other than the approver, or say plainly that no exception exists. Size M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c45b4dd0`. A blocked request is filed as blocked and can be overridden; memberships are refused to people who cannot enter; anyone signed in can ask for a workspace's entry role from its refusal page.

#### PA-23: A membership granted to someone with no Work role is active but unusable
- Severity: major
- Kind: dead-end
- Where: `/access/requests/:id`, then `/workspaces`; requester
- Evidence: OBSERVED. The seeded request "Member of Auth Migration" for Rhea, approved by Vera, went active for 30 days. Rhea's `/api/session/me` still listed only Access, and `POST /api/session/tenant {orgiq}` → 403 `no grants in tenant 'orgiq'`. For Theo, who is a Work member, the same item worked: he appeared in the initiative's contributors and was removed on revoke. Budget visibility for a person with no Work role was not tested.
- Why: provisioning writes only a contribution row (`middleware/src/lib/access-provision.ts:15-17`); nothing checks that the beneficiary can enter the item's workspace, and the catalog has no Work entry role (PA-9).
- Fix: warn or refuse at preview when the beneficiary holds no role in the item's workspace, or bundle the entry role. Size S to M. Repo: middleware, portal
- Ledger: new
- Fixed: 2 Dec 2026, `6c45b4dd0`. A blocked request is filed as blocked and can be overridden; memberships are refused to people who cannot enter; anyone signed in can ask for a workspace's entry role from its refusal page.

#### PA-24: Review campaigns are thin, and removing a last role locks the person out unannounced
- Severity: minor
- Kind: missing, rule
- Where: `/access/reviews`, `/access/reviews/:id`, access-admin, 1440
- Evidence: OBSERVED and READ.
  - "New campaign" opens a modal sheet with a workspace select and a title (`ac2-new-campaign.png`); the rule allows dialogs only for small destructive confirmations.
  - A new campaign has `closesAt: null`; the form has no deadline and no reviewer.
  - Items are every person-and-role in one workspace. Initiative memberships and sprint envelopes are never reviewed (READ).
  - A campaign closes by itself on the last decision; it cannot be closed early, and a decision cannot be changed afterwards (409 "rev-0002 is closed").
  - Removals do take effect. Revoking Kofi's only role made his sign-in answer 403 "u-kofi holds no tenant grants". The dialog did not say it was his last role, and it promises sign-out "at its next request" (PA-1). He has no way to ask for it back (PA-8).
  - What held: revoke needs a comment (400 without); an approver cannot open a campaign (403); the revocation gets its own record.
- Why: `POST /reviews` accepts only `tenant` and `title` and builds items from role grants (`middleware/src/routes/access.ts:467-490`); close is automatic (`:550`).
- Fix: move the form into the page; add a deadline, a close action and non-role grants; warn on a last role. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-25: A request for information has no answer state
- Severity: minor
- Kind: missing
- Where: `/access/requests/:id`, `/access/approvals`; approver and requester, 1440
- Evidence: OBSERVED. Omar asked a question through the inline comment and "Request information". Rhea saw it in the chain table (`ac2-info-rhea.png`); her only action was Withdraw. She answered in the discussion pane and Omar saw it there. The request stayed `pending` and the step `info-requested`; Omar's inbox row was unchanged. `POST …/respond` → 404.
- Why: `info` is a step decision with no return transition (`middleware/src/routes/access.ts:785-831`); the answer lives only in the thread.
- Fix: an "answered" transition that returns the step to current and marks the inbox row, and show "waiting on you" to the requester. Size S to M. Repo: middleware, portal
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-26: Cancelling a run records it as failed
- Severity: minor
- Kind: content
- Where: `/pipelines/runs/:id`, operator, 1440
- Evidence: OBSERVED. I cancelled the running "Score dimensions · Checkout Experience" through "Cancel run" and its confirmation. No toast followed. The run then read "failed", "error: stopped by operator", with step "Executed — failed — stopped by operator" (`pl2-cancel-after.png`); the API status is `failed`. Cancelling a completed agent run by API → 409 "A invocation_traces run is stopped where it runs, not from the ledger." The cancelled run was an Assessment command (PA-3).
- Why: the route is `middleware/src/routes/pipelines.ts:357`; I did not read the status mapping behind it.
- Fix: a `cancelled` status naming who and when, a confirmation message, and a plain-worded refusal. Size S to M. Repo: middleware, portal
- Ledger: new

#### PA-27: Pipelines approvals accept a rejection with no reason and keep no list of decisions
- Severity: minor
- Kind: missing
- Where: `/pipelines/approvals/:id`, `/pipelines/configuration`; operator and pipeline-admin, 1440
- Evidence: OBSERVED.
  - The pane works in the page with no dialog (`pl2-approval-pane-question.png`). Approve with a note on the agent question → "Approved — Recorded through the question put to a person."
  - Reject on the change gate with an empty note → "Rejected — Recorded through the change review." Access requires a comment to reject.
  - After both, the page reads "0 waiting — Nothing is waiting on a person". There is no decided list, filter or undo.
  - Saving Configuration works and persists, with the toast "Saved — new approvals fall to Pipeline admin." The two steps already waiting changed hands at once: the operator then got 403 "This step is approved by pipeline-admin; operator cannot decide it."
- Why: the note is optional for both buttons (`portal/src/pages/pipelines/ApprovalsPage.tsx:168-171`); I did not read why decided steps are not listed.
- Fix: require a note to reject, add a "Decided" view, and correct the toast or leave waiting steps with their approver. Size S to M. Repo: portal, middleware
- Ledger: new

#### PA-28: The run-report deck and its list print raw ids
- Severity: minor
- Kind: content
- Where: `/pipelines/decks`, `/pipelines/decks/:id`, operator, 1440
- Evidence: OBSERVED. "Run report deck" on a run opened New run report with the run chosen; "Build deck" produced an editable deck in about 6 s with no console errors. The title slide reads "agent:orgiq-supervisor · completed · 2026-11-30" and lists "Run: agent-run:79eed77e-…" and "Definition: agent:orgiq-supervisor" (`pl2-deck-built.png`). The list's RUN column shows the full `agent-run:` id, and the breadcrumb is printed twice (`pl2-decks-list.png`).
- Why: not read; the build starts at `middleware/src/routes/pipeline-decks.ts:53`.
- Fix: use the run's title and a formatted date; remove the second breadcrumb. Size S. Repo: middleware, portal
- Ledger: new
- Fixed: 2 December, `3b46d6ea5`. A bot's name and target are edited in place and its table fits; an Access review's keep and revoke open under the row and a keep takes a comment; the Pipelines work graph opens a run and decks name their runs; Did not take place is on My interviews.

#### PA-29: The work graph cannot open a run
- Severity: minor
- Kind: missing
- Where: `/pipelines/activity`, operator, 1440
- Evidence: OBSERVED, lightly. Clicking a run card showed a small facts card and added exactly that text to the page; the card node holds no link or button; a double-click did not navigate (`ac2-graph-card.png`). I viewed the card only as a thumbnail and did not get the activity picker to list options.
- Why: not read.
- Fix: link the card to its run page. Size S. Repo: portal
- Ledger: new
- Fixed: 2 December, `3b46d6ea5`. A bot's name and target are edited in place and its table fits; an Access review's keep and revoke open under the row and a keep takes a comment; the Pipelines work graph opens a run and decks name their runs; Did not take place is on My interviews.

#### PA-30: Expiry cannot be shown on the running mock, and short grants are warned at once
- Severity: minor
- Kind: mock-only
- Where: `middleware/src/lib/access-expiry.ts`, `/api/__mock/*`
- Evidence: OBSERVED in-process and READ. The shortest duration is 8 hours and the mock plane has a clock control only for Candidates, so no grant can lapse in a demo. I ran the same sweeper code in a separate process with the mock clock moved:
  - 25 h before the end: nothing. 23 h before: one warning. A second sweep: no repeat.
  - 1 s before the end: still active. 1 s after: status `expired`, grant removed, session epoch bumped.
  - The event reads "expired · system · active → expired · Reached its 30d end".
  - Because the warning window is a fixed 24 hours, an 8-hour or 24-hour grant is warned at the first sweep after it is granted, and it cannot be renewed (PA-7).
- Why: `dueRows` warns whenever the end is within 24 h (`middleware/src/lib/access-expiry.ts:63`); the reason string uses the raw duration (`:75`); `middleware/src/routes/mock-control.ts:564` is the only clock route.
- Fix: an Access clock or "run the sweep now" control on the mock plane; scale the warning to the grant's length; word the reason. Size S to M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `d049660cd`. Catalog saves, campaign openings and closings and review keeps write trail rows, loosening a sensitive item waits for a second admin, and the trail filters and exports; a grant renews by request inside its warning window and a revoked record never says it expires; an information request can be answered, a campaign has a deadline and an early close, and removing a last role warns.

#### PA-31: The only access admin's own requests fall to "Platform Operator"
- Severity: polish
- Kind: mock-only
- Where: `/access/requests/:id`, access-admin
- Evidence: OBSERVED. Requests Priya filed for Theo and for Kofi each had one step whose only eligible decider was the Platform Operator account, which is outside the demo cast.
- Why: a requester cannot decide their own request, and the mock has one access admin (`middleware/src/providers/identity.ts:153`).
- Fix: seed a second access admin. Size S. Repo: middleware
- Ledger: new

#### PA-32: Small things from the first pass's unviewed screenshots and this walk
- Severity: polish
- Kind: consistency
- Where: several pages, 1440 and 390
- Evidence: OBSERVED.
  - Agents says "9 agents · 85 recorded runs", but eight of nine rows read "0 / never".
  - The Policies table clips its Change column at 1440.
  - Access Configuration puts its only editable table under four read-only sections, with Save at the top.
  - Pipelines "Logging" lists only the viewer's own voice sessions.
  - New run report says "Write a narrative with Nova"; I did not check whether that means the model or the assistant's old name.
  - Phone cards use unlabelled "+" and dry-run icons; the phone Approvals card shows no approve or reject.
  - Deciding a withdrawn request answers "Step 2 … was already decided".
  - "Request information" and "Record override" also open confirmation dialogs (PA-14).
- Why: not investigated.
- Fix: per item. Size S. Repo: portal, middleware
- Ledger: new

### Already known
- PA-1, PA-2: confirmed above.
- PA-3: the run I cancelled and the gates I decided as a Pipelines operator belonged to Assessment and Work.
- PA-12: the question's pane has only Approve and Reject, and shows "No run is linked" and "Definition: None known".
- PA-13: a revoked record still shows its expiry time.
- PA-14: three more confirmation dialogs for non-destructive acts.
- P-1, A-8, H-1: the only ledger rows that mention Access; none covers a finding here.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Grant and revoke: SME in Work, Assessor, Social moderator | requester, approver, access-admin | walked (API, new sign-ins) | Enter and read → 200 after the grant, 403 after revoke |
| Budget visibility | requester with SME | walked (API) | Money fields appear and are withheld again after revoke |
| Initiative membership | Work member via on-behalf; requester with no Work role | walked (API) | Works for a member; PA-23 otherwise |
| Expiry | n/a | in-process only | PA-30 |
| Review campaign: open, keep, revoke, auto-close | access-admin | walked (API, record page) | PA-24 |
| Self-approval, on-behalf rules | requester, approver, access-admin | walked (API) | All refused correctly with clear messages |
| Separation of duties: block, approve, override | access-admin, approver | walked (API, UI) | PA-22 |
| Policy edit, Configuration save | access-admin, approver | walked (API) | Both apply to the next preview and submit; approver → 403 |
| Delegation: create, refuse, 30-day cap, end | approver | API, partly | The delegate appeared as eligible; the delegate's decision was not exercised |
| Request information, withdraw | approver, requester | walked (UI, API) | PA-25; withdraw works |
| Quick request from Work | Work member | API | Filed and approved; another workspace's item refused clearly |
| Audit trail | access-admin, approver, requester | walked (API, page) | PA-20, PA-21 |
| Pipelines approval pane, cancel, Configuration | operator, pipeline-admin | walked (UI) | PA-26, PA-27 |
| Author's approver edit | author, operator | walked (UI) | Saves and persists; operator → 403 |
| Run-report deck | operator | walked (UI) | Builds; PA-28 |
| Work graph | operator | walked lightly | PA-29 |
| First pass's unviewed screenshots (Access breadth, Pipelines admin, phone) | n/a | viewed as four contact sheets | PA-32; nothing broken at 390 |

### Not covered
- A delegate deciding a step: my script signed the delegate into the wrong workspace. The seeded record shows "decided on behalf of Omar Haddad".
- Budget visibility for a person with no Work role; a warn-level conflict carried through to a grant; sprint-envelope requests.
- The quick request's UI inside Work, and the bell's content for each act.
- Expiry on the running server (PA-30).
- Campaigns over Work, Assessment or Social carried to a close.
- Pipelines: job-review gates (none seeded), the work graph beyond one card, huddles, Communication for a Social holder, search and the command palette.
- Phone width for the flows added in this pass.
