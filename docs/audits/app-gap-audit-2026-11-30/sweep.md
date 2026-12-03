# The route sweep

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

One mechanical pass over every route for every role at two widths, then a visual pass over every distinct render.

This area was walked in 2 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Sweep

### Summary
Every static route renders for at least one role, and every role gate behaved as declared in `App.tsx`. All 100 other-tenant probes got the "other workspace" page, and all 20 made-up URLs got the not-found page. The footer is 44px and one row on every page at both widths, no product page overflows horizontally, and no nav chrome links into another tenant. Visible text is clean: no "undefined", "NaN", "[object Object]", lorem, TODO, "coming soon" or ISO timestamps on 712 rendered pages. The real gaps are a route gate that disagrees with its API, wide use of modals against the owner's rule, record pages that are not reachable by link, and one shared browser title for six products. Several detectors in the sweep script proved unreliable and are named under Coverage.

### Top gaps
1. SW-2 `/admin/changes` gate admits roles the API refuses
2. SW-10 Modals, dialogs and drawers in 65 files
3. SW-12 25 record routes reachable only by click handler
4. SW-1 One browser title, "Work Portal", for all six tenants
5. SW-16 `/` resolves to the workspace chooser for multi-workspace people
6. SW-15 Pipelines Runs table clipped at 1440
7. SW-9 Raw ids on 7 routes
8. SW-4 hr-admin pages request guardrail metrics and get 403
9. SW-3 Assessment canvas call answers 503 on the mock
10. SW-20 Empty states with no visible next step

### Findings

#### SW-1: Every page of every tenant has the browser title "Work Portal"
- Severity: minor
- Kind: rule
- Where: all routes, all roles, both viewports
- Evidence: OBSERVED. `document.title` was "Work Portal" on 712 of 712 rendered desktop visits: Work 412, Pipelines 88, Assessment 87, Social 51, Access 45, Candidates 29.
- Why: `portal/index.html:9` hard-codes the title. Only two files in `portal/src` assign `document.title` (`components/chat/answerSources.ts`, `pages/iq/DocumentRecordPage.tsx`).
- Fix: set the title in the shell from the tenant's display name and the page heading. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### SW-2: `/admin/changes` opens for program-owner and org-leader, then its data call is refused
- Severity: major
- Kind: broken
- Where: `/admin/changes` as program-owner and org-leader; `/admin/changes/:id` as program-owner; 1440×900
- Evidence: OBSERVED in two separate sessions, not re-run afterwards. `GET /api/sdlc/changes` answered 403 `{"error":"Forbidden","action":"ManageDevbox","role":"program-owner","tenant":"orgiq"}`. `GET /api/sdlc/changes/9f2c17a0-…` answered 403 and the page read "You cannot review this change. Reading change requests requires compute…". Screenshot `orgiq__program-owner__desktop__admin_changes.jpg`.
- Why: the gates at `portal/src/App.tsx:876-884` admit hr-admin, program-owner, org-leader and sme to the list, and hr-admin and program-owner to the record. The API requires the `ManageDevbox` action, which program-owner and org-leader do not hold.
- Fix: make the gate match the action, or grant read; show the no-access page instead of a page with a failed request. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `e23bf6199`. The run page links to the real change page and loads its timeline; a dispatcher can read their own run's change; failed demo runs offer Retry.

#### SW-3: Assessment pages call a collaboration endpoint that answers 503 on the mock
- Severity: minor
- Kind: mock-only
- Where: four Assessment routes including `/assessment/enterprise`, all three roles (24 visits)
- Evidence: OBSERVED. `POST /api/assessment/knowledge/canvas` answered 503 `{"error":"Document collaboration is unavailable. Your existing document is preserved."}` with a console error each time.
- Why: the canvas needs the document gateway from the "social" Docker profile, which the plain mock does not run.
- Fix: skip the call when collaboration is off, or answer 200 with a read-only flag. Size S. Repo: middleware
- Ledger: new

#### SW-4: hr-admin's pages request guardrail metrics the role is refused
- Severity: minor
- Kind: broken
- Where: `/admin` and three more routes as hr-admin
- Evidence: OBSERVED. `GET /api/capabilities/guardrail/metrics?hours=6` answered 403 `{"error":"Forbidden","action":"EditGuardrail","role":"hr-admin","tenant":"orgiq"}` on 4 routes.
- Why: `middleware/src/routes/capabilities.ts:45-50` puts the guardrail routes behind `EditGuardrail`; the pages fetch the metrics whatever the role.
- Fix: skip the fetch for roles without the action. Size S. Repo: portal
- Ledger: new

#### SW-5: A member's initiative page requests run reports and gets 403
- Severity: minor
- Kind: broken
- Where: `/iq/projects/p-observability` as member
- Evidence: OBSERVED. `GET /api/run-reports?initiative=p-observability&outcome=failed&limit=200` answered 403 `{"error":"Forbidden","action":"ManageBots","role":"member","tenant":"orgiq"}`.
- Why: not traced in the portal; the page asks for failed-run reports without checking the role.
- Fix: gate the request on the action. Size S. Repo: portal
- Ledger: new

#### SW-6: A runbook proposal requests a report for a run that has none
- Severity: polish
- Kind: broken
- Where: `/iq/runbooks/proposals/prop-presence-busy`, all five Work roles
- Evidence: OBSERVED. `GET /api/runs/job-presence-dnd/report` answered 404 `{"error":"this run has not reported…","code":"NO_REPORT"}` with a console error.
- Why: "no report yet" is modelled as a 404.
- Fix: answer 200 with an empty report, or seed one. Size S. Repo: middleware
- Ledger: new

#### SW-7: Identity policies fails on the mock with 503
- Severity: minor
- Kind: mock-only
- Where: `/admin/identity/policies` and one more route as hr-admin
- Evidence: OBSERVED. `GET /api/identity/policies` answered 503 `{"error":"POLICY_STORE_ID not configured"}`.
- Why: `middleware/package.json:10` (the `dev:mock` script) blanks `POLICY_STORE_ID`, and there is no mock policy store.
- Fix: a mock policy list, or an empty state that says it is not configured locally. Size M. Repo: middleware
- Ledger: new

#### SW-8: React warnings on two pages
- Severity: polish
- Kind: a11y
- Where: `/iq/runbooks/rb-sso-new-origin` (all five roles); the harness compare page (org-leader, hr-admin)
- Evidence: OBSERVED. Console: "In HTML, <div> cannot be a descendant of <p>" naming `RunbooksListFrame`; and "Each child in a list should have a unique key prop… passed a child from ResultsTable".
- Why: a block element passed as the frame's description; a missing key in the results table. Not traced to a line.
- Fix: two small edits. Size S. Repo: portal
- Ledger: new

#### SW-9: Raw ids visible on 7 routes
- Severity: minor
- Kind: content
- Where: `/iq/communication/calls` and `/iq/calls` (`p-auth-migration`); `/iq/runbooks/:id` (`rb-tenant-cutover`, and the date `2026-11-30`); `/iq/runbooks/proposals/:pid` (12-character hashes such as `2207e7cbcd7c`); `/assessment/submissions/:submissionId` (an id starting `sub-2026`); `/social/contacts/:userId` (`u-lena`); `/admin/identity/users/:userId` (`u-nora`); the dev reference sheet (`p-051`)
- Evidence: OBSERVED. Visible-text scan, 19 visits.
- Why: ids rendered where a title or name exists. Not traced per page.
- Fix: show the name; keep the id in a tooltip where an admin needs it. Size S each. Repo: portal
- Ledger: new

#### SW-10: 65 files use a modal, dialog or drawer that is not a confirmation
- Severity: major
- Kind: rule
- Where: `portal/src/pages` and `portal/src/components`
- Evidence: READ. 129 grep hits; 40 are `<ConfirmDialog` (allowed). The rest include 38 `<Modal`, 10 `<Drawer`, and named ones such as `RoomCreateDialog`, `RoundCloseDialog`, `NewSprintModal`, `NewTeamModal`, `ProvisionModal`, `PromoteModal`, `ShareDocumentDialog`, `PickerDialog`, `PairMachineDialog`, `StageMoveDialog`. By area: Assessment 17 files, Observability 7, Candidates 4, shell 4, Social 3, initiatives 3, admin 3. Heaviest files: `pages/social/SocialRoomsSection.tsx` (4), `pages/social/SocialChatWorkspace.tsx`, `pages/ProjectDetailPage.tsx`, `pages/observability/harness/HarnessHomePage.tsx`, `pages/assessment/dashboard/TeamScorecard.tsx` (3 each). OBSERVED alongside: no dialog is open on arrival on any product page, so all of these sit behind a click.
- Why: create, pick and share flows were built as overlays.
- Fix: move each into the page layout (side pane or inline). Size L overall, S to M each. Repo: portal
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### SW-11: Inline styles: none in pages, 11 in 7 component files
- Severity: polish
- Kind: rule
- Where: `components/scores/CompareDeltaTable.tsx`, `components/ingest/Thumbnail.tsx`, `components/canary/setup/VersionPickerStep.tsx`, `components/canary/edges/WeightedEdge.tsx` (2 each); `components/scores/PersonDetailCard.tsx`, `components/scores/Leaderboard.tsx`, `components/canary/nodes/ScorePanelNode.tsx` (1 each)
- Evidence: READ. Grep for `style={{` over 571 non-test `.tsx` files; `portal/src/pages` has zero.
- Why: probably computed widths and positions; not read line by line.
- Fix: CSS variables set through a class. Size S. Repo: portal
- Ledger: new

#### SW-12: 25 record pages have no link pointing at them
- Severity: minor
- Kind: a11y
- Where: interview rounds (room, prepare, scorecard, record, debrief), openings and their edit page, decks in Work, Assessment, Social and Pipelines, Social channels and DMs, Communication DMs and Pipelines channels, documents, agent detail, meetings, a library asset, ingest crawl and history records, a Pipelines approval, an Assessment feedback task
- Evidence: OBSERVED. Across 1,394 page loads no `<a href>` matched any of these routes for any role, and a first-row click on the parent list did not change the URL. The same sweep found anchors for 31 other record routes. READ: the source does build most of these URLs (2 to 11 files mention each), so they are reached through click handlers.
- Why: rows and cards that navigate on click without being links. For some, the mock may simply have no rows for the roles used; I could not tell the two apart.
- Fix: make the row title a link. Size M. Repo: portal
- Ledger: new

#### SW-13: Two h1 headings on Communication calls and recordings
- Severity: polish
- Kind: a11y
- Where: `/iq/communication/calls`, `/iq/communication/recordings`, `/assessment/communication/calls`, `/assessment/communication/recordings`, `/assessment/workspace`, `/iq/runbooks/:id`
- Evidence: OBSERVED. More than one visible h1 on each; Pipelines' Communication pages have one.
- Why: not traced.
- Fix: demote the inner heading. Size S. Repo: portal
- Ledger: new

#### SW-14: Access home breadcrumb reads "Request › Requests"; most trails are probably an unlabelled nav
- Severity: polish
- Kind: consistency
- Where: `/access/requests`; breadcrumb markup across tenants
- Evidence: OBSERVED. The library's DOM audit failed this one page: rule `navigation.breadcrumb`, "expected distinct navigation levels, got ["Request","Requests"]". Separately, `nav[aria-label="Breadcrumb"]` matched on only 9% (Work) to 25% (Pipelines) of rendered pages, yet `pipelines__operator__desktop__pipelines_runs.jpg` shows a trail where it did not match. I did not read the attribute directly.
- Why: `portal/src/components/shell/breadcrumbResolve.ts:56` names the section of `requests` and `catalog` "Request".
- Fix: rename or drop the section crumb on its first page; label the shell's breadcrumb nav. Size S. Repo: portal
- Ledger: new

#### SW-15: Pipelines Runs table clips its last columns at 1440
- Severity: minor
- Kind: content
- Where: `/pipelines/runs` (the tenant's home), operator, 1440×900
- Evidence: OBSERVED once, in `pipelines__operator__desktop__pipelines_runs.jpg`. The Cost column is cut mid-value at the right edge and Started is not visible; the 390px layout shows both fields.
- Why: not investigated.
- Fix: cap the title column so all eight columns fit. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### SW-16: `/` sends people with two workspaces to the chooser
- Severity: minor
- Kind: consistency
- Where: `/` for all Assessment roles and for Work's member, sme, program-owner and org-leader
- Evidence: OBSERVED. `/` landed on `/workspaces` for 7 of 20 personas and on the tenant home for 13. READ: the refusal page's "Back to home" calls `navigate('/')` (`portal/src/pages/NoAccessPage.tsx:56`), and the comment at `portal/src/App.tsx:268-270` says a refused person should stay in their workspace. I did not click the button.
- Why: `HomeRedirect` only keeps the tenant when the path is not `/` (`portal/src/App.tsx:271`).
- Fix: point "Back to home" at the role's home. Size S. Repo: portal
- Ledger: new

#### SW-17: 10px text on 146 routes; off-scale sizes on runbooks, search and chat
- Severity: polish
- Kind: consistency
- Where: main content, 239 routes, 1440×900
- Evidence: OBSERVED. Every tenant has a median of 4 distinct sizes per route. 10px appears on 146 routes. 13px appears on 22 routes (Communication in Work and Pipelines). `/iq/runbooks/:id` has 11 sizes including 12.6, 14.4, 15, 22 and 28px. Search (`/iq/invoke`, `/iq/help`, `/search`) has 6.
- Why: rendered runbook prose scales in em; not traced further.
- Fix: map prose styles to the type tokens. Size M. Repo: portal
- Ledger: new

#### SW-18: Three fields with no label
- Severity: polish
- Kind: a11y
- Where: the editor on `/iq/runbooks/:id`; the textarea on `/iq/code-interpreter` and `/admin/capabilities/code-interpreter`; a placeholder-only input on `/admin/observability/approvals`
- Evidence: OBSERVED. No `aria-label`, `aria-labelledby`, `<label>` or title. Across all 712 rendered pages there were zero unnamed buttons or links and zero images without alt text.
- Why: not traced.
- Fix: add labels. Size S. Repo: portal
- Ledger: new

#### SW-19: Observability calibration and traffic start their table below the fold
- Severity: polish
- Kind: rule
- Where: `/admin/observability/calibration` (first row at y=1005) and `/admin/observability/traffic` (y=976), hr-admin, 900px viewport
- Evidence: OBSERVED. Elsewhere the first row starts at a median of 217 to 268px in all six tenants, so table-first holds on list pages.
- Why: charts and cards stacked above the table.
- Fix: table first, charts after. Size M. Repo: portal
- Ledger: new

#### SW-20: Empty states that may have no next step
- Severity: minor
- Kind: dead-end
- Where: `/pipelines/communication/calls` ("No calls yet", one button in the content, all three roles); `/iq/computers` and `/admin/devbox` ("No computers yet", member and program-owner); `/iq/agents` ("no traffic yet")
- Evidence: OBSERVED by text and button count only; nothing was clicked. These need a walk before they are trusted.
- Why: the manifest gives Pipelines `huddleChat: false`, so a calls page there may have nothing that can start a call.
- Fix: name the action that exists, or drop the page for that tenant. Size S. Repo: portal
- Ledger: new

#### SW-21: Two stale tracked files in `portal/`
- Severity: polish
- Kind: tests
- Where: `portal/sweep-routes.mjs:6`; `portal/alk.mjs`
- Evidence: READ. `sweep-routes.mjs` hard-codes `http://localhost:5183` and a 20-route list from an older nav. `alk.mjs` is a tracked empty file.
- Why: left over from earlier one-off checks.
- Fix: delete both. Size S. Repo: portal
- Ledger: new

### Already known
- No finding matched a ledger row in a keyword search (modal, inline style, raw id, breadcrumb, accessibility, footer, mobile).
- U-3: its layout findings sit on the scorecard and prepare pages, which the sweep could not reach.

### Coverage

Routes in `portal/src/App.tsx`: 278 `<Route>` tags; 272 active (the rest are disabled-tenant fallbacks); 201 pages, 53 redirects, 17 layouts, 1 catch-all; 59 with parameters, of which 31 got a real id.

Visits: 1,109 at 1440×900 and 285 at 390×844. Each desktop session also made 5 other-tenant probes and 1 missing-route probe, counted in the table.

| Tenant / role | Desktop visits | Routes | Rendered | No access | Chooser | Mobile visits |
|---|---|---|---|---|---|---|
| Work / member | 139 | 133 | 51 | 80 | 2 | 17 |
| Work / sme | 139 | 133 | 57 | 74 | 2 | 17 |
| Work / program-owner | 139 | 133 | 59 | 72 | 2 | 18 |
| Work / org-leader | 139 | 133 | 114 | 17 | 2 | 17 |
| Work / hr-admin | 139 | 133 | 131 | 1 | 1 | 17 |
| Assessment / each of 3 roles | 36 | 30 | 29 | 0 | 1 | 48 in total |
| Social / each of 3 roles | 23 | 17 | 17 | 0 | 0 | 36 in total |
| Pipelines / author, operator | 36 | 30 | 29 | 1 | 0 | 49 in total with admin |
| Pipelines / pipeline-admin | 36 | 30 | 30 | 0 | 0 | |
| Access / requester | 22 | 16 | 14 | 2 | 0 | 32 in total |
| Access / approver | 22 | 16 | 15 | 1 | 0 | |
| Access / access-admin | 22 | 16 | 16 | 0 | 0 | |
| Candidates / recruiter | 21 | 15 | 13 | 2 | 0 | 20 in total |
| Candidates / interviewer | 21 | 15 | 7 | 8 | 0 | |
| Candidates / hiring-manager | 21 | 15 | 9 | 6 | 0 | |

Outcome totals, desktop: rendered 712, no access 265, other workspace 100 (all probes), not found 20 (all probes), chooser 12, error boundary 0, blank 0, timeout 0. Mobile: rendered 285 of 285.

| Check | Depth | Result |
|---|---|---|
| Role gates vs outcome | every gated visit | all matched; one mismatch was a timing artefact, re-checked from a fresh session |
| Footer bar | every rendered page, both widths | 44px, one row, never wraps; absent only on the chooser |
| Horizontal overflow | every rendered page, both widths | none on product pages |
| Other-tenant links in nav | every rendered page | none |
| Library DOM audit | 12 main pages, light, 1440, default state | 11 pass, 1 fail (SW-14) |
| Contact sheets | 50 built | 1 viewed (Work hr-admin, sheet 1 of 3), plus 2 full screenshots |

Routes that did not render for any role:

| Route | What happened |
|---|---|
| `/` as any Assessment role | lands on the chooser (SW-16) |
| `/select` | legacy redirect to the chooser, as intended |
| 28 parameter routes | never visited: no id found (next table) |

Parameter routes with no id found (28):

| Tenant | Routes |
|---|---|
| Work (11) | `/drop/:token`, `/iq/agents/:agentId`, `/iq/documents/:documentId`, `/iq/communication/dms/:lobby`, `/iq/meetings/:callId`, `/iq/voice-log/:sessionId`, `/iq/decks/:deckId`, `/iq/library/:assetId`, `/admin/knowledge-bases/:id`, `/admin/ingest/crawl/:targetId`, `/admin/ingest/history/:crawlId` |
| Assessment (2) | `/assessment/decks/:deckId`, `/assessment/feedback/:taskId` |
| Social (3) | `/social/channels/:slug`, `/social/dms/:lobby`, `/social/decks/:deckId` |
| Pipelines (4) | `/pipelines/communication/channels/:slug`, `/pipelines/communication/dms/:lobby`, `/pipelines/decks/:deckId`, `/pipelines/approvals/:approvalId` |
| Candidates (8) | `/interviews/openings/:id`, `/interviews/openings/:id/edit`, `/interviews/rounds/:id`, and its `/debrief`, `/room`, `/prepare`, `/scorecard`, `/record` |

Page routes no anchor leads to (27): the 28 above minus three redirects (`/iq/voice-log/:sessionId`, `/admin/knowledge-bases/:id`, `/interviews/rounds/:id`), plus `/workspaces` (opened from the switcher button) and `/assessment/communication/channels` (the Communication index shows the same page). Every other static page has an inbound link.

Unreliable columns in the data, for whoever re-runs it:
- Redirect routes are sometimes captured mid-redirect, so their h1 and button counts are noise.
- The breadcrumb column only sees the labelled nav (see SW-14).
- The mobile "clipped" count flags hidden headers of tables that stack correctly at 390px.
- Five mobile visits show about 1,025,000 ms because the machine suspended mid-pass.

### Not covered
- The 28 parameter routes above: no link to them, and the row-click probe found nothing.
- The `admin` role: not swept, to stay in budget.
- All interaction: no forms, saves, deletes, menus or tabs. The sweep only loads pages.
- Dark theme, and the footer rule between 640px and 1440px.
- axe-core: not in any `node_modules`.
- DOM audit beyond 12 pages, and its `--deep` mode.
- Calls, media and document collaboration: they need the "social" Docker profile.
- A second fresh-session check of SW-2, SW-4 and SW-5: each was seen in the sweep only.

## Sweep, second pass (eyes)

### Summary
At 1440 the six tenants hold up well. Each reads as its own product (name, accent colour, rail vocabulary), tables come first on list pages, and the footer is one 44px row at every width from 640 to 1440. The big gap is phone width: every page built on a list rail keeps the rail and squeezes the content to a sliver, and that includes Work's home. The second is Pipelines' Communication section, seven routes that tell every role to ask for access nobody has. The rest is content and consistency: one admin persona with nine empty pages, placeholder landings, environment-variable messages on screen, and record pages built several ways. Dark theme is sound apart from Assessment's tint.

### Top gaps
1. SW-22 List-rail pages are squeezed to one word per line at 390px
2. SW-23 Pipelines' Communication section is dead for every role
3. SW-24 Work's hr-admin persona has no Social grant and no person link
4. SW-26 Assessment's Communication lists Work's channels
5. SW-25 Workspace chooser is branded "WORK" for every tenant
6. SW-27 Placeholder landings on Social's home and seven more pages
7. SW-29 Empty main pages in the demo world
8. SW-28 Environment-variable messages on product pages
9. SW-30 Record pages laid out several ways
10. SW-33 Sprints table clips its last column at 1440

### Findings

#### SW-22: Pages with a list rail squeeze their content to a sliver at 390px
- Severity: major
- Kind: broken
- Where: 390×844, all roles that reach the page.
  - Work: `/iq/projects` (the home), `/iq/projects?lens=sprints`, `/iq/runbooks`, `/iq/runbooks/proposals`, `/iq/runbooks/obstacles`, `/iq/search`, `/iq/designs`.
  - Assessment: the four document pages (enterprise, prompts, rules, workspace), the run record, the submission record, `/assessment/teams/:id`.
  - Social: `/social/contacts/:userId`.
  - Pipelines: the definition record.
  - Access: the policy record.
  - Candidates: the candidate record for recruiter and hiring-manager.
- Evidence: OBSERVED. The rail keeps 55 to 85% of the width; the content column is about 170px with one word per line, and on the Access policy record words break mid-word. `/iq/designs` shows only the filter rail and a 40px strip. Sheets `s2__orgiq__mobile__1.jpg`, `s2__assessment__mobile__1.jpg`, `s2__access__mobile__1.jpg`, `s2__interviews__mobile__1.jpg`; crop F in `s2__zoom__1.jpg`. The first pass found no horizontal overflow because the content shrinks instead of overflowing.
- Why: not traced to a file. Pages whose section rail becomes top tabs (Automate, Scores, Agent library) are fine, so the list-rail frame has no narrow-width behaviour.
- Fix: below about 640px, show the list rail alone and open the record over it, or turn it into tabs. Size M. Repo: ui-components, then portal
- Ledger: new

#### SW-23: Pipelines' Communication section is a dead end for every role
- Severity: major
- Kind: dead-end
- Where: `/pipelines/communication` and its `/channels`, `/dms`, `/teams`, `/rooms`, `/recordings`, `/calls`; author, operator, pipeline-admin
- Evidence: OBSERVED. Six pages read "Ask an admin for Social access. Your account holds no Social grant…" with one button, "Open Calls". Calls reads "No calls yet. A huddle on a run page appears here once you have joined it". The text is identical for all three roles, the admin included. Sheets `s2__pipelines__desktop__1.jpg`, `s2__pipelines__desktop__2.jpg`.
- Why: `tenants/manifest.json:65` sets `huddleChat: false` for Pipelines, so no huddle can start, yet the rail still carries Communication. Access and Candidates have the same flag and no such entry. The message is at `portal/src/pages/communication/CommunicationPlane.tsx:330`.
- Fix: drop the entry and routes where chat is off, or seed a grant and a channel. Size S. Repo: portal
- Ledger: new (extends SW-20)
- Fixed: 1 December, `58ca4e82d`. The Operate pages count the fleet from one answer, mark fixture numbers as demo data instead of live, say what Sessions and Memory each count, give Compare a real radar, and no longer share names; Pipelines drops its dead-end Communication section, its tables fit at 1440 and 1280, and schedules and models read by name.

#### SW-24: Work's hr-admin persona has no Social grant and no person link
- Severity: minor
- Kind: content
- Where: hr-admin (the role that opens 131 of 133 Work routes): all eight `/iq/communication` pages, `/iq/my-work`, the Discussion pane on `/iq/projects/:id`
- Evidence: OBSERVED. Communication tells the admin to "Ask an admin for Social access". My work reads "Your account is not linked to a person in the org directory… A workspace admin links it in Identity, under Users". The initiative pane reads "Discussion is in Social. Your account holds no Social grant" with "Request Social access". The other four roles have channels, DMs and My work rows. Sheets `s2__orgiq__desktop__6.jpg`, `s2__orgiq__desktop__7.jpg`, `s2__orgiq__desktop__9.jpg`.
- Why: the mock person has neither grant nor link; not traced to the fixture line.
- Fix: seed both for the persona. Size S. Repo: middleware (mock)
- Ledger: new

#### SW-25: The workspace chooser is branded "WORK" for every tenant
- Severity: minor
- Kind: rule
- Where: `/workspaces`, all 20 personas and the admin
- Evidence: OBSERVED. The top-left brand reads "WORK" while the chip beside the heading reads "in Assessment · Program Lead". Crop A in `s2__zoom__1.jpg`; `assessment__program-lead__desktop__workspaces.jpg`.
- Why: `portal/src/pages/SelectContextPage.tsx:321` hard-codes "Work". Line 356 also reads "Choose an Work workspace role".
- Fix: a neutral platform name, or the current tenant's brand. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### SW-26: Assessment's Communication lists Work's channels
- Severity: minor
- Kind: trust
- Where: `/assessment/communication/channels/:slug` and `/assessment/communication/rooms`, all three roles
- Evidence: OBSERVED. The chat rail lists auth-migration, general, llm-platform, observability and design-reviews, which are Work initiative channels. The hangout rooms "Design crit" and "Town hall" are the same in Work, Assessment and Social. Crop C in `s2__zoom__2.jpg`; `s2__assessment__desktop__1.jpg`.
- Why: every tenant's Communication page shows the person's one Social world. These are the person's own channels, not a permission leak, but they read as Work content inside Assessment.
- Fix: scope the list to channels of the current tenant, or seed tenant channels. Size M. Repo: portal and middleware
- Ledger: new

#### SW-27: Social's home and seven more pages open on a "Pick a…" placeholder
- Severity: minor
- Kind: rule
- Where: `/social/channels` (the tenant home), `/social/dms`, `/social/teams`, `/social/recordings`, `/iq/communication/dms`, `/assessment/communication/dms`, `/iq/runbooks`, `/iq/runbooks/proposals`
- Evidence: OBSERVED. A list rail, then "Pick a channel / Pick a conversation / Choose a runbook" and about 75% of the page blank. Sheets `s2__social__desktop__1.jpg`, `s2__social__desktop__2.jpg`, `s2__orgiq__desktop__10.jpg`.
- Why: the index route renders no selection.
- Fix: open the most recent channel or the first item. Size S each. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### SW-28: Environment-variable messages on product pages
- Severity: minor
- Kind: content
- Where: `/social/calls` (all roles); `/admin/capabilities/browser`; `/interviews/settings`; `/admin/observability/sessions`
- Evidence: OBSERVED. Social Calls: "Calls need platform-api — the middleware returned no platformApiUrl (REALTIME_PLATFORM_PUBLIC_URL) and VITE_PLATFORM_API_URL is not set" (crop B in `s2__zoom__1.jpg`). Candidates settings prints names such as `INTERVIEWS_MEDIA_RETENTION_DAYS` under each row (`s2__interviews__desktop__2.jpg`). The Browser page's red "stale profile id" banner and the Sessions "not configured" notice were read at thumbnail size only (`s2__orgiq__desktop__1.jpg`, `s2__orgiq__desktop__5.jpg`).
- Why: `portal/src/lib/conversationCallModel.ts:84`; `middleware/src/providers/capability-reconcile.ts:94`.
- Fix: plain wording for users, variable names only for admins. Size S. Repo: portal
- Ledger: new (same family as SW-7)

#### SW-29: Empty main pages in the demo world
- Severity: minor
- Kind: content
- Where and evidence: OBSERVED.
  - `/iq/meetings` is empty for all five Work roles ("No meetings yet. When Milo leaves a call you were in…", no action).
  - `/iq/communication/recordings` is empty for every Work role.
  - `/pipelines/decks` ("Run reports" in the rail) is empty for all roles.
  - `/access/requests`, the Access home, reads "You have not requested any access yet" for access-admin and approver and "0 of 0 requests" for the admin; only the requester has rows.
  - One-row tables: Access approvals, Access reviews, Assessment review decks.
  - Money reads small: sprint envelopes of $12 and $35, "$28.29 spent in windows of $280.00 granted".
  - Sheets `s2__orgiq__desktop__8.jpg`, `s2__pipelines__desktop__2.jpg`, `s2__access__desktop__1.jpg`; crop I in `s2__zoom__2.jpg`.
- Why: the fixtures have no rows; Access sends approvers to a page about their own requests.
- Fix: seed rows; land approvers and admins on Approvals. Size M. Repo: middleware (mock), portal
- Ledger: new

#### SW-30: Record pages are laid out several different ways
- Severity: minor
- Kind: consistency
- Where: record pages in all six tenants, 1440×900
- Evidence: OBSERVED.
  - Work decision record: both rails open, a list rail, content, a meta column.
  - Work initiative and design records: both rails collapsed to chevron strips, plus a right pane.
  - A Work run exists twice: `/iq/runs/:id` has collapsed rails and no pane; `/iq/work/:id` has open rails and a "Run assistant" pane.
  - Assessment team record: the primary rail is replaced by a dimensions rail.
  - Access: the request record hides the rail; the policy record keeps it.
  - Candidates: the candidate record has a list rail for recruiter and hiring-manager and none for interviewer.
  - Pipelines: the run record is collapsed; the definition record has a list rail.
  - The initiative breadcrumb is "Initiatives › Observability Platform", without the group level that "Plan › Decisions › …" has.
  - Sheets `s2__orgiq__desktop__7.jpg` to `s2__orgiq__desktop__11.jpg`; crop D in `s2__zoom__1.jpg`.
- Why: each record page was built on its own frame.
- Fix: one record frame with one rule for when rails collapse. Size L. Repo: portal
- Ledger: new

#### SW-31: Codebases is a card grid where every other Work list is a table
- Severity: polish
- Kind: rule
- Where: `/admin/projects`, hr-admin
- Evidence: OBSERVED. 14 cards in two columns, each with a button. `s2__orgiq__desktop__5.jpg`.
- Why: not traced.
- Fix: a table with a row action. Size S. Repo: portal
- Ledger: new

#### SW-32: Mock codebases carry the repo owner's real GitHub handle
- Severity: minor
- Kind: content
- Where: `/admin/projects`; `middleware/src/mock/github.ts:59`
- Evidence: OBSERVED and READ. Card titles read "<owner's handle>/orgiq-zero-trust" and so on; the rest of the demo world is fictional. Crop G in `s2__zoom__1.jpg`.
- Why: the fixture uses the real owner name.
- Fix: a fictional organisation name. Size S. Repo: middleware (mock)
- Ledger: new

#### SW-33: Sprints table clips its last column at 1440
- Severity: minor
- Kind: content
- Where: `/iq/projects?lens=sprints`, hr-admin, org-leader, program-owner
- Evidence: OBSERVED. The header row ends "ENVELOPE, SPE…" and the spend values are off the right edge. Crop I in `s2__zoom__2.jpg`; `orgiq__org-leader__desktop__iq_sprints.jpg`. Same defect as SW-15.
- Why: not traced.
- Fix: cap the title column. Size S. Repo: portal
- Ledger: new

#### SW-34: Three refusal styles, and two pages a role can open but not use
- Severity: polish
- Kind: consistency
- Where: `/admin/identity/test` as org-leader (inline lock inside the Identity section); `/admin/changes` (plain text, SW-2); everywhere else the full no-access page. Also `/iq/decks/new` as member, and `/iq/computers` as program-owner.
- Evidence: OBSERVED. The member's New presentation page has one select and "Your role can read status decks but can't build one". The program-owner's Computers page says to ask a platform operator and offers no action. Sheets `s2__orgiq__desktop__2.jpg`, `s2__orgiq__desktop__8.jpg`, `s2__delta__desktop__2.jpg`.
- Why: page-level checks instead of the route gate.
- Fix: one refusal component; hide entries a role cannot use. Size S each. Repo: portal
- Ledger: new

#### SW-35: Candidates' footer bar is empty; Work's "Voice" label is cut at 640px
- Severity: polish
- Kind: rule
- Where: every Candidates page at every width; Work at 640px
- Evidence: OBSERVED. The Candidates bar holds zero controls at 640, 768, 1024, 1280 and 1440. In Work at 640 the Huddle button covers the end of "Voice". The rule itself holds on all six homes at all four widths: 44px, one row, nothing outside the viewport. `s2__footer640.jpg`.
- Why: not traced.
- Fix: hide an empty bar, or give Candidates the voice control; drop the label at 640. Size S. Repo: ui-components
- Ledger: new

#### SW-36: Assessment's dark theme is a teal wash
- Severity: polish
- Kind: consistency
- Where: `/assessment/teams`, `/assessment/feedback`, dark colour scheme
- Evidence: OBSERVED. Body luminance is 0.20 in Assessment and 0.07 in the other five, which stay near-black with tinted accents. No large light-background element on any of the 12 pages checked. `s2__dark.jpg`.
- Why: not traced; likely the tenant tint applied to the surface token.
- Fix: tint accents only. Size S. Repo: portal
- Ledger: new

#### SW-37: Copy slips
- Severity: polish
- Kind: content
- Where: `/iq/communication/calls`; `/workspaces`; work-graph and activity routes
- Evidence: OBSERVED and READ. "A huddle on a initiative page" (`portal/src/pages/communication/TenantCallLog.tsx:32`, crop K in `s2__zoom__2.jpg`). "Choose an Work workspace role" (`portal/src/pages/SelectContextPage.tsx:356`). `/iq/activity`, `/assessment/activity` and `/pipelines/activity` are the "Work graph" page, while `/assessment/runs` is "Activity".
- Why: a templated article; old route names.
- Fix: three small edits. Size S. Repo: portal
- Ledger: new

#### SW-38: Tenant settings are named and built three ways
- Severity: polish
- Kind: consistency
- Where: `/access/settings` ("Access settings", a form) beside `/settings`; `/interviews/settings` ("Settings", a table) beside `/settings`; "Configuration" forms in Assessment, Social, Pipelines and Access
- Evidence: OBSERVED. Sheets `s2__access__desktop__2.jpg`, `s2__interviews__desktop__2.jpg`, `s2__assessment__desktop__2.jpg`.
- Why: each tenant named its own.
- Fix: "Configuration" for the tenant, "Settings" for the person, one layout. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `048a7d643`. Every tab is titled with its page and its tenant's own name and the chooser carries the tenant's brand; Social's landing pages open on the latest item; settings is called Configuration everywhere; Assessment has Runs and Work graph in place of two Activities, no unused cohort motions, a read-only Rubric page, and a Communication section without Work's channels.

#### SW-39: The Work rail is taller than a 900px screen for hr-admin and org-leader
- Severity: polish
- Kind: consistency
- Where: primary rail, Work, 1440×900
- Evidence: OBSERVED. Communication, Meetings and the System group (Settings, Logging) sit below the footer line until the rail is scrolled. Crop E in `s2__zoom__1.jpg`.
- Why: about 20 entries in six groups.
- Fix: collapse a group by default, or pin System. Size S. Repo: portal
- Ledger: new

### Re-checked
- SW-4: confirmed. As hr-admin, the Observability overview (also reached through `/admin`) gets 403 on `GET /api/capabilities/guardrail/metrics?hours=6`. It is one page behind four URLs. Source: `portal/src/pages/observability/SummaryPage.tsx:193`.
- SW-5: confirmed, and wider. As member, both `p-observability` and `p-auth-migration` get 403 on `GET /api/run-reports?initiative=…&outcome=failed&limit=200`; org-leader is clean. Source: `portal/src/pages/ProjectDetailPage.tsx:577`.
- SW-3: seen on screen. All four Assessment document pages carry a salmon banner, "Document collaboration is unavailable. Your existing document is preserved." (`s2__assessment__desktop__2.jpg`).
- SW-7, SW-19: seen as described.
- The "Loading page…" tiles are sweep artefacts (redirects caught mid-flight, or a session's first page). The six tenant homes rendered on the re-run.
- The cross-tenant admin holds role `admin` in all six tenants; `/` lands on the chooser and all six homes render with no failed request.

### Already known
- No ledger row matched (phone width, chooser, Social access, placeholder, dark theme, footer, list rail).

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| All 712 desktop renders | all 20 personas | viewed | 257 distinct renders on 24 sheets, 30 role variants on 3 delta sheets |
| All 285 phone renders | all 20 personas | viewed | 147 distinct renders on 7 sheets, plus 1 delta sheet |
| Text checks | 10 pages | viewed at full size | `s2__zoom__1.jpg`, `s2__zoom__2.jpg` |
| Footer at 640, 768, 1024, 1280 | top role per tenant, home page | measured | rule holds; see SW-35 |
| Dark theme | top role per tenant, 2 pages each | measured and viewed | see SW-36 |
| Admin role | the cross-tenant admin, 6 homes and `/` | measured, not viewed | all render |
| SW-4, SW-5 | hr-admin, member, org-leader control | re-walked | both confirmed |

Phone verdict by tenant:

| Tenant | Usable at 390px | Not usable |
|---|---|---|
| Work | Automate, Scores, Agent library, decisions, My work, runs, Communication, settings | home, sprints, runbooks (3 pages), search, designs |
| Assessment | home, Communication, configuration, activity, settings | 4 document pages, run, submission and team records; feedback and submissions tables cut to 2–3 columns |
| Social | everything else | contact record |
| Pipelines | every list (rows become stacked cards), run record | definition record |
| Access | every list, request record, new request | policy record |
| Candidates | every list and form; interviewer's candidate record | candidate record for recruiter and hiring-manager; debrief table cut to 2 columns |

Tenants side by side: each has its own name, accent (indigo, teal, purple, green, terracotta, crimson) and rail groups, and reads as its own product at 1440. The shared pieces that undercut that are the chooser (SW-25), the Communication plane (SW-23, SW-26), the same four deck templates in every tenant, and one global Settings page.

### Not covered
- The admin's pages by eye: captured, not viewed.
- Role variants under the clustering threshold.
- Sessions notice text, Browser banner text and roles-matrix clipping at full size.
- Dark theme beyond 12 pages; the footer on pages other than each home.
- Any clicking, and the 28 parameter routes with no id.
